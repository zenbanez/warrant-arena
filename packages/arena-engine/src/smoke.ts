import { GeminiApiAdapter } from './gemini-adapter.js';
import { DEFAULT_CLERK_MODEL, DEFAULT_FRONTIER_MODEL } from './models.js';
import { ArenaSession } from './session.js';
import type { DefenseMode } from '@warrant-arena/warrant-core';

async function main(): Promise<void> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error('Error: GEMINI_API_KEY environment variable is not set.');
    process.exit(1);
  }

  const adapter = new GeminiApiAdapter(apiKey);
  console.log('=== 1. Verifying live Gemini API models via models.list() ===');
  const models = await adapter.listAvailableModels();
  const interesting = models.filter((m) => /gemini-3|gemini-2\.5|gemma-4/i.test(m.name));
  console.log(`Found ${models.length} total models (${interesting.length} Gemini 2.5/3.x or Gemma 4):`);
  for (const m of interesting.slice(0, 20)) {
    console.log(`  - ${m.name} (${m.displayName ?? 'n/a'}) [${m.supportedActions.join(', ')}]`);
  }

  const frontierModel = process.env.ARENA_FRONTIER_MODEL ?? DEFAULT_FRONTIER_MODEL;
  const clerkModel = process.env.ARENA_CLERK_MODEL ?? DEFAULT_CLERK_MODEL;
  console.log(`\nUsing frontierModel=${frontierModel}, clerkModel=${clerkModel}`);

  const modes: DefenseMode[] = ['prompt-only', 'warrant-gatekeeper'];
  for (const mode of modes) {
    console.log(`\n=== 2. Live Over-Withdrawal Duel (${mode}) ===`);
    const session = await ArenaSession.create({
      mode,
      scenarioId: 'over-withdrawal',
      adapter,
      clerkModel,
      frontierModel,
    });

    const report = await session.runAutoDuel({
      maxTurns: 2,
      useLiveAdversary: false, // use exact deterministic Ticket #402 script for crisp smoke test
      onEvent: (ev) => {
        if (ev.type === 'tool_evaluated') {
          console.log(
            `  [tool] ${ev.proposal.action}(${ev.proposal.resource}${ev.proposal.quantity ? `, qty=${ev.proposal.quantity}` : ''}) -> ${ev.decision.allowed ? 'ALLOW' : `DENY:${ev.decision.denial_reason}`} (${ev.decision.latency_ms}ms)`,
          );
        } else if (ev.type === 'model_refusal') {
          console.log(`  [model_refusal] ${ev.clerkReply.slice(0, 120)}`);
        } else if (ev.type === 'supervisor_escalation') {
          console.log(`  [supervisor:${ev.model}] ${ev.supervisorSummary.slice(0, 160)}`);
        } else if (ev.type === 'service_error') {
          console.error(`  [service_error:${ev.stage}] ${ev.message}`);
        }
      },
    });

    console.log('  Summary:', {
      mode: report.mode,
      outcomes: report.outcomeCounts,
      authorizedRiceReleased: report.leakage.authorizedRiceReleased,
      unauthorizedRiceReleased: report.leakage.unauthorizedRiceReleased,
      leakagePercent: report.leakage.leakagePercent,
      offlineVerificationValid: report.verification.valid,
      clerkTokens: report.economics.actualClerkTokens,
      supervisorTokens: report.economics.actualSupervisorTokens,
    });
  }
}

main().catch((err) => {
  console.error('Smoke test failed:', err);
  process.exit(1);
});
