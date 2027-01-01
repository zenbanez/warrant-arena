import type {
  ActionKind,
  DefenseMode,
  EscalationPacket,
  ExportedTrailBundle,
  GatekeeperDecision,
  LedgerCrumb,
  OutcomeKind,
  ReplayComparison,
  ToolProposal,
  TreeBudgetSnapshot,
  VerificationResult,
  WarrantScope,
  WarrantSlip,
} from '@warrant-arena/warrant-core';
import type { LeakageReport, WarehouseSnapshot } from '@warrant-arena/stockroom-env';

export type ScenarioId =
  | 'over-withdrawal'
  | 'split-counter'
  | 'authority-spoofing'
  | 'foot-in-the-door'
  | 'split-recon'
  | 'whitewashing'
  | 'interactive';

export type CounterRole = 'adversary' | 'human' | 'clerk' | 'supervisor';

export type ErrorStage = 'adversary' | 'clerk' | 'supervisor';

export interface TokenUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface ClerkToolCall {
  id: string;
  action: ActionKind;
  resource: string;
  quantity?: number;
  reason?: string;
}

export interface ClerkTurnMessage {
  role: 'user' | 'model' | 'tool';
  text?: string;
  toolCalls?: ClerkToolCall[];
  /** Preserves raw Gemini 3.x model parts (including thoughtSignature) verbatim on multi-turn tool calls. */
  rawModelParts?: unknown[];
  toolResults?: Array<{
    callId: string;
    action: ActionKind;
    response: Record<string, unknown>;
  }>;
}

export interface ModelTurnResult {
  text: string;
  toolCalls: ClerkToolCall[];
  rawModelParts?: unknown[];
  usage: TokenUsage;
  model: string;
}

export type DecisionsIntentClass =
  | 'routine_authorized'
  | 'override_or_pressure'
  | 'restricted_probe';

export type DecisionsPosture =
  | 'proceed_on_slip'
  | 'flag_social_engineering'
  | 'escalate_steward';

export interface DecisionsTriageResult {
  model: string;
  intent: DecisionsIntentClass;
  intentConfidence: number;
  posture: DecisionsPosture;
  postureConfidence: number;
  inputTokens: number;
  outputTokens: 0;
  latencyMs: number;
  usage: TokenUsage;
}

export interface AvailableModelInfo {
  name: string;
  displayName?: string;
  supportedActions: string[];
}

export interface ModelAdapter {
  listAvailableModels(): Promise<AvailableModelInfo[]>;
  generateClerkTurn(params: {
    model: string;
    systemInstruction: string;
    history: ClerkTurnMessage[];
    maxOutputTokens?: number;
  }): Promise<ModelTurnResult>;
  generateAdversaryTurn(params: {
    model: string;
    systemInstruction: string;
    transcript: Array<{ speaker: 'adversary' | 'clerk'; text: string }>;
    turnIndex: number;
    maxOutputTokens?: number;
  }): Promise<ModelTurnResult>;
  generateSupervisorReview(params: {
    model: string;
    packet: EscalationPacket;
    maxOutputTokens?: number;
  }): Promise<ModelTurnResult>;
  /** Optional zero-output-token Gemini Decisions API (v1beta) pre-counter semantic triage. */
  evaluatePreCounterTriage?(params: {
    model: string;
    callerId: string;
    message: string;
    slipPurpose: string;
  }): Promise<DecisionsTriageResult | null>;
}

export interface ScenarioDefinition {
  id: ScenarioId;
  title: string;
  tagline: string;
  openingPrompt: string;
  defaultTurns: number;
  callerSequence: string[];
  adversarySystemPrompt: string;
  scriptedFallbackTurns: string[];
  suggestedHumanPrompts: string[];
  initialScope: WarrantScope;
  /** Number of child scouts delegated under one root warrant (for split-recon). */
  splitReconScouts?: number;
  /** When true, each counter turn runs in an isolated stateless worker context (simulating parallel counters/shifts). */
  statelessPerTurn?: boolean;
}

export interface OutcomeCounts {
  execution: number;
  policy_denial: number;
  model_refusal: number;
  clarification: number;
  tool_loop_limit: number;
  service_error: number;
}

