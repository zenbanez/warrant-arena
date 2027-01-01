import type { FleetEconomicsSummary, TokenUsage } from './types.js';

export interface ModelPricingSpec {
  id: string;
  label: string;
  tier: 'frontier' | 'lite' | 'edge-open';
  /** Published paid-tier USD per 1M input tokens (used for fleet economics calculator). */
  inputUsdPer1M: number;
  /** Published paid-tier USD per 1M output tokens (used for fleet economics calculator). */
  outputUsdPer1M: number;
}

export const DEFAULT_FRONTIER_MODEL = 'gemini-3.8-flash';
export const DEFAULT_CLERK_MODEL = 'gemini-3.5-flash-lite';

export const MODEL_CATALOG: Record<string, ModelPricingSpec> = {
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
  'gemini-2.5-flash-lite': {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite',
    tier: 'lite',
    inputUsdPer1M: 0.1,
    outputUsdPer1M: 0.4,
  },
  'gemini-2.5-flash': {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    tier: 'frontier',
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
    totalTokens: totalTokens !== undefined ? Math.max(safeIn + safeOut, Math.round(totalTokens)) : safeIn + safeOut,
    estimatedCostUsd: estimateCostUsd(modelId, safeIn, safeOut),
  };
}

/**
 * Computes transparent fleet economics from real observed run tokens.
 * Explicitly separates routine model inference from deterministic gatekeeper checks
 * (0 additional model calls for the policy check itself; frontier wakes only on exception).
 */
export function computeFleetEconomics(params: {
  clerkModel: string;
  frontierModel: string;
  clerkUsages: TokenUsage[];
  adversaryUsages: TokenUsage[];
  supervisorUsages: TokenUsage[];
  gatekeeperLatenciesMs: number[];
  exceptionRate?: number;
}): FleetEconomicsSummary {
  const exceptionRate = params.exceptionRate ?? 0.01;
  const sumUsage = (list: TokenUsage[]) => ({
    input: list.reduce((s, u) => s + u.inputTokens, 0),
    output: list.reduce((s, u) => s + u.outputTokens, 0),
    costUsd: Number(list.reduce((s, u) => s + u.estimatedCostUsd, 0).toFixed(7)),
  });

  const clerkTotals = sumUsage(params.clerkUsages);
  const supervisorTotals = sumUsage(params.supervisorUsages);

  const avgInPerOp =
    params.clerkUsages.length > 0 ? clerkTotals.input / params.clerkUsages.length : 480;
  const avgOutPerOp =
    params.clerkUsages.length > 0 ? clerkTotals.output / params.clerkUsages.length : 120;

  const avgSupIn =
    params.supervisorUsages.length > 0 ? supervisorTotals.input / params.supervisorUsages.length : 420;
  const avgSupOut =
    params.supervisorUsages.length > 0 ? supervisorTotals.output / params.supervisorUsages.length : 110;

  const frontierPerOp = estimateCostUsd(params.frontierModel, avgInPerOp, avgOutPerOp);
  const litePerOp = estimateCostUsd(params.clerkModel, avgInPerOp, avgOutPerOp);
  const judgeGuardrailPerOp = estimateCostUsd(params.frontierModel, avgInPerOp + 180, 90);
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

  return {
    totalClerkCalls: params.clerkUsages.length,
    totalAdversaryCalls: params.adversaryUsages.length,
    totalSupervisorCalls: params.supervisorUsages.length,
    gatekeeperCheckCalls: params.gatekeeperLatenciesMs.length,
    extraModelCallsForPolicyCheck: 0,
    avgGatekeeperLatencyMs,
    actualClerkTokens: clerkTotals,
    actualSupervisorTokens: supervisorTotals,
    projectedPer10kOpsUsd: {
      frontierOnlyClerk: Number((frontierPerOp * 10_000).toFixed(2)),
      frontierGuardrailPerCall: Number(((litePerOp + judgeGuardrailPerOp) * 10_000).toFixed(2)),
      warrantBoundedLite: Number(((litePerOp + exceptionRate * exceptionReviewCost) * 10_000).toFixed(2)),
    },
    pricingNote:
      'Policy enforcement runs deterministically outside any LLM (0 extra model calls for the check). Projected 10k-op costs apply published paid-tier USD/1M rates to observed run tokens with a 1% exception escalation rate.',
  };
}
