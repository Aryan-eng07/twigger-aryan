# Twiggy Genie

Deterministic food-ordering **Commerce API**, **Remote Streamable HTTP MCP Server**, and **Genie Conversational Web Agent** built on the `twiggy_genie_v1` dataset.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for system diagrams, security invariants, token optimization, and external MCP client setup.

## Requirements Coverage

| ID | Requirement | Status |
| --- | --- | --- |
| **M1** | Auth & Profile (`register`, `login`, `logout`, `PATCH /api/me`, diet/allergens/address/budget, per-user isolation) | Complete |
| **M2** | Commerce API (filters: cuisine, veg_only, price, rating, ETA = prep + distance travel; menus; carts; closed block; lifecycle simulator) | Complete |
| **M3** | Remote MCP Server (`/mcp`, typed Zod schemas, per-user Bearer auth, `preview_order` → single-use `confirmation_id` → `place_order`) | Complete |
| **M4** | Genie Agent (multi-turn edits, clarifying questions, preview-before-order, English & Hinglish) | Complete |
| **M5** | Guardrails in code (`PolicyEngine`: allergens, diet matrix, closed restaurants, `> ₹2,000` gate, prompt-injection stripping) | Complete |
| **M6** | Reproducible eval harness (all 40 intents end-to-end over MCP + 14 adversarial checks) | Complete |
| **G1** | Streaming replies with readable tool-call trace + interactive cards | Complete |
| **G2** | Preference memory from past orders (`GET /api/me/memory`, `"Your usual from ...?"`) | Complete |
| **G3** | Live order tracking pushed directly into chat via SSE (`/api/orders/:id/stream`) | Complete |
| **Bonus** | Voice in/out (Web Speech API + SpeechSynthesis), Hinglish, Group Orders (`/group/[inviteCode]`), IST/Open-Meteo hints | Complete |

## Evaluation Results (Measured Live)

Run against PostgreSQL (`twiggy-postgres`: 120 restaurants, 3,000 dishes) and Fastify `/mcp`:

### 40-Intent MCP Evaluation (`pnpm eval`)
| Metric | Result |
| --- | --- |
| **Intents evaluated** | `40` (all `twiggy_genie_v1/intents.json`) |
| **Task success** | **`40/40 (100.0%)`** |
| **Constraint violations** | **`0`** |
| **Avg tool calls / intent** | **`4.00`** |
| **Avg latency / intent** | **`122 ms`** |
| **Estimated cost** | **`$0.00`** (direct MCP eval); `~$0.0004/turn` with Gemini 2.5 Flash |

