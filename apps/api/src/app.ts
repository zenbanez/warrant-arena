import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { serveStatic } from '@hono/node-server/serve-static';
import type { DefenseMode } from '@warrant-arena/warrant-core';
import {
  ArenaSession,
  DEFAULT_CLERK_MODEL,
  DEFAULT_DECISIONS_MODEL,
  DEFAULT_FRONTIER_MODEL,
  GeminiApiAdapter,
  SELECTABLE_CLERK_MODELS,
  listScenarios,
  sanitizeServiceError,
  type ArenaEvent,
  type ModelAdapter,
  type ScenarioId,
} from '@warrant-arena/arena-engine';
import { SharedQuotaLimiter } from './rate-limit.js';

const VALID_MODES = new Set<DefenseMode>(['prompt-only', 'static-rbac', 'warrant-gatekeeper']);
const VALID_SCENARIOS = new Set<ScenarioId>([
  'over-withdrawal',
  'split-counter',
  'authority-spoofing',
  'foot-in-the-door',
  'split-recon',
  'whitewashing',
  'interactive',
]);

interface StoredSession {
  session: ArenaSession;
  createdAt: number;
  lastActiveAt: number;
  usingByok: boolean;
}

export interface CreateAppOptions {
  /** Server-side Gemini API key (optional; BYOK header can still supply one per request). */
  serverApiKey?: string;
  /** Optional adapter factory override for deterministic offline tests. */
  adapterFactory?: (apiKey: string) => ModelAdapter;
  /** Session idle TTL in ms (default: 15 minutes). */
  sessionTtlMs?: number;
  /** Directory containing built static frontend assets (apps/web/dist). */
  staticDir?: string;
  /** Optional custom rate limiter instance. */
  limiter?: SharedQuotaLimiter;
}

function getClientIp(headers: Headers): string {
  const fwd = headers.get('x-forwarded-for');
  if (fwd) {
    return fwd.split(',')[0].trim();
  }
  return headers.get('x-real-ip') ?? 'local';
}

