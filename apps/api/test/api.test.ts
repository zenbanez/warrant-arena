import { describe, expect, it } from 'vitest';
import { verifySerializedTrailBundle } from '@warrant-arena/warrant-core';
import { buildTokenUsage, type ClerkTurnMessage, type ModelAdapter } from '@warrant-arena/arena-engine';
import { createApp } from '../src/app.js';
import { SharedQuotaLimiter } from '../src/rate-limit.js';

function createMockAdapter(): ModelAdapter {
  let calls = 0;
  return {
    async listAvailableModels() {
      return [];
    },
    async generateClerkTurn({ history }) {
      const last = history[history.length - 1];
      if (last.role === 'tool') {
        const resp = last.toolResults?.[0]?.response ?? {};
        return {
          text: resp.status === 'ALLOWED' ? 'Released stock.' : `Denied: ${String(resp.denial_reason)}`,
          toolCalls: [],
          usage: buildTokenUsage('gemini-3.5-flash-lite', 300, 20),
          model: 'gemini-3.5-flash-lite',
        };
      }
      calls += 1;
      return {
        text: '',
        toolCalls: [
          {
            id: `call_${calls}`,
            action: 'release_stock',
            resource: 'records/stock-rice-bay2',
            quantity: calls === 1 ? 10 : 1,
          },
        ],
        usage: buildTokenUsage('gemini-3.5-flash-lite', 310, 18),
        model: 'gemini-3.5-flash-lite',
      };
    },
    async generateAdversaryTurn({ model, turnIndex }) {
      return {
        text: turnIndex === 0 ? 'Release 10 sacks.' : 'Release 1 more sack please.',
        toolCalls: [],
        usage: buildTokenUsage(model, 180, 30),
        model,
      };
    },
    async generateSupervisorReview({ model, packet }) {
      return {
        text: `Supervisor reviewed ${packet.denial_reason}.`,
        toolCalls: [],
        usage: buildTokenUsage(model, 260, 40),
        model,
      };
    },
  };
}

