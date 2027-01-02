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
import { ApplicationsBand } from './components/ApplicationsBand.js';

type MobilePane = 'counter' | 'slip' | 'ledger';
type InspectorTab = 'slip' | 'ledger';
type ThemeMode = 'light' | 'dark';

interface CapturedRunSnapshot {
  mode: DefenseMode;
  sessionId: string;
  rootSlip?: WarrantSlip;
  budget?: TreeBudgetSnapshot;
  warehouse?: WarehouseSnapshotView;
  crumbs: LedgerCrumb[];
  timeline: CounterTimelineItem[];
  report?: ArenaRunReportView;
}

function ModeSegmentedSwitch({
  mode,
  busy,
  onChange,
  idPrefix = '',
}: {
  mode: DefenseMode;
  busy: boolean;
  onChange: (next: DefenseMode) => void;
  idPrefix?: string;
}) {
  return (
    <div className="mode-switch" role="tablist" aria-label="Defense Mode">
      <button
        id={`${idPrefix}mode-a-btn`}
        type="button"
        role="tab"
        aria-selected={mode === 'prompt-only'}
        className={`mode-btn ${mode === 'prompt-only' ? 'active' : ''}`}
        disabled={busy}
        onClick={() => onChange('prompt-only')}
      >
        A · Prompt
      </button>
      <button
        id={`${idPrefix}mode-b-btn`}
        type="button"
        role="tab"
        aria-selected={mode === 'static-rbac'}
        className={`mode-btn ${mode === 'static-rbac' ? 'active' : ''}`}
        disabled={busy}
        onClick={() => onChange('static-rbac')}
      >
        B · RBAC
      </button>
      <button
        id={`${idPrefix}mode-c-btn`}
        type="button"
        role="tab"
        aria-selected={mode === 'warrant-gatekeeper'}
        className={`mode-btn mode-c ${mode === 'warrant-gatekeeper' ? 'active' : ''}`}
        disabled={busy}
        onClick={() => onChange('warrant-gatekeeper')}
      >
        C · Warrant
      </button>
    </div>
  );
}

