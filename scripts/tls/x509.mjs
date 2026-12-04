// Pure-JS ASN.1 DER X.509 parser & certificate normalizer (zero dependencies).
//
// Node's `crypto.X509Certificate` exposes subject/issuer/dates/SAN/CA/publicKey,
// but does not directly return the certificate signature algorithm OID, exact
// EKU OID list, or embedded Certificate Transparency SCT list (OID
// 1.3.6.1.4.1.11129.2.4.2). This module walks the DER structure cleanly to
// extract those fields deterministically.

import { createHash, X509Certificate } from 'node:crypto';

const OID_MAP = new Map([
  // Signature algorithms
  ['1.2.840.113549.1.1.5', 'sha1WithRSAEncryption'],
  ['1.2.840.113549.1.1.10', 'rsassa-pss'],
  ['1.2.840.113549.1.1.11', 'sha256WithRSAEncryption'],
  ['1.2.840.113549.1.1.12', 'sha384WithRSAEncryption'],
  ['1.2.840.113549.1.1.13', 'sha512WithRSAEncryption'],
  ['1.2.840.10045.4.3.2', 'ecdsa-with-SHA256'],
  ['1.2.840.10045.4.3.3', 'ecdsa-with-SHA384'],
  ['1.2.840.10045.4.3.4', 'ecdsa-with-SHA512'],
  ['1.3.101.112', 'Ed25519'],
  ['1.3.101.113', 'Ed448'],
  // NIST FIPS 204 ML-DSA
  ['2.16.840.1.101.3.4.3.17', 'ML-DSA-44'],
  ['2.16.840.1.101.3.4.3.18', 'ML-DSA-65'],
  ['2.16.840.1.101.3.4.3.19', 'ML-DSA-87'],
  // Public key algorithms
  ['1.2.840.113549.1.1.1', 'RSA'],
  ['1.2.840.10045.2.1', 'EC'],
  // Curves
  ['1.2.840.10045.3.1.7', 'P-256'],
  ['1.3.132.0.34', 'P-384'],
  ['1.3.132.0.35', 'P-521'],
  // EKU
  ['1.3.6.1.5.5.7.3.1', 'serverAuth'],
  ['1.3.6.1.5.5.7.3.2', 'clientAuth'],
  ['1.3.6.1.5.5.7.3.3', 'codeSigning'],
  ['1.3.6.1.5.5.7.3.4', 'emailProtection'],
  ['1.3.6.1.5.5.7.3.8', 'timeStamping'],
  ['1.3.6.1.5.5.7.3.9', 'OCSPSigning'],
]);

const OID_EXT_EKU = '2.5.29.37';
const OID_EXT_SCT = '1.3.6.1.4.1.11129.2.4.2';

function readNode(buf, offset) {
  if (offset >= buf.length) return null;
  const tag = buf[offset];
  let pos = offset + 1;
  if (pos >= buf.length) return null;
  let length = buf[pos++];
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || pos + count > buf.length) return null;
    length = 0;
    for (let i = 0; i < count; i += 1) length = (length << 8) | buf[pos++];
  }
  const end = pos + length;
  if (end > buf.length) return null;
  return { tag, start: offset, valueStart: pos, length, end };
}

function readChildren(buf, parent) {
  const out = [];
  let pos = parent.valueStart;
  while (pos < parent.end) {
    const child = readNode(buf, pos);
    if (!child || child.end > parent.end) break;
    out.push(child);
    pos = child.end;
  }
  return out;
}