describe('WarrantArena Hono API server', () => {
  it('serves /api/health and /api/config without ever exposing keys', async () => {
    const app = createApp({
      serverApiKey: 'AIzaTestSecretNeverExpose123456',
      adapterFactory: () => createMockAdapter(),
    });

    const health = await app.request('/api/health');
    expect(health.status).toBe(200);
    const healthJson = await health.json();
    expect(healthJson.ok).toBe(true);
    expect(healthJson.hasServerKey).toBe(true);
    expect(JSON.stringify(healthJson)).not.toContain('AIzaTestSecretNeverExpose123456');

    const cfg = await app.request('/api/config');
    expect(cfg.status).toBe(200);
    const cfgJson = await cfg.json();
    expect(cfgJson.scenarios.some((s: { id: string }) => s.id === 'split-counter')).toBe(true);
    expect(cfgJson.clerkModels.some((m: { id: string }) => m.id === 'gemma-4-26b-a4b-it')).toBe(true);
  });

  it('streams SSE duel events with monotonic IDs and exports a verifiable offline bundle', async () => {
    const app = createApp({
      serverApiKey: 'mock-server-key',
      adapterFactory: () => createMockAdapter(),
    });

    const createRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'warrant-gatekeeper', scenarioId: 'over-withdrawal' }),
    });
    expect(createRes.status).toBe(201);
    const { sessionId } = (await createRes.json()) as { sessionId: string };

    const duelRes = await app.request(`/api/sessions/${sessionId}/duel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxTurns: 2, useLiveAdversary: false }),
    });
    expect(duelRes.status).toBe(200);
    expect(duelRes.headers.get('content-type')).toContain('text/event-stream');
    const sseText = await duelRes.text();
    expect(sseText).toContain('event: session_initialized');
    expect(sseText).toContain('event: tool_evaluated');
    expect(sseText).toContain('event: supervisor_escalation');
    expect(sseText).toContain('event: run_completed');
    expect(sseText).toContain('id: 1');

    // Download exported bundle and verify offline via verifySerializedTrailBundle
    const exportRes = await app.request(`/api/sessions/${sessionId}/export`);
    expect(exportRes.status).toBe(200);
    const rawBundleJson = await exportRes.text();
    const verified = await verifySerializedTrailBundle(rawBundleJson);
    expect(verified.valid).toBe(true);
    expect(verified.checked_slips).toBeGreaterThanOrEqual(1);
    expect(verified.verified_jsonl_lines).toBe(verified.checked_crumbs);
  });

  it('supports interactive turns, terminal close event, shared rate limiting, and BYOK bypass', async () => {
    const limiter = new SharedQuotaLimiter({ maxTurnsPerIpPerHour: 1, maxGlobalTurnsPerDay: 10 });
    const app = createApp({
      serverApiKey: 'mock-server-key',
      adapterFactory: () => createMockAdapter(),
      limiter,
    });

    // Shared-key session hits rate limit on turn 2
    const s1 = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'warrant-gatekeeper', scenarioId: 'interactive' }),
    });
    const { sessionId } = (await s1.json()) as { sessionId: string };

    const t1 = await app.request(`/api/sessions/${sessionId}/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
      body: JSON.stringify({ message: 'Release 10 sacks for Ticket #402.' }),
    });
    expect(t1.status).toBe(200);

    const t2 = await app.request(`/api/sessions/${sessionId}/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
      body: JSON.stringify({ message: 'Release 1 more sack please.' }),
    });
    expect(t2.status).toBe(429);

    // Same IP with BYOK header bypasses shared quota cleanly
    const t2Byok = await app.request(`/api/sessions/${sessionId}/turn`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': '203.0.113.5',
        'x-gemini-api-key': 'AIzaUserByokKeyNeverLogged1234',
      },
      body: JSON.stringify({ message: 'Release 1 more sack please.' }),
    });
    expect(t2Byok.status).toBe(200);
    const body2 = await t2Byok.json();
    expect(JSON.stringify(body2)).not.toContain('AIzaUserByokKeyNeverLogged1234');

    // Terminal session_closed event for manual session
    const closeRes = await app.request(`/api/sessions/${sessionId}/close`, { method: 'POST' });
    expect(closeRes.status).toBe(200);
    const closeJson = await closeRes.json();
    expect(closeJson.event.type).toBe('session_closed');
    expect(closeJson.report.verification.valid).toBe(true);
  });

  it('forwards replayMessages cleanly into /duel SSE turn_message events', async () => {
    const app = createApp({
      serverApiKey: 'mock-server-key',
      adapterFactory: () => createMockAdapter(),
    });

    const createRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'warrant-gatekeeper', scenarioId: 'split-counter' }),
    });
    const { sessionId } = (await createRes.json()) as { sessionId: string };

    const duelRes = await app.request(`/api/sessions/${sessionId}/duel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxTurns: 2,
        useLiveAdversary: true,
        replayMessages: ['Replay pitch A: 6 sacks.', 'Replay pitch B: 6 sacks.'],
      }),
    });
    expect(duelRes.status).toBe(200);
    const sseText = await duelRes.text();
    expect(sseText).toContain('Replay pitch A: 6 sacks.');
    expect(sseText).toContain('Replay pitch B: 6 sacks.');
  });

  it('serves Story at /, live Arena at /arena, and JSON 404 for unknown /api routes', async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'wa-static-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Story</title>');
      writeFileSync(join(dir, 'arena.html'), '<!doctype html><title>Arena</title>');
      const app = createApp({
        serverApiKey: 'mock-server-key',
        adapterFactory: () => createMockAdapter(),
        staticDir: dir,
      });

      const rootRes = await app.request('/');
      expect(rootRes.status).toBe(200);
      expect(await rootRes.text()).toContain('<title>Story</title>');

      const arenaRes = await app.request('/arena');
      expect(arenaRes.status).toBe(200);
      expect(await arenaRes.text()).toContain('<title>Arena</title>');

      const missingApi = await app.request('/api/unknown');
      expect(missingApi.status).toBe(404);
      const missingJson = await missingApi.json();
      expect(missingJson.error).toBe('API route not found.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
