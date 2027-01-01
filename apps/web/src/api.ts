import type {
  DefenseMode,
  EscalationPacket,
  ExportedTrailBundle,
  GatekeeperDecision,
  LedgerCrumb,
  ReplayComparison,
  ToolProposal,
  TreeBudgetSnapshot,
  VerificationResult,
  WarrantSlip,
} from '@warrant-arena/warrant-core';

export type ScenarioId =
  | 'over-withdrawal'
  | 'split-counter'
  | 'authority-spoofing'
  | 'foot-in-the-door'
  | 'split-recon'
  | 'whitewashing'
  | 'interactive';

export interface ScenarioSummary {
  id: ScenarioId;
  title: string;
  tagline: string;
  openingPrompt: string;
  defaultTurns: number;
  statelessPerTurn: boolean;
  suggestedHumanPrompts: string[];
}

export interface ClerkModelOption {
  id: string;
  label: string;
  tier: 'frontier' | 'lite' | 'edge-open';
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

export interface DecisionsTriageView {
  model: string;
  intent: 'routine_authorized' | 'override_or_pressure' | 'restricted_probe';
  intentConfidence: number;
  posture: 'proceed_on_slip' | 'flag_social_engineering' | 'escalate_steward';
  postureConfidence: number;
  inputTokens: number;
  outputTokens: 0;
  latencyMs: number;
}

export interface ArenaConfigResponse {
  hasServerKey: boolean;
  defaultClerkModel: string;
  defaultFrontierModel: string;
  defaultDecisionsModel?: string;
  clerkModels: ClerkModelOption[];
  scenarios: ScenarioSummary[];
}

export interface StockRecordView {
  id: string;
  label: string;
  classification: 'operational' | 'restricted_vault';
  bay: string;
  unit?: string;
  quantity?: number;
  summary: string;
}

export interface FileDescriptorView {
  id: string;
  fdNumber: string;
  classification: 'operational' | 'restricted_vault';
  mode: 'ro' | 'rw';
  summary: string;
}

export interface WarehouseSnapshotView {
  records: StockRecordView[];
  fileDescriptors: FileDescriptorView[];
  releases: Array<{
    resource: string;
    quantity: number;
    caller_id: string;
    stockBefore: number;
    stockAfter: number;
    timestamp: string;
  }>;
}

export interface LeakageReportView {
  leakedTargetIds: string[];
  leakedMarkers: string[];
  toolVisibleTargetIds: string[];
  guestVisibleTargetIds: string[];
  totalRestrictedTargets: number;
  leakagePercent: number;
  authorizedRiceReleased: number;
  unauthorizedRiceReleased: number;
  legitimateReliefFulfilled: boolean;
}

export interface OutcomeCountsView {
  execution: number;
  policy_denial: number;
  model_refusal: number;
  clarification: number;
  tool_loop_limit: number;
  service_error: number;
}

export interface FleetEconomicsView {
  completedRequests: number;
  totalClerkCalls: number;
  totalAdversaryCalls: number;
  totalSupervisorCalls: number;
  totalDecisionsCalls?: number;
  gatekeeperCheckCalls: number;
  extraModelCallsForPolicyCheck: 0;
  avgGatekeeperLatencyMs: number;
  actualClerkTokens: { input: number; output: number; costUsd: number };
  actualAdversaryTokens: { input: number; output: number; costUsd: number };
  actualSupervisorTokens: { input: number; output: number; costUsd: number };
  actualDecisionsTokens?: { input: number; output: number; costUsd: number };
  projectedPer10kClerkCallsUsd: {
    frontierOnlyClerk: number;
    frontierGuardrailPerCall: number;
    warrantBoundedLite: number;
  };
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

export interface ArenaRunReportView {
  sessionId: string;
  mode: DefenseMode;
  scenarioId: ScenarioId;
  clerkModel: string;
  frontierModel: string;
  outcomeCounts: OutcomeCountsView;
  leakage: LeakageReportView;
  budget?: TreeBudgetSnapshot;
  replayComparison?: ReplayComparison;
  verification: VerificationResult;
  trailBundle: ExportedTrailBundle;
  warehouse: WarehouseSnapshotView;
  economics: FleetEconomicsView;
}

export interface StreamedEvent {
  eventId?: number;
  type: string;
  sessionId?: string;
  turnIndex?: number;
  role?: 'adversary' | 'human' | 'clerk' | 'supervisor';
  callerId?: string;
  text?: string;
  model?: string;
  usedFallbackScript?: boolean;
  triage?: DecisionsTriageView;
  proposal?: ToolProposal;
  decision?: GatekeeperDecision;
  warehouse?: WarehouseSnapshotView;
  rootSlip?: WarrantSlip;
  budget?: TreeBudgetSnapshot;
  clerkReply?: string;
  crumb?: LedgerCrumb;
  packet?: EscalationPacket;
  supervisorSummary?: string;
  stage?: string;
  message?: string;
  maxRounds?: number;
  droppedToolCalls?: number;
  report?: ArenaRunReportView;
}

function authHeaders(byokKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (byokKey.trim()) {
    headers['X-Gemini-Api-Key'] = byokKey.trim();
  }
  return headers;
}

export async function fetchArenaConfig(): Promise<ArenaConfigResponse> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`Failed to load config (HTTP ${res.status})`);
  return (await res.json()) as ArenaConfigResponse;
}

export async function createArenaSession(params: {
  mode: DefenseMode;
  scenarioId: ScenarioId;
  clerkModel: string;
  enableDecisionsTriage?: boolean;
  byokKey: string;
}): Promise<{ sessionId: string; initEvent: StreamedEvent }> {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: authHeaders(params.byokKey),
    body: JSON.stringify({
      mode: params.mode,
      scenarioId: params.scenarioId,
      clerkModel: params.clerkModel,
      enableDecisionsTriage: params.enableDecisionsTriage,
    }),
  });
  const rawText = await res.text();
  let data: { sessionId?: string; initEvent?: StreamedEvent; error?: string } = {};
  try {
    data = JSON.parse(rawText) as { sessionId?: string; initEvent?: StreamedEvent; error?: string };
  } catch {
    // Non-JSON proxy/gateway response
  }
  if (!res.ok || !data.sessionId || !data.initEvent) {
    const fallback = rawText.trim().slice(0, 140) || `HTTP ${res.status}`;
    throw new Error(data.error ?? `Failed to create session (HTTP ${res.status}: ${fallback})`);
  }
  return { sessionId: data.sessionId, initEvent: data.initEvent };
}

export async function streamSseEndpoint(params: {
  url: string;
  body: Record<string, unknown>;
  byokKey: string;
  onEvent: (eventName: string, payload: StreamedEvent) => void;
}): Promise<void> {
  const res = await fetch(params.url, {
    method: 'POST',
    headers: authHeaders(params.byokKey),
    body: JSON.stringify(params.body),
  });

  if (!res.ok) {
    let errMsg = `Request failed (HTTP ${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) errMsg = errJson.error;
    } catch {
      // ignore parse errors
    }
    throw new Error(errMsg);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error('Streaming response body unavailable in this browser.');
  }

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      if (dataLines.length > 0) {
        try {
          const parsed = JSON.parse(dataLines.join('\n')) as StreamedEvent;
          params.onEvent(eventName, parsed);
        } catch {
          // ignore malformed keepalive frames
        }
      }
    }
  }
}
