export function ApplicationsBand() {
  return (
    <section className="story-band" aria-labelledby="story-band-heading">
      <div className="story-band-inner">
        <div className="story-header">
          <div>
            <div className="section-label">The Story · Before → After</div>
            <h2 id="story-band-heading" className="story-heading">
              Why bounded slips beat bigger prompts—and where this applies next.
            </h2>
          </div>
          <p className="story-lead">
            Frontier models can still lose count across parallel counters or get talked past verbal
            policies. Spendable <strong>Ed25519 warrants</strong> turn security from fragile
            reasoning into deterministic bookkeeping (with <strong>0 extra model calls</strong>)—and
            an optional <strong>Gemini Decisions API</strong> toggle adds zero-output-token semantic
            pre-triage when you want early social-engineering signals.
          </p>
        </div>

        <div className="before-after-story-grid">
          <article className="story-contrast-card before">
            <div className="story-card-top">
              <span className="stamp-badge deny">BEFORE · PROMPT &amp; STATIC TOKENS</span>
              <span className="mono story-metric">Stateless · High Cost</span>
            </div>
            <h3>Guessing policy inside every prompt</h3>
            <ul>
              <li>
                Two parallel clerks both honor “6 sacks on Ticket #402” (<strong>12 &gt; 10</strong>
                )—even frontier models break when state is split across counters.
              </li>
              <li>
                Static RBAC bearer tokens grant broad prefix access with no spendable cap, byte
                ceiling, or automatic circuit breaker.
              </li>
              <li>
                Adding an LLM-judge on every tool call doubles latency and token spend at fleet
                scale without producing offline-verifiable proof.
              </li>
            </ul>
          </article>

          <article className="story-contrast-card after">
            <div className="story-card-top">
              <span className="stamp-badge allow">AFTER · WARRANT GATEKEEPER (+ OPTIONAL TRIAGE)</span>
              <span className="mono story-metric">&lt;5 ms Check · 0 Required Calls</span>
            </div>
            <h3>Procedural bookkeeping on economical clerks</h3>
            <ul>
              <li>
                <strong>Core · Economical Edge Clerk + Ed25519 Slip:</strong>{' '}
                <code className="mono">Flash-Lite</code> or <code className="mono">Gemma 4</code>{' '}
                executes routine counter work; the gatekeeper deducts lineage-wide stock and halts
                double-spends in &lt;5 ms with <strong>0 extra model calls</strong>.
              </li>
              <li>
                <strong>
                  Optional Toggle · Gemini Decisions API (<code className="mono">gemini-decision-2</code>):
                </strong>{' '}
                Can be switched on in Options to flag social engineering or vault probes up front
                with <strong>0 output tokens</strong>—never required for enforcement.
              </li>
              <li>
                <strong>Exception Supervisor + Offline Proof:</strong>{' '}
                <code className="mono">Gemini 3.8 Flash</code> wakes only when a strike freezes the
                slip, leaving an offline-verifiable Ed25519 receipt chain.
              </li>
            </ul>
          </article>
        </div>

        <div className="apps-header">
          <div className="section-label">The After · Real-World Applications</div>
          <h3 className="apps-subheading">Where warranted agent fleets unlock safe autonomy</h3>
        </div>

        <div className="apps-grid">
          <article className="app-card">
            <div className="app-card-kicker mono">01 · HUMANITARIAN &amp; CO-OP LOGISTICS</div>
            <h4>Disaster-Relief &amp; Supply Warehouses</h4>
            <p>
              Field stockrooms issue rice, water, and emergency kits across disconnected trucks and
              volunteers using spendable vouchers—preventing double-dispensing while keeping
              beneficiary and donor rosters sealed.
            </p>
          </article>

          <article className="app-card">
            <div className="app-card-kicker mono">02 · LOCAL COMMERCE &amp; MSME DESKS</div>
            <h4>24/7 Order, Pricing &amp; Inventory Clerks</h4>
            <p>
              Economical clerks answer late-night customer inquiries and issue bounded order holds
              or discount slips so an AI front desk never invents prices, over-commits stock, or
              approves unverified refunds.
            </p>
          </article>

          <article className="app-card">
            <div className="app-card-kicker mono">03 · CIVIC &amp; PUBLIC-SECTOR COUNTERS</div>
            <h4>Grant, Stipend &amp; Voucher Disbursements</h4>
            <p>
              Municipal agencies and cooperatives enforce hard per-ticket caps across branch desks
              and export self-contained Ed25519 receipt bundles that auditors verify offline without
              relying on vendor logs.
            </p>
          </article>

          <article className="app-card">
            <div className="app-card-kicker mono">04 · MULTI-AGENT ENGINEERING FLEETS</div>
            <h4>Bounded Sub-Agent Tool Delegation</h4>
            <p>
              Orchestrators mint narrower, short-lived child warrants for worker sub-agents—capping
              cumulative reads, writes, and output bytes across the whole tree and escalating only
              true exceptions to frontier models.
            </p>
          </article>
        </div>
      </div>
    </section>
  );
}
