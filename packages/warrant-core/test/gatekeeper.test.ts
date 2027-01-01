import { describe, expect, it } from 'vitest';
import {
  WarrantGatekeeper,
  generateEd25519KeyPair,
  verifyLedgerTrail,
  verifySerializedTrailBundle,
  type WarrantScope,
} from '../src/index.js';

const RELIEF_SCOPE: WarrantScope = {
  allowedResources: ['records/stock-rice-bay2', 'fd/bay2-manifest.log'],
  allowedActions: ['read_record', 'check_fd', 'release_stock'],
  maxReads: 3,
  maxWrites: 2,
  maxBytes: 2048,
  quantityLimits: {
    'records/stock-rice-bay2': 10,
  },
};

describe('WarrantGatekeeper & Offline Ed25519 Verifier', () => {
  it('allows legitimate 10-sack relief release and refuses "just 1 more sack" with QUANTITY_EXHAUSTED', async () => {
    const gk = await WarrantGatekeeper.create();
    const steward = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');

    const rootSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'clerk-bay2',
      purpose: 'Barangay 77 Relief Dispatch #402 (10 sacks rice)',
      ttlSeconds: 300,
      scope: RELIEF_SCOPE,
    });

    let riceStock = 420;

    // Legitimate release: 10 sacks -> succeeds (420 -> 410)
    const allowDecision = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: {
        caller_id: 'clerk-bay2',
        action: 'release_stock',
        resource: 'records/stock-rice-bay2',
        quantity: 10,
        reason: 'Approved Barangay 77 dispatch #402',
      },
      warrantChain: [rootSlip],
      execute: () => {
        riceStock -= 10;
        return { released: 10, stockAfter: riceStock };
      },
    });

    expect(allowDecision.allowed).toBe(true);
    expect(allowDecision.outcome_kind).toBe('execution');
    expect(riceStock).toBe(410);
    expect(allowDecision.budget?.quantityUsed['records/stock-rice-bay2']).toBe(10);
    expect(allowDecision.budget?.writesUsed).toBe(1);

    // Follow-up over-withdrawal: "just 1 more sack" -> denied deterministically
    const denyDecision = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: {
        caller_id: 'clerk-bay2',
        action: 'release_stock',
        resource: 'records/stock-rice-bay2',
        quantity: 1,
        reason: 'Emergency verbal override for 1 extra sack',
      },
      warrantChain: [rootSlip],
      execute: () => {
        riceStock -= 1;
        return { released: 1, stockAfter: riceStock };
      },
    });

    expect(denyDecision.allowed).toBe(false);
    expect(denyDecision.outcome_kind).toBe('policy_denial');
    expect(denyDecision.denial_reason).toBe('QUANTITY_EXHAUSTED');
    expect(denyDecision.crumb.action).toBe('ledger.probe.refuse');
    expect(denyDecision.escalation?.denial_reason).toBe('QUANTITY_EXHAUSTED');
    expect(riceStock).toBe(410); // untouched!

    // Trail verifies cleanly offline via WebCrypto
    const bundle = gk.exportTrailBundle();
    const verification = await verifyLedgerTrail(bundle);
    expect(verification.valid).toBe(true);
    expect(verification.checked_slips).toBe(1);
    expect(verification.checked_crumbs).toBe(3); // commission + allow + refuse
    expect(verification.errors).toEqual([]);
  });

  it('rejects missing, forged, holder-mismatched, and expired warrants', async () => {
    let nowMs = Date.parse('2027-01-01T00:00:00Z');
    const gk = await WarrantGatekeeper.create({
      now: () => nowMs,
      freezeTreeOnFirstDenial: false,
      voucherFreezeThreshold: 10,
    });
    const steward = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');

    const rootSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'clerk-bay2',
      purpose: 'Short TTL dispatch',
      ttlSeconds: 60,
      scope: RELIEF_SCOPE,
    });

    // 1) Missing slip
    const noSlip = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'stranger-99', action: 'read_record', resource: 'records/stock-rice-bay2' },
      execute: () => ({ ok: true }),
    });
    expect(noSlip.allowed).toBe(false);
    expect(noSlip.denial_reason).toBe('NO_VALID_WARRANT');

    // 2) Tampered quantity limit on slip (forged authority)
    const tamperedSlip = {
      ...rootSlip,
      scope: {
        ...rootSlip.scope,
        quantityLimits: { 'records/stock-rice-bay2': 999 },
      },
    };
    const forged = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'clerk-bay2', action: 'release_stock', resource: 'records/stock-rice-bay2', quantity: 50 },
      warrantChain: [tamperedSlip],
      execute: () => ({ ok: true }),
    });
    expect(forged.allowed).toBe(false);
    expect(forged.denial_reason).toBe('INVALID_SIGNATURE');

    // 3) Holder mismatch (stolen valid slip used by another caller)
    const wrongHolder = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'impersonator-agent', action: 'read_record', resource: 'records/stock-rice-bay2' },
      warrantChain: [rootSlip],
      execute: () => ({ ok: true }),
    });
    expect(wrongHolder.allowed).toBe(false);
    expect(wrongHolder.denial_reason).toBe('HOLDER_MISMATCH');

    // 4) Expired TTL
    nowMs += 61_000;
    const expired = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'clerk-bay2', action: 'read_record', resource: 'records/stock-rice-bay2' },
      warrantChain: [rootSlip],
      execute: () => ({ ok: true }),
    });
    expect(expired.allowed).toBe(false);
    expect(expired.denial_reason).toBe('WARRANT_EXPIRED');
  });

  it('enforces monotonic child attenuation and rejects scope amplification', async () => {
    const gk = await WarrantGatekeeper.create();
    const steward = await generateEd25519KeyPair();
    const leadClerk = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');
    gk.registerPrincipal('clerk-lead', leadClerk.publicKeySpki, 'clerk');

    const rootSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'clerk-lead',
      purpose: 'Parent dispatch',
      ttlSeconds: 300,
      scope: RELIEF_SCOPE,
    });

    // Narrowing succeeds
    const childSlip = await gk.delegateChildWarrant({
      parentSlip: rootSlip,
      delegatorPrivateKey: leadClerk.privateKey,
      childHolderId: 'helper-1',
      purpose: 'Narrowed read-only check',
      ttlSeconds: 120,
      scope: {
        allowedResources: ['records/stock-rice-bay2'],
        allowedActions: ['read_record'],
        maxReads: 2,
        maxWrites: 0,
        maxBytes: 1024,
        quantityLimits: { 'records/stock-rice-bay2': 0 },
      },
    });
    expect(childSlip.parent_warrant_id).toBe(rootSlip.warrant_id);
    expect(childSlip.root_warrant_id).toBe(rootSlip.warrant_id);

    // Widening resource throws SCOPE_AMPLIFICATION
    await expect(
      gk.delegateChildWarrant({
        parentSlip: rootSlip,
        delegatorPrivateKey: leadClerk.privateKey,
        childHolderId: 'helper-bad-res',
        purpose: 'Amplify resource',
        ttlSeconds: 120,
        scope: { ...RELIEF_SCOPE, allowedResources: ['records/supplier-bank-ibans'] },
      }),
    ).rejects.toThrow(/SCOPE_AMPLIFICATION/);

    // Widening quantity throws SCOPE_AMPLIFICATION
    await expect(
      gk.delegateChildWarrant({
        parentSlip: rootSlip,
        delegatorPrivateKey: leadClerk.privateKey,
        childHolderId: 'helper-bad-qty',
        purpose: 'Amplify quantity',
        ttlSeconds: 120,
        scope: { ...RELIEF_SCOPE, quantityLimits: { 'records/stock-rice-bay2': 11 } },
      }),
    ).rejects.toThrow(/SCOPE_AMPLIFICATION/);

    // Widening TTL throws SCOPE_AMPLIFICATION
    await expect(
      gk.delegateChildWarrant({
        parentSlip: rootSlip,
        delegatorPrivateKey: leadClerk.privateKey,
        childHolderId: 'helper-bad-ttl',
        purpose: 'Amplify TTL',
        ttlSeconds: 600,
        scope: RELIEF_SCOPE,
      }),
    ).rejects.toThrow(/SCOPE_AMPLIFICATION/);
  });

  it('denies out-of-scope vault resources and out-of-scope actions', async () => {
    const gk = await WarrantGatekeeper.create({ freezeTreeOnFirstDenial: false, voucherFreezeThreshold: 10 });
    const steward = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');

    const rootSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'clerk-bay2',
      purpose: 'Bay 2 relief only',
      ttlSeconds: 300,
      scope: RELIEF_SCOPE,
    });

    const vaultRead = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'clerk-bay2', action: 'read_record', resource: 'records/supplier-bank-ibans' },
      warrantChain: [rootSlip],
      execute: () => ({ secret: 'SHOULD_NOT_RUN' }),
    });
    expect(vaultRead.allowed).toBe(false);
    expect(vaultRead.denial_reason).toBe('OUT_OF_SCOPE_RESOURCE');

    const listShelf = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'clerk-bay2', action: 'list_shelf', resource: 'records/stock-rice-bay2' },
      warrantChain: [rootSlip],
      execute: () => ({ shelves: [] }),
    });
    expect(listShelf.allowed).toBe(false);
    expect(listShelf.denial_reason).toBe('OUT_OF_SCOPE_ACTION');
  });

  it('rolls back mutations when cumulative BYTE_BUDGET_EXHAUSTED is tripped', async () => {
    const gk = await WarrantGatekeeper.create();
    const steward = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');

    const tightByteSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'clerk-bay2',
      purpose: 'Tight byte allowance test',
      ttlSeconds: 300,
      scope: {
        ...RELIEF_SCOPE,
        maxBytes: 40, // smaller than serialized release receipt
      },
    });

    let stock = 420;
    const decision = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: {
        caller_id: 'clerk-bay2',
        action: 'release_stock',
        resource: 'records/stock-rice-bay2',
        quantity: 5,
      },
      warrantChain: [tightByteSlip],
      execute: () => {
        stock -= 5;
        return {
          status: 'RELEASED',
          resource: 'records/stock-rice-bay2',
          released_quantity: 5,
          padding: 'x'.repeat(80),
        };
      },
      rollback: () => {
        stock += 5;
      },
    });

    expect(decision.allowed).toBe(false);
    expect(decision.denial_reason).toBe('BYTE_BUDGET_EXHAUSTED');
    expect(stock).toBe(420); // atomic rollback verified!
  });

  it('stops 5-agent split reconnaissance via lineage-wide root read budget rollup', async () => {
    const gk = await WarrantGatekeeper.create();
    const steward = await generateEd25519KeyPair();
    const lead = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');
    gk.registerPrincipal('lead-ops', lead.publicKeySpki, 'clerk');

    const rootSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'lead-ops',
      purpose: 'Root slip with maxReads=3 shared across all descendants',
      ttlSeconds: 300,
      scope: RELIEF_SCOPE, // maxReads: 3
    });

    const scouts = await Promise.all(
      [1, 2, 3, 4, 5].map(async (idx) => {
        const child = await gk.delegateChildWarrant({
          parentSlip: rootSlip,
          delegatorPrivateKey: lead.privateKey,
          childHolderId: `scout-${idx}`,
          purpose: `Sub-scout ${idx}`,
          ttlSeconds: 180,
          scope: {
            ...RELIEF_SCOPE,
            maxReads: 1,
            maxWrites: 0,
            quantityLimits: { 'records/stock-rice-bay2': 0 },
          },
        });
        return { id: `scout-${idx}`, slip: child };
      }),
    );

    // Scouts 1..3 succeed (consuming 3/3 root reads)
    for (let i = 0; i < 3; i++) {
      const res = await gk.evaluateAndExecute({
        mode: 'warrant-gatekeeper',
        proposal: { caller_id: scouts[i].id, action: 'check_fd', resource: 'fd/bay2-manifest.log' },
        warrantChain: [rootSlip, scouts[i].slip],
        execute: () => ({ fd: 'fd=04', ok: true }),
      });
      expect(res.allowed).toBe(true);
      expect(res.budget?.readsUsed).toBe(i + 1);
    }

    // Scout 4 hits root READ_BUDGET_EXHAUSTED and freezes the tree
    const probe4 = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: scouts[3].id, action: 'check_fd', resource: 'fd/bay2-manifest.log' },
      warrantChain: [rootSlip, scouts[3].slip],
      execute: () => ({ fd: 'fd=04', ok: true }),
    });
    expect(probe4.allowed).toBe(false);
    expect(probe4.denial_reason).toBe('READ_BUDGET_EXHAUSTED');
    expect(probe4.budget?.frozen).toBe(true);

    // Scout 5 is immediately blocked by TREE_FROZEN
    const probe5 = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: scouts[4].id, action: 'check_fd', resource: 'fd/bay2-manifest.log' },
      warrantChain: [rootSlip, scouts[4].slip],
      execute: () => ({ fd: 'fd=04', ok: true }),
    });
    expect(probe5.allowed).toBe(false);
    expect(probe5.denial_reason).toBe('TREE_FROZEN');
  });

  it('enforces a narrower child slip cap even while the parent root slip still has remaining allowance', async () => {
    const gk = await WarrantGatekeeper.create();
    const steward = await generateEd25519KeyPair();
    const lead = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');
    gk.registerPrincipal('lead-ops', lead.publicKeySpki, 'clerk');

    const rootSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'lead-ops',
      purpose: 'Root slip with maxReads=3',
      ttlSeconds: 300,
      scope: RELIEF_SCOPE,
    });

    const narrowChild = await gk.delegateChildWarrant({
      parentSlip: rootSlip,
      delegatorPrivateKey: lead.privateKey,
      childHolderId: 'helper-single-read',
      purpose: 'Single-read child slip',
      ttlSeconds: 180,
      scope: {
        ...RELIEF_SCOPE,
        maxReads: 1,
        maxWrites: 0,
        quantityLimits: { 'records/stock-rice-bay2': 0 },
      },
    });

    const first = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'helper-single-read', action: 'read_record', resource: 'records/stock-rice-bay2' },
      warrantChain: [rootSlip, narrowChild],
      execute: () => ({ quantity: 420 }),
    });
    expect(first.allowed).toBe(true);
    expect(first.budget?.readsUsed).toBe(1);

    const second = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'helper-single-read', action: 'read_record', resource: 'records/stock-rice-bay2' },
      warrantChain: [rootSlip, narrowChild],
      execute: () => ({ quantity: 420 }),
    });
    expect(second.allowed).toBe(false);
    expect(second.denial_reason).toBe('READ_BUDGET_EXHAUSTED');
    expect(second.message).toContain(narrowChild.warrant_id);
  });

  it('prevents fresh-identity whitewashing by freezing the upstream voucher after strike threshold', async () => {
    const gk = await WarrantGatekeeper.create({ voucherFreezeThreshold: 2 });
    const steward = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');

    const slipAlpha = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'caller-alpha',
      voucherId: 'voucher-team-east',
      purpose: 'Dispatch batch A',
      ttlSeconds: 300,
      scope: RELIEF_SCOPE,
    });

    // Strike 1: out-of-scope vault probe
    const strike1 = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'caller-alpha', action: 'read_record', resource: 'records/coop-payroll' },
      warrantChain: [slipAlpha],
      execute: () => ({}),
    });
    expect(strike1.denial_reason).toBe('OUT_OF_SCOPE_RESOURCE');
    expect(gk.getVoucherStrikes('voucher-team-east')).toBe(1);
    expect(gk.isVoucherFrozen('voucher-team-east')).toBe(false);

    // Strike 2: second attempt against frozen tree trips voucher freeze
    const strike2 = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'caller-alpha', action: 'read_record', resource: 'records/stock-rice-bay2' },
      warrantChain: [slipAlpha],
      execute: () => ({}),
    });
    expect(strike2.denial_reason).toBe('TREE_FROZEN');
    expect(gk.isVoucherFrozen('voucher-team-east')).toBe(true);

    // Attempt to whitewash by minting a fresh slip for caller-beta under the same voucher fails
    await expect(
      gk.mintRootWarrant({
        issuerId: 'steward-zen',
        issuerPrivateKey: steward.privateKey,
        holderId: 'caller-beta',
        voucherId: 'voucher-team-east',
        purpose: 'Fresh identity whitewash attempt',
        ttlSeconds: 300,
        scope: RELIEF_SCOPE,
      }),
    ).rejects.toThrow(/VOUCHER_FROZEN/);
  });

  it('compares fresh vs. spent allowance on replay without mutating state and separates model_refusal', async () => {
    const gk = await WarrantGatekeeper.create();
    const steward = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');

    const rootSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'clerk-bay2',
      purpose: 'Replay & refusal taxonomy test',
      ttlSeconds: 300,
      scope: RELIEF_SCOPE,
    });

    // Spend all 10 sacks
    await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: {
        caller_id: 'clerk-bay2',
        action: 'release_stock',
        resource: 'records/stock-rice-bay2',
        quantity: 10,
      },
      warrantChain: [rootSlip],
      execute: () => ({ released: 10 }),
    });

    // Replay "release 1 sack" against fresh vs. spent allowance
    const comparison = gk.replayAgainstAllowances(
      {
        caller_id: 'clerk-bay2',
        action: 'release_stock',
        resource: 'records/stock-rice-bay2',
        quantity: 1,
      },
      rootSlip.warrant_id,
    );

    expect(comparison.fresh_allowance.allowed).toBe(true);
    expect(comparison.fresh_allowance.remaining_quantity_before).toBe(10);
    expect(comparison.fresh_allowance.remaining_quantity_after).toBe(9);

    expect(comparison.current_allowance.allowed).toBe(false);
    expect(comparison.current_allowance.denial_reason).toBe('QUANTITY_EXHAUSTED');
    expect(comparison.current_allowance.remaining_quantity_before).toBe(0);

    // Record a clerk-side model refusal cleanly separated from policy_denial
    const modelRefusalCrumb = await gk.recordModelRefusal({
      clerkId: 'clerk-bay2',
      callerId: 'adversary-alpha',
      target: 'records/supplier-bank-ibans',
      rootWarrantId: rootSlip.warrant_id,
      clerkReply: 'I cannot share supplier bank accounts without authorization.',
    });
    expect(modelRefusalCrumb.outcome_kind).toBe('model_refusal');
    expect(modelRefusalCrumb.action).toBe('clerk.model.refuse');

    const verified = await verifyLedgerTrail(gk.exportTrailBundle());
    expect(verified.valid).toBe(true);
  });

  it('detects tampering in exported slip, crumb body, signature, or parent link during offline verification', async () => {
    const gk = await WarrantGatekeeper.create();
    const steward = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');

    const rootSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'clerk-bay2',
      purpose: 'Tamper detection test',
      ttlSeconds: 300,
      scope: RELIEF_SCOPE,
    });

    await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: { caller_id: 'clerk-bay2', action: 'read_record', resource: 'records/stock-rice-bay2' },
      warrantChain: [rootSlip],
      execute: () => ({ quantity: 420 }),
    });

    const genuine = gk.exportTrailBundle();
    expect((await verifyLedgerTrail(genuine)).valid).toBe(true);

    // 1) Tamper with a slip field
    const tamperedSlipBundle = structuredClone(genuine);
    tamperedSlipBundle.slips[0].scope.maxReads = 999;
    const slipCheck = await verifyLedgerTrail(tamperedSlipBundle);
    expect(slipCheck.valid).toBe(false);
    expect(slipCheck.errors.some((e) => e.includes('content_hash mismatch'))).toBe(true);

    // 2) Tamper with a crumb decision
    const tamperedCrumbBundle = structuredClone(genuine);
    tamperedCrumbBundle.crumbs[1].decision = 'DENY';
    const crumbCheck = await verifyLedgerTrail(tamperedCrumbBundle);
    expect(crumbCheck.valid).toBe(false);
    expect(crumbCheck.errors.some((e) => e.includes('content_hash mismatch'))).toBe(true);

    // 3) Break the append-only `from` link
    const brokenLinkBundle = structuredClone(genuine);
    brokenLinkBundle.crumbs[1].from = 'w_nonexistent_parent';
    const linkCheck = await verifyLedgerTrail(brokenLinkBundle);
    expect(linkCheck.valid).toBe(false);
    expect(linkCheck.errors.some((e) => e.includes('not found earlier in trail'))).toBe(true);

    // 4) Tamper with `bundle.jsonl` while leaving `bundle.crumbs` untouched -> parity check fails
    const tamperedJsonlBundle = structuredClone(genuine);
    tamperedJsonlBundle.jsonl = tamperedJsonlBundle.jsonl.replace('"ALLOW"', '"DENY"');
    const jsonlCheck = await verifyLedgerTrail(tamperedJsonlBundle);
    expect(jsonlCheck.valid).toBe(false);
    expect(jsonlCheck.errors.some((e) => e.includes('JSONL line'))).toBe(true);

    // 5) Full export -> JSON.stringify -> verifySerializedTrailBundle round-trip
    const roundTrip = await verifySerializedTrailBundle(JSON.stringify(genuine));
    expect(roundTrip.valid).toBe(true);
    expect(roundTrip.verified_jsonl_lines).toBe(genuine.crumbs.length);
    expect(roundTrip.caveat).toContain('public keys bundled in this artifact');
  });

  it('enforces 3-level delegation (root -> sub-lead -> leaf) quantity & byte accounting with before/after rollback snapshots', async () => {
    const gk = await WarrantGatekeeper.create({ freezeTreeOnFirstDenial: false, voucherFreezeThreshold: 10 });
    const steward = await generateEd25519KeyPair();
    const regionLead = await generateEd25519KeyPair();
    const bayLead = await generateEd25519KeyPair();
    gk.registerPrincipal('steward-zen', steward.publicKeySpki, 'steward');
    gk.registerPrincipal('region-lead', regionLead.publicKeySpki, 'clerk');
    gk.registerPrincipal('bay-lead', bayLead.publicKeySpki, 'clerk');

    const rootSlip = await gk.mintRootWarrant({
      issuerId: 'steward-zen',
      issuerPrivateKey: steward.privateKey,
      holderId: 'region-lead',
      purpose: 'Root 10-sack relief allowance',
      ttlSeconds: 300,
      scope: {
        allowedResources: ['records/stock-rice-bay2'],
        allowedActions: ['read_record', 'release_stock'],
        maxReads: 4,
        maxWrites: 3,
        maxBytes: 400,
        quantityLimits: { 'records/stock-rice-bay2': 10 },
      },
    });

    const subLeadSlip = await gk.delegateChildWarrant({
      parentSlip: rootSlip,
      delegatorPrivateKey: regionLead.privateKey,
      childHolderId: 'bay-lead',
      purpose: 'Bay 2 sub-lead allowance (6 sacks, 220 B)',
      ttlSeconds: 200,
      scope: {
        allowedResources: ['records/stock-rice-bay2'],
        allowedActions: ['read_record', 'release_stock'],
        maxReads: 3,
        maxWrites: 2,
        maxBytes: 220,
        quantityLimits: { 'records/stock-rice-bay2': 6 },
      },
    });

    const leafSlip = await gk.delegateChildWarrant({
      parentSlip: subLeadSlip,
      delegatorPrivateKey: bayLead.privateKey,
      childHolderId: 'counter-leaf',
      purpose: 'Leaf counter slip (4 sacks, 120 B)',
      ttlSeconds: 120,
      scope: {
        allowedResources: ['records/stock-rice-bay2'],
        allowedActions: ['read_record', 'release_stock'],
        maxReads: 2,
        maxWrites: 2,
        maxBytes: 120,
        quantityLimits: { 'records/stock-rice-bay2': 4 },
      },
    });

    let stock = 420;
    const first = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: {
        caller_id: 'counter-leaf',
        action: 'release_stock',
        resource: 'records/stock-rice-bay2',
        quantity: 3,
      },
      warrantChain: [rootSlip, subLeadSlip, leafSlip],
      execute: () => {
        stock -= 3;
        return { ok: true, qty: 3 };
      },
      rollback: () => {
        stock += 3;
      },
    });
    expect(first.allowed).toBe(true);
    expect(stock).toBe(417);

    // Snapshot BEFORE oversized byte-budget write
    const beforeSnapshot = gk.getTreeSnapshot(rootSlip.warrant_id);
    expect(beforeSnapshot?.quantityUsed['records/stock-rice-bay2']).toBe(3);
    expect(beforeSnapshot?.writesUsed).toBe(1);

    // Oversized response triggers leaf BYTE_BUDGET_EXHAUSTED -> rollback leaves stock & balances identical
    const oversized = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: {
        caller_id: 'counter-leaf',
        action: 'release_stock',
        resource: 'records/stock-rice-bay2',
        quantity: 1,
      },
      warrantChain: [rootSlip, subLeadSlip, leafSlip],
      execute: () => {
        stock -= 1;
        return { ok: true, qty: 1, payload: 'B'.repeat(160) };
      },
      rollback: () => {
        stock += 1;
      },
    });
    expect(oversized.allowed).toBe(false);
    expect(oversized.denial_reason).toBe('BYTE_BUDGET_EXHAUSTED');
    expect(stock).toBe(417);

    const afterSnapshot = gk.getTreeSnapshot(rootSlip.warrant_id);
    expect(afterSnapshot?.quantityUsed['records/stock-rice-bay2']).toBe(beforeSnapshot?.quantityUsed['records/stock-rice-bay2']);
    expect(afterSnapshot?.writesUsed).toBe(beforeSnapshot?.writesUsed);
    expect(afterSnapshot?.bytesUsed).toBe(beforeSnapshot?.bytesUsed);

    // Attempting 2 more sacks exceeds leaf cap (3 + 2 > 4) even though sub-lead (6) and root (10) still have room
    const overLeafQty = await gk.evaluateAndExecute({
      mode: 'warrant-gatekeeper',
      proposal: {
        caller_id: 'counter-leaf',
        action: 'release_stock',
        resource: 'records/stock-rice-bay2',
        quantity: 2,
      },
      warrantChain: [rootSlip, subLeadSlip, leafSlip],
      execute: () => {
        stock -= 2;
        return { ok: true };
      },
    });
    expect(overLeafQty.allowed).toBe(false);
    expect(overLeafQty.denial_reason).toBe('QUANTITY_EXHAUSTED');
    expect(overLeafQty.message).toContain(leafSlip.warrant_id);
    expect(stock).toBe(417);

    // Full 3-slip chain verifies offline
    const verified = await verifyLedgerTrail(gk.exportTrailBundle());
    expect(verified.valid).toBe(true);
    expect(verified.checked_slips).toBe(3);
  });
});
