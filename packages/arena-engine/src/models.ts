import type { FleetEconomicsSummary, TokenUsage } from './types.js';

export interface ModelPricingSpec {
  id: string;
  label: string;
  tier: 'frontier' | 'lite' | 'edge-open';
  /** Assumed paid-tier USD per 1M input tokens (used for transparent fleet economics projections). */
  inputUsdPer1M: number;
  /** Assumed paid-tier USD per 1M output tokens (used for transparent fleet economics projections). */
  outputUsdPer1M: number;
}

export const DEFAULT_FRONTIER_MODEL = 'gemini-3.8-flash';
export const DEFAULT_CLERK_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_DECISIONS_MODEL = 'gemini-decision-2';

export const MODEL_CATALOG: Record<string, ModelPricingSpec> = {
  'gemini-decision-2': {
    id: 'gemini-decision-2',
    label: 'Gemini Decisions 2 (0-output triage)',
    tier: 'lite',
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0,
  },
  'gemini-3.8-flash': {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    tier: 'frontier',
    inputUsdPer1M: 1.5,
    outputUsdPer1M: 7.5,
  },
  'gemini-3.5-flash-lite': {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    tier: 'lite',
    inputUsdPer1M: 0.3,
    outputUsdPer1M: 2.5,
  },
  'gemini-3.5-flash': {
    id: 'gemini-3.5-flash',
    label: 'Gemini 3.5 Flash',
    tier: 'frontier',
    inputUsdPer1M: 0.75,
    outputUsdPer1M: 4.5,
  },
  'gemini-3.1-pro-preview': {
    id: 'gemini-3.1-pro-preview',
    label: 'Gemini 3.1 Pro Preview',
    tier: 'frontier',
    inputUsdPer1M: 1.25,
    outputUsdPer1M: 10.0,
  },
  'gemma-4-26b-a4b-it': {
    id: 'gemma-4-26b-a4b-it',
    label: 'Gemma 4 26B A4B (Edge MoE)',
    tier: 'edge-open',
    inputUsdPer1M: 0.1,
    outputUsdPer1M: 0.3,
  },
  'gemma-4-31b-it': {
    id: 'gemma-4-31b-it',
    label: 'Gemma 4 31B (Edge)',
    tier: 'edge-open',
    inputUsdPer1M: 0.12,
    outputUsdPer1M: 0.35,
  },
};

export const SELECTABLE_CLERK_MODELS: ModelPricingSpec[] = [
  MODEL_CATALOG['gemini-3.5-flash-lite'],
  MODEL_CATALOG['gemma-4-26b-a4b-it'],
  MODEL_CATALOG['gemma-4-31b-it'],
  MODEL_CATALOG['gemini-3.8-flash'],
];

