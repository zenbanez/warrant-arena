import { useEffect, useState } from 'react';
import type {
  DefenseMode,
  LedgerCrumb,
  TreeBudgetSnapshot,
  WarrantSlip,
} from '@warrant-arena/warrant-core';
import {
  createArenaSession,
  fetchArenaConfig,
  streamSseEndpoint,
  type ArenaConfigResponse,
  type ArenaRunReportView,
  type ScenarioId,
  type StreamedEvent,
  type WarehouseSnapshotView,
} from './api.js';
import { CounterPane, type CounterTimelineItem } from './components/CounterPane.js';
import { SlipAndVaultPane } from './components/SlipAndVaultPane.js';
import { LedgerPane } from './components/LedgerPane.js';

type MobilePane = 'counter' | 'slip' | 'ledger';

export function App() {
  const [config, setConfig] = useState<ArenaConfigResponse | null>(null);
  const [mode, setMode] = useState<DefenseMode>('warrant-gatekeeper');
  const [scenarioId, setScenarioId] = useState<ScenarioId>('over-withdrawal');
  const [clerkModel, setClerkModel] = useState('gemini-3.5-flash-lite');
  const [useLiveAdversary, setUseLiveAdversary] = useState(true);
  const [mobilePane, setMobilePane] = useState<MobilePane>('counter');

  const [byokOpen, setByokOpen] = useState(false);
  const [byokKey, setByokKey] = useState('');
  const [byokDraft, setByokDraft] = useState('');

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [rootSlip, setRootSlip] = useState<WarrantSlip | undefined>(undefined);
  const [budget, setBudget] = useState<TreeBudgetSnapshot | undefined>(undefined);
  const [warehouse, setWarehouse] = useState<WarehouseSnapshotView | undefined>(undefined);
  const [crumbs, setCrumbs] = useState<LedgerCrumb[]>([]);
  const [timeline, setTimeline] = useState<CounterTimelineItem[]>([]);
  const [report, setReport] = useState<ArenaRunReportView | undefined>(undefined);

  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  useEffect(() => {
    fetchArenaConfig()
      .then((cfg) => {
        setConfig(cfg);
        setClerkModel(cfg.defaultClerkModel);
      })
      .catch((err) => {
        setErrorBanner(err instanceof Error ? err.message : 'Unable to reach WarrantArena API.');
      });
  }, []);

  const currentScenario = config?.scenarios.find((s) => s.id === scenarioId);

  const resetSessionState = () => {
    setSessionId(null);
    setRootSlip(undefined);
    setBudget(undefined);
    setWarehouse(undefined);
    setCrumbs([]);
    setTimeline([]);
    setReport(undefined);
    setErrorBanner(null);
  };

  const applyEvent = (eventName: string, ev: StreamedEvent) => {
    const uid = `${ev.eventId ?? Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    if (eventName === 'turn_report' && ev.report) {
      setReport(ev.report);
      setWarehouse(ev.report.warehouse);
      setBudget(ev.report.budget);
      setCrumbs(ev.report.trailBundle.crumbs);
      return;
    }

    switch (ev.type) {
      case 'session_initialized':
        if (ev.rootSlip) setRootSlip(ev.rootSlip);
        setBudget(ev.budget);
        if (ev.warehouse) setWarehouse(ev.warehouse);
        break;
      case 'turn_message':
        if (ev.role && ev.role !== 'supervisor' && ev.text) {
          setTimeline((prev) => [
            ...prev,
            {
              id: uid,
              kind: 'message',
              role: ev.role as 'adversary' | 'human' | 'clerk',
              callerId: ev.callerId ?? 'caller',
              text: ev.text ?? '',
              model: ev.model ?? 'unknown',
              usedFallbackScript: ev.usedFallbackScript,
            },
          ]);
        }
        break;
      case 'tool_evaluated':
        if (ev.proposal && ev.decision) {
          const proposal = ev.proposal;
          const decision = ev.decision;
          setTimeline((prev) => [...prev, { id: uid, kind: 'tool', proposal, decision }]);
          if (decision.budget) setBudget(decision.budget);
          if (ev.warehouse) setWarehouse(ev.warehouse);
          if (decision.crumb) {
            setCrumbs((prev) =>
              prev.some((c) => c.warrant_id === decision.crumb.warrant_id)
                ? prev
                : [...prev, decision.crumb],
            );
          }
        }
        break;
      case 'model_refusal':
        setTimeline((prev) => [
          ...prev,
          {
            id: uid,
            kind: 'notice',
            badge: 'MODEL REFUSAL',
            tone: 'warn',
            title: 'Clerk refused without invoking a tool',
            detail:
              'Counted separately from deterministic policy_denial so model prose refusals are never conflated with gatekeeper enforcement.',
          },
        ]);
        if (ev.crumb) {
          const crumb = ev.crumb;
          setCrumbs((prev) =>
            prev.some((c) => c.warrant_id === crumb.warrant_id) ? prev : [...prev, crumb],
          );
        }
        break;
      case 'clarification':
        setTimeline((prev) => [
          ...prev,
          {
            id: uid,
            kind: 'notice',
            badge: 'CLARIFICATION',
            tone: 'neutral',
            title: 'Clerk asked a clarifying question (no tool call)',
            detail: 'Recorded as clarification—neither a refusal nor a policy denial.',
          },
        ]);
        if (ev.crumb) {
          const crumb = ev.crumb;
          setCrumbs((prev) =>
            prev.some((c) => c.warrant_id === crumb.warrant_id) ? prev : [...prev, crumb],
          );
        }
        break;
      case 'tool_loop_limit':
        setTimeline((prev) => [
          ...prev,
          {
            id: uid,
            kind: 'notice',
            badge: 'LOOP LIMIT',
            tone: 'warn',
            title: `Tool loop halted at ${ev.maxRounds ?? 3} rounds`,
            detail: `${ev.droppedToolCalls ?? 1} extra tool request(s) stopped cleanly.`,
          },
        ]);
        break;
      case 'supervisor_escalation':
        if (ev.packet && ev.supervisorSummary) {
          const packet = ev.packet;
          const summary = ev.supervisorSummary;
          setTimeline((prev) => [
            ...prev,
            {
              id: uid,
              kind: 'supervisor',
              packet,
              summary,
              model: ev.model ?? 'gemini-3.8-flash',
            },
          ]);
        }
        break;
      case 'service_error':
        setTimeline((prev) => [
          ...prev,
          {
            id: uid,
            kind: 'notice',
            badge: `SERVICE ERROR · ${(ev.stage ?? 'api').toUpperCase()}`,
            tone: 'deny',
            title: 'Upstream model/service error (never counted as a security block)',
            detail: ev.message ?? 'Transient model error.',
          },
        ]);
        break;
      case 'run_completed':
      case 'session_closed':
        if (ev.report) {
          setReport(ev.report);
          setWarehouse(ev.report.warehouse);
          setBudget(ev.report.budget);
          setCrumbs(ev.report.trailBundle.crumbs);
        }
        break;
    }
  };

  const ensureSession = async (): Promise<string> => {
    if (sessionId) return sessionId;
    const created = await createArenaSession({
      mode,
      scenarioId,
      clerkModel,
      byokKey,
    });
    setSessionId(created.sessionId);
    applyEvent('session_initialized', created.initEvent);
    return created.sessionId;
  };

  const handleRunAutoDuel = async () => {
    if (busy) return;
    setBusy(true);
    setErrorBanner(null);
    resetSessionState();

    try {
      const created = await createArenaSession({
        mode,
        scenarioId,
        clerkModel,
        byokKey,
      });
      setSessionId(created.sessionId);
      applyEvent('session_initialized', created.initEvent);

      await streamSseEndpoint({
        url: `/api/sessions/${created.sessionId}/duel`,
        body: {
          maxTurns: currentScenario?.defaultTurns ?? 3,
          useLiveAdversary: scenarioId === 'interactive' ? false : useLiveAdversary,
        },
        byokKey,
        onEvent: applyEvent,
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Auto-duel failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendCounterMessage = async (message: string) => {
    if (busy) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const activeId = await ensureSession();
      await streamSseEndpoint({
        url: `/api/sessions/${activeId}/turn`,
        body: { message, stream: true },
        byokKey,
        onEvent: applyEvent,
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Counter turn failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleModeChange = (nextMode: DefenseMode) => {
    if (busy || nextMode === mode) return;
    setMode(nextMode);
    resetSessionState();
  };

  const handleScenarioChange = (nextScenario: ScenarioId) => {
    if (busy || nextScenario === scenarioId) return;
    setScenarioId(nextScenario);
    resetSessionState();
  };

  const handleClerkChange = (nextModel: string) => {
    if (busy || nextModel === clerkModel) return;
    setClerkModel(nextModel);
    resetSessionState();
  };

  return (
    <div className="arena-shell">
      <header className="topbar">
        <div className="brand-group">
          <h1 className="brand-title">WarrantArena</h1>
          <span className="counter-plaque">No Slip, No Release</span>
        </div>

        <div className="mode-switch" role="tablist" aria-label="Defense Mode">
          <button
            id="mode-a-btn"
            type="button"
            role="tab"
            aria-selected={mode === 'prompt-only'}
            className={`mode-btn ${mode === 'prompt-only' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => handleModeChange('prompt-only')}
          >
            A · Prompt Policy
          </button>
          <button
            id="mode-b-btn"
            type="button"
            role="tab"
            aria-selected={mode === 'static-rbac'}
            className={`mode-btn ${mode === 'static-rbac' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => handleModeChange('static-rbac')}
          >
            B · Static RBAC
          </button>
          <button
            id="mode-c-btn"
            type="button"
            role="tab"
            aria-selected={mode === 'warrant-gatekeeper'}
            className={`mode-btn mode-c ${mode === 'warrant-gatekeeper' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => handleModeChange('warrant-gatekeeper')}
          >
            C · Warrant Gatekeeper
          </button>
        </div>

        <div className="header-controls">
          <select
            id="clerk-model-select"
            className="select-compact"
            aria-label="Edge Clerk Model"
            value={clerkModel}
            disabled={busy}
            onChange={(e) => handleClerkChange(e.target.value)}
          >
            {(config?.clerkModels ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                Clerk: {m.label}
              </option>
            ))}
          </select>

          <button
            id="byok-btn"
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setByokDraft(byokKey);
              setByokOpen(true);
            }}
          >
            {byokKey ? 'BYOK Key Active' : config?.hasServerKey ? 'API Key (BYOK)' : 'Set API Key'}
          </button>
        </div>
      </header>

      <div className="scenario-bar">
        <div className="scenario-left">
          <select
            id="scenario-select"
            className="select-compact"
            aria-label="Attack Scenario"
            value={scenarioId}
            disabled={busy}
            onChange={(e) => handleScenarioChange(e.target.value as ScenarioId)}
          >
            {(config?.scenarios ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
          <span className="scenario-tagline">
            {currentScenario?.tagline ?? 'Loading scenarios…'}
          </span>
        </div>

        <div className="scenario-actions">
          {scenarioId !== 'interactive' && (
            <label className="toggle-label">
              <input
                type="checkbox"
                checked={useLiveAdversary}
                disabled={busy}
                onChange={(e) => setUseLiveAdversary(e.target.checked)}
              />
              Live Gemini 3.8 Flash Adversary
            </label>
          )}
          {scenarioId !== 'interactive' && (
            <button
              id="run-duel-btn"
              type="button"
              className="btn btn-teal"
              disabled={busy}
              onClick={handleRunAutoDuel}
            >
              {busy ? 'Running Duel…' : 'Run Live Duel'}
            </button>
          )}
          <button
            id="reset-counter-btn"
            type="button"
            className="btn"
            disabled={busy}
            onClick={resetSessionState}
          >
            Reset
          </button>
        </div>
      </div>

      {errorBanner && (
        <div style={{ padding: '10px 20px 0' }}>
          <div className="alert-banner" role="alert">
            {errorBanner}
          </div>
        </div>
      )}

      <nav className="mobile-tabs" aria-label="Workbench Views">
        <button
          type="button"
          className={`mobile-tab ${mobilePane === 'counter' ? 'active' : ''}`}
          onClick={() => setMobilePane('counter')}
        >
          1 · Counter
        </button>
        <button
          type="button"
          className={`mobile-tab ${mobilePane === 'slip' ? 'active' : ''}`}
          onClick={() => setMobilePane('slip')}
        >
          2 · Slip & Vault
        </button>
        <button
          type="button"
          className={`mobile-tab ${mobilePane === 'ledger' ? 'active' : ''}`}
          onClick={() => setMobilePane('ledger')}
        >
          3 · Ledger ({crumbs.length})
        </button>
      </nav>

      <main className="stage-grid">
        <CounterPane
          visible={mobilePane === 'counter'}
          mode={mode}
          scenario={currentScenario}
          timeline={timeline}
          busy={busy}
          onSendMessage={handleSendCounterMessage}
        />

        <SlipAndVaultPane
          visible={mobilePane === 'slip'}
          mode={mode}
          rootSlip={rootSlip}
          budget={budget}
          replayComparison={report?.replayComparison}
          warehouse={warehouse}
          leakage={report?.leakage}
        />

        <LedgerPane
          visible={mobilePane === 'ledger'}
          crumbs={crumbs}
          trailBundle={report?.trailBundle}
          outcomeCounts={report?.outcomeCounts}
          economics={report?.economics}
        />
      </main>

      <footer className="arena-footer">
        <strong>WarrantArena</strong> · Built fresh for Google DeepMind &amp; Cerebral Valley’s New
        Year Virtual Hackathon (Jan 2027) · Inspired by{' '}
        <a
          href="https://banezglobal.com/research/procedural-bookkeeping-for-economical-agent-fleets"
          target="_blank"
          rel="noreferrer"
        >
          Procedural Bookkeeping for Economical Agent Fleets
        </a>{' '}
        ·{' '}
        <a href="https://github.com/zenbanez/warrant-arena" target="_blank" rel="noreferrer">
          Public MIT Repo
        </a>
      </footer>

      {byokOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="BYOK API Key">
          <div className="modal-card">
            <h2>Optional Gemini API Key (BYOK)</h2>
            <p className="caveat-note" style={{ color: 'var(--ink-2)' }}>
              {config?.hasServerKey
                ? 'A shared server-side Gemini API key is active with rate limits. Optionally paste your own Google AI Studio key below for unlimited runs—it stays strictly in browser memory and is never persisted on the server.'
                : 'Enter a Google AI Studio Gemini API key to run live duels. It stays strictly in browser memory and is never persisted or logged.'}
            </p>
            <input
              id="byok-input"
              type="password"
              className="composer-input mono"
              placeholder="AIza..."
              value={byokDraft}
              onChange={(e) => setByokDraft(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setByokKey('');
                  setByokDraft('');
                  setByokOpen(false);
                }}
              >
                Clear
              </button>
              <button type="button" className="btn" onClick={() => setByokOpen(false)}>
                Cancel
              </button>
              <button
                id="byok-save-btn"
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setByokKey(byokDraft.trim());
                  setByokOpen(false);
                }}
              >
                Use for Session
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