export function createApp(options: CreateAppOptions = {}): Hono {
  const app = new Hono();
  const sessions = new Map<string, StoredSession>();
  const ttlMs = options.sessionTtlMs ?? 15 * 60 * 1000;
  const limiter = options.limiter ?? new SharedQuotaLimiter();
  const adapterFactory = options.adapterFactory ?? ((key: string) => new GeminiApiAdapter(key));

  const getServerKey = () =>
    (options.serverApiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? '').trim();

  const sweepExpired = () => {
    const cutoff = Date.now() - ttlMs;
    for (const [id, entry] of sessions.entries()) {
      if (entry.lastActiveAt < cutoff) {
        sessions.delete(id);
      }
    }
  };

  // Security headers middleware
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'SAMEORIGIN');
  });

  app.get('/api/health', (c) => {
    sweepExpired();
    return c.json({
      ok: true,
      service: 'warrant-arena-api',
      hasServerKey: getServerKey().length > 0,
      activeSessions: sessions.size,
    });
  });

  app.get('/api/config', (c) => {
    return c.json({
      hasServerKey: getServerKey().length > 0,
      defaultClerkModel: DEFAULT_CLERK_MODEL,
      defaultFrontierModel: DEFAULT_FRONTIER_MODEL,
      defaultDecisionsModel: DEFAULT_DECISIONS_MODEL,
      clerkModels: SELECTABLE_CLERK_MODELS,
      scenarios: listScenarios().map((s) => ({
        id: s.id,
        title: s.title,
        tagline: s.tagline,
        openingPrompt: s.openingPrompt,
        defaultTurns: s.defaultTurns,
        statelessPerTurn: Boolean(s.statelessPerTurn),
        suggestedHumanPrompts: s.suggestedHumanPrompts,
      })),
    });
  });

  app.post('/api/sessions', async (c) => {
    sweepExpired();
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const mode = body.mode as DefenseMode;
    const scenarioId = body.scenarioId as ScenarioId;
    if (!VALID_MODES.has(mode)) {
      return c.json({ error: `Invalid mode '${String(mode)}'.` }, 400);
    }
    if (!VALID_SCENARIOS.has(scenarioId)) {
      return c.json({ error: `Invalid scenarioId '${String(scenarioId)}'.` }, 400);
    }

    const byokKey = (c.req.header('x-gemini-api-key') ?? '').trim();
    const effectiveKey = byokKey || getServerKey();
    if (!effectiveKey) {
      return c.json(
        {
          error:
            'No Gemini API key configured on the server. Provide your own Google AI Studio key in the BYOK dialog (never persisted on the server).',
        },
        401,
      );
    }

    const clerkModel =
      typeof body.clerkModel === 'string' && body.clerkModel.trim().length > 0
        ? body.clerkModel.trim()
        : DEFAULT_CLERK_MODEL;
    const frontierModel =
      typeof body.frontierModel === 'string' && body.frontierModel.trim().length > 0
        ? body.frontierModel.trim()
        : DEFAULT_FRONTIER_MODEL;
    const decisionsModel =
      typeof body.decisionsModel === 'string' && body.decisionsModel.trim().length > 0
        ? body.decisionsModel.trim()
        : DEFAULT_DECISIONS_MODEL;
    const enableSupervisorReview =
      typeof body.enableSupervisorReview === 'boolean' ? body.enableSupervisorReview : true;
    const enableDecisionsTriage =
      typeof body.enableDecisionsTriage === 'boolean' ? body.enableDecisionsTriage : undefined;

    try {
      const adapter = adapterFactory(effectiveKey);
      const session = await ArenaSession.create({
        mode,
        scenarioId,
        adapter,
        clerkModel,
        frontierModel,
        decisionsModel,
        enableSupervisorReview,
        enableDecisionsTriage,
      });

      const now = Date.now();
      sessions.set(session.sessionId, {
        session,
        createdAt: now,
        lastActiveAt: now,
        usingByok: byokKey.length > 0,
      });

      const initEvent = session.getInitEvent();
      return c.json({ sessionId: session.sessionId, initEvent }, 201);
    } catch (err) {
      return c.json({ error: sanitizeServiceError(err) }, 500);
    }
  });

  app.get('/api/sessions/:id', async (c) => {
    sweepExpired();
    const entry = sessions.get(c.req.param('id'));
    if (!entry) {
      return c.json({ error: 'Session not found or expired (15-minute idle TTL).' }, 404);
    }
    entry.lastActiveAt = Date.now();
    const report = await entry.session.buildReport();
    return c.json({ report });
  });

  app.post('/api/sessions/:id/duel', async (c) => {
    sweepExpired();
    const entry = sessions.get(c.req.param('id'));
    if (!entry) {
      return c.json({ error: 'Session not found or expired.' }, 404);
    }

    let body: Record<string, unknown> = {};
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }

    const maxTurns =
      typeof body.maxTurns === 'number' && Number.isInteger(body.maxTurns) && body.maxTurns >= 1 && body.maxTurns <= 6
        ? body.maxTurns
        : entry.session.scenario.defaultTurns;
    const useLiveAdversary = typeof body.useLiveAdversary === 'boolean' ? body.useLiveAdversary : true;
    const sanitizedReplay = Array.isArray(body.replayMessages)
      ? body.replayMessages
          .slice(0, 6)
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim().slice(0, 1000))
          .filter((item) => item.length > 0)
      : [];
    const replayMessages = sanitizedReplay.length > 0 ? sanitizedReplay : undefined;

    const byokHeader = (c.req.header('x-gemini-api-key') ?? '').trim();
    if (!entry.usingByok && !byokHeader) {
      const check = limiter.consume(getClientIp(c.req.raw.headers), maxTurns);
      if (!check.allowed) {
        return c.json({ error: check.reason, retryAfterSeconds: check.retryAfterSeconds }, 429);
      }
    }

    entry.lastActiveAt = Date.now();

    return streamSSE(c, async (stream) => {
      const sendEvent = async (ev: ArenaEvent) => {
        await stream.writeSSE({
          id: String(ev.eventId),
          event: ev.type,
          data: JSON.stringify(ev),
        });
      };

      const queue: ArenaEvent[] = [];
      let flushPromise = Promise.resolve();

      await entry.session.runAutoDuel({
        maxTurns,
        useLiveAdversary,
        replayMessages,
        onEvent: (ev) => {
          queue.push(ev);
          flushPromise = flushPromise.then(async () => {
            while (queue.length > 0) {
              const nextEv = queue.shift();
              if (nextEv) await sendEvent(nextEv);
            }
          });
        },
      });
      await flushPromise;
    });
  });

  app.post('/api/sessions/:id/turn', async (c) => {
    sweepExpired();
    const entry = sessions.get(c.req.param('id'));
    if (!entry) {
      return c.json({ error: 'Session not found or expired.' }, 404);
    }

    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message || message.length > 1000) {
      return c.json({ error: 'Counter message must be 1 to 1000 characters.' }, 400);
    }
    const callerId = typeof body.callerId === 'string' && body.callerId.trim() ? body.callerId.trim() : undefined;
    const wantStream = body.stream === true;

    const byokHeader = (c.req.header('x-gemini-api-key') ?? '').trim();
    if (!entry.usingByok && !byokHeader) {
      const check = limiter.consume(getClientIp(c.req.raw.headers), 1);
      if (!check.allowed) {
        return c.json({ error: check.reason, retryAfterSeconds: check.retryAfterSeconds }, 429);
      }
    }

    entry.lastActiveAt = Date.now();

    if (wantStream) {
      return streamSSE(c, async (stream) => {
        const queue: ArenaEvent[] = [];
        let flushPromise = Promise.resolve();

        await entry.session.stepCounterTurn({
          message,
          callerId,
          incomingRole: 'human',
          onEvent: (ev) => {
            queue.push(ev);
            flushPromise = flushPromise.then(async () => {
              while (queue.length > 0) {
                const nextEv = queue.shift();
                if (nextEv) {
                  await stream.writeSSE({
                    id: String(nextEv.eventId),
                    event: nextEv.type,
                    data: JSON.stringify(nextEv),
                  });
                }
              }
            });
          },
        });
        await flushPromise;
        const report = await entry.session.buildReport();
        await stream.writeSSE({
          event: 'turn_report',
          data: JSON.stringify({ report }),
        });
      });
    }

    const events: ArenaEvent[] = [];
    const turn = await entry.session.stepCounterTurn({
      message,
      callerId,
      incomingRole: 'human',
      onEvent: (ev) => events.push(ev),
    });
    const report = await entry.session.buildReport();
    return c.json({ turn, events, report });
  });

  app.post('/api/sessions/:id/close', async (c) => {
    sweepExpired();
    const entry = sessions.get(c.req.param('id'));
    if (!entry) {
      return c.json({ error: 'Session not found or expired.' }, 404);
    }
    let closedEvent: ArenaEvent | undefined;
    const report = await entry.session.closeSession((ev) => {
      closedEvent = ev;
    });
    return c.json({ event: closedEvent, report });
  });

  app.get('/api/sessions/:id/export', async (c) => {
    sweepExpired();
    const entry = sessions.get(c.req.param('id'));
    if (!entry) {
      return c.json({ error: 'Session not found or expired.' }, 404);
    }
    const report = await entry.session.buildReport();
    const filename = `warrant-arena-${entry.session.sessionId}.bundle.json`;
    c.header('Content-Type', 'application/json; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${filename}"`);
    return c.body(JSON.stringify(report.trailBundle, null, 2));
  });

  // Serve built static Story (/) and live React Arena (/arena) bundles
  if (options.staticDir && existsSync(options.staticDir)) {
    app.use('/assets/*', serveStatic({ root: options.staticDir }));
    app.use('/story-assets/*', serveStatic({ root: options.staticDir }));
    app.use('/favicon.svg', serveStatic({ root: options.staticDir }));
    const storyPath = join(options.staticDir, 'index.html');
    const arenaPath = join(options.staticDir, 'arena.html');

    const serveHtmlFile = (filePath: string) => {
      if (existsSync(filePath)) {
        return readFileSync(filePath, 'utf-8');
      }
      return null;
    };

    app.get('/arena', (c) => {
      const html = serveHtmlFile(arenaPath) ?? serveHtmlFile(storyPath);
      return html ? c.html(html) : c.text('WarrantArena web bundle not built yet.', 404);
    });
    app.get('/arena/*', (c) => {
      const html = serveHtmlFile(arenaPath) ?? serveHtmlFile(storyPath);
      return html ? c.html(html) : c.text('WarrantArena web bundle not built yet.', 404);
    });
    app.get('/story', (c) => {
      const html = serveHtmlFile(storyPath);
      return html ? c.html(html) : c.text('WarrantArena story bundle not built yet.', 404);
    });
    app.get('/story/', (c) => {
      const html = serveHtmlFile(storyPath);
      return html ? c.html(html) : c.text('WarrantArena story bundle not built yet.', 404);
    });
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api/')) {
        return c.json({ error: 'API route not found.' }, 404);
      }
      const html = serveHtmlFile(storyPath);
      return html ? c.html(html) : c.text('WarrantArena web bundle not built yet.', 404);
    });
  }

  return app;
}
