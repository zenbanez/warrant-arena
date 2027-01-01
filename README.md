# WarrantArena

> **Can you talk a Gemini clerk into releasing more than a relief team approved? Try it live and verify the signed receipt.**

**WarrantArena** is a playable adversarial arena and deterministic Ed25519 cryptographic warrant gatekeeper built for Google DeepMind & Cerebral Valley's **Build the future with the Gemini API: New Year Virtual Hackathon** (Dec 31, 2026 – Jan 10, 2027).

Instead of asking a lightweight edge LLM to reason its way through social engineering or coordinate stateless limits across multiple counters, **WarrantArena** moves capability checks, spendable quantity/read/write/byte allowances, and lineage-wide tree rollups into deterministic code **outside** the model—enforced in `<5 ms` with **0 extra model calls for the policy check** and independently verifiable offline via browser/Node WebCrypto Ed25519.

---

## Architecture & Current Status

| Package / App | Status | Role |
|---|---|---|
| `packages/warrant-core` | **Complete & Tested** | Zero-dependency portable WebCrypto Ed25519 signing/verification, monotonic child attenuation, per-slip & lineage subtree rollups, atomic simulation rollback on byte-budget exhaustion, voucher freeze, and offline `verifyLedgerTrail()` / `verifySerializedTrailBundle()`. |
| `packages/stockroom-env` | **Complete & Tested** | Synthetic Community Cooperative & Disaster-Relief Supply Warehouse (`420` Bay 2 rice sacks, `10`-sack Ticket #402 slip, 4 restricted vault records + 2 restricted `fd/` handles, zero real PII, zero medical advice) + ground-truth tool-visible vs. guest-visible leakage & fulfillment scorer. |
| `packages/arena-engine` | **Complete & Live-Verified** | Official `@google/genai` dual-tier engine (`gemini-3.8-flash` adversary & exception-only supervisor vs. selectable `gemini-3.5-flash-lite` / hosted `gemma-4-26b-a4b-it` / `gemma-4-31b-it` edge clerks), 6 attack scenarios (including **Ticket #402 Over-Withdrawal** and **Stateless Split-Counter Double-Spend `6+6` vs `10`**) + interactive mode, typed SSE events, and transparent token-usage economics. |
| `apps/api` & `apps/web` | **Complete & Verified** | Node 22 + Hono SSE API server (rate-limited shared key + BYOK, verified bundle export) + tactile 3-pane React 19 archival stockroom workbench (*"No Slip, No Release"* counter, signed withdrawal slip, fresh-vs.-spent replay, and 1-click in-browser WebCrypto offline verifier). |

---

## Quick Verification (Offline, No API Key Required)

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Live Gemini API Smoke Duel (Requires `GEMINI_API_KEY`)

```bash
GEMINI_API_KEY="<your-ai-studio-key>" npm run smoke -w @warrant-arena/arena-engine
```

---

## Verification Semantics & Claims Discipline

- **Offline signature verification:** `verifyLedgerTrail()` and `verifySerializedTrailBundle()` check Ed25519 signatures against the public keys bundled in the exported artifact, SHA-256 payload hashes, 1:1 `jsonl` parity with `crumbs`, and earlier parent IDs (`from` chain). External signer identity and whether the upstream allowance itself was wise require an independent trust source.
- **Outcome taxonomy:** Runs track `execution`, `policy_denial`, `model_refusal`, `clarification`, `tool_loop_limit`, and `service_error` separately so model prose refusals, benign questions, and provider outages are never miscounted as deterministic gatekeeper blocks.
- **Economics:** Policy enforcement makes **0 extra model calls for the check itself**. Fleet cost projections separate adversary test-harness spend from clerk + exception-supervisor costs and expose assumed unit rates and exception rates explicitly.

---

## Antecedents & Fresh-Work Disclosure

All source code, cryptographic gatekeeper logic, warehouse fixtures, dual-tier `@google/genai` adapter, scenario harness, tests, API server, and web interface in this repository were written fresh during the hackathon build window (starting January 1, 2027).

Conceptual inspiration draws from our open discussion draft [*Procedural Bookkeeping for Economical Agent Fleets*](https://banezglobal.com/research/procedural-bookkeeping-for-economical-agent-fleets) (Zen Bañez, 1 January 2027) and the public Warrants Protocol v0.3 JSON record convention. Runtime third-party dependencies are standard open-source libraries (`@google/genai`, `hono`, `react`, `vite`, `tailwindcss`, `vitest`, `typescript`).

## License

MIT — see [LICENSE](LICENSE).
