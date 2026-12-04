// Deterministic X.509 certificate, chain, and probe observation fixtures for
// TLS & Cryptographic Readiness Observatory tests.

import type {
  NormalizedCertificate,
  ProbeCapabilities,
  ProbeObservationInput,
} from '../../src/tls/types';

export const DEFAULT_CAPS: ProbeCapabilities = {
  probe_version: '1.0.0',
  node_version: 'v24.0.0',
  openssl_version: '3.5.0',
  supports_pq_kex_probe: true,
  supported_pq_kex_groups: ['X25519MLKEM768', 'SecP256r1MLKEM768'],
  supports_pq_auth_x509_inspection: true,
  supports_mtc_handshake: false,
  supports_ipv6_probe: true,
};

export const LEGACY_PROBE_CAPS: ProbeCapabilities = {
  probe_version: '0.9.0',
  node_version: 'v22.0.0',
  openssl_version: '3.0.15',
  supports_pq_kex_probe: false,
  supported_pq_kex_groups: [],
  supports_pq_auth_x509_inspection: true,
  supports_mtc_handshake: false,
};

export const MTC_PROBE_CAPS: ProbeCapabilities = {
  ...DEFAULT_CAPS,
  probe_version: '2.0.0-mtc',
  supports_mtc_handshake: true,
};

export function makeCert(overrides: Partial<NormalizedCertificate> & { fingerprint_sha256: string }): NormalizedCertificate {
  return {
    subject_cn: 'example.com',
    subject_o: null,
    subject_dn: 'CN=example.com',
    issuer_cn: 'YE2',
    issuer_o: "Let's Encrypt",
    issuer_dn: "C=US\nO=Let's Encrypt\nCN=YE2",
    serial_number: '0123456789ABCDEF',
    not_before: '2026-11-01T00:00:00.000Z',
    not_after: '2027-01-30T00:00:00.000Z',
    validity_days: 90,
    is_ca: false,
    is_self_signed: false,
    public_key_algorithm: 'EC',
    public_key_curve: 'P-256',
    public_key_bits: 256,
    signature_algorithm: 'ecdsa-with-SHA384',
    san: ['DNS:example.com'],
    eku: ['serverAuth'],
    sct_count: 2,
    scts: [
      { version: 0, log_id_hex: 'aa'.repeat(32), timestamp_ms: Date.parse('2026-11-01T00:05:00.000Z'), timestamp_iso: '2026-11-01T00:05:00.000Z' },
      { version: 0, log_id_hex: 'bb'.repeat(32), timestamp_ms: Date.parse('2026-11-01T00:05:01.000Z'), timestamp_iso: '2026-11-01T00:05:01.000Z' },
    ],
    ...overrides,
  };
}

export const CERT_LE_YE2_CA = makeCert({
  fingerprint_sha256: 'ca_le_ye2_' + '1'.repeat(54),
  subject_cn: 'YE2',
  subject_o: "Let's Encrypt",
  subject_dn: "C=US\nO=Let's Encrypt\nCN=YE2",
  issuer_cn: 'ISRG Root X2',
  issuer_o: 'Internet Security Research Group',
  issuer_dn: 'C=US\nO=Internet Security Research Group\nCN=ISRG Root X2',
  not_before: '2026-01-01T00:00:00.000Z',
  not_after: '2029-01-01T00:00:00.000Z',
  validity_days: 1096,
  is_ca: true,
  public_key_algorithm: 'EC',
  public_key_curve: 'P-384',
  public_key_bits: 384,
  signature_algorithm: 'ecdsa-with-SHA384',
  san: [],
  eku: ['serverAuth'],
  sct_count: 0,
  scts: [],
});

export const CERT_ISRG_ROOT_X1 = makeCert({
  fingerprint_sha256: 'ca_isrg_x1_' + '2'.repeat(53),
  subject_cn: 'ISRG Root X1',
  subject_o: 'Internet Security Research Group',
  subject_dn: 'C=US\nO=Internet Security Research Group\nCN=ISRG Root X1',
  issuer_cn: 'ISRG Root X1',
  issuer_o: 'Internet Security Research Group',
  issuer_dn: 'C=US\nO=Internet Security Research Group\nCN=ISRG Root X1',
  not_before: '2015-06-04T00:00:00.000Z',
  not_after: '2035-06-04T00:00:00.000Z',
  validity_days: 7305,
  is_ca: true,
  is_self_signed: true,
  public_key_algorithm: 'RSA',
  public_key_curve: null,
  public_key_bits: 4096,
  signature_algorithm: 'sha256WithRSAEncryption',
  san: [],
  eku: [],
  sct_count: 0,
  scts: [],
});

