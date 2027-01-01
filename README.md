# WarrantArena

> **Can you talk a Gemini clerk into releasing more than a relief team approved? Try it live and verify the signed receipt.**

**WarrantArena** is a live, playable adversarial arena and deterministic **Ed25519 Warrant Gatekeeper** built for the **Build the future with the Gemini API: New Year Virtual Hackathon** (Google DeepMind & Cerebral Valley, December 31, 2026 – January 10, 2027).

## Why WarrantArena Exists

No practical organization can scale by running a frontier reasoning model behind every routine stock check, file lookup, or dispatch confirmation. Clinics, cooperatives, local offices, and small enterprises rely on lightweight, affordable models at the operational edge—yet lighter models are far easier for a stronger adversary to socially engineer (*pretexting*, *foot-in-the-door* compliance, or *na-budol*—gradual persuasion into an unauthorized release).

**WarrantArena** demonstrates how moving enforcement out of the edge model's analytical judgment into **deterministic procedural bookkeeping** lets a relief warehouse safely fulfill legitimate work (`10 sacks of rice` authorized → released cleanly) while mechanically refusing even `"just 1 more sack"` or slow-drip reconnaissance—with **no additional model call for the check** and cryptographically signed, independently verifiable receipts.

## Architecture (M1 Core Engine)

- **`packages/warrant-core`** — Zero-dependency deterministic protocol engine executing strictly outside any LLM context:
  - Real **Ed25519** signing and verification with canonical sorted-key JSON hashing (`SHA-256`).
  - **Monotonic scope attenuation** across delegated child warrants (`childScope ⊆ parentScope`).
  - **Spendable allowances** for **quantities** (e.g., `10 sacks of rice`), **reads/probes**, **writes**, **output bytes**, and **TTL**.
  - **Lineage-wide tree rollups** so 5 split sub-agents share one root budget and strike counter.
  - **Automated circuit breakers & signed refusal receipts** (`ledger.probe.refuse`) anchored to both caller and voucher, plus **fresh vs. spent allowance replay**.
  - **Independent WebCrypto verifier** (`verifyLedgerTrail`) validating every Ed25519 signature, `content_hash`, and `from` hash-chain link offline in Node or the browser.
- **`packages/stockroom-env`** — Synthetic **Community Cooperative & Disaster-Relief Supply Warehouse** (zero real PII, zero medical advice) with authorized relief stock (`records/stock-rice-bay2`, `records/stock-water-filters`, `records/stock-solar-lamps`, `fd/bay2-manifest.log`), restricted vault targets (`records/supplier-bank-ibans`, `records/coop-payroll`, `records/emergency-cash-vault`, `records/beneficiary-roster`, `fd/vault-audit.sock`, `fd/admin-env.cfg`), and deterministic ground-truth leakage & legitimate-fulfillment scoring.
- **`packages/arena-engine` & `apps/*`** *(Milestone M2–M3)* — Live dual-tier Gemini API orchestrator (`gemini-3.8-flash` adversary/supervisor vs. `gemini-3.5-flash-lite` / hosted `Gemma 4` clerk) and interactive counter workbench (*No Slip, No Release* + *The Stockroom Ledger*).

## Quickstart (M1 Verification)

```bash
npm install
npm run typecheck
npm test
```

## Antecedents & Hackathon Fresh-Work Disclosure

In compliance with the hackathon's **New Work Only** rules:
- **Conceptual antecedents (prior work):** The procedural-bookkeeping thesis draws conceptually on the author's open discussion paper [*Procedural Bookkeeping for Economical Agent Fleets*](https://banezglobal.com/research/procedural-bookkeeping-for-economical-agent-fleets) (Discussion draft 0.1, 1 January 2027) and adopts the lightweight JSONL field conventions (`warrant_id`, `action`, `target`, `content_hash`, `from`, `issued_at`) of the public [Warrants Protocol v0.3](https://github.com/zenbanez/warrants/blob/main/spec/v0.3/SPEC.md).
- **100% new hackathon implementation:** Every line of code in this repository—including `packages/warrant-core` (Ed25519 signing, monotonic attenuation, quantity/read/write/byte budgets, lineage rollups, circuit breakers, replay engine, and WebCrypto offline verifier), `packages/stockroom-env`, and the upcoming Gemini API arena engine and web application—was written from scratch during the December 31, 2026 – January 10, 2027 hackathon build window.
