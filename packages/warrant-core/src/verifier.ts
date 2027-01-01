import { canonicalJson, sha256Hash, verifyPayloadSignature } from './crypto.js';
import { isScopeContained } from './gatekeeper.js';
import type { ExportedTrailBundle, VerificationResult, WarrantSlip } from './types.js';

/**
 * Independent offline verifier using portable WebCrypto Ed25519.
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

  return {
    valid: errors.length === 0,
    checked_slips: checkedSlips,
    checked_crumbs: checkedCrumbs,
    checked_links: checkedLinks,
    errors,
    caveat:
      'A valid Ed25519 signature and hash chain proves who signed each slip and receipt and that no entry was altered after issuance; readers remain responsible for judging whether the upstream allowance itself was wise.',
  };
}
