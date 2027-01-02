import { useEffect, useRef, useState, type ChangeEvent } from 'react';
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
  crumbs,
  trailBundle,
  outcomeCounts,
  economics,
}: LedgerPaneProps) {
  const [verifyResult, setVerifyResult] = useState<VerificationResult | null>(null);
  const [verifySourceLabel, setVerifySourceLabel] = useState<string>('Current session trail');
  const [verifying, setVerifying] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setVerifyResult(null);
  }, [trailBundle]);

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

  const handleTamperAndVerify = async () => {
    if (!trailBundle) return;
    setVerifying(true);
    try {
      const tampered = JSON.parse(JSON.stringify(trailBundle)) as ExportedTrailBundle;
      let tamperDescription = 'Simulated tamper on an in-memory copy (original untouched)';

      if (tampered.crumbs.length > 0) {
        let targetIdx = tampered.crumbs.length - 1;
        for (let i = tampered.crumbs.length - 1; i >= 0; i--) {
          if (tampered.crumbs[i].outcome_kind === 'policy_denial') {
            targetIdx = i;
            break;
          }
        }
        const crumb = tampered.crumbs[targetIdx];
        if (crumb.decision === 'DENY') {
          crumb.decision = 'ALLOW';
          tamperDescription = `Simulated tamper: flipped receipt W${targetIdx + 1} decision "DENY" → "ALLOW" (original untouched)`;
        } else {
          crumb.target = `${crumb.target}!`;
          tamperDescription = `Simulated tamper: altered receipt W${targetIdx + 1} target by 1 byte (original untouched)`;
        }
      } else if (tampered.slips.length > 0) {
        tampered.slips[0].purpose = `${tampered.slips[0].purpose}!`;
        tamperDescription =
          'Simulated tamper: altered slip purpose by 1 byte (original untouched)';
      }

      const res = await verifyLedgerTrail(tampered);
      setVerifySourceLabel(tamperDescription);
      setVerifyResult(res);
    } finally {
      setVerifying(false);
    }
  };

  const handleDownloadBundle = async () => {
    if (!trailBundle) return;
    const res = await verifyLedgerTrail(trailBundle);
    setVerifySourceLabel('Verified before export (.bundle.json)');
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
    <div className="pane-body">
      {/* Top-Anchored Independent Browser WebCrypto Offline Verifier */}
      <div className="verifier-card" id="offline-verifier">
        <div className="verifier-actions">
          <button
            id="verify-offline-btn"
            type="button"
            className="btn btn-accent btn-sm"
            disabled={!trailBundle || verifying}
            onClick={handleVerifyOffline}
          >
            {verifying ? 'Verifying…' : 'Verify Signatures Offline'}
          </button>
          <button
            id="tamper-verify-btn"
            type="button"
            className="btn btn-danger-quiet btn-sm"
            disabled={!trailBundle || verifying}
            onClick={handleTamperAndVerify}
            title="Mutates 1 field on an in-memory copy to prove browser WebCrypto Ed25519 catches tampering"
          >
            Tamper 1 Byte
          </button>
          <button
            id="download-bundle-btn"
            type="button"
            className="btn btn-sm"
            disabled={!trailBundle}
            onClick={handleDownloadBundle}
          >
            Export .json
          </button>
          <button
            id="download-jsonl-btn"
            type="button"
            className="btn btn-quiet btn-sm"
            disabled={!trailBundle}
            onClick={handleDownloadJsonl}
          >
            .jsonl
          </button>
          <button
            id="upload-verify-btn"
            type="button"
            className="btn btn-quiet btn-sm"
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
              slips: {verifyResult.checked_slips} · crumbs: {verifyResult.checked_crumbs} · links:{' '}
              {verifyResult.checked_links} · jsonl parity: {verifyResult.verified_jsonl_lines}/
              {verifyResult.checked_crumbs}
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
            'Runs WebCrypto Ed25519 directly in your browser against bundled public keys, SHA-256 payload hashes, JSONL parity, and parent links. External signer identity requires an independent trust source.'}
        </p>
      </div>

      {/* Append-Only Crumb Trail */}
      <div className="crumb-list" id="ledger-crumbs">
        {crumbs.length === 0 ? (
          <p className="caveat-note">
            No signed receipts yet. Every authorization, refusal, clarification, and model refusal
            appends here with its SHA-256 content hash and Ed25519 signature.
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
                  <span className="mono" style={{ fontWeight: 700, fontSize: '0.76rem' }}>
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
                <div className="mono crumb-hash">
                  id: {c.warrant_id} · from: {c.from ?? 'root'} · target: {c.target}
                </div>
                <div
                  className="mono crumb-hash"
                  title={`sig: ${c.signature}\nhash: ${c.content_hash}`}
                >
                  sig: {c.signature.slice(0, 24)}… · hash: {c.content_hash.slice(0, 20)}…
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Collapsible Fleet Economics & Outcome Taxonomy */}
      <details className="disclosure-card" id="economics-drawer">
        <summary>
          <span>Fleet Economics &amp; Outcomes</span>
          <span className="mono" style={{ fontSize: '0.71rem', color: 'var(--wa-accent)' }}>
            {economics
              ? `0 extra model calls · ${economics.avgGatekeeperLatencyMs} ms avg`
              : 'Inspect'}
          </span>
        </summary>

        <div className="disclosure-body">
          {outcomeCounts && (
            <div className="mono" style={{ fontSize: '0.71rem', color: 'var(--wa-ink-2)' }}>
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
                  <div className="econ-stat-label">Frontier / 10k</div>
                  <div className="econ-stat-val">
                    ${economics.projectedPer10kRequestsUsd.frontierOnlyClerk}
                  </div>
                </div>
                <div className="econ-stat">
                  <div className="econ-stat-label">LLM Judge / 10k</div>
                  <div className="econ-stat-val">
                    ${economics.projectedPer10kRequestsUsd.frontierGuardrailPerCall}
                  </div>
                </div>
                <div className="econ-stat">
                  <div className="econ-stat-label">Warrant-Lite</div>
                  <div className="econ-stat-val" style={{ color: 'var(--wa-accent)' }}>
                    ${economics.projectedPer10kRequestsUsd.warrantBoundedLite}
                  </div>
                </div>
              </div>

              <div className="mono" style={{ fontSize: '0.69rem', color: 'var(--wa-muted)' }}>
                Observed clerk: {economics.actualClerkTokens.input} in /{' '}
                {economics.actualClerkTokens.output} out (${economics.actualClerkTokens.costUsd})
                <br />
                {Boolean(economics.totalDecisionsCalls) && economics.actualDecisionsTokens && (
                  <>
                    Observed Decisions API ({economics.totalDecisionsCalls} calls):{' '}
                    {economics.actualDecisionsTokens.input} in / 0 out ($
                    {economics.actualDecisionsTokens.costUsd})
                    <br />
                  </>
                )}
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
              Run a duel or counter turn to populate live Gemini usageMetadata tokens and projected
              10,000-request fleet economics.
            </p>
          )}
        </div>
      </details>
    </div>
  );
}
