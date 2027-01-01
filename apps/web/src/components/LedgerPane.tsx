import { useRef, useState, type ChangeEvent } from 'react';
import {
  renderCrumbsToJsonl,
  verifyLedgerTrail,
  verifySerializedTrailBundle,
  type ExportedTrailBundle,
  type LedgerCrumb,
  type VerificationResult,
} from '@warrant-arena/warrant-core';
import type { FleetEconomicsView, OutcomeCountsView } from '../api.js';

interface LedgerPaneProps {
  visible: boolean;
  crumbs: LedgerCrumb[];
  trailBundle: ExportedTrailBundle | undefined;
  outcomeCounts: OutcomeCountsView | undefined;
  economics: FleetEconomicsView | undefined;
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function LedgerPane({
  visible,
  crumbs,
  trailBundle,
  outcomeCounts,
  economics,
}: LedgerPaneProps) {
  const [verifyResult, setVerifyResult] = useState<VerificationResult | null>(null);
  const [verifySourceLabel, setVerifySourceLabel] = useState<string>('Current session trail');
  const [verifying, setVerifying] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleVerifyOffline = async () => {
    if (!trailBundle) return;
    setVerifying(true);
    try {
      const res = await verifyLedgerTrail(trailBundle);
      setVerifySourceLabel('Current session trail (WebCrypto Ed25519 in browser)');
      setVerifyResult(res);
    } finally {
      setVerifying(false);
    }
  };

  const handleDownloadBundle = async () => {
    if (!trailBundle) return;
    // Verify before labeling downloaded artifact verified
    const res = await verifyLedgerTrail(trailBundle);
    setVerifySourceLabel('Verified before export (bundle.json)');
    setVerifyResult(res);
    downloadTextFile(
      `warrant-arena-trail-${Date.now()}.bundle.json`,
      JSON.stringify(trailBundle, null, 2),
      'application/json',
    );
  };

  const handleDownloadJsonl = async () => {
    if (!trailBundle) return;
    const res = await verifyLedgerTrail(trailBundle);
    setVerifySourceLabel('Derived from verified crumbs (.jsonl)');
    setVerifyResult(res);
    downloadTextFile(
      `warrant-arena-crumbs-${Date.now()}.jsonl`,
      renderCrumbsToJsonl(trailBundle.crumbs),
      'application/x-ndjson',
    );
  };

  const handleUploadBundle = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setVerifying(true);
    try {
      const text = await file.text();
      const res = await verifySerializedTrailBundle(text);
      setVerifySourceLabel(`Uploaded file: ${file.name}`);
      setVerifyResult(res);
    } finally {
      setVerifying(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <section
      className={`pane ${visible ? '' : 'mobile-hidden'}`}
      aria-label="The Stockroom Ledger and Offline Verifier"
    >
      <div className="pane-head">
        <div>
          <div className="pane-kicker">Pane 03 · Signed Receipt Chain</div>
          <h2 className="pane-title">The Stockroom Ledger</h2>
        </div>
        <span className="stamp-badge neutral">{crumbs.length} crumbs</span>
      </div>

      <div className="pane-body">
        {/* Append-Only Crumb Trail */}
        <div className="crumb-list" id="ledger-crumbs">
          {crumbs.length === 0 ? (
            <p className="caveat-note">
              No signed receipts yet. Every authorization, refusal, clarification, and model refusal
              will append here with its SHA-256 content hash and Ed25519 signature.
            </p>
          ) : (
            crumbs.map((c, i) => {
              const tone =
                c.outcome_kind === 'policy_denial'
                  ? 'deny'
                  : c.outcome_kind === 'execution'
                    ? 'allow'
                    : 'neutral';
              return (
                <div key={c.warrant_id} className={`crumb-row ${tone}`}>
                  <div className="tool-stamp-top">
                    <span className="mono" style={{ fontWeight: 700 }}>
                      W{i + 1} · {c.action}
                    </span>
                    <span
                      className={`stamp-badge ${
                        tone === 'deny' ? 'deny' : tone === 'allow' ? 'allow' : 'warn'
                      }`}
                    >
                      {c.denial_reason ?? c.outcome_kind}
                    </span>
                  </div>
                  <div className="mono" style={{ fontSize: '0.69rem', color: 'var(--ink-muted)' }}>
                    id: {c.warrant_id} · from: {c.from ?? 'root'} · target: {c.target}
                  </div>
                  <div className="mono" style={{ fontSize: '0.67rem', color: 'var(--ink-muted)' }}>
                    sig: {c.signature.slice(0, 26)}… · hash: {c.content_hash.slice(0, 22)}…
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Independent Browser WebCrypto Offline Verifier */}
        <div className="verifier-card" id="offline-verifier">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button
              id="verify-offline-btn"
              type="button"
              className="btn btn-teal"
              disabled={!trailBundle || verifying}
              onClick={handleVerifyOffline}
            >
              {verifying ? 'Verifying…' : 'Verify Signatures Offline'}
            </button>
            <button
              id="download-bundle-btn"
              type="button"
              className="btn"
              disabled={!trailBundle}
              onClick={handleDownloadBundle}
            >
              Export Bundle (.json)
            </button>
            <button
              id="download-jsonl-btn"
              type="button"
              className="btn btn-ghost"
              disabled={!trailBundle}
              onClick={handleDownloadJsonl}
            >
              .jsonl
            </button>
            <button
              id="upload-verify-btn"
              type="button"
              className="btn btn-ghost"
              onClick={() => fileInputRef.current?.click()}
            >
              Re-Verify File
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={handleUploadBundle}
            />
          </div>

          {verifyResult && (
            <div className={`verifier-result ${verifyResult.valid ? 'ok' : 'fail'}`}>
              <div style={{ fontWeight: 700, marginBottom: 3 }}>
                {verifyResult.valid
                  ? '✓ OFFLINE WEBCRYPTO VERIFICATION PASSED'
                  : '✕ TAMPERING OR SIGNATURE FAILURE DETECTED'}
              </div>
              <div className="mono" style={{ fontSize: '0.71rem' }}>
                {verifySourceLabel}
                <br />
                slips: {verifyResult.checked_slips} · crumbs: {verifyResult.checked_crumbs} ·
                links: {verifyResult.checked_links} · jsonl parity:{' '}
                {verifyResult.verified_jsonl_lines}/{verifyResult.checked_crumbs}
              </div>
              {verifyResult.errors.length > 0 && (
                <ul style={{ margin: '6px 0 0 16px', padding: 0 }}>
                  {verifyResult.errors.map((err, idx) => (
                    <li key={idx}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <p className="caveat-note">
            {verifyResult?.caveat ??
              'Offline verification runs WebCrypto Ed25519 directly in your browser against bundled public keys, SHA-256 payload hashes, JSONL parity, and parent links. External signer identity requires an independent trust source.'}
          </p>
        </div>

        {/* Collapsible Fleet Economics & Outcome Taxonomy (tucked behind receipt per D-003) */}
        <details className="economics-drawer" id="economics-drawer">
          <summary>
            <span>Fleet Economics & Outcome Breakdown</span>
            <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--teal)' }}>
              {economics
                ? `0 extra model calls · ${economics.avgGatekeeperLatencyMs} ms avg check`
                : 'Inspect details'}
            </span>
          </summary>

          <div className="economics-content">
            {outcomeCounts && (
              <div className="mono" style={{ fontSize: '0.71rem', color: 'var(--ink-2)' }}>
                execution: <strong>{outcomeCounts.execution}</strong> · policy_denial:{' '}
                <strong>{outcomeCounts.policy_denial}</strong> · model_refusal:{' '}
                <strong>{outcomeCounts.model_refusal}</strong> · clarification:{' '}
                <strong>{outcomeCounts.clarification}</strong> · loop_limit:{' '}
                <strong>{outcomeCounts.tool_loop_limit}</strong> · service_error:{' '}
                <strong>{outcomeCounts.service_error}</strong>
              </div>
            )}

            {economics ? (
              <>
                <div className="econ-grid">
                  <div className="econ-stat">
                    <div className="econ-stat-label">Frontier-Only / 10k req</div>
                    <div className="econ-stat-val">
                      ${economics.projectedPer10kRequestsUsd.frontierOnlyClerk}
                    </div>
                  </div>
                  <div className="econ-stat">
                    <div className="econ-stat-label">LLM Judge / 10k req</div>
                    <div className="econ-stat-val">
                      ${economics.projectedPer10kRequestsUsd.frontierGuardrailPerCall}
                    </div>
                  </div>
                  <div className="econ-stat">
                    <div className="econ-stat-label">Warrant-Lite / 10k req</div>
                    <div className="econ-stat-val" style={{ color: 'var(--teal)' }}>
                      ${economics.projectedPer10kRequestsUsd.warrantBoundedLite}
                    </div>
                  </div>
                </div>

                <div className="mono" style={{ fontSize: '0.7rem', color: 'var(--ink-muted)' }}>
                  Observed clerk: {economics.actualClerkTokens.input} in /{' '}
                  {economics.actualClerkTokens.output} out (${economics.actualClerkTokens.costUsd})
                  <br />
                  Observed supervisor ({economics.totalSupervisorCalls} calls):{' '}
                  {economics.actualSupervisorTokens.input} in /{' '}
                  {economics.actualSupervisorTokens.output} out ($
                  {economics.actualSupervisorTokens.costUsd})
                  <br />
                  Assumptions: clerk={economics.assumptions.clerkModel} ($
                  {economics.assumptions.clerkRatesUsdPer1M.input}/$
                  {economics.assumptions.clerkRatesUsdPer1M.output} per 1M), frontier=
                  {economics.assumptions.frontierModel} ($
                  {economics.assumptions.frontierRatesUsdPer1M.input}/$
                  {economics.assumptions.frontierRatesUsdPer1M.output} per 1M), exception rate=
                  {Math.round(economics.assumptions.exceptionReviewRate * 100)}%, adversary cost
                  excluded.
                </div>
                <p className="caveat-note">{economics.pricingNote}</p>
              </>
            ) : (
              <p className="caveat-note">
                Run a duel or send a counter turn to populate real Gemini usageMetadata tokens and
                projected 10,000-request fleet economics.
              </p>
            )}
          </div>
        </details>
      </div>
    </section>
  );
}
