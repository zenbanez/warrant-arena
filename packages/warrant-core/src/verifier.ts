import { canonicalJson, sha256Hash, verifyPayloadSignature } from './crypto.js';
import { isScopeContained } from './gatekeeper.js';
import type { ExportedTrailBundle, LedgerCrumb, VerificationResult, WarrantSlip } from './types.js';

export const VERIFICATION_CAVEAT =
  'Signatures were verified against the public keys bundled in this artifact, together with SHA-256 payload hashes, JSONL parity, and earlier parent IDs. External signer identity and whether the upstream allowance itself was wise require an independent trust source.';

/**
 * Renders crumbs into a deterministic JSONL string derived strictly from the verified crumb records.
 */
export function renderCrumbsToJsonl(crumbs: LedgerCrumb[]): string {
  return crumbs.map((c) => JSON.stringify(c)).join('\n') + (crumbs.length ? '\n' : '');
}

/**
 * Independent offline verifier using portable WebCrypto Ed25519.
 * Verifies every slip signature & monotonic delegation, every crumb signature/hash/parent link,
 * and 1:1 parity between `bundle.jsonl` and `bundle.crumbs`.
 * Runs identically in Node 22 and in the browser with zero server round-trips.
 */
export async function verifyLedgerTrail(bundle: ExportedTrailBundle): Promise<VerificationResult> {
  const errors: string[] = [];
  const principalMap = new Map(bundle.principals.map((p) => [p.id, p]));
  const slipMap = new Map<string, WarrantSlip>();
  const seenCrumbs = new Set<string>();

  let checkedSlips = 0;
  let checkedCrumbs = 0;
  let checkedLinks = 0;
  let verifiedJsonlLines = 0;

  // 1. Verify all warrant slips (Ed25519 signatures + SHA-256 content_hash + monotonic delegation)
  for (const slip of bundle.slips) {
    checkedSlips += 1;
    slipMap.set(slip.warrant_id, slip);

    const issuer = principalMap.get(slip.issuer_id);
    if (!issuer) {
      errors.push(`Slip ${slip.warrant_id}: unknown issuer '${slip.issuer_id}'.`);
      continue;
    }

    const { content_hash, signature, ...body } = slip;
    const expectedHash = await sha256Hash(canonicalJson(body));
    if (expectedHash !== content_hash) {
      errors.push(`Slip ${slip.warrant_id}: content_hash mismatch (possible tampering).`);
    }

    const sigOk = await verifyPayloadSignature({ ...body, content_hash }, signature, issuer.publicKeySpki);
    if (!sigOk) {
      errors.push(`Slip ${slip.warrant_id}: invalid Ed25519 signature.`);
    }
  }

  for (const slip of bundle.slips) {
    if (slip.parent_warrant_id !== null) {
      checkedLinks += 1;
      const parent = slipMap.get(slip.parent_warrant_id);
      if (!parent) {
        errors.push(`Slip ${slip.warrant_id}: missing parent slip '${slip.parent_warrant_id}'.`);
        continue;
      }
      if (slip.issuer_id !== parent.holder_id || slip.root_warrant_id !== parent.root_warrant_id) {
        errors.push(`Slip ${slip.warrant_id}: broken issuer/root linkage to parent '${parent.warrant_id}'.`);
      }
      if (Date.parse(slip.expires_at) > Date.parse(parent.expires_at)) {
        errors.push(`Slip ${slip.warrant_id}: expires_at exceeds parent slip '${parent.warrant_id}'.`);
      }
      if (!isScopeContained(slip.scope, parent.scope)) {
        errors.push(`Slip ${slip.warrant_id}: scope amplifies parent slip '${parent.warrant_id}'.`);
      }
    }
  }

  // 2. Verify all ledger crumbs (Ed25519 signature + content_hash + append-only `from` chain)
  for (const crumb of bundle.crumbs) {
    checkedCrumbs += 1;

    if (seenCrumbs.has(crumb.warrant_id)) {
      errors.push(`Crumb ${crumb.warrant_id}: duplicate warrant_id.`);
    }

    if (crumb.from !== null) {
      checkedLinks += 1;
      if (!seenCrumbs.has(crumb.from)) {
        errors.push(`Crumb ${crumb.warrant_id}: parent crumb '${crumb.from}' not found earlier in trail.`);
      }
    }

    const signer = principalMap.get(crumb.signer_id);
    if (!signer) {
      errors.push(`Crumb ${crumb.warrant_id}: unknown signer '${crumb.signer_id}'.`);
    } else {
      const { signature, ...body } = crumb;
      const expectedContentHash = await sha256Hash(
        canonicalJson({
          action: body.action,
          agent: body.agent,
          target: body.target,
          decision: body.decision,
          outcome_kind: body.outcome_kind,
          denial_reason: body.denial_reason,
          context: body.context,
        }),
      );
      if (expectedContentHash !== body.content_hash) {
        errors.push(`Crumb ${crumb.warrant_id}: content_hash mismatch (payload modified).`);
      }

      const sigOk = await verifyPayloadSignature(body, signature, signer.publicKeySpki);
      if (!sigOk) {
        errors.push(`Crumb ${crumb.warrant_id}: invalid Ed25519 signature.`);
      }
    }

    seenCrumbs.add(crumb.warrant_id);
  }

  // 3. Verify 1:1 parity between `bundle.jsonl` and `bundle.crumbs`
  const jsonlLines =
    typeof bundle.jsonl === 'string'
      ? bundle.jsonl
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
      : [];

  if (jsonlLines.length !== bundle.crumbs.length) {
    errors.push(
      `JSONL parity mismatch: bundle.jsonl has ${jsonlLines.length} lines but bundle.crumbs has ${bundle.crumbs.length} entries.`,
    );
  } else {
    for (let i = 0; i < jsonlLines.length; i++) {
      try {
        const parsed = JSON.parse(jsonlLines[i]) as unknown;
        if (canonicalJson(parsed) !== canonicalJson(bundle.crumbs[i])) {
          errors.push(`JSONL line ${i + 1}: content diverges from bundle.crumbs[${i}].`);
        } else {
          verifiedJsonlLines += 1;
        }
      } catch {
        errors.push(`JSONL line ${i + 1}: invalid JSON syntax.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    checked_slips: checkedSlips,
    checked_crumbs: checkedCrumbs,
    checked_links: checkedLinks,
    verified_jsonl_lines: verifiedJsonlLines,
    errors,
    caveat: VERIFICATION_CAVEAT,
  };
}

/**
 * Parses a downloaded JSON trail bundle string and runs full offline WebCrypto verification.
 */
export async function verifySerializedTrailBundle(rawJson: string): Promise<VerificationResult> {
  try {
    const parsed = JSON.parse(rawJson) as Partial<ExportedTrailBundle>;
    if (
      !parsed ||
      parsed.protocol !== 'warrants-v0.3-arena' ||
      !Array.isArray(parsed.principals) ||
      !Array.isArray(parsed.slips) ||
      !Array.isArray(parsed.crumbs) ||
      typeof parsed.jsonl !== 'string'
    ) {
      return {
        valid: false,
        checked_slips: 0,
        checked_crumbs: 0,
        checked_links: 0,
        verified_jsonl_lines: 0,
        errors: ['Bundle JSON is missing required warrants-v0.3-arena fields (principals, slips, crumbs, jsonl).'],
        caveat: VERIFICATION_CAVEAT,
      };
    }
    return verifyLedgerTrail(parsed as ExportedTrailBundle);
  } catch (err) {
    return {
      valid: false,
      checked_slips: 0,
      checked_crumbs: 0,
      checked_links: 0,
      verified_jsonl_lines: 0,
      errors: [`Invalid bundle JSON: ${err instanceof Error ? err.message : String(err)}`],
      caveat: VERIFICATION_CAVEAT,
    };
  }
}