function decodeOid(buf, node) {
  if (!node || node.tag !== 0x06 || node.length < 1) return null;
  const first = buf[node.valueStart];
  const parts = [Math.floor(first / 40), first % 40];
  let value = 0;
  for (let i = node.valueStart + 1; i < node.end; i += 1) {
    const byte = buf[i];
    value = (value << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join('.');
}

function parseSctList(rawBytes) {
  // RFC 6962 SignedCertificateTimestampList inside an OCTET STRING wrapper
  let data = rawBytes;
  if (data.length >= 2 && data[0] === 0x04) {
    const inner = readNode(data, 0);
    if (inner && inner.end === data.length) {
      data = data.subarray(inner.valueStart, inner.end);
    }
  }
  if (data.length < 2) return [];
  const totalLen = (data[0] << 8) | data[1];
  if (totalLen + 2 > data.length) return [];
  const scts = [];
  let pos = 2;
  const limit = 2 + totalLen;
  while (pos + 2 <= limit) {
    const entryLen = (data[pos] << 8) | data[pos + 1];
    pos += 2;
    if (entryLen < 43 || pos + entryLen > limit) break;
    const version = data[pos];
    const logIdHex = data.subarray(pos + 1, pos + 33).toString('hex');
    const tsBig = data.readBigUInt64BE(pos + 33);
    const tsMs = Number(tsBig);
    scts.push({
      version,
      log_id_hex: logIdHex,
      timestamp_ms: tsMs,
      timestamp_iso: Number.isFinite(tsMs) ? new Date(tsMs).toISOString() : '',
    });
    pos += entryLen;
  }
  return scts;
}

export function parseDerExtras(derBuffer) {
  const result = {
    signatureAlgorithm: 'unknown',
    eku: [],
    scts: [],
    spkiAlgorithmOid: null,
    spkiCurveOid: null,
  };
  try {
    const root = readNode(derBuffer, 0);
    if (!root || root.tag !== 0x30) return result;
    const top = readChildren(derBuffer, root);
    if (top.length < 2) return result;
    const tbs = top[0];
    const sigAlgSeq = top[1];
    if (sigAlgSeq.tag === 0x30) {
      const algChildren = readChildren(derBuffer, sigAlgSeq);
      const sigOid = decodeOid(derBuffer, algChildren[0]);
      if (sigOid) result.signatureAlgorithm = OID_MAP.get(sigOid) ?? sigOid;
    }

    const tbsChildren = readChildren(derBuffer, tbs);
    let idx = 0;
    // Optional explicit [0] version
    if (tbsChildren[idx]?.tag === 0xa0) idx += 1;
    // serialNumber, signature, issuer, validity, subject, subjectPublicKeyInfo
    const spki = tbsChildren[idx + 5];
    if (spki && spki.tag === 0x30) {
      const spkiChildren = readChildren(derBuffer, spki);
      if (spkiChildren[0]?.tag === 0x30) {
        const algParts = readChildren(derBuffer, spkiChildren[0]);
        result.spkiAlgorithmOid = decodeOid(derBuffer, algParts[0]);
        if (algParts[1]?.tag === 0x06) {
          result.spkiCurveOid = decodeOid(derBuffer, algParts[1]);
        }
      }
    }

    // Optional explicit [3] extensions
    const extWrapper = tbsChildren.find(node => node.tag === 0xa3);
    if (extWrapper) {
      const extSeq = readChildren(derBuffer, extWrapper)[0];
      if (extSeq && extSeq.tag === 0x30) {
        for (const ext of readChildren(derBuffer, extSeq)) {
          if (ext.tag !== 0x30) continue;
          const parts = readChildren(derBuffer, ext);
          const oid = decodeOid(derBuffer, parts[0]);
          const valNode = parts[parts.length - 1];
          if (!oid || !valNode || valNode.tag !== 0x04) continue;
          const extBytes = derBuffer.subarray(valNode.valueStart, valNode.end);
          if (oid === OID_EXT_EKU) {
            const ekuSeq = readNode(extBytes, 0);
            if (ekuSeq && ekuSeq.tag === 0x30) {
              for (const item of readChildren(extBytes, ekuSeq)) {
                const ekuOid = decodeOid(extBytes, item);
                if (ekuOid) result.eku.push(OID_MAP.get(ekuOid) ?? ekuOid);
              }
            }
          } else if (oid === OID_EXT_SCT) {
            result.scts = parseSctList(extBytes);
          }
        }
      }
    }
  } catch {
    // Best-effort DER extras; caller still has core X509Certificate fields.
  }
  return result;
}

function parseDnField(dn, key) {
  if (!dn) return null;
  for (const line of String(dn).split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith(`${key}=`)) return trimmed.slice(key.length + 1).trim();
  }
  return null;
}

function parseSanList(subjectAltName) {
  if (!subjectAltName) return [];
  return String(subjectAltName)
    .split(',')
    .map(part => part.trim())
    .filter(Boolean);
}

function normalizeCurve(rawCurve, curveOid) {
  if (curveOid && OID_MAP.has(curveOid)) return OID_MAP.get(curveOid);
  if (!rawCurve) return null;
  const lower = String(rawCurve).toLowerCase();
  if (lower === 'prime256v1' || lower === 'secp256r1') return 'P-256';
  if (lower === 'secp384r1') return 'P-384';
  if (lower === 'secp521r1') return 'P-521';
  return String(rawCurve);
}

function curveBits(curve) {
  if (curve === 'P-256') return 256;
  if (curve === 'P-384') return 384;
  if (curve === 'P-521') return 521;
  return null;
}

export function normalizeCertificateFromDer(derBuffer) {
  const x509 = new X509Certificate(derBuffer);
  const extras = parseDerExtras(derBuffer);
  const fingerprint = createHash('sha256').update(derBuffer).digest('hex');

  let keyAlgo = 'UNKNOWN';
  let keyCurve = null;
  let keyBits = null;
  try {
    const pub = x509.publicKey;
    const rawType = pub.asymmetricKeyType;
    const details = pub.asymmetricKeyDetails || {};
    if (rawType === 'ec') {
      keyAlgo = 'EC';
      keyCurve = normalizeCurve(details.namedCurve, extras.spkiCurveOid);
      keyBits = curveBits(keyCurve);
    } else if (rawType === 'rsa' || rawType === 'rsa-pss') {
      keyAlgo = 'RSA';
      keyBits = details.modulusLength ?? null;
    } else if (rawType === 'ed25519') {
      keyAlgo = 'Ed25519';
      keyBits = 256;
    } else if (rawType === 'ed448') {
      keyAlgo = 'Ed448';
      keyBits = 456;
    } else if (rawType && /^ml-dsa/i.test(rawType)) {
      keyAlgo = rawType.toUpperCase();
    } else if (extras.spkiAlgorithmOid && OID_MAP.has(extras.spkiAlgorithmOid)) {
      keyAlgo = OID_MAP.get(extras.spkiAlgorithmOid);
    } else if (rawType) {
      keyAlgo = String(rawType).toUpperCase();
    }
  } catch {
    if (extras.spkiAlgorithmOid && OID_MAP.has(extras.spkiAlgorithmOid)) {
      keyAlgo = OID_MAP.get(extras.spkiAlgorithmOid);
      keyCurve = normalizeCurve(null, extras.spkiCurveOid);
      keyBits = curveBits(keyCurve);
    }
  }

  const notBeforeIso = new Date(x509.validFrom).toISOString();
  const notAfterIso = new Date(x509.validTo).toISOString();
  const validityDays = Math.round(((Date.parse(notAfterIso) - Date.parse(notBeforeIso)) / 86_400_000) * 100) / 100;
  const selfSigned = x509.subject === x509.issuer && x509.checkIssued(x509);

  return {
    fingerprint_sha256: fingerprint,
    subject_cn: parseDnField(x509.subject, 'CN'),
    subject_o: parseDnField(x509.subject, 'O'),
    subject_dn: x509.subject,
    issuer_cn: parseDnField(x509.issuer, 'CN'),
    issuer_o: parseDnField(x509.issuer, 'O'),
    issuer_dn: x509.issuer,
    serial_number: x509.serialNumber || null,
    not_before: notBeforeIso,
    not_after: notAfterIso,
    validity_days: validityDays,
    is_ca: Boolean(x509.ca),
    is_self_signed: Boolean(selfSigned),
    public_key_algorithm: keyAlgo,
    public_key_curve: keyCurve,
    public_key_bits: keyBits,
    signature_algorithm: extras.signatureAlgorithm,
    san: parseSanList(x509.subjectAltName),
    eku: extras.eku,
    sct_count: extras.scts.length,
    scts: extras.scts,
  };
}
