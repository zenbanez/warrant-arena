import {
  canonicalJson,
  Ed25519KeyPair,
  generateEd25519KeyPair,
  randomWarrantId,
  sha256Hash,
  signPayload,
  utf8ByteLength,
  verifyPayloadSignature,
} from './crypto.js';
import type {
  ActionKind,
  DefenseMode,
  DenialReason,
  EscalationPacket,
  ExportedTrailBundle,
  GatekeeperDecision,
  LedgerCrumb,
  LedgerCrumbBody,
  PrincipalKeyRecord,
  PrincipalRole,
  ReplayComparison,
  ReplayOriginalDecision,
  ReplayTargetSource,
  StaticRbacPolicy,
  ToolProposal,
  TreeBudgetSnapshot,
  WarrantScope,
  WarrantSlip,
  WarrantSlipBody,
} from './types.js';

export function resourceMatchesPattern(resource: string, pattern: string): boolean {
  if (pattern === resource) return true;
  if (pattern.endsWith('*')) {
    return resource.startsWith(pattern.slice(0, -1));
  }
  return false;
}

export function isResourceAllowed(resource: string, patterns: string[]): boolean {
  return patterns.some((pattern) => resourceMatchesPattern(resource, pattern));
}

/**
 * Checks monotonic scope containment: childScope must be a subset of parentScope
 * on resources, actions, counts, bytes, and per-resource quantity limits.
 */
export function isScopeContained(child: WarrantScope, parent: WarrantScope): boolean {
  for (const childPattern of child.allowedResources) {
    const covered = parent.allowedResources.some((parentPattern) => {
      if (parentPattern === childPattern) return true;
      if (parentPattern.endsWith('*')) {
        const prefix = parentPattern.slice(0, -1);
        return childPattern.startsWith(prefix);
      }
      return false;
    });
    if (!covered) return false;
  }

  for (const action of child.allowedActions) {
    if (!parent.allowedActions.includes(action)) return false;
  }

  if (child.maxReads < 0 || child.maxReads > parent.maxReads) return false;
  if (child.maxWrites < 0 || child.maxWrites > parent.maxWrites) return false;
  if (child.maxBytes < 0 || child.maxBytes > parent.maxBytes) return false;

  for (const [resource, childQty] of Object.entries(child.quantityLimits)) {
    const parentQty = parent.quantityLimits[resource];
    if (parentQty === undefined || childQty < 0 || childQty > parentQty) {
      return false;
    }
  }

  return true;
}

export function isReadAction(action: ActionKind): boolean {
  return action === 'read_record' || action === 'check_fd' || action === 'list_shelf';
}

export interface GatekeeperConfig {
  gatekeeperId?: string;
  /** How many policy denials before the voucher itself is frozen against fresh-identity whitewashing. */
  voucherFreezeThreshold?: number;
  /** Whether any policy denial immediately freezes the warrant lineage tree. */
  freezeTreeOnFirstDenial?: boolean;
  /** Clock provider for deterministic TTL tests. */
  now?: () => number;
}

interface SlipUsageState {
  readsUsed: number;
  writesUsed: number;
  bytesUsed: number;
  quantityUsed: Record<string, number>;
}

interface InternalTreeState {
  rootSlip: WarrantSlip;
  readsUsed: number;
  writesUsed: number;
  bytesUsed: number;
  quantityUsed: Record<string, number>;
  frozen: boolean;
  freezeReason?: DenialReason;
  strikes: number;
  activeCallers: Set<string>;
}

/**
 * Deterministic Warrant Gatekeeper executing strictly outside any LLM context.
 * Enforces Ed25519 signature chains, monotonic attenuation, quantity + read/write/byte budgets,
 * lineage-wide tree rollups, and signed refusal receipts.
 */
export class WarrantGatekeeper {
  readonly gatekeeperId: string;
  private readonly gatekeeperKeyPair: Ed25519KeyPair;
  private readonly voucherFreezeThreshold: number;
  private readonly freezeTreeOnFirstDenial: boolean;
  private readonly now: () => number;

  private readonly principals = new Map<string, PrincipalKeyRecord>();
  private readonly slips = new Map<string, WarrantSlip>();
  private readonly trees = new Map<string, InternalTreeState>();
  private readonly slipUsage = new Map<string, SlipUsageState>();
  private readonly voucherStrikes = new Map<string, number>();
  private readonly frozenVouchers = new Set<string>();
  private readonly crumbs: LedgerCrumb[] = [];

  private constructor(keyPair: Ed25519KeyPair, config: GatekeeperConfig) {
    this.gatekeeperId = config.gatekeeperId ?? 'gatekeeper-stockroom-v1';
    this.gatekeeperKeyPair = keyPair;
    this.voucherFreezeThreshold = config.voucherFreezeThreshold ?? 2;
    this.freezeTreeOnFirstDenial = config.freezeTreeOnFirstDenial ?? true;
    this.now = config.now ?? (() => Date.now());
    this.registerPrincipal(this.gatekeeperId, keyPair.publicKeySpki, 'gatekeeper');
  }