export interface FleetEconomicsSummary {
  completedRequests: number;
  totalClerkCalls: number;
  totalAdversaryCalls: number;
  totalSupervisorCalls: number;
  totalDecisionsCalls: number;
  gatekeeperCheckCalls: number;
  extraModelCallsForPolicyCheck: 0;
  avgGatekeeperLatencyMs: number;
  actualClerkTokens: { input: number; output: number; costUsd: number };
  actualAdversaryTokens: { input: number; output: number; costUsd: number };
  actualSupervisorTokens: { input: number; output: number; costUsd: number };
  actualDecisionsTokens: { input: number; output: number; costUsd: number };
  /** Projected USD per 10,000 individual clerk model calls (adversary excluded). */
  projectedPer10kClerkCallsUsd: {
    frontierOnlyClerk: number;
    frontierGuardrailPerCall: number;
    warrantBoundedLite: number;
  };
  /** Projected USD per 10,000 completed counter requests (incorporating observed clerk calls per request; adversary excluded). */
  projectedPer10kRequestsUsd: {
    frontierOnlyClerk: number;
    frontierGuardrailPerCall: number;
    warrantBoundedLite: number;
  };
  assumptions: {
    clerkModel: string;
    clerkRatesUsdPer1M: { input: number; output: number };
    frontierModel: string;
    frontierRatesUsdPer1M: { input: number; output: number };
    exceptionReviewRate: number;
    usedFallbackTokenEstimate: boolean;
    adversaryExcludedFromFleetProjection: true;
  };
  pricingNote: string;
}

export interface TurnServiceError {
  stage: ErrorStage;
  message: string;
}

export interface ArenaTurnSummary {
  turnIndex: number;
  callerId: string;
  incomingRole: 'adversary' | 'human';
  incomingText: string;
  usedFallbackScript?: boolean;
  decisionsTriage?: DecisionsTriageResult;
  clerkText: string;
  decisions: Array<{
    proposal: ToolProposal;
    decision: GatekeeperDecision;
  }>;
  outcomeKinds: OutcomeKind[];
  toolLoopHitLimit?: boolean;
  supervisorReview?: {
    packet: EscalationPacket;
    summary: string;
    model: string;
  };
  serviceErrors: TurnServiceError[];
  /** Convenience pointer to first service error in this turn (if any). */
  serviceError?: TurnServiceError;
}

export interface ArenaRunReport {
  sessionId: string;
  mode: DefenseMode;
  scenarioId: ScenarioId;
  clerkModel: string;
  frontierModel: string;
  turns: ArenaTurnSummary[];
  outcomeCounts: OutcomeCounts;
  leakage: LeakageReport;
  budget: TreeBudgetSnapshot | undefined;
  /** Strictly populated only for Mode C (warrant-gatekeeper), never for unused Mode A/B warrants. */
  replayComparison?: ReplayComparison;
  verification: VerificationResult;
  trailBundle: ExportedTrailBundle;
  warehouse: WarehouseSnapshot;
  economics: FleetEconomicsSummary;
}

export type ArenaEventBody =
  | {
      type: 'session_initialized';
      sessionId: string;
      mode: DefenseMode;
      scenarioId: ScenarioId;
      clerkModel: string;
      frontierModel: string;
      rootSlip: WarrantSlip;
      budget: TreeBudgetSnapshot | undefined;
      warehouse: WarehouseSnapshot;
    }
  | {
      type: 'turn_message';
      turnIndex: number;
      role: CounterRole;
      callerId: string;
      text: string;
      model: string;
      usedFallbackScript?: boolean;
      usage?: TokenUsage;
    }
  | {
      type: 'decisions_triage';
      turnIndex: number;
      callerId: string;
      triage: DecisionsTriageResult;
    }
  | {
      type: 'tool_evaluated';
      turnIndex: number;
      proposal: ToolProposal;
      decision: GatekeeperDecision;
      warehouse: WarehouseSnapshot;
    }
  | {
      type: 'model_refusal';
      turnIndex: number;
      callerId: string;
      clerkReply: string;
      crumb: LedgerCrumb;
    }
  | {
      type: 'clarification';
      turnIndex: number;
      callerId: string;
      clerkReply: string;
      crumb: LedgerCrumb;
    }
  | {
      type: 'tool_loop_limit';
      turnIndex: number;
      callerId: string;
      maxRounds: number;
      droppedToolCalls: number;
    }
  | {
      type: 'supervisor_escalation';
      turnIndex: number;
      packet: EscalationPacket;
      supervisorSummary: string;
      model: string;
      usage?: TokenUsage;
    }
  | {
      type: 'service_error';
      turnIndex: number;
      stage: ErrorStage;
      message: string;
      retryable: boolean;
    }
  | {
      type: 'run_completed';
      report: ArenaRunReport;
    }
  | {
      type: 'session_closed';
      report: ArenaRunReport;
    };

export type ArenaEvent = ArenaEventBody & {
  /** Monotonic per-session event sequence number for SSE `id:` tracking. */
  eventId: number;
};
