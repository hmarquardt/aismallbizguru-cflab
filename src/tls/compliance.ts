// Deterministic five-dimension TLS compliance & cryptographic readiness engine.
//
// Design principles:
//   * Pure, deterministic, zero network I/O, zero AI heuristics.
//   * Strictly distinguishes CA public keys from subscriber/leaf public keys
//     and certificate signature algorithms.
//   * Never infers MTC adoption from provider announcements or hybrid KEX.
//   * Never classifies an endpoint as noncompliant solely for lacking MTCs.
//   * Never calls an endpoint "fully quantum-safe" based on hybrid KEX alone.
//   * Reports probe capability gaps honestly (`unsupported_by_probe` /
//     `probe_insufficient` / `insufficient_evidence`).

import { BUILTIN_POLICY, DEFAULT_THRESHOLDS } from './policy';
import type {
  AssessmentResult,
  ComplianceThresholds,
  MtcStatus,
  NormalizedCertificate,
  PolicyDefinition,
  PolicyRuleDefinition,
  PolicyStatus,
  PqAuthStatus,
  PqKexStatus,
  ProbeObservationInput,
  RuleVerdict,
  ValidityStatus,
} from './types';

const HYBRID_PQ_KEX_PATTERNS = [
  /X25519MLKEM768/i,
  /SecP256r1MLKEM768/i,
  /SecP384r1MLKEM1024/i,
  /X25519Kyber768/i,
  /MLKEM/i,
];

const PQ_AUTH_ALGORITHMS = [
  /^ML-DSA/i,
  /^SLH-DSA/i,
  /^FALCON/i,
  /^FN-DSA/i,
  /^DILITHIUM/i,
];

export function normalizeCurveName(curve: string | null | undefined): string | null {
  if (!curve) return null;
  const raw = curve.trim().toLowerCase();
  if (raw === 'prime256v1' || raw === 'secp256r1' || raw === 'p-256' || raw === 'nistp256' || raw === '1.2.840.10045.3.1.7') {
    return 'P-256';
  }
  if (raw === 'secp384r1' || raw === 'p-384' || raw === 'nistp384' || raw === '1.3.132.0.34') {
    return 'P-384';
  }
  if (raw === 'secp521r1' || raw === 'p-521' || raw === 'nistp521' || raw === '1.3.132.0.35') {
    return 'P-521';
  }
  return curve.trim();
}

export function isEcdsaP256Key(cert: NormalizedCertificate): boolean {
  const algo = (cert.public_key_algorithm || '').toUpperCase();
  const curve = normalizeCurveName(cert.public_key_curve);
  return (algo === 'EC' || algo === 'ECDSA') && curve === 'P-256';
}

export function isPqAuthAlgorithm(value: string | null | undefined): boolean {
  if (!value) return false;
  return PQ_AUTH_ALGORITHMS.some(pattern => pattern.test(value.trim()));
}

export function isHybridPqKeyExchange(group: string | null | undefined): boolean {
  if (!group) return false;
  return HYBRID_PQ_KEX_PATTERNS.some(pattern => pattern.test(group.trim()));
}

function certLabel(cert: NormalizedCertificate): string {
  const name = cert.subject_cn || cert.subject_o || cert.subject_dn.slice(0, 60);
  const key = cert.public_key_curve
    ? `${cert.public_key_algorithm}/${normalizeCurveName(cert.public_key_curve)}`
    : cert.public_key_bits
      ? `${cert.public_key_algorithm}-${cert.public_key_bits}`
      : cert.public_key_algorithm;
  return `${name} (${key})`;
}

function findRule(policy: PolicyDefinition, id: string): PolicyRuleDefinition {
  const found = policy.rules.find(rule => rule.id === id);
  if (found) return found;
  return BUILTIN_POLICY.rules.find(rule => rule.id === id) ?? {
    id,
    title: id,
    kind: 'mandatory',
    enforcement_status: 'announced_mandatory',
    effective_date: null,
    internal_target_date: null,
    applies_to: 'unknown',
    source_name: 'Policy registry',
    source_url: '',
    published_at: '',
    verified_at: policy.verified_at,
    summary: '',
  };
}

function computeDaysUntil(isoDate: string | null | undefined, now: Date): number | null {
  if (!isoDate) return null;
  const ms = Date.parse(isoDate);
  if (!Number.isFinite(ms)) return null;
  return Math.round(((ms - now.getTime()) / 86_400_000) * 10) / 10;
}

