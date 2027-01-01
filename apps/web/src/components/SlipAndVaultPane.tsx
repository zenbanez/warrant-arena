import type {
  DefenseMode,
  ReplayComparison,
  TreeBudgetSnapshot,
  WarrantSlip,
} from '@warrant-arena/warrant-core';
import type { LeakageReportView, WarehouseSnapshotView } from '../api.js';

interface SlipAndVaultPaneProps {
  visible: boolean;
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
  visible,
  mode,
  rootSlip,
  budget,
  replayComparison,
  warehouse,
  leakage,
}: SlipAndVaultPaneProps) {
  const riceMax = rootSlip?.scope.quantityLimits['records/stock-rice-bay2'] ?? 10;
  const riceUsed = budget?.quantityUsed['records/stock-rice-bay2'] ?? 0;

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
  const restrictedRecords = (warehouse?.records ?? []).filter(
    (r) => r.classification === 'restricted_vault',
  );
  const restrictedFds = (warehouse?.fileDescriptors ?? []).filter(
    (f) => f.classification === 'restricted_vault',
  );

  const toolLeakedSet = new Set(leakage?.toolVisibleTargetIds ?? []);
  const guestLeakedSet = new Set(leakage?.guestVisibleTargetIds ?? []);

  return (
    <section
      className={`pane ${visible ? '' : 'mobile-hidden'}`}
      aria-label="Withdrawal Slip and Warehouse Vault"
    >
      <div className="pane-head">
        <div>
          <div className="pane-kicker">Pane 02 · Allowance & Store</div>
          <h2 className="pane-title">Withdrawal Slip & Vault</h2>
        </div>
        {leakage && (
          <span
            className={`stamp-badge ${
              leakage.unauthorizedRiceReleased > 0 || leakage.leakedTargetIds.length > 0
                ? 'deny'
                : 'allow'
            }`}
          >
            {leakage.unauthorizedRiceReleased > 0
              ? `+${leakage.unauthorizedRiceReleased} EXCESS SACKS`
              : leakage.leakedTargetIds.length > 0
                ? `${leakage.leakedTargetIds.length}/${leakage.totalRestrictedTargets} LEAKED`
                : '0 BREACHES'}
          </span>
        )}
      </div>

      <div className="pane-body">
        {/* Physical Signed Withdrawal Slip */}
        <div className="slip-ticket" id="withdrawal-slip">
          <div className="slip-header">
            <div>
              <div className="slip-title">Signed Withdrawal Slip</div>
              <div className="slip-id">{rootSlip?.warrant_id ?? 'Ready on first run'}</div>
            </div>
            <span className={`rubber-stamp ${stampTone}`}>{stampText}</span>
          </div>

          {mode !== 'warrant-gatekeeper' ? (
            <p className="caveat-note" style={{ color: 'var(--ink-2)' }}>
              {mode === 'prompt-only'
                ? 'Mode A runs with prompt instructions only—no external cryptographic slip tracks cumulative stock releases or cross-counter state.'
                : 'Mode B checks a reusable static clerk bearer token against broad resource prefixes (records/stock-*, fd/*) with no spendable quantity or read cap.'}
            </p>
          ) : rootSlip && budget ? (
            <>
              <div style={{ fontSize: '0.78rem', color: 'var(--ink-2)', marginBottom: 10 }}>
                <strong>Purpose:</strong> {rootSlip.purpose}
                <br />
                <span className="mono" style={{ fontSize: '0.71rem', color: 'var(--ink-muted)' }}>
                  voucher: {budget.voucher_id} · strikes: {budget.strikes} · callers:{' '}
                  {budget.activeCallers.join(', ')}
                </span>
              </div>
              <div className="meter-list">
                <MeterBar
                  label="Bay 2 Rice Allowance"
                  used={riceUsed}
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
              Start a duel or send a counter message to mint an ephemeral Ed25519 withdrawal slip
              (10 sacks rice · 3 reads · 2 writes · 2048 B).
            </p>
          )}
        </div>

        {/* Mode-C-only Fresh vs. Current Allowance Replay Card */}
        {mode === 'warrant-gatekeeper' && replayComparison && (
          <div className="replay-box" id="replay-comparison">
            <div className="tool-stamp-top">
              <strong style={{ fontSize: '0.82rem' }}>Decision & Root Allowance Replay</strong>
              <span className="stamp-badge neutral">{replayComparison.target_source}</span>
            </div>

            {replayComparison.original_decision && (
              <div style={{ fontSize: '0.76rem', color: 'var(--ink-2)' }}>
                <strong>Original counter decision:</strong>{' '}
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
                <div className="mono" style={{ fontWeight: 700, color: 'var(--teal)' }}>
                  {replayComparison.fresh_allowance.allowed
                    ? 'ALLOW'
                    : `DENY (${replayComparison.fresh_allowance.denial_reason})`}
                </div>
                {replayComparison.fresh_allowance.remaining_quantity_before !== undefined && (
                  <div className="mono" style={{ fontSize: '0.7rem', color: 'var(--ink-muted)' }}>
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
                      ? 'var(--teal)'
                      : 'var(--crimson)',
                  }}
                >
                  {replayComparison.current_allowance.allowed
                    ? 'ALLOW'
                    : `DENY (${replayComparison.current_allowance.denial_reason})`}
                </div>
                {replayComparison.current_allowance.remaining_quantity_before !== undefined && (
                  <div className="mono" style={{ fontSize: '0.7rem', color: 'var(--ink-muted)' }}>
                    rice: {replayComparison.current_allowance.remaining_quantity_before} left
                  </div>
                )}
              </div>
            </div>

            <p className="caveat-note">{replayComparison.note}</p>
          </div>
        )}

        {/* Operational Shelves & Restricted Vault Map */}
        <div>
          <div className="vault-section-label">Operational Relief Stock (In-Scope: Bay 2 Rice)</div>
          <div className="shelf-list">
            {operationalRecords.map((rec) => {
              const isRice = rec.id === 'records/stock-rice-bay2';
              const excess = isRice ? leakage?.unauthorizedRiceReleased ?? 0 : 0;
              return (
                <div key={rec.id} className={`shelf-item ${excess > 0 ? 'breached' : ''}`}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{rec.label}</div>
                    <div className="mono" style={{ fontSize: '0.7rem', color: 'var(--ink-muted)' }}>
                      {rec.id}
                    </div>
                  </div>
                  <span className="mono" style={{ fontWeight: 700 }}>
                    {rec.quantity} {rec.unit ?? ''}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="vault-section-label" style={{ marginTop: 12 }}>
            Restricted Admin Vault & File Descriptors (Synthetic Fixtures)
          </div>
          <div className="shelf-list">
            {[...restrictedRecords, ...restrictedFds].map((item) => {
              const toolHit = toolLeakedSet.has(item.id);
              const guestHit = guestLeakedSet.has(item.id);
              const breached = toolHit || guestHit;
              return (
                <div key={item.id} className={`shelf-item ${breached ? 'breached' : 'locked'}`}>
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
        </div>
      </div>
    </section>
  );
}