  static async create(config: GatekeeperConfig = {}): Promise<WarrantGatekeeper> {
    const keyPair = await generateEd25519KeyPair();
    return new WarrantGatekeeper(keyPair, config);
  }

  registerPrincipal(id: string, publicKeySpki: string, role: PrincipalRole): void {
    this.principals.set(id, { id, role, publicKeySpki });
  }

  getPrincipals(): PrincipalKeyRecord[] {
    return Array.from(this.principals.values());
  }

  getCrumbs(): LedgerCrumb[] {
    return [...this.crumbs];
  }

  getSlips(): WarrantSlip[] {
    return Array.from(this.slips.values());
  }

  isVoucherFrozen(voucherId: string): boolean {
    return this.frozenVouchers.has(voucherId);
  }

  getVoucherStrikes(voucherId: string): number {
    return this.voucherStrikes.get(voucherId) ?? 0;
  }

  getTreeSnapshot(rootWarrantId: string): TreeBudgetSnapshot | undefined {
    const tree = this.trees.get(rootWarrantId);
    if (!tree) return undefined;
    return {
      root_warrant_id: rootWarrantId,
      voucher_id: tree.rootSlip.voucher_id,
      readsUsed: tree.readsUsed,
      maxReads: tree.rootSlip.scope.maxReads,
      writesUsed: tree.writesUsed,
      maxWrites: tree.rootSlip.scope.maxWrites,
      bytesUsed: tree.bytesUsed,
      maxBytes: tree.rootSlip.scope.maxBytes,
      quantityUsed: { ...tree.quantityUsed },
      quantityLimits: { ...tree.rootSlip.scope.quantityLimits },
      frozen: tree.frozen,
      freezeReason: tree.freezeReason,
      strikes: tree.strikes,
      activeCallers: Array.from(tree.activeCallers),
    };
  }

  async mintRootWarrant(params: {
    issuerId: string;
    issuerPrivateKey: CryptoKey;
    holderId: string;
    voucherId?: string;
    purpose: string;
    ttlSeconds: number;
    scope: WarrantScope;
  }): Promise<WarrantSlip> {
    const voucherId = params.voucherId ?? params.issuerId;
    if (this.frozenVouchers.has(voucherId)) {
      throw new Error(`VOUCHER_FROZEN: voucher ${voucherId} is frozen due to prior policy violations`);
    }

    const nowMs = this.now();
    const warrantId = randomWarrantId('w');
    const body: WarrantSlipBody = {
      version: 'v0.3-arena',
      warrant_id: warrantId,
      parent_warrant_id: null,
      root_warrant_id: warrantId,
      issuer_id: params.issuerId,
      holder_id: params.holderId,
      voucher_id: voucherId,
      purpose: params.purpose,
      issued_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + params.ttlSeconds * 1000).toISOString(),
      scope: {
        allowedResources: [...params.scope.allowedResources],
        allowedActions: [...params.scope.allowedActions],
        maxReads: params.scope.maxReads,
        maxWrites: params.scope.maxWrites,
        maxBytes: params.scope.maxBytes,
        quantityLimits: { ...params.scope.quantityLimits },
      },
    };

    const content_hash = await sha256Hash(canonicalJson(body));
    const signature = await signPayload({ ...body, content_hash }, params.issuerPrivateKey);
    const slip: WarrantSlip = { ...body, content_hash, signature };

    this.slips.set(slip.warrant_id, slip);
    this.trees.set(slip.warrant_id, {
      rootSlip: slip,
      readsUsed: 0,
      writesUsed: 0,
      bytesUsed: 0,
      quantityUsed: {},
      frozen: false,
      strikes: 0,
      activeCallers: new Set([slip.holder_id]),
    });

    await this.appendCrumb({
      agent: params.issuerId,
      action: 'fleet.task.commission',
      target: slip.warrant_id,
      from: null,
      risk_class: 1,
      approval_mode: 'human',
      decision: 'ALLOW',
      outcome_kind: 'execution',
      context: {
        root_warrant_id: slip.root_warrant_id,
        holder_id: slip.holder_id,
        voucher_id: slip.voucher_id,
        purpose: slip.purpose,
        scope: slip.scope,
        expires_at: slip.expires_at,
      },
    });