function hasEku(cert: NormalizedCertificate, nameOrOid: string, oid: string): boolean {
  return cert.eku.some(entry => {
    const lower = entry.toLowerCase();
    return lower === nameOrOid.toLowerCase() || lower === oid || lower.includes(nameOrOid.toLowerCase());
  });
}

// Evaluates a single normalized probe observation across all 5 dimensions.
export function evaluateObservation(
  observation: ProbeObservationInput,
  options: {
    policy?: PolicyDefinition;
    thresholds?: Partial<ComplianceThresholds>;
    now?: Date;
    monitoringEligible?: boolean;
  } = {},
): AssessmentResult {
  const policy = options.policy ?? BUILTIN_POLICY;
  const thresholds: ComplianceThresholds = { ...DEFAULT_THRESHOLDS, ...(options.thresholds ?? {}) };
  const now = options.now ?? new Date(observation.observed_at || Date.now());
  const nowIso = now.toISOString();
  const caps = observation.capabilities ?? {
    probe_version: observation.probe_version ?? 'unknown',
    supports_pq_kex_probe: false,
    supports_pq_auth_x509_inspection: true,
    supports_mtc_handshake: false,
  };

  const limitations: string[] = [];
  if (!caps.supports_pq_kex_probe) {
    limitations.push('Probe TLS library did not advertise hybrid ML-KEM key exchange support.');
  }
  if (!caps.supports_mtc_handshake) {
    limitations.push('Probe TLS client does not yet implement IETF PLANTS Merkle Tree Certificate handshake negotiation (draft-ietf-plants-merkle-tree-certs).');
  }
  if (caps.notes?.length) limitations.push(...caps.notes);

  const presented = observation.presented_chain ?? [];
  const validated = observation.validated_chain ?? [];
  const leaf = validated[0] ?? presented[0] ?? null;
  const issuingCert = validated[1] ?? presented[1] ?? null;
  const issuingCa = issuingCert
    ? `${issuingCert.issuer_o || issuingCert.subject_o || ''} ${issuingCert.subject_cn || ''}`.trim()
    : (leaf ? (leaf.issuer_o || leaf.issuer_cn || null) : null);

  const leafNotAfter = leaf?.not_after ?? null;
  const daysUntilExpiry = computeDaysUntil(leafNotAfter, now);
  const sctCount = leaf ? leaf.sct_count : null;

  if (options.monitoringEligible === false) {
    return {
      policy_version: policy.version,
      evaluated_at: nowIso,
      validity_status: 'unverified',
      policy_status: 'not_applicable',
      future_policy_exposure: false,
      pq_kex_status: 'unknown',
      pq_auth_status: 'unknown',
      mtc_status: caps.supports_mtc_handshake ? 'unknown' : 'probe_insufficient',
      issuing_ca: issuingCa,
      leaf_not_after: leafNotAfter,
      days_until_expiry: daysUntilExpiry,
      sct_count: sctCount,
      requires_operator_action: false,
      recommended_action: 'Endpoint is marked ineligible for TLS monitoring.',
      summary: 'Not applicable: monitoring disabled for this endpoint.',
      limitations,
      rules: [],
    };
  }

  // --- Dimension A: Current TLS validity ---
  let validityStatus: ValidityStatus;
  if (!observation.dns_ok || !observation.tls_ok) {
    validityStatus = 'unreachable';
  } else if (!leaf) {
    validityStatus = 'invalid';
  } else {
    const expired = daysUntilExpiry !== null && daysUntilExpiry <= 0;
    const notYetValid = Number.isFinite(Date.parse(leaf.not_before)) && Date.parse(leaf.not_before) > now.getTime();
    const hostnameFailed = observation.hostname_valid === false;
    const chainFailed = observation.chain_valid === false;
    if (expired || notYetValid || hostnameFailed || chainFailed) {
      validityStatus = 'invalid';
    } else if (daysUntilExpiry !== null && daysUntilExpiry <= thresholds.expiry_warning_days) {
      validityStatus = 'expiring_soon';
    } else if (observation.chain_valid === true && observation.hostname_valid !== false) {
      validityStatus = 'valid';
    } else {
      validityStatus = 'unverified';
    }
  }

  // Distinguish missing intermediate in presented chain (even if a local AIA/cache helped or failed).
  const presentedHasIntermediate = presented.length >= 2 || (presented.length === 1 && Boolean(presented[0]?.is_self_signed));
  if (observation.tls_ok && presented.length > 0 && !presentedHasIntermediate) {
    limitations.push('Server presented only the leaf certificate without an intermediate CA certificate.');
  }

  // --- Dimension C: Post-quantum confidentiality (key exchange) ---
  let pqKexStatus: PqKexStatus;
  if (!observation.dns_ok || !observation.tls_ok) {
    pqKexStatus = 'unknown';
  } else if (isHybridPqKeyExchange(observation.key_exchange_group)) {
    pqKexStatus = 'verified_hybrid_pq';
  } else if (!caps.supports_pq_kex_probe) {
    pqKexStatus = 'unsupported_by_probe';
  } else if (observation.key_exchange_group) {
    pqKexStatus = 'classical_only';
  } else {
    pqKexStatus = 'unknown';
  }

  // --- Dimension E: Merkle Tree Certificate adoption ---
  let mtcStatus: MtcStatus;
  if (!caps.supports_mtc_handshake) {
    mtcStatus = 'probe_insufficient';
  } else if (!observation.dns_ok || !observation.tls_ok) {
    mtcStatus = 'unknown';
  } else if (observation.mtc_observed && observation.mtc_validated) {
    mtcStatus = 'verified';
  } else {
    mtcStatus = 'not_observed';
  }

  // --- Dimension D: Post-quantum authentication ---
  let pqAuthStatus: PqAuthStatus;
  if (!observation.dns_ok || !observation.tls_ok || !leaf) {
    pqAuthStatus = 'unknown';
  } else if (mtcStatus === 'verified') {
    pqAuthStatus = 'verified';
  } else if (!caps.supports_pq_auth_x509_inspection) {
    pqAuthStatus = 'unsupported_by_probe';
  } else {
    const chainToInspect = validated.length > 0 ? validated : presented;
    const allPq = chainToInspect.length > 0 && chainToInspect.every(cert =>
      isPqAuthAlgorithm(cert.public_key_algorithm) || isPqAuthAlgorithm(cert.signature_algorithm));
    pqAuthStatus = allPq ? 'verified' : 'classical_only';
  }

  // --- Dimension B: Announced browser policy compliance ---
  const rules: RuleVerdict[] = [];
  let policyStatus: PolicyStatus;

  if (!observation.dns_ok || !observation.tls_ok || !leaf) {
    policyStatus = 'insufficient_evidence';
  } else {
    const chainForPolicy = validated.length > 0 ? validated : presented;
    // CA certificates in the chain: every entry after the leaf (index > 0), or
    // any cert marked is_ca when index > 0. Never classify a subscriber/leaf
    // P-256 key as a CA key violation!
    const caCerts = chainForPolicy.slice(1);
    const hasValidatedCaChain = validated.length >= 2;
    const hasAnyCaChain = caCerts.length >= 1;

    // Rule 1: Chrome March 15, 2027 ECDSA P-256 CA key distrust
    const p256Rule = findRule(policy, 'chrome-ca-ecdsa-p256-distrust-2027');
    const p256Cas = caCerts.filter(isEcdsaP256Key);
    const altP256Cas: string[] = [];
    for (const alt of observation.alternate_chains ?? []) {
      const altBad = alt.chain.slice(1).filter(isEcdsaP256Key);
      if (altBad.length > 0) {
        altP256Cas.push(`${alt.probe_label}: ${altBad.map(certLabel).join(', ')}`);
      }
    }

    if (!hasAnyCaChain) {
      rules.push({
        rule_id: p256Rule.id,
        title: p256Rule.title,
        kind: p256Rule.kind,
        enforcement_status: p256Rule.enforcement_status,
        effective_date: p256Rule.effective_date,
        internal_target_date: p256Rule.internal_target_date,
        status: 'insufficient_evidence',
        reason: 'Incomplete certificate chain: no intermediate or root CA certificate could be validated to verify CA key algorithms.',
        evidence: [`Presented chain length: ${presented.length}`, `Validated chain length: ${validated.length}`],
        source_name: p256Rule.source_name,
        source_url: p256Rule.source_url,
      });
    } else if (p256Cas.length > 0) {
      const effectiveMs = Date.parse('2027-03-15T00:00:00.000Z');
      const enforcedNow = now.getTime() >= effectiveMs;
      rules.push({
        rule_id: p256Rule.id,
        title: p256Rule.title,
        kind: p256Rule.kind,
        enforcement_status: enforcedNow ? 'enforced' : 'announced_mandatory',
        effective_date: p256Rule.effective_date,
        internal_target_date: p256Rule.internal_target_date,
        status: 'fail',
        reason: enforcedNow
          ? `Active Chrome distrust: certificate chains to ECDSA P-256 CA key(s): ${p256Cas.map(certLabel).join(', ')}.`
          : `Will be distrusted in Chrome on 2027-03-15 (regardless of issuance date): certificate chains to ECDSA P-256 CA key(s): ${p256Cas.map(certLabel).join(', ')}.`,
        evidence: [
          ...caCerts.map((c, i) => `CA[${i + 1}]: ${certLabel(c)} [sig=${c.signature_algorithm}]`),
          `Leaf (excluded from CA rule): ${certLabel(leaf)}`,
        ],
        source_name: p256Rule.source_name,
        source_url: p256Rule.source_url,
      });
    } else if (altP256Cas.length > 0) {
      rules.push({
        rule_id: p256Rule.id,
        title: p256Rule.title,
        kind: p256Rule.kind,
        enforcement_status: p256Rule.enforcement_status,
        effective_date: p256Rule.effective_date,
        internal_target_date: p256Rule.internal_target_date,
        status: 'at_risk',
        reason: `Primary validated chain avoids ECDSA P-256 CA keys, but an alternate observed chain uses an ECDSA P-256 CA (${altP256Cas.join('; ')}).`,
        evidence: [
          ...caCerts.map((c, i) => `Primary CA[${i + 1}]: ${certLabel(c)}`),
          ...altP256Cas.map(item => `Alternate chain: ${item}`),
        ],
        source_name: p256Rule.source_name,
        source_url: p256Rule.source_url,
      });
    } else if (!hasValidatedCaChain) {
      rules.push({
        rule_id: p256Rule.id,
        title: p256Rule.title,
        kind: p256Rule.kind,
        enforcement_status: p256Rule.enforcement_status,
        effective_date: p256Rule.effective_date,
        internal_target_date: p256Rule.internal_target_date,
        status: 'insufficient_evidence',
        reason: 'Chain did not validate to a trusted root anchor; CA key algorithms could not be verified across the full trust path.',
        evidence: caCerts.map((c, i) => `Presented CA[${i + 1}]: ${certLabel(c)}`),
        source_name: p256Rule.source_name,
        source_url: p256Rule.source_url,
      });
    } else {
      rules.push({
        rule_id: p256Rule.id,
        title: p256Rule.title,
        kind: p256Rule.kind,
        enforcement_status: p256Rule.enforcement_status,
        effective_date: p256Rule.effective_date,
        internal_target_date: p256Rule.internal_target_date,
        status: 'pass',
        reason: 'No intermediate or root CA in the validated chain uses an ECDSA P-256 key.',
        evidence: caCerts.map((c, i) => `CA[${i + 1}]: ${certLabel(c)} [sig=${c.signature_algorithm}]`),
        source_name: p256Rule.source_name,
        source_url: p256Rule.source_url,
      });
    }

    // Rule 2: CA/B Forum SC-081v3 200-day cap (enforced March 15, 2026)
    const rule200 = findRule(policy, 'cabf-sc081-max-validity-200d-2026');
    const issuedMs = Date.parse(leaf.not_before);
    const mar2026Ms = Date.parse('2026-03-15T00:00:00.000Z');
    const mar2027Ms = Date.parse('2027-03-15T00:00:00.000Z');
    const issuedAfterMar2026 = Number.isFinite(issuedMs) && issuedMs >= mar2026Ms;
    const issuedAfterMar2027 = Number.isFinite(issuedMs) && issuedMs >= mar2027Ms;

    if (issuedAfterMar2026 && leaf.validity_days > 200) {
      rules.push({
        rule_id: rule200.id,
        title: rule200.title,
        kind: rule200.kind,
        enforcement_status: 'enforced',
        effective_date: rule200.effective_date,
        internal_target_date: rule200.internal_target_date,
        status: 'fail',
        reason: `Leaf certificate issued ${leaf.not_before.slice(0, 10)} has ${leaf.validity_days.toFixed(1)}-day validity, exceeding the enforced 200-day limit.`,
        evidence: [`notBefore: ${leaf.not_before}`, `notAfter: ${leaf.not_after}`, `validityDays: ${leaf.validity_days.toFixed(1)}`],
        source_name: rule200.source_name,
        source_url: rule200.source_url,
      });
    } else {
      rules.push({
        rule_id: rule200.id,
        title: rule200.title,
        kind: rule200.kind,
        enforcement_status: 'enforced',
        effective_date: rule200.effective_date,
        internal_target_date: rule200.internal_target_date,
        status: 'pass',
        reason: `Leaf certificate validity is ${leaf.validity_days.toFixed(1)} days (within the 200-day limit).`,
        evidence: [`notBefore: ${leaf.not_before}`, `notAfter: ${leaf.not_after}`, `validityDays: ${leaf.validity_days.toFixed(1)}`],
        source_name: rule200.source_name,
        source_url: rule200.source_url,
      });
    }

    // Rule 3: CA/B Forum SC-081v3 100-day cap (effective March 15, 2027)
    const rule100 = findRule(policy, 'cabf-sc081-max-validity-100d-2027');
    if (leaf.validity_days > 100) {
      rules.push({
        rule_id: rule100.id,
        title: rule100.title,
        kind: rule100.kind,
        enforcement_status: issuedAfterMar2027 ? 'enforced' : 'announced_mandatory',
        effective_date: rule100.effective_date,
        internal_target_date: rule100.internal_target_date,
        status: issuedAfterMar2027 ? 'fail' : 'at_risk',
        reason: issuedAfterMar2027
          ? `Leaf certificate issued on/after 2027-03-15 has ${leaf.validity_days.toFixed(1)}-day validity, exceeding the 100-day maximum.`
          : `Current leaf validity is ${leaf.validity_days.toFixed(1)} days; renewals issued on or after 2027-03-15 must be <= 100 days.`,
        evidence: [`notBefore: ${leaf.not_before}`, `notAfter: ${leaf.not_after}`, `validityDays: ${leaf.validity_days.toFixed(1)}`],
        source_name: rule100.source_name,
        source_url: rule100.source_url,
      });
    } else {
      rules.push({
        rule_id: rule100.id,
        title: rule100.title,
        kind: rule100.kind,
        enforcement_status: now.getTime() >= mar2027Ms ? 'enforced' : 'announced_mandatory',
        effective_date: rule100.effective_date,
        internal_target_date: rule100.internal_target_date,
        status: 'pass',
        reason: `Leaf certificate validity is ${leaf.validity_days.toFixed(1)} days (<= 100 days).`,
        evidence: [`validityDays: ${leaf.validity_days.toFixed(1)}`],
        source_name: rule100.source_name,
        source_url: rule100.source_url,
      });
    }

    // Rule 4: Chrome Root Program v1.8 serverAuth-only subscriber EKU (March 15, 2027)
    const ekuRule = findRule(policy, 'chrome-crp18-serverauth-only-eku-2027');
    const hasServerAuth = hasEku(leaf, 'serverAuth', '1.3.6.1.5.5.7.3.1');
    const hasClientAuth = hasEku(leaf, 'clientAuth', '1.3.6.1.5.5.7.3.2');
    if (leaf.eku.length === 0) {
      rules.push({
        rule_id: ekuRule.id,
        title: ekuRule.title,
        kind: ekuRule.kind,
        enforcement_status: issuedAfterMar2027 ? 'enforced' : 'announced_mandatory',
        effective_date: ekuRule.effective_date,
        internal_target_date: ekuRule.internal_target_date,
        status: 'insufficient_evidence',
        reason: 'Extended Key Usage (EKU) extension was not observed on the leaf certificate.',
        evidence: ['EKU: []'],
        source_name: ekuRule.source_name,
        source_url: ekuRule.source_url,
      });
    } else if (hasClientAuth || !hasServerAuth) {
      rules.push({
        rule_id: ekuRule.id,
        title: ekuRule.title,
        kind: ekuRule.kind,
        enforcement_status: issuedAfterMar2027 ? 'enforced' : 'announced_mandatory',
        effective_date: ekuRule.effective_date,
        internal_target_date: ekuRule.internal_target_date,
        status: issuedAfterMar2027 ? 'fail' : 'at_risk',
        reason: hasClientAuth
          ? 'Leaf certificate asserts dual-use clientAuth EKU; Chrome Root Program v1.8 requires serverAuth-only subscriber EKU for certificates issued on or after 2027-03-15.'
          : 'Leaf certificate EKU does not assert id-kp-serverAuth.',
        evidence: [`EKU: ${leaf.eku.join(', ')}`],
        source_name: ekuRule.source_name,
        source_url: ekuRule.source_url,
      });
    } else {
      rules.push({
        rule_id: ekuRule.id,
        title: ekuRule.title,
        kind: ekuRule.kind,
        enforcement_status: now.getTime() >= mar2027Ms ? 'enforced' : 'announced_mandatory',
        effective_date: ekuRule.effective_date,
        internal_target_date: ekuRule.internal_target_date,
        status: 'pass',
        reason: 'Leaf certificate asserts id-kp-serverAuth only (no dual-use clientAuth).',
        evidence: [`EKU: ${leaf.eku.join(', ')}`],
        source_name: ekuRule.source_name,
        source_url: ekuRule.source_url,
      });
    }

    // Rule 5: Advisory CNSA 1.0 subscriber key & hybrid ML-KEM recommendation
    const advRule = findRule(policy, 'chrome-advisory-leaf-cnsa1-pqc-2026');
    const advNotes: string[] = [];
    if (isEcdsaP256Key(leaf)) {
      advNotes.push('Subscriber/leaf key uses ECDSA P-256 (not distrusted on 2027-03-15, but Google & Let\'s Encrypt recommend moving to P-384).');
    } else if (leaf.public_key_algorithm.toUpperCase() === 'RSA' && (leaf.public_key_bits ?? 0) < 3072) {
      advNotes.push(`Subscriber/leaf key uses RSA-${leaf.public_key_bits ?? '?'} (Let's Encrypt recommends RSA-3072+ or ECDSA P-384).`);
    }
    const rsa2048Cas = caCerts.filter(c => c.public_key_algorithm.toUpperCase() === 'RSA' && (c.public_key_bits ?? 0) < 3072);
    if (rsa2048Cas.length > 0) {
      advNotes.push(`Intermediate/CA uses RSA-2048 (${rsa2048Cas.map(certLabel).join(', ')}); compliant with 2027-03-15 ECDSA P-256 CA rule, advisory monitoring for future CA key upgrades.`);
    }
    if (pqKexStatus !== 'verified_hybrid_pq') {
      advNotes.push(`Hybrid ML-KEM key exchange status: ${pqKexStatus}.`);
    }
    rules.push({
      rule_id: advRule.id,
      title: advRule.title,
      kind: 'recommendation',
      enforcement_status: 'recommendation',
      effective_date: advRule.effective_date,
      internal_target_date: null,
      status: advNotes.length > 0 ? 'advisory' : 'pass',
      reason: advNotes.length > 0
        ? advNotes.join(' ')
        : 'Subscriber key meets CNSA 1.0 guidance and hybrid ML-KEM key exchange is verified.',
      evidence: [
        `Leaf key: ${certLabel(leaf)}`,
        `Negotiated KEX: ${observation.key_exchange_group ?? 'unknown'}`,
      ],
      source_name: advRule.source_name,
      source_url: advRule.source_url,
    });

    // Rule 6: Experimental MTC readiness (NEVER triggers noncompliance)
    const mtcRule = findRule(policy, 'chrome-cqrp-mtc-readiness-2027');
    rules.push({
      rule_id: mtcRule.id,
      title: mtcRule.title,
      kind: 'experimental',
      enforcement_status: 'experimental',
      effective_date: mtcRule.effective_date,
      internal_target_date: null,
      status: mtcStatus === 'verified' ? 'pass' : 'advisory',
      reason: mtcStatus === 'verified'
        ? 'Merkle Tree Certificate presentation and validation verified on the wire.'
        : mtcStatus === 'probe_insufficient'
          ? 'MTC adoption cannot yet be verified by standard OpenSSL/Node TLS probes; absence is not noncompliance.'
          : 'No Merkle Tree Certificate observed; MTCs are experimental and not required for compliance.',
      evidence: [`mtc_status: ${mtcStatus}`, `supports_mtc_handshake: ${String(caps.supports_mtc_handshake)}`],
      source_name: mtcRule.source_name,
      source_url: mtcRule.source_url,
    });

    // Aggregate mandatory rules into Dimension B verdict.
    const mandatory = rules.filter(r => r.kind === 'mandatory');
    if (mandatory.some(r => r.status === 'fail')) {
      policyStatus = 'noncompliant';
    } else if (mandatory.some(r => r.status === 'at_risk')) {
      policyStatus = 'at_risk';
    } else if (mandatory.some(r => r.status === 'insufficient_evidence')) {
      policyStatus = 'insufficient_evidence';
    } else {
      policyStatus = 'compliant';
    }
  }

  // --- Recommended operator action ---
  const actions: string[] = [];
  if (validityStatus === 'unreachable') {
    actions.push(!observation.dns_ok
      ? `Investigate DNS failure (${observation.dns_error || 'resolution failed'}); verify domain registration or remove stale hostname.`
      : `Investigate TLS connection failure (${observation.tls_error || 'handshake failed'}).`);
  } else if (validityStatus === 'invalid') {
    actions.push(`Immediate investigation required: current TLS certificate is invalid (${observation.authorization_error || 'expired/hostname/chain error'}).`);
  } else if (validityStatus === 'expiring_soon') {
    actions.push(`Verify automated certificate renewal: certificate expires in ${daysUntilExpiry} days (${leafNotAfter}).`);
  }

  const p256Verdict = rules.find(r => r.rule_id === 'chrome-ca-ecdsa-p256-distrust-2027');
  if (p256Verdict?.status === 'fail') {
    const enforced = p256Verdict.enforcement_status === 'enforced';
    actions.push(enforced
      ? 'Active Chrome distrust: certificate chains to an ECDSA P-256 CA. Execute approved CA remediation immediately.'
      : `Future-policy exposure (valid today; Chrome cutoff 2027-03-15): chains to ECDSA P-256 CA. Follow escalation schedule (monitor Dec 2026 -> review 2027-01-15 -> escalate 2027-02-01 -> target ${thresholds.internal_target_date} -> critical 2027-03-01). Do not toggle Universal SSL or alter CAA records blindly.`);
  } else if (p256Verdict?.status === 'at_risk') {
    actions.push('Inspect alternate certificate chain that uses an ECDSA P-256 CA.');
  }

  const otherMandatoryIssues = rules.filter(r => r.kind === 'mandatory' && r.rule_id !== 'chrome-ca-ecdsa-p256-distrust-2027' && (r.status === 'fail' || r.status === 'at_risk'));
  for (const issue of otherMandatoryIssues) {
    actions.push(`${issue.title}: ${issue.reason}`);
  }

  const failingMandatory = rules.filter(r => r.kind === 'mandatory' && (r.status === 'fail' || r.status === 'at_risk'));
  const futurePolicyExposure =
    (validityStatus === 'valid' || validityStatus === 'expiring_soon')
    && (policyStatus === 'noncompliant' || policyStatus === 'at_risk')
    && failingMandatory.length > 0
    && failingMandatory.every(r => r.enforcement_status === 'announced_mandatory');

  const requiresOperatorAction =
    validityStatus === 'invalid' ||
    validityStatus === 'unreachable' ||
    validityStatus === 'expiring_soon' ||
    policyStatus === 'noncompliant' ||
    policyStatus === 'at_risk';

  const recommendedAction = actions.length > 0
    ? actions.join(' ')
    : 'No operator action currently required.';

  const summaryParts = [
    `Validity: ${validityStatus}`,
    `Policy (${policy.version}): ${futurePolicyExposure ? 'future_policy_exposure' : policyStatus}`,
    `PQ KEX: ${pqKexStatus}`,
    `PQ Auth: ${pqAuthStatus}`,
    `MTC: ${mtcStatus}`,
  ];

  return {
    policy_version: policy.version,
    evaluated_at: nowIso,
    validity_status: validityStatus,
    policy_status: policyStatus,
    future_policy_exposure: futurePolicyExposure,
    pq_kex_status: pqKexStatus,
    pq_auth_status: pqAuthStatus,
    mtc_status: mtcStatus,
    issuing_ca: issuingCa,
    leaf_not_after: leafNotAfter,
    days_until_expiry: daysUntilExpiry,
    sct_count: sctCount,
    requires_operator_action: requiresOperatorAction,
    recommended_action: recommendedAction,
    summary: summaryParts.join(' | '),
    limitations,
    rules,
  };
}