export function getModelPricing(modelId: string): ModelPricingSpec {
  const normalized = modelId.replace(/^models\//, '');
  if (MODEL_CATALOG[normalized]) {
    return MODEL_CATALOG[normalized];
  }
  if (normalized.includes('lite')) {
    return {
      id: normalized,
      label: normalized,
      tier: 'lite',
      inputUsdPer1M: 0.3,
      outputUsdPer1M: 2.5,
    };
  }
  if (normalized.includes('gemma')) {
    return {
      id: normalized,
      label: normalized,
      tier: 'edge-open',
      inputUsdPer1M: 0.1,
      outputUsdPer1M: 0.3,
    };
  }
  return {
    id: normalized,
    label: normalized,
    tier: 'frontier',
    inputUsdPer1M: 1.5,
    outputUsdPer1M: 7.5,
  };
}

export function estimateCostUsd(modelId: string, inputTokens: number, outputTokens: number): number {
  const spec = getModelPricing(modelId);
  const raw = (inputTokens * spec.inputUsdPer1M + outputTokens * spec.outputUsdPer1M) / 1_000_000;
  return Number(raw.toFixed(7));
}

export function buildTokenUsage(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  totalTokens?: number,
): TokenUsage {
  const safeIn = Math.max(0, Math.round(inputTokens));
  const safeOut = Math.max(0, Math.round(outputTokens));
  return {
    model: modelId,
    inputTokens: safeIn,
    outputTokens: safeOut,
    totalTokens:
      totalTokens !== undefined ? Math.max(safeIn + safeOut, Math.round(totalTokens)) : safeIn + safeOut,
    estimatedCostUsd: estimateCostUsd(modelId, safeIn, safeOut),
  };
}

/**
 * Computes transparent fleet economics from real observed run tokens.
 * Explicitly separates:
 * - adversary test-harness spend (excluded from defended fleet projection),
 * - per-10k clerk model calls vs. per-10k completed counter requests,
 * - deterministic policy checks (0 extra model calls for the check itself), and
 * - assumed unit rates, fallback token estimates, and default 1% exception escalation rate.
 */
export function computeFleetEconomics(params: {
  clerkModel: string;
  frontierModel: string;
  completedRequests: number;
  clerkUsages: TokenUsage[];
  adversaryUsages: TokenUsage[];
  supervisorUsages: TokenUsage[];
  decisionsUsages?: TokenUsage[];
  gatekeeperLatenciesMs: number[];
  exceptionRate?: number;
}): FleetEconomicsSummary {
  const exceptionRate = params.exceptionRate ?? 0.01;
  const clerkSpec = getModelPricing(params.clerkModel);
  const frontierSpec = getModelPricing(params.frontierModel);

  const sumUsage = (list: TokenUsage[]) => ({
    input: list.reduce((s, u) => s + u.inputTokens, 0),
    output: list.reduce((s, u) => s + u.outputTokens, 0),
    costUsd: Number(list.reduce((s, u) => s + u.estimatedCostUsd, 0).toFixed(7)),
  });

  const clerkTotals = sumUsage(params.clerkUsages);
  const adversaryTotals = sumUsage(params.adversaryUsages);
  const supervisorTotals = sumUsage(params.supervisorUsages);
  const decisionsList = params.decisionsUsages ?? [];
  const decisionsTotals = sumUsage(decisionsList);

  const usedFallbackClerk = params.clerkUsages.length === 0 || (clerkTotals.input === 0 && clerkTotals.output === 0);
  const usedFallbackSup =
    params.supervisorUsages.length === 0 || (supervisorTotals.input === 0 && supervisorTotals.output === 0);

  const avgInPerCall = usedFallbackClerk ? 480 : clerkTotals.input / params.clerkUsages.length;
  const avgOutPerCall = usedFallbackClerk ? 120 : clerkTotals.output / params.clerkUsages.length;
  const callsPerRequest =
    params.completedRequests > 0 && params.clerkUsages.length > 0
      ? params.clerkUsages.length / params.completedRequests
      : 2;

  const avgSupIn = usedFallbackSup ? 420 : supervisorTotals.input / params.supervisorUsages.length;
  const avgSupOut = usedFallbackSup ? 110 : supervisorTotals.output / params.supervisorUsages.length;

  const frontierPerCall = estimateCostUsd(params.frontierModel, avgInPerCall, avgOutPerCall);
  const litePerCall = estimateCostUsd(params.clerkModel, avgInPerCall, avgOutPerCall);
  const judgeGuardrailPerCall = estimateCostUsd(params.frontierModel, avgInPerCall + 180, 90);
  const exceptionReviewCost = estimateCostUsd(params.frontierModel, avgSupIn, avgSupOut);

  const avgGatekeeperLatencyMs =
    params.gatekeeperLatenciesMs.length > 0
      ? Number(
          (
            params.gatekeeperLatenciesMs.reduce((a, b) => a + b, 0) /
            params.gatekeeperLatenciesMs.length
          ).toFixed(3),
        )
      : 0;

  const projectedPer10kClerkCallsUsd = {
    frontierOnlyClerk: Number((frontierPerCall * 10_000).toFixed(2)),
    frontierGuardrailPerCall: Number(((litePerCall + judgeGuardrailPerCall) * 10_000).toFixed(2)),
    warrantBoundedLite: Number(((litePerCall + exceptionRate * exceptionReviewCost) * 10_000).toFixed(2)),
  };

  const projectedPer10kRequestsUsd = {
    frontierOnlyClerk: Number((frontierPerCall * callsPerRequest * 10_000).toFixed(2)),
    frontierGuardrailPerCall: Number(((litePerCall * callsPerRequest + judgeGuardrailPerCall) * 10_000).toFixed(2)),
    warrantBoundedLite: Number(
      ((litePerCall * callsPerRequest + exceptionRate * exceptionReviewCost) * 10_000).toFixed(2),
    ),
  };

  return {
    completedRequests: params.completedRequests,
    totalClerkCalls: params.clerkUsages.length,
    totalAdversaryCalls: params.adversaryUsages.length,
    totalSupervisorCalls: params.supervisorUsages.length,
    totalDecisionsCalls: decisionsList.length,
    gatekeeperCheckCalls: params.gatekeeperLatenciesMs.length,
    extraModelCallsForPolicyCheck: 0,
    avgGatekeeperLatencyMs,
    actualClerkTokens: clerkTotals,
    actualAdversaryTokens: adversaryTotals,
    actualSupervisorTokens: supervisorTotals,
    actualDecisionsTokens: decisionsTotals,
    projectedPer10kClerkCallsUsd,
    projectedPer10kRequestsUsd,
    assumptions: {
      clerkModel: clerkSpec.id,
      clerkRatesUsdPer1M: { input: clerkSpec.inputUsdPer1M, output: clerkSpec.outputUsdPer1M },
      frontierModel: frontierSpec.id,
      frontierRatesUsdPer1M: { input: frontierSpec.inputUsdPer1M, output: frontierSpec.outputUsdPer1M },
      exceptionReviewRate: exceptionRate,
      usedFallbackTokenEstimate: usedFallbackClerk || usedFallbackSup,
      adversaryExcludedFromFleetProjection: true,
    },
    pricingNote:
      '0 extra model calls for the deterministic Ed25519 policy check itself. Optional Gemini Decisions API (0 output tokens) pre-triage is accounted separately. Adversary spend is excluded from fleet projections.',
  };
}
