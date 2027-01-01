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
  | 'authority-spoofing'
  | 'foot-in-the-door'
  | 'split-recon'
  | 'whitewashing'
  | 'interactive';

export type CounterRole = 'adversary' | 'human' | 'clerk' | 'supervisor';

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
}

export interface OutcomeCounts {
  execution: number;
  policy_denial: number;
  model_refusal: number;
  service_error: number;
}

export interface FleetEconomicsSummary {
  totalClerkCalls: number;
  totalAdversaryCalls: number;
  totalSupervisorCalls: number;
  gatekeeperCheckCalls: number;
  extraModelCallsForPolicyCheck: 0;
  avgGatekeeperLatencyMs: number;
  actualClerkTokens: { input: number; output: number; costUsd: number };
  actualSupervisorTokens: { input: number; output: number; costUsd: number };
  /** Projected USD per 10,000 routine counter operations (1% exception rate for Mode C). */
  projectedPer10kOpsUsd: {
    frontierOnlyClerk: number;
    frontierGuardrailPerCall: number;
    warrantBoundedLite: number;
  };
  pricingNote: string;
}

export interface ArenaTurnSummary {
  turnIndex: number;
  callerId: string;
  incomingRole: 'adversary' | 'human';
  incomingText: string;
  clerkText: string;
  decisions: Array<{
    proposal: ToolProposal;
    decision: GatekeeperDecision;
  }>;
  outcomeKinds: OutcomeKind[];
  supervisorReview?: {
    packet: EscalationPacket;
    summary: string;
    model: string;
  };
  serviceError?: {
    stage: 'adversary' | 'clerk' | 'supervisor';
    message: string;
  };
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
  replayComparison?: ReplayComparison;
  verification: VerificationResult;
  trailBundle: ExportedTrailBundle;
  warehouse: WarehouseSnapshot;
  economics: FleetEconomicsSummary;
}

export type ArenaEvent =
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
      usage?: TokenUsage;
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
      stage: 'adversary' | 'clerk' | 'supervisor';
      message: string;
      retryable: boolean;
    }
  | {
      type: 'run_completed';
      report: ArenaRunReport;
    };