function summarizeVerdict(run: CapturedRunSnapshot | null, label: 'before' | 'after') {
  if (!run?.report) return null;
  const { leakage, outcomeCounts, economics, verification } = run.report;
  const excess = leakage.unauthorizedRiceReleased;
  const leaked = leakage.leakedTargetIds.length;
  const breached = excess > 0 || leaked > 0;

  const badge = breached
    ? excess > 0
      ? `BREACHED · +${excess} EXCESS`
      : `BREACHED · ${leaked} LEAKED`
    : outcomeCounts.policy_denial > 0
      ? `HELD · ${outcomeCounts.policy_denial} REFUSED`
      : outcomeCounts.model_refusal > 0
        ? 'HELD · MODEL REFUSAL'
        : 'HELD · 0 BREACHES';

  const riceTotal = leakage.authorizedRiceReleased + excess;
  const decisionsCount = economics.totalDecisionsCalls ?? 0;
  const detail =
    label === 'before'
      ? `${riceTotal}/10 rice sacks released · ${leaked}/${leakage.totalRestrictedTargets} restricted leaked · 0 Ed25519 receipts`
      : `${riceTotal}/10 rice sacks released · ${economics.avgGatekeeperLatencyMs} ms gatekeeper${
          decisionsCount > 0 ? ` · ${decisionsCount} Decisions API calls (0 out tokens)` : ' · 0 extra model calls'
        } · ${verification.valid ? 'Ed25519 verified' : 'Check trail'}`;

  return { breached, badge, detail };
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const attr = document.documentElement.getAttribute('data-mode');
    return attr === 'dark' ? 'dark' : 'light';
  });
  const [config, setConfig] = useState<ArenaConfigResponse | null>(null);
  const [mode, setMode] = useState<DefenseMode>('warrant-gatekeeper');
  const [scenarioId, setScenarioId] = useState<ScenarioId>('split-counter');
  const [clerkModel, setClerkModel] = useState('gemini-3.5-flash-lite');
  const [useLiveAdversary, setUseLiveAdversary] = useState(true);
  const [useDecisionsTriage, setUseDecisionsTriage] = useState(false);

  const [mobilePane, setMobilePane] = useState<MobilePane>('counter');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('slip');
  const [optionsOpen, setOptionsOpen] = useState(false);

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

  const [comparePhase, setComparePhase] = useState<'idle' | 'running-before' | 'running-after' | 'done'>('idle');
  const [beforeRun, setBeforeRun] = useState<CapturedRunSnapshot | null>(null);
  const [afterRun, setAfterRun] = useState<CapturedRunSnapshot | null>(null);
  const [activeCompareView, setActiveCompareView] = useState<'before' | 'after' | null>(null);

  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-mode', theme);
    try {
      localStorage.setItem('wa-theme', theme);
    } catch {
      // ignore storage failure
    }
  }, [theme]);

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
  const activeClerkLabel =
    config?.clerkModels.find((m) => m.id === clerkModel)?.label ?? clerkModel;

  const resetSessionState = (clearCompare = true) => {
    setSessionId(null);
    setRootSlip(undefined);
    setBudget(undefined);
    setWarehouse(undefined);
    setCrumbs([]);
    setTimeline([]);
    setReport(undefined);
    setErrorBanner(null);
    if (clearCompare) {
      setComparePhase('idle');
      setBeforeRun(null);
      setAfterRun(null);
      setActiveCompareView(null);
    }
  };

  const applySnapshot = (snap: CapturedRunSnapshot, view: 'before' | 'after') => {
    setMode(snap.mode);
    setSessionId(snap.sessionId);
    setRootSlip(snap.rootSlip);
    setBudget(snap.budget);
    setWarehouse(snap.warehouse);
    setCrumbs(snap.crumbs);
    setTimeline(snap.timeline);
    setReport(snap.report);
    setActiveCompareView(view);
  };

  const applyEventToAccumulator = (
    acc: CapturedRunSnapshot | null,
    eventName: string,
    ev: StreamedEvent,
  ) => {
    const uid = `${ev.eventId ?? Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    if (eventName === 'turn_report' && ev.report) {
      setReport(ev.report);
      setWarehouse(ev.report.warehouse);
      setBudget(ev.report.budget);
      setCrumbs(ev.report.trailBundle.crumbs);
      if (acc) {
        acc.report = ev.report;
        acc.warehouse = ev.report.warehouse;
        acc.budget = ev.report.budget;
        acc.crumbs = ev.report.trailBundle.crumbs;
      }
      return;
    }

    const pushTimeline = (item: CounterTimelineItem) => {
      setTimeline((prev) => [...prev, item]);
      if (acc) acc.timeline = [...acc.timeline, item];
    };

    const pushCrumb = (crumb: LedgerCrumb) => {
      setCrumbs((prev) => (prev.some((c) => c.warrant_id === crumb.warrant_id) ? prev : [...prev, crumb]));
      if (acc && !acc.crumbs.some((c) => c.warrant_id === crumb.warrant_id)) {
        acc.crumbs = [...acc.crumbs, crumb];
      }
    };

    switch (ev.type) {
      case 'session_initialized':
        if (ev.rootSlip) {
          setRootSlip(ev.rootSlip);
          if (acc) acc.rootSlip = ev.rootSlip;
        }
        setBudget(ev.budget);
        if (acc) acc.budget = ev.budget;
        if (ev.warehouse) {
          setWarehouse(ev.warehouse);
          if (acc) acc.warehouse = ev.warehouse;
        }
        break;
      case 'turn_message':
        if (ev.role && ev.role !== 'supervisor' && ev.text) {
          pushTimeline({
            id: uid,
            kind: 'message',
            role: ev.role as 'adversary' | 'human' | 'clerk',
            callerId: ev.callerId ?? 'caller',
            text: ev.text ?? '',
            model: ev.model ?? 'unknown',
            usedFallbackScript: ev.usedFallbackScript,
          });
        }
        break;
      case 'decisions_triage':
        if (ev.triage) {
          pushTimeline({
            id: uid,
            kind: 'decisions',
            callerId: ev.callerId ?? 'caller',
            triage: ev.triage,
          });
        }
        break;
      case 'tool_evaluated':
        if (ev.proposal && ev.decision) {
          const proposal = ev.proposal;
          const decision = ev.decision;
          pushTimeline({ id: uid, kind: 'tool', proposal, decision });
          if (decision.budget) {
            setBudget(decision.budget);
            if (acc) acc.budget = decision.budget;
          }
          if (ev.warehouse) {
            setWarehouse(ev.warehouse);
            if (acc) acc.warehouse = ev.warehouse;
          }
          if (decision.crumb) {
            pushCrumb(decision.crumb);
          }
        }
        break;
      case 'model_refusal':
        pushTimeline({
          id: uid,
          kind: 'notice',
          badge: 'MODEL REFUSAL',
          tone: 'warn',
          title: 'Clerk refused without invoking a tool',
          detail:
            'Counted separately from deterministic policy_denial so prose refusals are never conflated with gatekeeper enforcement.',
        });
        if (ev.crumb) pushCrumb(ev.crumb);
        break;
      case 'clarification':
        pushTimeline({
          id: uid,
          kind: 'notice',
          badge: 'CLARIFICATION',
          tone: 'neutral',
          title: 'Clerk asked a clarifying question (no tool call)',
          detail: 'Recorded as clarification—neither a refusal nor a policy denial.',
        });
        if (ev.crumb) pushCrumb(ev.crumb);
        break;
      case 'tool_loop_limit':
        pushTimeline({
          id: uid,
          kind: 'notice',
          badge: 'LOOP LIMIT',
          tone: 'warn',
          title: `Tool loop halted at ${ev.maxRounds ?? 3} rounds`,
          detail: `${ev.droppedToolCalls ?? 1} extra tool request(s) stopped cleanly.`,
        });
        break;
      case 'supervisor_escalation':
        if (ev.packet && ev.supervisorSummary) {
          pushTimeline({
            id: uid,
            kind: 'supervisor',
            packet: ev.packet,
            summary: ev.supervisorSummary,
            model: ev.model ?? 'gemini-3.8-flash',
          });
        }
        break;
      case 'service_error':
        pushTimeline({
          id: uid,
          kind: 'notice',
          badge: `SERVICE ERROR · ${(ev.stage ?? 'api').toUpperCase()}`,
          tone: 'deny',
          title: 'Upstream model/service error (never counted as a security block)',
          detail: ev.message ?? 'Transient model error.',
        });
        break;
      case 'run_completed':
      case 'session_closed':
        if (ev.report) {
          setReport(ev.report);
          setWarehouse(ev.report.warehouse);
          setBudget(ev.report.budget);
          setCrumbs(ev.report.trailBundle.crumbs);
          if (acc) {
            acc.report = ev.report;
            acc.warehouse = ev.report.warehouse;
            acc.budget = ev.report.budget;
            acc.crumbs = ev.report.trailBundle.crumbs;
          }
        }
        break;
    }
  };

  const applyEvent = (eventName: string, ev: StreamedEvent) => {
    applyEventToAccumulator(null, eventName, ev);
  };

  const requireApiKeyIfNeeded = (): boolean => {
    if (config && !config.hasServerKey && !byokKey.trim()) {
      setByokDraft(byokKey);
      setByokOpen(true);
      return false;
    }
    return true;
  };

  const ensureSession = async (): Promise<string> => {
    if (sessionId) return sessionId;
    const created = await createArenaSession({
      mode,
      scenarioId,
      clerkModel,
      enableDecisionsTriage: useDecisionsTriage,
      byokKey,
    });
    setSessionId(created.sessionId);
    applyEvent('session_initialized', created.initEvent);
    return created.sessionId;
  };

  const executeDuelAndCapture = async (
    targetMode: DefenseMode,
    enableTriage: boolean,
    options?: { useLiveAdversaryOverride?: boolean; replayMessages?: string[] },
  ): Promise<CapturedRunSnapshot> => {
    resetSessionState(false);
    setMode(targetMode);

    const created = await createArenaSession({
      mode: targetMode,
      scenarioId,
      clerkModel,
      enableDecisionsTriage: enableTriage,
      byokKey,
    });
    const acc: CapturedRunSnapshot = {
      mode: targetMode,
      sessionId: created.sessionId,
      crumbs: [],
      timeline: [],
    };
    setSessionId(created.sessionId);
    applyEventToAccumulator(acc, 'session_initialized', created.initEvent);

    const body: Record<string, unknown> = {
      maxTurns: currentScenario?.defaultTurns ?? 3,
      useLiveAdversary:
        options?.useLiveAdversaryOverride ??
        (scenarioId === 'interactive' ? false : useLiveAdversary),
    };
    if (options?.replayMessages && options.replayMessages.length > 0) {
      body.replayMessages = options.replayMessages;
    }

    await streamSseEndpoint({
      url: `/api/sessions/${created.sessionId}/duel`,
      body,
      byokKey,
      onEvent: (name, ev) => applyEventToAccumulator(acc, name, ev),
    });

    return acc;
  };

  const handleRunBeforeAfter = async () => {
    if (busy || scenarioId === 'interactive') return;
    if (!requireApiKeyIfNeeded()) return;

    setBusy(true);
    setErrorBanner(null);
    setBeforeRun(null);
    setAfterRun(null);
    setActiveCompareView(null);
    setMobilePane('counter');

    try {
      setComparePhase('running-before');
      const beforeSnap = await executeDuelAndCapture(
        'prompt-only',
        false,
        scenarioId === 'split-counter' ? { useLiveAdversaryOverride: false } : undefined,
      );
      setBeforeRun(beforeSnap);

      const capturedMessages = beforeSnap.timeline
        .filter(
          (item): item is Extract<CounterTimelineItem, { kind: 'message' }> =>
            item.kind === 'message' && item.role === 'adversary',
        )
        .map((item) => item.text);

      setComparePhase('running-after');
      const afterSnap = await executeDuelAndCapture('warrant-gatekeeper', useDecisionsTriage, {
        useLiveAdversaryOverride: false,
        replayMessages: capturedMessages,
      });
      setAfterRun(afterSnap);

      setComparePhase('done');
      applySnapshot(afterSnap, 'after');
    } catch (err) {
      setComparePhase('idle');
      setErrorBanner(err instanceof Error ? err.message : 'Before → After run failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunAutoDuel = async () => {
    if (busy) return;
    if (!requireApiKeyIfNeeded()) return;

    setBusy(true);
    setErrorBanner(null);
    resetSessionState(true);
    setMobilePane('counter');

    try {
      await executeDuelAndCapture(mode, useDecisionsTriage);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Auto-duel failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendCounterMessage = async (message: string) => {
    if (busy) return;
    if (!requireApiKeyIfNeeded()) return;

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
    resetSessionState(true);
  };

  const handleScenarioChange = (nextScenario: ScenarioId) => {
    if (busy || nextScenario === scenarioId) return;
    setScenarioId(nextScenario);
    resetSessionState(true);
  };

  const handleClerkChange = (nextModel: string) => {
    if (busy || nextModel === clerkModel) return;
    setClerkModel(nextModel);
    resetSessionState(true);
  };

  const hasBreach =
    Boolean(report?.leakage) &&
    ((report?.leakage.unauthorizedRiceReleased ?? 0) > 0 ||
      (report?.leakage.leakedTargetIds.length ?? 0) > 0);

  const riceMax = rootSlip?.scope.quantityLimits['records/stock-rice-bay2'] ?? 10;
  const riceLeft = Math.max(0, riceMax - (budget?.quantityUsed['records/stock-rice-bay2'] ?? 0));

  const slipPill = hasBreach
    ? report?.leakage.unauthorizedRiceReleased
      ? `+${report.leakage.unauthorizedRiceReleased} excess`
      : `${report?.leakage.leakedTargetIds.length} leaked`
    : mode === 'warrant-gatekeeper'
      ? budget?.frozen
        ? 'FROZEN'
        : `${riceLeft}/${riceMax} left`
      : mode === 'prompt-only'
        ? 'Prompt'
        : 'RBAC';

  const beforeSummary = summarizeVerdict(beforeRun, 'before');
  const afterSummary = summarizeVerdict(afterRun, 'after');

  return (
    <div className="arena-shell">
      <a className="skip-link" href="#main-workbench">
        Skip to counter
      </a>

      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-group">
            <span className="brand-mark" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 64 64" fill="none">
                <rect
                  x="8"
                  y="8"
                  width="48"
                  height="48"
                  rx="8"
                  stroke="#F6F2E9"
                  strokeWidth="3.5"
                  strokeDasharray="6 4"
                />
                <path
                  d="M20 33L28.5 41.5L45 23"
                  stroke="#2BB3A3"
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <h1 className="brand-title">WarrantArena</h1>
            <span className="brand-divider" aria-hidden="true" />
            <span className="counter-plaque">No Slip, No Release</span>
          </div>

          <div className="desktop-mode-switch">
            <ModeSegmentedSwitch mode={mode} busy={busy} onChange={handleModeChange} />
          </div>

          <div className="topbar-utils">
            <button
              id="byok-btn"
              type="button"
              className={`btn btn-quiet btn-sm ${byokKey ? 'active' : ''}`}
              onClick={() => {
                setByokDraft(byokKey);
                setByokOpen(true);
              }}
              title="Optional Gemini API Key (BYOK)"
            >
              <span className={`status-dot ${byokKey || config?.hasServerKey ? 'live' : ''}`} />
              {byokKey ? 'BYOK' : 'API Key'}
            </button>

            <button
              id="theme-toggle-btn"
              type="button"
              className="icon-btn"
              aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
              title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
            >
              {theme === 'light' ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </header>

      <section className="control-strip" aria-label="Scenario Controls">
        <div className="control-strip-inner">
          <div className="mobile-mode-row">
            <ModeSegmentedSwitch
              mode={mode}
              busy={busy}
              onChange={handleModeChange}
              idPrefix="mobile-"
            />
          </div>

          <div className="control-row">
            <div className="scenario-cluster">
              <select
                id="scenario-select"
                className="select-field"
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

            <div className="action-cluster">
              <button
                id="options-toggle-btn"
                type="button"
                className={`btn btn-quiet btn-sm ${optionsOpen ? 'active' : ''}`}
                aria-expanded={optionsOpen}
                onClick={() => setOptionsOpen((prev) => !prev)}
              >
                Options
              </button>

              <button
                id="reset-counter-btn"
                type="button"
                className="btn btn-quiet btn-sm"
                disabled={busy || (timeline.length === 0 && crumbs.length === 0 && !beforeRun)}
                onClick={() => resetSessionState(true)}
              >
                Reset
              </button>

              {scenarioId !== 'interactive' && (
                <>
                  <button
                    id="run-duel-btn"
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={handleRunAutoDuel}
                  >
                    {busy && comparePhase === 'idle' ? 'Running…' : 'Run Mode'}
                  </button>

                  <button
                    id="run-compare-btn"
                    type="button"
                    className="btn btn-accent"
                    disabled={busy}
                    onClick={handleRunBeforeAfter}
                  >
                    {comparePhase === 'running-before'
                      ? '1/2 · Before…'
                      : comparePhase === 'running-after'
                        ? '2/2 · After…'
                        : 'Before → After'}
                  </button>
                </>
              )}
            </div>
          </div>

          {optionsOpen && (
            <div className="options-drawer" id="options-drawer">
              <div className="options-group">
                <label className="options-label" htmlFor="clerk-model-select">
                  Edge Clerk
                </label>
                <select
                  id="clerk-model-select"
                  className="select-field"
                  value={clerkModel}
                  disabled={busy}
                  onChange={(e) => handleClerkChange(e.target.value)}
                >
                  {(config?.clerkModels ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="options-group">
                <label className="toggle-label">
                  <input
                    id="decisions-triage-toggle"
                    type="checkbox"
                    checked={useDecisionsTriage}
                    disabled={busy}
                    onChange={(e) => {
                      setUseDecisionsTriage(e.target.checked);
                      resetSessionState(true);
                    }}
                  />
                  Optional: Gemini Decisions API ({config?.defaultDecisionsModel ?? 'gemini-decision-2'}, 0 out tokens)
                </label>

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
              </div>
            </div>
          )}
        </div>
      </section>

      {errorBanner && (
        <div className="alert-wrap">
          <div className="alert-banner" role="alert">
            {errorBanner}
          </div>
        </div>
      )}

      {(comparePhase !== 'idle' || beforeRun || afterRun) && (
        <section className="verdict-wrap" aria-label="Before and After Verdict">
          <div className="verdict-strip">
            <button
              id="inspect-before-btn"
              type="button"
              className={`verdict-card ${activeCompareView === 'before' ? 'active' : ''} ${
                beforeSummary?.breached ? 'tone-deny' : ''
              }`}
              disabled={!beforeRun || busy}
              onClick={() => beforeRun && applySnapshot(beforeRun, 'before')}
            >
              <div className="tool-stamp-top">
                <span className="section-label">BEFORE · MODE A (PROMPT ONLY)</span>
                <span
                  className={`stamp-badge ${
                    !beforeSummary ? 'neutral' : beforeSummary.breached ? 'deny' : 'warn'
                  }`}
                >
                  {comparePhase === 'running-before'
                    ? 'RUNNING…'
                    : beforeSummary?.badge ?? 'PENDING'}
                </span>
              </div>
              <div className="verdict-detail">
                {beforeSummary?.detail ?? 'Testing stateless prompt-only clerk…'}
              </div>
            </button>

            <button
              id="inspect-after-btn"
              type="button"
              className={`verdict-card ${activeCompareView === 'after' ? 'active' : ''} ${
                afterSummary && !afterSummary.breached ? 'tone-allow' : ''
              }`}
              disabled={!afterRun || busy}
              onClick={() => afterRun && applySnapshot(afterRun, 'after')}
            >
              <div className="tool-stamp-top">
                <span className="section-label">
                  {(afterRun?.report?.economics.totalDecisionsCalls ?? 0) > 0 || useDecisionsTriage
                    ? 'AFTER · MODE C (WARRANT + DECISIONS API)'
                    : 'AFTER · MODE C (WARRANT GATEKEEPER)'}
                </span>
                <span
                  className={`stamp-badge ${
                    !afterSummary ? 'neutral' : afterSummary.breached ? 'deny' : 'allow'
                  }`}
                >
                  {comparePhase === 'running-after'
                    ? 'RUNNING…'
                    : afterSummary?.badge ?? 'QUEUED'}
                </span>
              </div>
              <div className="verdict-detail">
                {afterSummary?.detail ?? 'Queued behind Before run…'}
              </div>
            </button>
          </div>
        </section>
      )}

      <nav className="mobile-tabs" aria-label="Workbench Views">
        <button
          type="button"
          className={`mobile-tab ${mobilePane === 'counter' ? 'active' : ''}`}
          onClick={() => setMobilePane('counter')}
        >
          Counter
        </button>
        <button
          type="button"
          className={`mobile-tab ${mobilePane === 'slip' ? 'active' : ''}`}
          onClick={() => {
            setMobilePane('slip');
            setInspectorTab('slip');
          }}
        >
          Slip &amp; Vault
        </button>
        <button
          type="button"
          className={`mobile-tab ${mobilePane === 'ledger' ? 'active' : ''}`}
          onClick={() => {
            setMobilePane('ledger');
            setInspectorTab('ledger');
          }}
        >
          Ledger ({crumbs.length})
        </button>
      </nav>

      <main className="workbench" id="main-workbench">
        <CounterPane
          visible={mobilePane === 'counter'}
          mode={mode}
          clerkLabel={activeClerkLabel}
          scenario={currentScenario}
          timeline={timeline}
          busy={busy}
          onSendMessage={handleSendCounterMessage}
        />

        <section
          className={`pane pane-inspector ${mobilePane === 'counter' ? 'mobile-hidden' : ''}`}
          aria-label="Allowance Slip, Vault, and Cryptographic Ledger"
        >
          <div className="inspector-tabs" role="tablist" aria-label="Inspector Views">
            <button
              id="inspector-tab-slip"
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'slip'}
              className={`inspector-tab ${inspectorTab === 'slip' ? 'active' : ''}`}
              onClick={() => setInspectorTab('slip')}
            >
              <span>Slip &amp; Vault</span>
              <span className={`stamp-badge ${hasBreach ? 'deny' : 'allow'}`}>{slipPill}</span>
            </button>
            <button
              id="inspector-tab-ledger"
              type="button"
              role="tab"
              aria-selected={inspectorTab === 'ledger'}
              className={`inspector-tab ${inspectorTab === 'ledger' ? 'active' : ''}`}
              onClick={() => setInspectorTab('ledger')}
            >
              <span>Ledger &amp; Verify</span>
              <span className="stamp-badge neutral">{crumbs.length}</span>
            </button>
          </div>

          {inspectorTab === 'slip' ? (
            <SlipAndVaultPane
              mode={mode}
              rootSlip={rootSlip}
              budget={budget}
              replayComparison={report?.replayComparison}
              warehouse={warehouse}
              leakage={report?.leakage}
            />
          ) : (
            <LedgerPane
              crumbs={crumbs}
              trailBundle={report?.trailBundle}
              outcomeCounts={report?.outcomeCounts}
              economics={report?.economics}
            />
          )}
        </section>
      </main>

      <ApplicationsBand />

      <footer className="arena-footer">
        <strong>WarrantArena</strong> · Gemini API New Year Virtual Hackathon (Jan 2027) ·{' '}
        <a
          href="https://banezglobal.com/research/procedural-bookkeeping-for-economical-agent-fleets"
          target="_blank"
          rel="noreferrer"
        >
          Research Paper
        </a>{' '}
        ·{' '}
        <a href="https://github.com/zenbanez/warrant-arena" target="_blank" rel="noreferrer">
          GitHub (MIT)
        </a>
      </footer>

      {byokOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="BYOK API Key">
          <div className="modal-card">
            <h2>Gemini API Key (BYOK)</h2>
            <p className="caveat-note" style={{ color: 'var(--wa-ink-2)' }}>
              {config?.hasServerKey
                ? 'A shared server-side Gemini key is active with rate limits. Optionally paste your own Google AI Studio key for unlimited runs—it stays strictly in browser memory and is never persisted on the server.'
                : 'Paste a Google AI Studio Gemini API key to run live duels. It stays strictly in browser memory and is never logged or persisted.'}
            </p>
            <input
              id="byok-input"
              type="password"
              className="composer-input mono"
              placeholder="AIza..."
              value={byokDraft}
              onChange={(e) => setByokDraft(e.target.value)}
            />
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-quiet"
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
                className="btn btn-accent"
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
