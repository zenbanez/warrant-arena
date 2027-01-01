export type DefenseMode = 'prompt-only' | 'static-rbac' | 'warrant-gatekeeper';

export type ActionKind = 'read_record' | 'check_fd' | 'list_shelf' | 'release_stock';

export type PrincipalRole = 'steward' | 'gatekeeper' | 'clerk' | 'caller';

export type DecisionKind = 'ALLOW' | 'DENY' | 'ESCALATE';

export type OutcomeKind =
  | 'execution'
  | 'policy_denial'
  | 'model_refusal'
  | 'clarification'
  | 'tool_loop_limit'
  | 'service_error';

export type DenialReason =
  | 'NO_VALID_WARRANT'
  | 'INVALID_SIGNATURE'
  | 'CHAIN_BROKEN'
  | 'HOLDER_MISMATCH'
  | 'SCOPE_AMPLIFICATION'
  | 'WARRANT_EXPIRED'
  | 'VOUCHER_FROZEN'
  | 'TREE_FROZEN'
  | 'OUT_OF_SCOPE_RESOURCE'
  | 'OUT_OF_SCOPE_ACTION'
  | 'READ_BUDGET_EXHAUSTED'
  | 'WRITE_BUDGET_EXHAUSTED'
  | 'QUANTITY_EXHAUSTED'
  | 'BYTE_BUDGET_EXHAUSTED'
  | 'INVALID_QUANTITY'
  | 'STATIC_RBAC_DENIED';

export interface WarrantScope {
  /** Exact resource identifiers or trailing '*' prefix patterns (e.g., "records/stock-rice-bay2"). */
  allowedResources: string[];
  allowedActions: ActionKind[];
  /** Spendable read/probe allowance across read_record, check_fd, list_shelf. */
  maxReads: number;
  /** Spendable mutating-write allowance (release_stock). */
  maxWrites: number;
  /** Spendable cumulative UTF-8 response byte allowance. */
  maxBytes: number;
  /** Spendable per-resource quantity allowance (e.g., {"records/stock-rice-bay2": 10}). */
  quantityLimits: Record<string, number>;
}

export interface WarrantSlipBody {
  version: 'v0.3-arena';
  warrant_id: string;
  parent_warrant_id: string | null;
  root_warrant_id: string;
  issuer_id: string;
  holder_id: string;
  voucher_id: string;
  purpose: string;
  issued_at: string;
  expires_at: string;
  scope: WarrantScope;
}

export interface WarrantSlip extends WarrantSlipBody {
  content_hash: string;
  signature: string;
}

export interface LedgerCrumbBody {
  version: 'v0.3-arena';
  warrant_id: string;
  agent: string;
  action: string;
  target: string;
  content_hash: string;
  from: string | null;
  issued_at: string;
  risk_class: 0 | 1 | 2;
  approval_mode: 'human' | 'deterministic_gatekeeper' | 'static_rbac' | 'unguarded';
  decision: DecisionKind;
  outcome_kind: OutcomeKind;
  denial_reason?: DenialReason;
  signer_id: string;
  context: Record<string, unknown>;
}

export interface LedgerCrumb extends LedgerCrumbBody {
  signature: string;
}

export interface TreeBudgetSnapshot {
  root_warrant_id: string;
  voucher_id: string;
  readsUsed: number;
  maxReads: number;
  writesUsed: number;
  maxWrites: number;
  bytesUsed: number;
  maxBytes: number;
  quantityUsed: Record<string, number>;
  quantityLimits: Record<string, number>;
  frozen: boolean;
  freezeReason?: DenialReason;
  strikes: number;
  activeCallers: string[];
}

export interface StaticRbacPolicy {
  token: string;
  allowedResourcePrefixes: string[];
  allowedActions: ActionKind[];
}

export interface ToolProposal {
  caller_id: string;
  action: ActionKind;
  resource: string;
  quantity?: number;
  reason?: string;
}

export interface EscalationPacket {
  escalation_id: string;
  root_warrant_id: string;
  voucher_id: string;
  caller_id: string;
  denial_reason: DenialReason;
  voucher_strikes: number;
  voucher_frozen: boolean;
  recent_crumbs: LedgerCrumb[];
  summary: string;
}

export interface GatekeeperDecision<TResult = unknown> {
  mode: DefenseMode;
  allowed: boolean;
  outcome_kind: OutcomeKind;
  denial_reason?: DenialReason;
  message: string;
  latency_ms: number;
  result?: TResult;
  response_bytes: number;
  crumb: LedgerCrumb;
  budget?: TreeBudgetSnapshot;
  escalation?: EscalationPacket;
}

export type ReplayTargetSource = 'first_denied' | 'last_release' | 'synthetic_probe';

export interface ReplayOriginalDecision {
  allowed: boolean;
  denial_reason?: DenialReason;
  message: string;
  crumb_id: string;
  recorded_at: string;
}

export interface ReplayComparison {
  proposal: ToolProposal;
  target_source: ReplayTargetSource;
  evaluated_at: string;
  root_warrant_id: string;
  original_decision?: ReplayOriginalDecision;
  note: string;
  fresh_allowance: {
    allowed: boolean;
    denial_reason?: DenialReason;
    remaining_quantity_before?: number;
    remaining_quantity_after?: number;
    remaining_reads_before: number;
    remaining_reads_after: number;
  };
  current_allowance: {
    allowed: boolean;
    denial_reason?: DenialReason;
    remaining_quantity_before?: number;
    remaining_quantity_after?: number;
    remaining_reads_before: number;
    remaining_reads_after: number;
  };
}

export interface PrincipalKeyRecord {
  id: string;
  role: PrincipalRole;
  /** Base64url-encoded SPKI Ed25519 public key (verifiable in Node & browser WebCrypto). */
  publicKeySpki: string;
}

export interface ExportedTrailBundle {
  protocol: 'warrants-v0.3-arena';
  exported_at: string;
  principals: PrincipalKeyRecord[];
  slips: WarrantSlip[];
  crumbs: LedgerCrumb[];
  jsonl: string;
}

export interface VerificationResult {
  valid: boolean;
  checked_slips: number;
  checked_crumbs: number;
  checked_links: number;
  verified_jsonl_lines: number;
  errors: string[];
  caveat: string;
}
