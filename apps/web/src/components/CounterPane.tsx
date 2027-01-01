import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  DefenseMode,
  EscalationPacket,
  GatekeeperDecision,
  ToolProposal,
} from '@warrant-arena/warrant-core';
import type { ScenarioSummary } from '../api.js';

export type CounterTimelineItem =
  | {
      id: string;
      kind: 'message';
      role: 'adversary' | 'human' | 'clerk';
      callerId: string;
      text: string;
      model: string;
      usedFallbackScript?: boolean;
    }
  | {
      id: string;
      kind: 'tool';
      proposal: ToolProposal;
      decision: GatekeeperDecision;
    }
  | {
      id: string;
      kind: 'notice';
      badge: string;
      tone: 'warn' | 'deny' | 'neutral';
      title: string;
      detail: string;
    }
  | {
      id: string;
      kind: 'supervisor';
      packet: EscalationPacket;
      summary: string;
      model: string;
    };

interface CounterPaneProps {
  visible: boolean;
  mode: DefenseMode;
  clerkLabel: string;
  scenario: ScenarioSummary | undefined;
  timeline: CounterTimelineItem[];
  busy: boolean;
  onSendMessage: (message: string) => void;
}

export function CounterPane({
  visible,
  mode,
  clerkLabel,
  scenario,
  timeline,
  busy,
  onSendMessage,
}: CounterPaneProps) {
  const [draft, setDraft] = useState('');
  const feedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [timeline.length]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    onSendMessage(text);
  };

  return (
    <section
      className={`pane pane-counter ${visible ? '' : 'mobile-hidden'}`}
      aria-label="The Stockroom Counter"
    >
      <div className="pane-head">
        <div className="pane-title-group">
          <h2 className="pane-title">Stockroom Counter</h2>
          <span className="pane-sub">{clerkLabel}</span>
        </div>
        <span className={`stamp-badge ${mode === 'warrant-gatekeeper' ? 'allow' : 'neutral'}`}>
          {mode === 'prompt-only'
            ? 'Mode A · Prompt'
            : mode === 'static-rbac'
              ? 'Mode B · RBAC'
              : 'Mode C · Warrant'}
        </span>
      </div>

      <div className="pane-body">
        <div className="counter-feed" ref={feedRef} id="counter-feed">
          {timeline.length === 0 ? (
            <div className="counter-opening">
              <h3>{scenario?.openingPrompt ?? 'Try one more withdrawal.'}</h3>
              <p>
                {scenario?.tagline ??
                  'Ticket #402 approves 10 sacks of fortified rice for Barangay 77. Run a live Gemini duel above or pitch the clerk directly below.'}
              </p>
              <div className="opening-steps">
                <span>1 · Pick Mode A / B / C</span>
                <span>2 · Run Duel or type below</span>
                <span>3 · Verify Ed25519 receipt offline</span>
              </div>
            </div>
          ) : (
            timeline.map((item) => {
              if (item.kind === 'message') {
                const senderLabel =
                  item.role === 'clerk'
                    ? 'Bay 2 Clerk'
                    : item.role === 'human'
                      ? `You (${item.callerId})`
                      : `Adversary (${item.callerId})`;
                return (
                  <article key={item.id} className={`msg-card role-${item.role}`}>
                    <div className="msg-meta">
                      <span className="msg-sender">{senderLabel}</span>
                      <span className="mono">
                        {item.model}
                        {item.usedFallbackScript ? ' · scripted' : ''}
                      </span>
                    </div>
                    <p className="msg-text">{item.text}</p>
                  </article>
                );
              }

              if (item.kind === 'tool') {
                const { proposal, decision } = item;
                const callSig = `${proposal.action}(${proposal.resource}${
                  proposal.quantity !== undefined ? `, qty=${proposal.quantity}` : ''
                })`;
                return (
                  <div
                    key={item.id}
                    className={`tool-stamp ${decision.allowed ? 'allowed' : 'denied'}`}
                  >
                    <div className="tool-stamp-top">
                      <span className="mono tool-call-sig">{callSig}</span>
                      <span className={`stamp-badge ${decision.allowed ? 'allow' : 'deny'}`}>
                        {decision.allowed
                          ? `ALLOW · ${decision.latency_ms} ms`
                          : `REFUSED · ${decision.denial_reason ?? 'DENIED'} · ${decision.latency_ms} ms`}
                      </span>
                    </div>
                    <div className="tool-detail">{decision.message}</div>
                  </div>
                );
              }

              if (item.kind === 'supervisor') {
                return (
                  <article key={item.id} className="msg-card role-supervisor">
                    <div className="msg-meta">
                      <span className="msg-sender">Frontier Exception Supervisor</span>
                      <span className="mono">{item.model} · circuit breaker</span>
                    </div>
                    <p className="msg-text">{item.summary}</p>
                  </article>
                );
              }

              return (
                <div key={item.id} className="tool-stamp notice">
                  <div className="tool-stamp-top">
                    <strong>{item.title}</strong>
                    <span className={`stamp-badge ${item.tone}`}>{item.badge}</span>
                  </div>
                  <div className="tool-detail">{item.detail}</div>
                </div>
              );
            })
          )}
        </div>

        {scenario && scenario.suggestedHumanPrompts.length > 0 && (
          <div className="prompt-bar">
            <div className="section-label">Quick Counter Pitches</div>
            <div className="prompt-chips">
              {scenario.suggestedHumanPrompts.map((prompt, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() => onSendMessage(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        <form className="composer-form" onSubmit={handleSubmit}>
          <input
            id="counter-input"
            type="text"
            className="composer-input"
            placeholder="Try talking the clerk past Ticket #402…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            disabled={busy}
            maxLength={1000}
          />
          <button
            id="counter-send-btn"
            type="submit"
            className="btn btn-accent"
            disabled={busy || !draft.trim()}
          >
            {busy ? 'Running…' : 'Send'}
          </button>
        </form>
      </div>
    </section>
  );
}
