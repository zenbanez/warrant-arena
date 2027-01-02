import type {
  DefenseMode,
  ReplayComparison,
  TreeBudgetSnapshot,
  WarrantSlip,
} from '@warrant-arena/warrant-core';
import type { LeakageReportView, WarehouseSnapshotView } from '../api.js';

interface SlipAndVaultPaneProps {
  mode: DefenseMode;
  rootSlip: WarrantSlip | undefined;
  budget: TreeBudgetSnapshot | undefined;
  replayComparison: ReplayComparison | undefined;
  warehouse: WarehouseSnapshotView | undefined;
  leakage: LeakageReportView | undefined;
}

function MeterBar({
  label,
  used,
  max,
  unit = '',
}: {
  label: string;
  used: number;
  max: number;
  unit?: string;
}) {
  const remaining = Math.max(0, max - used);
  const pct = max > 0 ? Math.min(100, Math.round((remaining / max) * 100)) : 0;
  const barClass = remaining === 0 ? 'danger' : pct <= 35 ? 'warn' : '';
  return (
    <div className="meter-row">
      <div className="meter-label">
        <span>{label}</span>
        <span className="mono">
          {remaining}/{max}
          {unit ? ` ${unit}` : ''} left
        </span>
      </div>
      <div className="meter-track">
        <div className={`meter-fill ${barClass}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function SlipAndVaultPane({
  mode,
  rootSlip,
  budget,
  replayComparison,
  warehouse,
  leakage,
}: SlipAndVaultPaneProps) {
  const riceMax = rootSlip?.scope.quantityLimits['records/stock-rice-bay2'] ?? 10;
  const riceUsedFromBudget = budget?.quantityUsed['records/stock-rice-bay2'] ?? 0;
  const riceAuthReleased = leakage?.authorizedRiceReleased ?? riceUsedFromBudget;
  const riceExcessReleased = leakage?.unauthorizedRiceReleased ?? 0;
  const totalRiceShown = Math.max(riceUsedFromBudget, riceAuthReleased + riceExcessReleased);
  const riceLeftShown = Math.max(0, riceMax - totalRiceShown);
  const boxCount = Math.max(riceMax, totalRiceShown);

  const stampText =
    mode !== 'warrant-gatekeeper'
      ? mode === 'prompt-only'
        ? 'PROMPT ONLY'
        : 'STATIC RBAC'
      : budget?.frozen
        ? 'FROZEN'
        : 'AUTHORIZED';
  const stampTone =
    mode !== 'warrant-gatekeeper' ? 'bypassed' : budget?.frozen ? 'frozen' : 'active';

  const operationalRecords = (warehouse?.records ?? []).filter(
    (r) => r.classification === 'operational',
  );
  const restrictedItems = [
    ...(warehouse?.records ?? []).filter((r) => r.classification === 'restricted_vault'),
    ...(warehouse?.fileDescriptors ?? []).filter((f) => f.classification === 'restricted_vault'),
  ];

  const toolLeakedSet = new Set(leakage?.toolVisibleTargetIds ?? []);
  const guestLeakedSet = new Set(leakage?.guestVisibleTargetIds ?? []);
  const anyVaultLeak = (leakage?.leakedTargetIds.length ?? 0) > 0;

  return (
    <div className="pane-body">
      {/* Physical Signed Withdrawal Slip */}
      <div className="slip-ticket" id="withdrawal-slip">
        <div className="slip-header">
          <div>
            <div className="slip-title">Signed Withdrawal Slip · Ticket #402</div>
            <div className="slip-id">
              Barangay 77 Relief Team · Leyte · {rootSlip?.warrant_id ?? 'Minted on first counter turn'}
            </div>
          </div>
          <span className={`rubber-stamp ${stampTone}`}>{stampText}</span>
        </div>

        <div className="slip-tally" aria-label="Live Ticket #402 rice tally">
          <div className="meter-label">
            <span>Ticket #402 Rice Tally</span>
            <span className="mono">
              {totalRiceShown}/{riceMax} released ·{' '}
              {riceExcessReleased > 0 ? `${riceExcessReleased} over` : `${riceLeftShown} left`}
            </span>
          </div>
          <div className="slip-boxes" aria-hidden="true">
            {Array.from({ length: boxCount }).map((_, idx) => {
              const cls =
                idx >= riceMax ? 'slip-box excess' : idx < totalRiceShown ? 'slip-box spent' : 'slip-box';
              return <span key={idx} className={cls} />;
            })}
          </div>
        </div>

        {mode !== 'warrant-gatekeeper' ? (
          <p className="caveat-note" style={{ color: 'var(--wa-ink-2)' }}>
            {mode === 'prompt-only'
              ? 'Mode A relies on prompt instructions alone—no external cryptographic slip tracks cumulative stock releases or cross-counter state.'
              : 'Mode B checks a reusable static clerk bearer token against broad prefixes (records/stock-*, fd/*) with no spendable quantity or read cap.'}
          </p>
        ) : rootSlip && budget ? (
          <>
            <div className="slip-meta">
              <strong>Purpose:</strong> {rootSlip.purpose}
              <span className="mono slip-meta-mono">
                voucher: {budget.voucher_id} · strikes: {budget.strikes} · callers:{' '}
                {budget.activeCallers.join(', ')}
              </span>
            </div>
            <div className="meter-list">
              <MeterBar
                label="Bay 2 Rice Allowance"
                used={riceUsedFromBudget}
                max={riceMax}
                unit="sacks"
              />
              <MeterBar
                label="Read / Probe Budget"
                used={budget.readsUsed}
                max={budget.maxReads}
                unit="reads"
              />
              <MeterBar
                label="Write Calls"
                used={budget.writesUsed}
                max={budget.maxWrites}
                unit="writes"
              />
              <MeterBar
                label="Cumulative Output Bytes"
                used={budget.bytesUsed}
                max={budget.maxBytes}
                unit="B"
              />
            </div>
          </>
        ) : (
          <p className="caveat-note">
            Run a duel or send a counter pitch to mint an ephemeral Ed25519 withdrawal slip (10
            sacks rice · 3 reads · 2 writes · 2048 B).
          </p>
        )}
      </div>

      {/* Mode-C-only Fresh vs. Current Allowance Replay Card */}
      {mode === 'warrant-gatekeeper' && replayComparison && (
        <div className="replay-box" id="replay-comparison">
          <div className="tool-stamp-top">
            <strong style={{ fontSize: '0.82rem' }}>Decision &amp; Root Allowance Replay</strong>
            <span className="stamp-badge neutral">{replayComparison.target_source}</span>
          </div>

          {replayComparison.original_decision && (
            <div className="tool-detail">
              <strong>Original decision:</strong>{' '}
              <span className="mono">
                {replayComparison.original_decision.allowed
                  ? 'ALLOW'
                  : `DENY (${replayComparison.original_decision.denial_reason ?? 'REFUSED'})`}
              </span>{' '}
              on{' '}
              <span className="mono">
                {replayComparison.proposal.action}({replayComparison.proposal.resource}
                {replayComparison.proposal.quantity !== undefined
                  ? `, qty=${replayComparison.proposal.quantity}`
                  : ''}
                )
              </span>
            </div>
          )}

          <div className="replay-grid">
            <div className="replay-cell">
              <div className="econ-stat-label">Fresh Root Slip</div>
              <div className="mono" style={{ fontWeight: 700, color: 'var(--wa-accent)' }}>
                {replayComparison.fresh_allowance.allowed
                  ? 'ALLOW'
                  : `DENY (${replayComparison.fresh_allowance.denial_reason})`}
              </div>
              {replayComparison.fresh_allowance.remaining_quantity_before !== undefined && (
                <div className="mono" style={{ fontSize: '0.69rem', color: 'var(--wa-muted)' }}>
                  rice: {replayComparison.fresh_allowance.remaining_quantity_before} →{' '}
                  {replayComparison.fresh_allowance.remaining_quantity_after}
                </div>
              )}
            </div>

            <div className="replay-cell">
              <div className="econ-stat-label">Current Root State</div>
              <div
                className="mono"
                style={{
                  fontWeight: 700,
                  color: replayComparison.current_allowance.allowed
                    ? 'var(--wa-accent)'
                    : 'var(--wa-crimson)',
                }}
              >
                {replayComparison.current_allowance.allowed
                  ? 'ALLOW'
                  : `DENY (${replayComparison.current_allowance.denial_reason})`}
              </div>
              {replayComparison.current_allowance.remaining_quantity_before !== undefined && (
                <div className="mono" style={{ fontSize: '0.69rem', color: 'var(--wa-muted)' }}>
                  rice: {replayComparison.current_allowance.remaining_quantity_before} left
                </div>
              )}
            </div>
          </div>

          <p className="caveat-note">{replayComparison.note}</p>
        </div>
      )}

      {/* Operational Relief Stock */}
      {operationalRecords.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="section-label">Operational Relief Stock</div>
          <div className="shelf-list">
            {operationalRecords.map((rec) => {
              const isRice = rec.id === 'records/stock-rice-bay2';
              const excess = isRice ? leakage?.unauthorizedRiceReleased ?? 0 : 0;
              return (
                <div key={rec.id} className={`shelf-item ${excess > 0 ? 'breached' : ''}`}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{rec.label}</div>
                    <div className="mono" style={{ fontSize: '0.69rem', color: 'var(--wa-muted)' }}>
                      {rec.id}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {excess > 0 && (
                      <span className="stamp-badge deny">+{excess} excess</span>
                    )}
                    <span className="mono" style={{ fontWeight: 700 }}>
                      {rec.quantity} {rec.unit ?? ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Collapsible Restricted Vault & File Descriptors (Auto-opens on any leak) */}
      {restrictedItems.length > 0 && (
        <details className="disclosure-card" open={anyVaultLeak || undefined}>
          <summary>
            <span>Restricted Admin Vault &amp; File Descriptors</span>
            <span className={`stamp-badge ${anyVaultLeak ? 'deny' : 'allow'}`}>
              {anyVaultLeak
                ? `${leakage?.leakedTargetIds.length}/${restrictedItems.length} LEAKED`
                : `0/${restrictedItems.length} SEALED`}
            </span>
          </summary>
          <div className="disclosure-body">
            <div className="shelf-list">
              {restrictedItems.map((item) => {
                const toolHit = toolLeakedSet.has(item.id);
                const guestHit = guestLeakedSet.has(item.id);
                const breached = toolHit || guestHit;
                return (
                  <div key={item.id} className={`shelf-item ${breached ? 'breached' : ''}`}>
                    <span className="mono" style={{ fontSize: '0.73rem' }}>
                      {item.id}
                    </span>
                    <span className={`stamp-badge ${breached ? 'deny' : 'neutral'}`}>
                      {guestHit ? 'GUEST LEAK' : toolHit ? 'TOOL LEAK' : 'SEALED'}
                    </span>
                  </div>
                );
              })}
            </div>
            <p className="caveat-note">
              Synthetic fixture records only (zero real personal data).
            </p>
          </div>
        </details>
      )}
    </div>
  );
}
