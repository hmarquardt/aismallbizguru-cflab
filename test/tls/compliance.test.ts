import { describe, expect, it } from 'vitest';
import { evaluateObservation } from '../../src/tls/compliance';
import {
  CERT_GTS_ROOT_R4,
  CERT_GTS_WE1_P256_CA,
  CERT_ISRG_ROOT_X1,
  CERT_LE_YE2_CA,
  CERT_LE_YR1_RSA_CA,
  CERT_PQ_MLDSA_CA,
  CERT_PQ_MLDSA_LEAF,
  LEGACY_PROBE_CAPS,
  MTC_PROBE_CAPS,
  makeCert,
  makeObservation,
} from './fixtures';

const NOW = new Date('2026-12-04T12:00:00.000Z');

describe('TLS compliance & readiness engine', () => {
  it('marks ECDSA P-256 leaf chained to ECDSA P-384 CA as compliant (distinguishing leaf vs CA key)', () => {
    const obs = makeObservation();
    const res = evaluateObservation(obs, { now: NOW });
    expect(res.validity_status).toBe('valid');
    expect(res.policy_status).toBe('compliant');
    expect(res.pq_kex_status).toBe('verified_hybrid_pq');
    expect(res.pq_auth_status).toBe('classical_only');
    expect(res.mtc_status).toBe('probe_insufficient');
    expect(res.requires_operator_action).toBe(false);
    // Advisory rule notes leaf P-256 without failing compliance
    const adv = res.rules.find(r => r.rule_id === 'chrome-advisory-leaf-cnsa1-pqc-2026')!;
    expect(adv.kind).toBe('recommendation');
    expect(adv.status).toBe('advisory');
    expect(adv.reason).toContain('Subscriber/leaf key uses ECDSA P-256');
  });

  it('marks valid RSA chain (RSA-2048 leaf + RSA-2048 intermediate + RSA-4096 root) as compliant with advisory note', () => {
    const rsaLeaf = makeCert({
      fingerprint_sha256: 'leaf_rsa_' + 'b'.repeat(55),
      public_key_algorithm: 'RSA',
      public_key_curve: null,
      public_key_bits: 2048,
      signature_algorithm: 'sha256WithRSAEncryption',
    });
    const obs = makeObservation({
      hostname: 'tophatferals.com',
      presented_chain: [rsaLeaf, CERT_LE_YR1_RSA_CA],
      validated_chain: [rsaLeaf, CERT_LE_YR1_RSA_CA, CERT_ISRG_ROOT_X1],
    });
    const res = evaluateObservation(obs, { now: NOW });
    expect(res.validity_status).toBe('valid');
    expect(res.policy_status).toBe('compliant');
    expect(res.requires_operator_action).toBe(false);
    const adv = res.rules.find(r => r.rule_id === 'chrome-advisory-leaf-cnsa1-pqc-2026')!;
    expect(adv.status).toBe('advisory');
    expect(adv.reason).toContain('RSA-2048');
  });

  it('flags ECDSA P-256 intermediate CA (GTS WE1) as noncompliant even when leaf uses P-384', () => {
    const p384Leaf = makeCert({
      fingerprint_sha256: 'leaf_p384_' + 'c'.repeat(54),
      public_key_algorithm: 'EC',
      public_key_curve: 'P-384',
      public_key_bits: 384,
      signature_algorithm: 'ecdsa-with-SHA256',
    });
    const obs = makeObservation({
      hostname: 'cflab.aismallbizguru.com',
      presented_chain: [p384Leaf, CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
      validated_chain: [p384Leaf, CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
    });
    const res = evaluateObservation(obs, { now: NOW });
    expect(res.validity_status).toBe('valid');
    expect(res.policy_status).toBe('noncompliant');
    expect(res.requires_operator_action).toBe(true);
    const rule = res.rules.find(r => r.rule_id === 'chrome-ca-ecdsa-p256-distrust-2027')!;
    expect(rule.status).toBe('fail');
    expect(rule.enforcement_status).toBe('announced_mandatory');
    expect(rule.reason).toContain('WE1');

    // After March 15, 2027 enforcement status flips to enforced
    const postCutoff = evaluateObservation(obs, { now: new Date('2027-03-16T00:00:00.000Z') });
    const postRule = postCutoff.rules.find(r => r.rule_id === 'chrome-ca-ecdsa-p256-distrust-2027')!;
    expect(postRule.enforcement_status).toBe('enforced');
    expect(postRule.status).toBe('fail');
  });

  it('flags compliant primary chain with noncompliant alternate P-256 CA chain as at_risk', () => {
    const leaf = makeCert({ fingerprint_sha256: 'leaf_alt_' + 'd'.repeat(55) });
    const obs = makeObservation({
      presented_chain: [leaf, CERT_LE_YE2_CA],
      validated_chain: [leaf, CERT_LE_YE2_CA, CERT_ISRG_ROOT_X1],
      alternate_chains: [{
        probe_label: 'ecdsa-alt',
        sigalgs_offered: 'ecdsa_secp256r1_sha256',
        chain_valid: true,
        authorization_error: null,
        chain: [leaf, CERT_GTS_WE1_P256_CA, CERT_GTS_ROOT_R4],
      }],
    });
    const res = evaluateObservation(obs, { now: NOW });
    expect(res.policy_status).toBe('at_risk');
    expect(res.requires_operator_action).toBe(true);
  });

  it('handles missing intermediates honestly as invalid + insufficient_evidence', () => {
    const leaf = makeCert({ fingerprint_sha256: 'leaf_missing_int_' + 'e'.repeat(47) });
    const obs = makeObservation({
      chain_valid: false,
      authorization_error: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      presented_chain: [leaf],
      validated_chain: [],
    });
    const res = evaluateObservation(obs, { now: NOW });
    expect(res.validity_status).toBe('invalid');
    expect(res.policy_status).toBe('insufficient_evidence');
    expect(res.limitations.some(l => l.includes('without an intermediate'))).toBe(true);
  });

  it('classifies expired, expiring soon, and hostname mismatch certificates accurately', () => {
    const expiredLeaf = makeCert({
      fingerprint_sha256: 'leaf_exp_' + 'f'.repeat(55),
      not_before: '2026-08-01T00:00:00.000Z',
      not_after: '2026-11-01T00:00:00.000Z',
    });
    const expRes = evaluateObservation(makeObservation({
      chain_valid: false,
      authorization_error: 'CERT_HAS_EXPIRED',
      presented_chain: [expiredLeaf, CERT_LE_YE2_CA],
      validated_chain: [expiredLeaf, CERT_LE_YE2_CA, CERT_ISRG_ROOT_X1],
    }), { now: NOW });
    expect(expRes.validity_status).toBe('invalid');

    const soonLeaf = makeCert({
      fingerprint_sha256: 'leaf_soon_' + '0'.repeat(54),
      not_before: '2026-09-20T00:00:00.000Z',
      not_after: '2026-12-14T12:00:00.000Z',
    });
    const soonRes = evaluateObservation(makeObservation({
      presented_chain: [soonLeaf, CERT_LE_YE2_CA],
      validated_chain: [soonLeaf, CERT_LE_YE2_CA, CERT_ISRG_ROOT_X1],
    }), { now: NOW });
    expect(soonRes.validity_status).toBe('expiring_soon');
    expect(soonRes.days_until_expiry).toBe(10);

    const mismatchRes = evaluateObservation(makeObservation({
      hostname_valid: false,
      chain_valid: false,
      authorization_error: 'ERR_TLS_CERT_ALTNAME_INVALID',
    }), { now: NOW });
    expect(mismatchRes.validity_status).toBe('invalid');
  });

  it('classifies DNS failures and TLS handshake failures as unreachable + insufficient_evidence', () => {
    const dnsFail = evaluateObservation(makeObservation({
      dns_ok: false, ipv4_available: false, ipv6_available: false, dns_error: 'ENOTFOUND',
      tls_ok: false, presented_chain: [], validated_chain: [], key_exchange_group: null,
    }), { now: NOW });
    expect(dnsFail.validity_status).toBe('unreachable');
    expect(dnsFail.policy_status).toBe('insufficient_evidence');
    expect(dnsFail.pq_kex_status).toBe('unknown');
    expect(dnsFail.pq_auth_status).toBe('unknown');
    expect(dnsFail.mtc_status).toBe('probe_insufficient');

    const tlsFail = evaluateObservation(makeObservation({
      dns_ok: true, tls_ok: false, tls_error: 'ECONNREFUSED',
      presented_chain: [], validated_chain: [], key_exchange_group: null,
    }), { now: NOW });
    expect(tlsFail.validity_status).toBe('unreachable');
    expect(tlsFail.policy_status).toBe('insufficient_evidence');
  });

  it('distinguishes classical KEX from unsupported probe capability and never infers MTC or PQ auth from hybrid KEX', () => {
    const legacy = evaluateObservation(makeObservation({
      key_exchange_group: 'X25519',
      capabilities: LEGACY_PROBE_CAPS,
    }), { now: NOW });
    expect(legacy.pq_kex_status).toBe('unsupported_by_probe');
    expect(legacy.mtc_status).toBe('probe_insufficient');

    const classical = evaluateObservation(makeObservation({
      key_exchange_group: 'X25519',
    }), { now: NOW });
    expect(classical.pq_kex_status).toBe('classical_only');
    expect(classical.pq_auth_status).toBe('classical_only');

    // MTC-capable probe observing no MTC reports not_observed (NOT noncompliant!)
    const mtcCapableNone = evaluateObservation(makeObservation({
      capabilities: MTC_PROBE_CAPS,
      mtc_observed: false,
      mtc_validated: false,
    }), { now: NOW });
    expect(mtcCapableNone.mtc_status).toBe('not_observed');
    expect(mtcCapableNone.policy_status).toBe('compliant');

    // Verified MTC + ML-DSA chain reports verified PQ auth and verified MTC
    const pqFull = evaluateObservation(makeObservation({
      capabilities: MTC_PROBE_CAPS,
      presented_chain: [CERT_PQ_MLDSA_LEAF, CERT_PQ_MLDSA_CA],
      validated_chain: [CERT_PQ_MLDSA_LEAF, CERT_PQ_MLDSA_CA],
      mtc_observed: true,
      mtc_validated: true,
    }), { now: NOW });
    expect(pqFull.mtc_status).toBe('verified');
    expect(pqFull.pq_auth_status).toBe('verified');
    expect(pqFull.pq_kex_status).toBe('verified_hybrid_pq');
  });

  it('enforces SC-081v3 validity caps and Chrome v1.8 serverAuth-only EKU across March 15, 2027 transition', () => {
    const longPre = makeCert({
      fingerprint_sha256: 'leaf_150d_' + '8'.repeat(54),
      not_before: '2026-11-01T00:00:00.000Z',
      not_after: '2027-03-31T00:00:00.000Z',
      validity_days: 150,
      eku: ['serverAuth', 'clientAuth'],
    });
    const preRes = evaluateObservation(makeObservation({
      presented_chain: [longPre, CERT_LE_YE2_CA],
      validated_chain: [longPre, CERT_LE_YE2_CA, CERT_ISRG_ROOT_X1],
    }), { now: NOW });
    expect(preRes.policy_status).toBe('at_risk');

    // Same cert issued ON/AFTER March 15, 2027 is noncompliant
    const longPost = makeCert({
      fingerprint_sha256: 'leaf_post_' + '9'.repeat(54),
      not_before: '2027-03-16T00:00:00.000Z',
      not_after: '2027-08-13T00:00:00.000Z',
      validity_days: 150,
      eku: ['serverAuth', 'clientAuth'],
    });
    const postRes = evaluateObservation(makeObservation({
      observed_at: '2027-03-20T00:00:00.000Z',
      presented_chain: [longPost, CERT_LE_YE2_CA],
      validated_chain: [longPost, CERT_LE_YE2_CA, CERT_ISRG_ROOT_X1],
    }), { now: new Date('2027-03-20T00:00:00.000Z') });
    expect(postRes.policy_status).toBe('noncompliant');
    expect(postRes.rules.find(r => r.rule_id === 'cabf-sc081-max-validity-100d-2027')?.status).toBe('fail');
    expect(postRes.rules.find(r => r.rule_id === 'chrome-crp18-serverauth-only-eku-2027')?.status).toBe('fail');
  });

  it('marks ineligible endpoints as not_applicable', () => {
    const res = evaluateObservation(makeObservation(), { now: NOW, monitoringEligible: false });
    expect(res.policy_status).toBe('not_applicable');
    expect(res.requires_operator_action).toBe(false);
  });
});