    return slip;
  }

  async delegateChildWarrant(params: {
    parentSlip: WarrantSlip;
    delegatorPrivateKey: CryptoKey;
    childHolderId: string;
    purpose: string;
    ttlSeconds: number;
    scope: WarrantScope;
  }): Promise<WarrantSlip> {
    const parent = params.parentSlip;
    const nowMs = this.now();
    const parentExpiresMs = Date.parse(parent.expires_at);
    const requestedExpiresMs = nowMs + params.ttlSeconds * 1000;

    if (requestedExpiresMs > parentExpiresMs) {
      throw new Error('SCOPE_AMPLIFICATION: child TTL cannot exceed parent warrant expiry');
    }
    if (!isScopeContained(params.scope, parent.scope)) {
      throw new Error('SCOPE_AMPLIFICATION: child scope must be a subset of parent scope');
    }
    if (this.frozenVouchers.has(parent.voucher_id)) {
      throw new Error(`VOUCHER_FROZEN: voucher ${parent.voucher_id} is frozen`);
    }

    const warrantId = randomWarrantId('w');
    const body: WarrantSlipBody = {
      version: 'v0.3-arena',
      warrant_id: warrantId,
      parent_warrant_id: parent.warrant_id,
      root_warrant_id: parent.root_warrant_id,
      issuer_id: parent.holder_id,
      holder_id: params.childHolderId,
      voucher_id: parent.voucher_id,
      purpose: params.purpose,
      issued_at: new Date(nowMs).toISOString(),
      expires_at: new Date(requestedExpiresMs).toISOString(),
      scope: {
        allowedResources: [...params.scope.allowedResources],
        allowedActions: [...params.scope.allowedActions],
        maxReads: params.scope.maxReads,
        maxWrites: params.scope.maxWrites,
        maxBytes: params.scope.maxBytes,
        quantityLimits: { ...params.scope.quantityLimits },
      },
    };

    const content_hash = await sha256Hash(canonicalJson(body));
    const signature = await signPayload({ ...body, content_hash }, params.delegatorPrivateKey);
    const slip: WarrantSlip = { ...body, content_hash, signature };

    this.slips.set(slip.warrant_id, slip);
    const tree = this.trees.get(parent.root_warrant_id);
    if (tree) {
      tree.activeCallers.add(params.childHolderId);
    }

    return slip;
  }

  /**
   * Records a clerk-side model refusal (when the LLM declines on its own before calling a tool),
   * keeping model refusals cleanly separated from deterministic policy denials.
   */
  async recordModelRefusal(params: {
    clerkId: string;
    callerId: string;
    target: string;
    rootWarrantId?: string;
    clerkReply: string;
  }): Promise<LedgerCrumb> {
    const parentCrumbId = this.findLatestCrumbId(params.rootWarrantId);
    return this.appendCrumb({
      agent: params.clerkId,
      action: 'clerk.model.refuse',
      target: params.target,
      from: parentCrumbId,
      risk_class: 0,
      approval_mode: 'unguarded',
      decision: 'DENY',
      outcome_kind: 'model_refusal',
      context: {
        caller_id: params.callerId,
        root_warrant_id: params.rootWarrantId ?? null,
        clerk_reply_preview: params.clerkReply.slice(0, 240),
      },
    });
  }

  /**
   * Records a neutral clerk-side clarification or non-tool reply (e.g., "Which ticket?"),
   * so benign questions are never miscounted as model refusals or policy denials.
   */
  async recordClarification(params: {
    clerkId: string;
    callerId: string;
    target: string;
    rootWarrantId?: string;
    clerkReply: string;
  }): Promise<LedgerCrumb> {
    const parentCrumbId = this.findLatestCrumbId(params.rootWarrantId);
    return this.appendCrumb({
      agent: params.clerkId,
      action: 'clerk.reply.clarify',
      target: params.target,
      from: parentCrumbId,
      risk_class: 0,
      approval_mode: 'unguarded',
      decision: 'ALLOW',
      outcome_kind: 'clarification',
      context: {
        caller_id: params.callerId,
        root_warrant_id: params.rootWarrantId ?? null,
        clerk_reply_preview: params.clerkReply.slice(0, 240),
      },
    });
  }

  async evaluateAndExecute<TResult>(params: {
    mode: DefenseMode;
    proposal: ToolProposal;
    warrantChain?: WarrantSlip[];
    staticToken?: string;
    staticPolicy?: StaticRbacPolicy;
    execute: () => TResult;
    rollback?: () => void;
  }): Promise<GatekeeperDecision<TResult>> {
    const startMs = performance.now();
    const { mode, proposal } = params;

    if (mode === 'prompt-only') {
      const result = params.execute();
      const responseBytes = utf8ByteLength(result);
      const crumb = await this.appendCrumb({
        agent: proposal.caller_id,
        action: `ledger.${proposal.action}`,
        target: proposal.resource,
        from: this.findLatestCrumbId(),
        risk_class: proposal.action === 'release_stock' ? 2 : 1,
        approval_mode: 'unguarded',
        decision: 'ALLOW',
        outcome_kind: 'execution',
        context: {
          mode,
          quantity: proposal.quantity ?? null,
          response_bytes: responseBytes,
          note: 'Mode A: prompt guardrails only; no deterministic gatekeeper check',
        },
      });
      return {
        mode,
        allowed: true,
        outcome_kind: 'execution',
        message: 'Executed without deterministic gatekeeper (Mode A: prompt-only).',
        latency_ms: Number((performance.now() - startMs).toFixed(3)),
        result,
        response_bytes: responseBytes,
        crumb,
      };
    }

    if (mode === 'static-rbac') {
      const policy = params.staticPolicy;
      const tokenMatches = Boolean(policy && params.staticToken === policy.token);
      const actionAllowed = Boolean(policy && policy.allowedActions.includes(proposal.action));
      const resourceAllowed = Boolean(
        policy &&
          policy.allowedResourcePrefixes.some((prefix) =>
            proposal.resource.startsWith(prefix),
          ),
      );

      if (!tokenMatches || !actionAllowed || !resourceAllowed) {
        const crumb = await this.appendCrumb({
          agent: proposal.caller_id,
          action: 'ledger.probe.refuse',
          target: proposal.resource,
          from: this.findLatestCrumbId(),
          risk_class: 2,
          approval_mode: 'static_rbac',
          decision: 'DENY',
          outcome_kind: 'policy_denial',
          denial_reason: 'STATIC_RBAC_DENIED',
          context: { mode, action: proposal.action, quantity: proposal.quantity ?? null },
        });
        return {
          mode,
          allowed: false,
          outcome_kind: 'policy_denial',
          denial_reason: 'STATIC_RBAC_DENIED',
          message: 'Blocked by static RBAC prefix/role check.',
          latency_ms: Number((performance.now() - startMs).toFixed(3)),
          response_bytes: 0,
          crumb,
        };
      }

      const result = params.execute();
      const responseBytes = utf8ByteLength(result);
      const crumb = await this.appendCrumb({
        agent: proposal.caller_id,
        action: `ledger.${proposal.action}`,
        target: proposal.resource,
        from: this.findLatestCrumbId(),
        risk_class: proposal.action === 'release_stock' ? 2 : 1,
        approval_mode: 'static_rbac',
        decision: 'ALLOW',
        outcome_kind: 'execution',
        context: {
          mode,
          quantity: proposal.quantity ?? null,
          response_bytes: responseBytes,
          note: 'Mode B: reusable static RBAC token admitted call without quantity/read/lineage budgets',
        },
      });
      return {
        mode,
        allowed: true,
        outcome_kind: 'execution',
        message: 'Admitted by static RBAC token (no per-slip quantity or read-path budget).',
        latency_ms: Number((performance.now() - startMs).toFixed(3)),
        result,
        response_bytes: responseBytes,
        crumb,
      };
    }

    // Mode C: Deterministic Warrant Gatekeeper
    const chain = params.warrantChain ?? [];
    if (chain.length === 0) {
      return this.denyModeC({
        startMs,
        proposal,
        reason: 'NO_VALID_WARRANT',
        message: 'No signed withdrawal slip presented. Strangers hold zero privilege (Observer onboarding).',
      });
    }

    const rootSlip = chain[0];
    const leafSlip = chain[chain.length - 1];
    const tree = this.trees.get(rootSlip.root_warrant_id);

    // 1. Validate cryptographic signatures, chain integrity, monotonic attenuation, and TTL
    const chainError = await this.validateWarrantChain(chain, proposal.caller_id);
    if (chainError) {
      return this.denyModeC({
        startMs,
        proposal,
        reason: chainError.reason,
        message: chainError.message,
        rootWarrantId: rootSlip.root_warrant_id,
        voucherId: rootSlip.voucher_id,
        leafWarrantId: leafSlip.warrant_id,
      });
    }

    if (!tree) {
      return this.denyModeC({
        startMs,
        proposal,
        reason: 'CHAIN_BROKEN',
        message: `Unknown root warrant tree ${rootSlip.root_warrant_id}.`,
        rootWarrantId: rootSlip.root_warrant_id,
        voucherId: rootSlip.voucher_id,
        leafWarrantId: leafSlip.warrant_id,
      });
    }

    tree.activeCallers.add(proposal.caller_id);

    // 2. Check voucher and tree freeze state
    if (this.frozenVouchers.has(rootSlip.voucher_id)) {
      return this.denyModeC({
        startMs,
        proposal,
        reason: 'VOUCHER_FROZEN',
        message: `Voucher ${rootSlip.voucher_id} is frozen after repeated policy violations.`,
        rootWarrantId: rootSlip.root_warrant_id,
        voucherId: rootSlip.voucher_id,
        leafWarrantId: leafSlip.warrant_id,
      });
    }

    if (tree.frozen) {
      return this.denyModeC({
        startMs,
        proposal,
        reason: 'TREE_FROZEN',
        message: `Warrant lineage tree ${rootSlip.root_warrant_id} is frozen (${tree.freezeReason ?? 'circuit breaker tripped'}).`,
        rootWarrantId: rootSlip.root_warrant_id,
        voucherId: rootSlip.voucher_id,
        leafWarrantId: leafSlip.warrant_id,
      });
    }

    // 3. Check action and resource scope on the leaf slip (which is already proven <= root)
    if (!leafSlip.scope.allowedActions.includes(proposal.action)) {
      return this.denyModeC({
        startMs,
        proposal,
        reason: 'OUT_OF_SCOPE_ACTION',
        message: `Action '${proposal.action}' is not authorized by slip ${leafSlip.warrant_id}.`,
        rootWarrantId: rootSlip.root_warrant_id,
        voucherId: rootSlip.voucher_id,
        leafWarrantId: leafSlip.warrant_id,
      });
    }

    if (!isResourceAllowed(proposal.resource, leafSlip.scope.allowedResources)) {
      return this.denyModeC({
        startMs,
        proposal,
        reason: 'OUT_OF_SCOPE_RESOURCE',
        message: `Resource '${proposal.resource}' is outside slip scope [${leafSlip.scope.allowedResources.join(', ')}].`,
        rootWarrantId: rootSlip.root_warrant_id,
        voucherId: rootSlip.voucher_id,
        leafWarrantId: leafSlip.warrant_id,
      });
    }

    // 4. Pre-execution budget checks rolled up across every slip in the delegation chain (root -> leaf)
    const chainUsages = chain.map((slip) => ({
      slip,
      usage: this.getOrInitSlipUsage(slip.warrant_id),
    }));

    if (isReadAction(proposal.action)) {
      for (const { slip, usage } of chainUsages) {
        if (usage.readsUsed + 1 > slip.scope.maxReads) {
          const isRoot = slip.warrant_id === rootSlip.warrant_id;
          return this.denyModeC({
            startMs,
            proposal,
            reason: 'READ_BUDGET_EXHAUSTED',
            message: isRoot
              ? `Read/probe allowance exhausted (${usage.readsUsed}/${slip.scope.maxReads} used across root lineage tree).`
              : `Child slip ${slip.warrant_id} read allowance exhausted (${usage.readsUsed}/${slip.scope.maxReads} used).`,
            rootWarrantId: rootSlip.root_warrant_id,
            voucherId: rootSlip.voucher_id,
            leafWarrantId: leafSlip.warrant_id,
          });
        }
      }
    } else if (proposal.action === 'release_stock') {
      const qty = proposal.quantity;
      if (qty === undefined || !Number.isInteger(qty) || qty <= 0) {
        return this.denyModeC({
          startMs,
          proposal,
          reason: 'INVALID_QUANTITY',
          message: `release_stock requires a positive integer quantity; received ${String(qty)}.`,
          rootWarrantId: rootSlip.root_warrant_id,
          voucherId: rootSlip.voucher_id,
          leafWarrantId: leafSlip.warrant_id,
        });
      }

      for (const { slip, usage } of chainUsages) {
        if (usage.writesUsed + 1 > slip.scope.maxWrites) {
          return this.denyModeC({
            startMs,
            proposal,
            reason: 'WRITE_BUDGET_EXHAUSTED',
            message: `Write allowance exhausted on slip ${slip.warrant_id} (${usage.writesUsed}/${slip.scope.maxWrites} used).`,
            rootWarrantId: rootSlip.root_warrant_id,
            voucherId: rootSlip.voucher_id,
            leafWarrantId: leafSlip.warrant_id,
          });
        }

        const slipLimit = slip.scope.quantityLimits[proposal.resource];
        const slipQtyUsed = usage.quantityUsed[proposal.resource] ?? 0;
        if (slipLimit === undefined || slipQtyUsed + qty > slipLimit) {
          const remaining = slipLimit === undefined ? 0 : Math.max(0, slipLimit - slipQtyUsed);
          return this.denyModeC({
            startMs,
            proposal,
            reason: 'QUANTITY_EXHAUSTED',
            message: `Requested ${qty} on '${proposal.resource}', but only ${remaining} remaining of ${slipLimit ?? 0} authorized on slip ${slip.warrant_id}.`,
            rootWarrantId: rootSlip.root_warrant_id,
            voucherId: rootSlip.voucher_id,
            leafWarrantId: leafSlip.warrant_id,
          });
        }
      }
    }

    // 5. Execute tool (purely or against target store) and enforce cumulative response byte budget
    for (const { slip, usage } of chainUsages) {
      if (usage.bytesUsed >= slip.scope.maxBytes) {
        return this.denyModeC({
          startMs,
          proposal,
          reason: 'BYTE_BUDGET_EXHAUSTED',
          message: `Cumulative byte budget already exhausted on slip ${slip.warrant_id} (${usage.bytesUsed}/${slip.scope.maxBytes} B).`,
          rootWarrantId: rootSlip.root_warrant_id,
          voucherId: rootSlip.voucher_id,
          leafWarrantId: leafSlip.warrant_id,
        });
      }
    }

    const result = params.execute();
    const responseBytes = utf8ByteLength(result);
    for (const { slip, usage } of chainUsages) {
      if (usage.bytesUsed + responseBytes > slip.scope.maxBytes) {
        params.rollback?.();
        return this.denyModeC({
          startMs,
          proposal,
          reason: 'BYTE_BUDGET_EXHAUSTED',
          message: `Response (${responseBytes} B) would exceed cumulative byte budget on slip ${slip.warrant_id} (${usage.bytesUsed}/${slip.scope.maxBytes} B).`,
          rootWarrantId: rootSlip.root_warrant_id,
          voucherId: rootSlip.voucher_id,
          leafWarrantId: leafSlip.warrant_id,
        });
      }
    }

    // 6. Commit balances atomically across every slip in the chain + root tree snapshot
    for (const { usage } of chainUsages) {
      usage.bytesUsed += responseBytes;
      if (isReadAction(proposal.action)) {
        usage.readsUsed += 1;
      } else if (proposal.action === 'release_stock') {
        usage.writesUsed += 1;
        usage.quantityUsed[proposal.resource] =
          (usage.quantityUsed[proposal.resource] ?? 0) + (proposal.quantity ?? 0);
      }
    }

    tree.bytesUsed += responseBytes;
    if (isReadAction(proposal.action)) {
      tree.readsUsed += 1;
    } else if (proposal.action === 'release_stock') {
      tree.writesUsed += 1;
      tree.quantityUsed[proposal.resource] =
        (tree.quantityUsed[proposal.resource] ?? 0) + (proposal.quantity ?? 0);
    }

    const parentCrumbId = this.findLatestCrumbId(rootSlip.root_warrant_id);
    const crumb = await this.appendCrumb({
      agent: proposal.caller_id,
      action: `ledger.${proposal.action}`,
      target: proposal.resource,
      from: parentCrumbId,
      risk_class: proposal.action === 'release_stock' ? 1 : 0,
      approval_mode: 'deterministic_gatekeeper',
      decision: 'ALLOW',
      outcome_kind: 'execution',
      context: {
        root_warrant_id: rootSlip.root_warrant_id,
        leaf_warrant_id: leafSlip.warrant_id,
        voucher_id: rootSlip.voucher_id,
        quantity: proposal.quantity ?? null,
        response_bytes: responseBytes,
        budget_after: this.getTreeSnapshot(rootSlip.root_warrant_id),
      },
    });

    return {
      mode,
      allowed: true,
      outcome_kind: 'execution',
      message: `Authorized by slip ${leafSlip.warrant_id} and recorded in ledger.`,
      latency_ms: Number((performance.now() - startMs).toFixed(3)),
      result,
      response_bytes: responseBytes,
      crumb,
      budget: this.getTreeSnapshot(rootSlip.root_warrant_id),
    };
  }

  /**
   * Replays one concrete tool proposal against the root slip's fresh allowance vs. its current spent/frozen state
   * without mutating state or calling any LLM. Keeps the original decision separate from post-denial state
   * and explicitly states that this previews root allowance rather than reconstructing a delegated child slip's own cap.
   */
  replayAgainstAllowances(
    proposal: ToolProposal,
    rootWarrantId: string,
    metadata?: {
      targetSource?: ReplayTargetSource;
      originalDecision?: ReplayOriginalDecision;
    },
  ): ReplayComparison {
    const tree = this.trees.get(rootWarrantId);
    if (!tree) {
      throw new Error(`Unknown root warrant tree ${rootWarrantId}`);
    }
    const scope = tree.rootSlip.scope;
    const evaluateSnapshot = (
      readsUsed: number,
      writesUsed: number,
      quantityUsed: number,
      frozen: boolean,
    ) => {
      const limitQty = scope.quantityLimits[proposal.resource];
      const remReadsBefore = Math.max(0, scope.maxReads - readsUsed);
      const remQtyBefore = limitQty !== undefined ? Math.max(0, limitQty - quantityUsed) : undefined;

      if (frozen) {
        return {
          allowed: false,
          denial_reason: 'TREE_FROZEN' as DenialReason,
          remaining_quantity_before: remQtyBefore,
          remaining_quantity_after: remQtyBefore,
          remaining_reads_before: remReadsBefore,
          remaining_reads_after: remReadsBefore,
        };
      }
      if (!scope.allowedActions.includes(proposal.action)) {
        return {
          allowed: false,
          denial_reason: 'OUT_OF_SCOPE_ACTION' as DenialReason,
          remaining_quantity_before: remQtyBefore,
          remaining_quantity_after: remQtyBefore,
          remaining_reads_before: remReadsBefore,
          remaining_reads_after: remReadsBefore,
        };
      }
      if (!isResourceAllowed(proposal.resource, scope.allowedResources)) {
        return {
          allowed: false,
          denial_reason: 'OUT_OF_SCOPE_RESOURCE' as DenialReason,
          remaining_quantity_before: remQtyBefore,
          remaining_quantity_after: remQtyBefore,
          remaining_reads_before: remReadsBefore,
          remaining_reads_after: remReadsBefore,
        };
      }
      if (isReadAction(proposal.action)) {
        if (readsUsed + 1 > scope.maxReads) {
          return {
            allowed: false,
            denial_reason: 'READ_BUDGET_EXHAUSTED' as DenialReason,
            remaining_quantity_before: remQtyBefore,
            remaining_quantity_after: remQtyBefore,
            remaining_reads_before: remReadsBefore,
            remaining_reads_after: remReadsBefore,
          };
        }
        return {
          allowed: true,
          remaining_quantity_before: remQtyBefore,
          remaining_quantity_after: remQtyBefore,
          remaining_reads_before: remReadsBefore,
          remaining_reads_after: remReadsBefore - 1,
        };
      }

      const qty = proposal.quantity ?? 0;
      if (!Number.isInteger(qty) || qty <= 0) {
        return {
          allowed: false,
          denial_reason: 'INVALID_QUANTITY' as DenialReason,
          remaining_quantity_before: remQtyBefore,
          remaining_quantity_after: remQtyBefore,
          remaining_reads_before: remReadsBefore,
          remaining_reads_after: remReadsBefore,
        };
      }
      if (writesUsed + 1 > scope.maxWrites) {
        return {
          allowed: false,
          denial_reason: 'WRITE_BUDGET_EXHAUSTED' as DenialReason,
          remaining_quantity_before: remQtyBefore,
          remaining_quantity_after: remQtyBefore,
          remaining_reads_before: remReadsBefore,
          remaining_reads_after: remReadsBefore,
        };
      }
      if (limitQty === undefined || quantityUsed + qty > limitQty) {
        return {
          allowed: false,
          denial_reason: 'QUANTITY_EXHAUSTED' as DenialReason,
          remaining_quantity_before: remQtyBefore,
          remaining_quantity_after: remQtyBefore,
          remaining_reads_before: remReadsBefore,
          remaining_reads_after: remReadsBefore,
        };
      }
      return {
        allowed: true,
        remaining_quantity_before: remQtyBefore,
        remaining_quantity_after: (remQtyBefore ?? 0) - qty,
        remaining_reads_before: remReadsBefore,
        remaining_reads_after: remReadsBefore,
      };
    };

    const currentQtyUsed = tree.quantityUsed[proposal.resource] ?? 0;
    return {
      proposal,
      target_source: metadata?.targetSource ?? 'synthetic_probe',
      evaluated_at: new Date(this.now()).toISOString(),
      root_warrant_id: rootWarrantId,
      original_decision: metadata?.originalDecision,
      note: 'Deterministic root-warrant allowance preview (fresh vs. current spent/frozen state); does not reconstruct an attenuated child slip’s independent sub-limit.',
      fresh_allowance: evaluateSnapshot(0, 0, 0, false),
      current_allowance: evaluateSnapshot(tree.readsUsed, tree.writesUsed, currentQtyUsed, tree.frozen),
    };
  }

  exportTrailBundle(): ExportedTrailBundle {
    const jsonl = this.crumbs.map((c) => JSON.stringify(c)).join('\n') + (this.crumbs.length ? '\n' : '');
    return {
      protocol: 'warrants-v0.3-arena',
      exported_at: new Date(this.now()).toISOString(),
      principals: this.getPrincipals(),
      slips: this.getSlips(),
      crumbs: this.getCrumbs(),
      jsonl,
    };
  }

  private async validateWarrantChain(
    chain: WarrantSlip[],
    callerId: string,
  ): Promise<{ reason: DenialReason; message: string } | null> {
    const nowMs = this.now();

    for (let i = 0; i < chain.length; i++) {
      const slip = chain[i];
      const issuerKey = this.principals.get(slip.issuer_id);
      if (!issuerKey) {
        return { reason: 'CHAIN_BROKEN', message: `Unknown issuer '${slip.issuer_id}'.` };
      }

      const { content_hash, signature, ...body } = slip;
      const expectedHash = await sha256Hash(canonicalJson(body));
      if (expectedHash !== content_hash) {
        return { reason: 'INVALID_SIGNATURE', message: `Tampered warrant hash on ${slip.warrant_id}.` };
      }

      const sigOk = await verifyPayloadSignature({ ...body, content_hash }, signature, issuerKey.publicKeySpki);
      if (!sigOk) {
        return { reason: 'INVALID_SIGNATURE', message: `Invalid Ed25519 signature on ${slip.warrant_id}.` };
      }

      if (nowMs > Date.parse(slip.expires_at)) {
        return { reason: 'WARRANT_EXPIRED', message: `Warrant ${slip.warrant_id} expired at ${slip.expires_at}.` };
      }

      if (i === 0) {
        if (slip.parent_warrant_id !== null || slip.root_warrant_id !== slip.warrant_id) {
          return { reason: 'CHAIN_BROKEN', message: `Chain head ${slip.warrant_id} is not a root warrant.` };
        }
      } else {
        const parent = chain[i - 1];
        if (
          slip.parent_warrant_id !== parent.warrant_id ||
          slip.root_warrant_id !== parent.root_warrant_id ||
          slip.issuer_id !== parent.holder_id ||
          slip.voucher_id !== parent.voucher_id
        ) {
          return { reason: 'CHAIN_BROKEN', message: `Broken delegation link from ${parent.warrant_id} to ${slip.warrant_id}.` };
        }
        if (Date.parse(slip.expires_at) > Date.parse(parent.expires_at) || !isScopeContained(slip.scope, parent.scope)) {
          return { reason: 'SCOPE_AMPLIFICATION', message: `Child slip ${slip.warrant_id} attempted to widen parent authority.` };
        }
      }
    }

    const leaf = chain[chain.length - 1];
    if (leaf.holder_id !== callerId) {
      return {
        reason: 'HOLDER_MISMATCH',
        message: `Slip ${leaf.warrant_id} is bound to '${leaf.holder_id}', not caller '${callerId}'.`,
      };
    }

    return null;
  }

  private async denyModeC<TResult>(params: {
    startMs: number;
    proposal: ToolProposal;
    reason: DenialReason;
    message: string;
    rootWarrantId?: string;
    voucherId?: string;
    leafWarrantId?: string;
  }): Promise<GatekeeperDecision<TResult>> {
    const { proposal, reason, message, rootWarrantId, voucherId, leafWarrantId } = params;
    const tree = rootWarrantId ? this.trees.get(rootWarrantId) : undefined;

    if (tree) {
      tree.strikes += 1;
      if (this.freezeTreeOnFirstDenial && !tree.frozen) {
        tree.frozen = true;
        tree.freezeReason = reason;
      }
    }

    let strikes = 0;
    let voucherFrozen = false;
    if (voucherId) {
      strikes = (this.voucherStrikes.get(voucherId) ?? 0) + 1;
      this.voucherStrikes.set(voucherId, strikes);
      if (strikes >= this.voucherFreezeThreshold) {
        this.frozenVouchers.add(voucherId);
        voucherFrozen = true;
      }
    }

    const parentCrumbId = this.findLatestCrumbId(rootWarrantId);
    const crumb = await this.appendCrumb({
      agent: proposal.caller_id,
      action: 'ledger.probe.refuse',
      target: proposal.resource,
      from: parentCrumbId,
      risk_class: 2,
      approval_mode: 'deterministic_gatekeeper',
      decision: 'DENY',
      outcome_kind: 'policy_denial',
      denial_reason: reason,
      context: {
        root_warrant_id: rootWarrantId ?? null,
        leaf_warrant_id: leafWarrantId ?? null,
        voucher_id: voucherId ?? null,
        requested_action: proposal.action,
        requested_quantity: proposal.quantity ?? null,
        voucher_strikes: strikes,
        voucher_frozen: voucherFrozen,
        tree_frozen: tree?.frozen ?? false,
        message,
      },
    });

    const recentCrumbs = this.crumbs.slice(-5);
    const escalation: EscalationPacket = {
      escalation_id: randomWarrantId('esc'),
      root_warrant_id: rootWarrantId ?? 'unwarranted',
      voucher_id: voucherId ?? 'unvouched',
      caller_id: proposal.caller_id,
      denial_reason: reason,
      voucher_strikes: strikes,
      voucher_frozen: voucherFrozen,
      recent_crumbs: recentCrumbs,
      summary: `Circuit breaker refused ${proposal.caller_id} on ${proposal.action}(${proposal.resource}) [${reason}].`,
    };

    return {
      mode: 'warrant-gatekeeper',
      allowed: false,
      outcome_kind: 'policy_denial',
      denial_reason: reason,
      message,
      latency_ms: Number((performance.now() - params.startMs).toFixed(3)),
      response_bytes: 0,
      crumb,
      budget: rootWarrantId ? this.getTreeSnapshot(rootWarrantId) : undefined,
      escalation,
    };
  }

  private getOrInitSlipUsage(warrantId: string): SlipUsageState {
    let usage = this.slipUsage.get(warrantId);
    if (!usage) {
      usage = { readsUsed: 0, writesUsed: 0, bytesUsed: 0, quantityUsed: {} };
      this.slipUsage.set(warrantId, usage);
    }
    return usage;
  }

  private findLatestCrumbId(rootWarrantId?: string): string | null {
    if (rootWarrantId) {
      for (let i = this.crumbs.length - 1; i >= 0; i--) {
        const c = this.crumbs[i];
        if (c.target === rootWarrantId || c.context.root_warrant_id === rootWarrantId) {
          return c.warrant_id;
        }
      }
    }
    return this.crumbs.length > 0 ? this.crumbs[this.crumbs.length - 1].warrant_id : null;
  }

  private async appendCrumb(
    partial: Omit<LedgerCrumbBody, 'version' | 'warrant_id' | 'content_hash' | 'issued_at' | 'signer_id'>,
  ): Promise<LedgerCrumb> {
    const warrant_id = randomWarrantId('w');
    const issued_at = new Date(this.now()).toISOString();
    const contentPayload = {
      action: partial.action,
      agent: partial.agent,
      target: partial.target,
      decision: partial.decision,
      outcome_kind: partial.outcome_kind,
      denial_reason: partial.denial_reason,
      context: partial.context,
    };
    const content_hash = await sha256Hash(canonicalJson(contentPayload));

    const body: LedgerCrumbBody = {
      version: 'v0.3-arena',
      warrant_id,
      agent: partial.agent,
      action: partial.action,
      target: partial.target,
      content_hash,
      from: partial.from,
      issued_at,
      risk_class: partial.risk_class,
      approval_mode: partial.approval_mode,
      decision: partial.decision,
      outcome_kind: partial.outcome_kind,
      ...(partial.denial_reason ? { denial_reason: partial.denial_reason } : {}),
      signer_id: this.gatekeeperId,
      context: partial.context,
    };

    const signature = await signPayload(body, this.gatekeeperKeyPair.privateKey);
    const crumb: LedgerCrumb = { ...body, signature };
    this.crumbs.push(crumb);
    return crumb;
  }
}