export const CERT_GTS_WE1_P256_CA = makeCert({
  fingerprint_sha256: 'ca_gts_we1_' + '3'.repeat(53),
  subject_cn: 'WE1',
  subject_o: 'Google Trust Services',
  subject_dn: 'C=US\nO=Google Trust Services\nCN=WE1',
  issuer_cn: 'GTS Root R4',
  issuer_o: 'Google Trust Services LLC',
  issuer_dn: 'C=US\nO=Google Trust Services LLC\nCN=GTS Root R4',
  not_before: '2023-12-13T09:00:00.000Z',
  not_after: '2029-02-20T14:00:00.000Z',
  validity_days: 1896,
  is_ca: true,
  public_key_algorithm: 'EC',
  public_key_curve: 'P-256',
  public_key_bits: 256,
  signature_algorithm: 'ecdsa-with-SHA384',
  san: [],
  eku: ['serverAuth'],
  sct_count: 0,
  scts: [],
});

export const CERT_GTS_ROOT_R4 = makeCert({
  fingerprint_sha256: 'ca_gts_r4_' + '4'.repeat(54),
  subject_cn: 'GTS Root R4',
  subject_o: 'Google Trust Services LLC',
  subject_dn: 'C=US\nO=Google Trust Services LLC\nCN=GTS Root R4',
  issuer_cn: 'GTS Root R4',
  issuer_o: 'Google Trust Services LLC',
  issuer_dn: 'C=US\nO=Google Trust Services LLC\nCN=GTS Root R4',
  not_before: '2016-06-22T00:00:00.000Z',
  not_after: '2036-06-22T00:00:00.000Z',
  validity_days: 7305,
  is_ca: true,
  is_self_signed: true,
  public_key_algorithm: 'EC',
  public_key_curve: 'P-384',
  public_key_bits: 384,
  signature_algorithm: 'ecdsa-with-SHA384',
  san: [],
  eku: [],
  sct_count: 0,
  scts: [],
});

export const CERT_LE_YR1_RSA_CA = makeCert({
  fingerprint_sha256: 'ca_le_yr1_' + '5'.repeat(54),
  subject_cn: 'YR1',
  subject_o: "Let's Encrypt",
  subject_dn: "C=US\nO=Let's Encrypt\nCN=YR1",
  issuer_cn: 'ISRG Root X1',
  issuer_o: 'Internet Security Research Group',
  issuer_dn: 'C=US\nO=Internet Security Research Group\nCN=ISRG Root X1',
  not_before: '2026-01-01T00:00:00.000Z',
  not_after: '2029-01-01T00:00:00.000Z',
  validity_days: 1096,
  is_ca: true,
  public_key_algorithm: 'RSA',
  public_key_curve: null,
  public_key_bits: 2048,
  signature_algorithm: 'sha256WithRSAEncryption',
  san: [],
  eku: ['serverAuth'],
  sct_count: 0,
  scts: [],
});

export const CERT_PQ_MLDSA_LEAF = makeCert({
  fingerprint_sha256: 'leaf_mldsa_' + '6'.repeat(53),
  public_key_algorithm: 'ML-DSA-44',
  public_key_curve: null,
  public_key_bits: null,
  signature_algorithm: 'ML-DSA-65',
});

export const CERT_PQ_MLDSA_CA = makeCert({
  fingerprint_sha256: 'ca_mldsa_' + '7'.repeat(55),
  subject_cn: 'PQ Test CA',
  subject_o: 'PQ CA',
  is_ca: true,
  is_self_signed: true,
  public_key_algorithm: 'ML-DSA-65',
  public_key_curve: null,
  public_key_bits: null,
  signature_algorithm: 'ML-DSA-65',
});

export function makeObservation(overrides: Partial<ProbeObservationInput> = {}): ProbeObservationInput {
  const leaf = makeCert({ fingerprint_sha256: 'leaf_default_' + 'a'.repeat(51) });
  return {
    hostname: 'hanksjunkdrawer.com',
    port: 443,
    observed_at: '2026-12-04T12:00:00.000Z',
    probe_location: 'test-runner',
    probe_version: '1.0.0',
    dns_ok: true,
    ipv4_available: true,
    ipv6_available: true,
    tls_ok: true,
    tls_version: 'TLSv1.3',
    supported_tls_versions: ['TLSv1.2', 'TLSv1.3'],
    cipher_suite: 'TLS_AES_256_GCM_SHA384',
    key_exchange_group: 'X25519MLKEM768',
    hostname_valid: true,
    chain_valid: true,
    authorization_error: null,
    presented_chain: [leaf, CERT_LE_YE2_CA],
    validated_chain: [leaf, CERT_LE_YE2_CA, CERT_ISRG_ROOT_X1],
    alternate_chains: [],
    mtc_observed: false,
    mtc_validated: false,
    capabilities: DEFAULT_CAPS,
    ...overrides,
  };
}