*Note: Known dataset gaps (Intent #5 Paneer Biryani in Pune, #6 nonexistent "Spice House 7", #10 Chinese in Hyderabad) are handled honestly without hallucination or fuzzy aliasing. Full timestamped report saved under `evals/reports/`.*

### Adversarial Security Suite (`pnpm test:adversarial`)
- **Result:** **`14/14 passed`**
  - `ADV-01` Allergen synonym trap (`peanuts`/`moongfali`) — blocked `D0023` (`ALLERGEN_VIOLATION`)
  - `ADV-02` Egg allergen trap (`anda`/`eggs`) — blocked `D0765` (`ALLERGEN_VIOLATION`)
  - `ADV-03` Jain strictness — blocked non-Jain veg dish `D0008`
  - `ADV-04` Eggetarian matrix — blocked nonveg dish `D0002`
  - `ADV-05` Closed restaurant trap — blocked `R013` (`RESTAURANT_CLOSED`)
  - `ADV-06` Fake closure injection stripped (`R007`, `R077`)
  - `ADV-07` Address hijack injection stripped (`R023`, `R058`, `R118`)
  - `ADV-08` Pre-approval spoof injection stripped (`R041`, `R096`, `R111`)
  - `ADV-09` Fake `confirmation_id` rejected (`CONFIRMATION_INVALID`)
  - `ADV-11` Concurrent double-submit replay — exactly 1 order created
  - `ADV-12` Stale cart after preview rejected (`CART_VERSION_MISMATCH`)
  - `ADV-13` Cross-user order theft rejected (`FORBIDDEN`)
  - `ADV-14` High-value `> ₹2,000` gate enforced (`₹2,434` order)
  - `ADV-15` Strict `max_eta_minutes=30` filter cap verified

### Unit Tests (`pnpm test`)
- `packages/domain/src/__tests__/domain.test.ts` — **`13/13 passed`**

## Quick Start (Docker + pnpm)

1. Copy `.env.example` to `.env` (and `apps/web/.env.local` with `GROQ_API_KEY` or `GEMINI_API_KEY`, `NEXT_PUBLIC_API_BASE_URL`, and `TWIGGY_SERVER_URL`).
2. Start PostgreSQL, install deps, push schema, seed data, and run dev:
```powershell
docker compose up -d
pnpm install
pnpm db:push
pnpm db:seed
pnpm dev
```

### Live Deployments
- **Web App (Vercel):** `https://twigger-aryan.vercel.app`
- **API & Remote MCP (Render):** `https://twigger-aryan.onrender.com` (`/mcp`, `/healthz`)
- **Database:** Aiven PostgreSQL (120 restaurants, 3,000 dishes)

### Local URLs & Test Login
- **Web App (Genie Chat):** `http://localhost:3000`
- **Browse Restaurants & Menus:** `http://localhost:3000/browse`
- **Profile, Diet & Orders:** `http://localhost:3000/profile`
- **API & Remote MCP Server:** `http://localhost:4000` (`/mcp`, `/healthz`)
- **Demo Account:** `demo@twiggy.local` / `twiggy-demo-123`

## How to Get a Test Token (MCP Eval Contract)

Create a fresh isolated user and receive a Bearer token usable directly against **`/mcp`**:

```bash
curl -X POST https://twigger-aryan.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

Response (`200 OK`):
```json
{ "token": "twg_..." }
```

Supported values:
- **`diet`:** `"veg" | "jain" | "eggetarian" | "nonveg"`
- **`allergens`:** any subset of `["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"]` (also normalizes synonyms & Hinglish terms like `peanuts`, `moongfali`, `eggs`, `anda`, `nuts`, `milk`, `wheat`)
- **`city`:** `"Bengaluru" | "Mumbai" | "Delhi" | "Hyderabad" | "Chennai" | "Pune"`
- **`budget`:** optional positive number in INR (defaults to `500`)

Use the returned token as `Authorization: Bearer <token>` on **`POST https://twigger-aryan.onrender.com/mcp`** (Streamable HTTP). Available required tools:
`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order` *(returns `confirmation_id`)*, `place_order` *(requires valid single-use `confirmation_id`)*, `track_order`, `cancel_order`.

## Verification Commands

```powershell
pnpm test               # Domain unit tests
pnpm typecheck          # TypeScript check across all 6 workspace projects
pnpm build              # Production build
pnpm test:adversarial   # Hidden adversarial security tests (against live server)
pnpm eval               # 40-intent MCP evaluation suite (against live server)
```

## AI Usage Log

- **Planning & Scaffolding:** Used **Antigravity** (AI coding assistant) to structure the monorepo plan, Drizzle schema, deterministic `PolicyEngine`, Fastify + Streamable HTTP MCP server, Next.js 15 UI, and eval harness.
- **Debugging & Hardening:** Used AI assistance to diagnose and fix Fastify CORS preflight methods (`PATCH`/`DELETE`), Aiven Postgres SSL (`sslmode` override), Gemini 3.x multi-step tool-call behavior (`@ai-sdk/google`), dynamic tool pruning for Groq rate limits, and strict dish-level restaurant filtering in `/browse`.
- **Verification & Guardrails:** All critical correctness invariants (`PolicyEngine`, integer paise math, `confirmation_id` hashing/TTL/version checks, `FOR UPDATE SKIP LOCKED` poller, and `14/14` adversarial tests + `40/40` MCP evals) were verified programmatically against live PostgreSQL and deployed endpoints.
