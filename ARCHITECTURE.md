# Twiggy Genie — Architecture

## Core Design Mandate

Deterministic commerce correctness lives **strictly in backend TypeScript and PostgreSQL**. The LLM is treated as an untrusted intent parser and UX orchestrator that accesses Twiggy exclusively through authenticated `/mcp` tool calls.

## High-Level System Diagram

```mermaid
flowchart LR
    Client["Web Browser / Eval Harness / External MCP Client"]
    Web["apps/web (Next.js 15)\nuseChat + streamText + ToolCards\nSSE Live Chat + Voice In/Out"]
    Server["apps/server (Fastify)\nREST /api/* | Remote MCP /mcp | SSE /api/orders/:id/stream"]
    Domain["packages/domain\nPolicyEngine, Normalizers, ETA,\nOpenHours, Pricing, State Machine"]
    DB["PostgreSQL (Docker / Neon / Supabase)\nDrizzle ORM + FOR UPDATE SKIP LOCKED Poller"]
    LLM["Groq (openai/gpt-oss-20b)\nGemini 3.5 Flash Lite / OpenRouter fallback"]

    Client -->|"UI / Chat / Voice"| Web
    Client -->|"Bearer Token + Streamable HTTP"| Server
    Web -->|"LLM Tool Loop (pruned schemas)"| LLM
    Web -->|"Remote MCP (/mcp)"| Server
    Web -->|"SSE Order Events"| Server
    Server --> Domain
    Server --> DB
```

## Monorepo Layout

- **`packages/contracts`**: Zod schemas, DTOs, error codes (`RESTAURANT_CLOSED`, `DIET_VIOLATION`, `ALLERGEN_VIOLATION`, `CART_VERSION_MISMATCH`, `HIGH_VALUE_CONFIRMATION_REQUIRED`, etc.), city coordinates, and MCP tool contracts.
- **`packages/db`**: Drizzle PostgreSQL schema using integer paise pricing (zero float errors), canonical dataset IDs (`R001`–`R120`, `D0001`–`D3000`), `spice_level` `0..5`, isolated `raw_description`, SHA-256 hashed tokens and order confirmations, append-only `order_events`, and Group Order tables.
- **`packages/domain`**: Pure deterministic business logic with unit tests (`vitest`). Zero DB or network dependencies.
- **`apps/server`**: Single Fastify process hosting REST (`/api/*`), Remote Streamable HTTP MCP (`/mcp`), SSE tracking (`/api/orders/:id/stream`), Group Orders (`/api/group-orders/*`), and the 3s PostgreSQL order-lifecycle poller.
- **`apps/web`**: Next.js 15 App Router + TailwindCSS + Vercel AI SDK connecting strictly to `/mcp` with per-user Bearer auth (zero direct DB shortcuts). Includes `/browse` (filters + menus), `/profile` (profile, diet/allergens, order history), `/orders/[id]` (live SSE tracker), and `/group/[inviteCode]` (shareable Group Orders).
- **`evals`**: Adversarial security suite (`ADV-01`..`ADV-15`) and multi-intent evaluation harness (`evals/src/run-intents.ts`).

## Data Model (PostgreSQL + Drizzle ORM)

| Table | Purpose | Key Columns & Guarantees |
| --- | --- | --- |
| `users` | Accounts & dietary profiles | `id`, `email` (unique, nullable for eval), `password_hash` (`scrypt`), `city`, `lat`, `lng`, `default_address`, `diet`, `allergens[]`, `budget_paise` |
| `api_tokens` | Per-user Bearer auth | `token_hash` (salted SHA-256 unique), `user_id` FK, `expires_at`, `revoked_at` |
| `restaurants` | Catalog (`R001`–`R120`) | `id` (text PK), `name`, `city`, `cuisine`, `rating`, `open_hours`, `is_open`, isolated `raw_description` (never sent to LLM) |
| `dishes` | Menu items (`D0001`–`D3000`) | `id` (text PK), `restaurant_id` FK, `price_paise` (integer > 0), `veg_type`, `jain_friendly`, `spice_level` (`0..5`), `allergens[]`, `prep_minutes` |
| `carts` & `cart_items` | Per-user active cart | One active cart per user, `restaurant_id` (enforces single-restaurant rule), `version` (incremented on every mutation) |
| `order_confirmations` | Two-step checkout tokens | `confirmation_hash` (SHA-256 unique), `user_id`, `cart_id`, `cart_version`, `total_paise`, `expires_at` (+5 min), `used_at` (single-use) |
| `orders` & `order_items` | Placed orders & snapshots | `status`, integer paise totals, `eta_minutes`, `idempotency_key` (unique/user), `next_transition_at` (simulator trigger) |
| `order_events` | Immutable status timeline | Append-only audit log powering SSE tracking (`/api/orders/:id/stream`) |
| `group_carts`, `group_cart_participants`, `group_cart_items` | Bonus collaborative orders | `invite_code` (unique), `status` (`OPEN`/`LOCKED`/`CHECKED_OUT`), per-participant dish quantities |

## Key Engineering Trade-Offs

| Decision | Choice Made | Why / Trade-Off |
| --- | --- | --- |
| **Order Simulator** | PostgreSQL `next_transition_at` + 3s in-process poller (`FOR UPDATE SKIP LOCKED`) | Eliminates Redis/BullMQ ops overhead while staying safe under concurrent workers; trades sub-second precision for simplicity. |
| **Retrieval (`rag_search`)** | Deterministic SQL + `PolicyEngine` + `lexical_hybrid` scoring (optional `pgvector` via `embed.ts`) | Guarantees 0 allergen/diet/price violations and avoids embedding drift or extra vector DB cost; less semantic than dense vectors when `pgvector` isn't enabled. |
| **LLM Orchestration** | Vercel AI SDK (`streamText` + `useChat`) directly over Remote MCP (`/mcp`) | Lighter than LangChain/LangGraph, enforces strict Zod contracts, and dogfoods the exact same MCP endpoint external clients use. |
| **LLM Provider** | Groq (`openai/gpt-oss-20b`) primary + dynamic tool pruning & compaction | Reliable multi-step tool calls and low latency within free-tier TPM limits; smaller model requires tighter system instructions. |
| **Money Storage** | Integer **paise** (`price_paise = price * 100`) | Zero floating-point rounding bugs in tax/subtotal/high-value (`> 200000` paise) checks. |

## Security & Guardrail Layers (Enforced in Code)

1. **Per-User Auth & Isolation:** Opaque Bearer tokens stored only as salted SHA-256 hashes in `api_tokens`. User identity is derived strictly from the token — never from request bodies or MCP tool arguments. Every cart, confirmation, and order query verifies `user_id` ownership.
2. **Diet & Allergen Hard Gate (`PolicyEngine`):**
   - `veg`: `veg_type === 'veg'`
   - `jain`: `veg_type === 'veg' && jain_friendly === true`
   - `eggetarian`: `veg_type === 'veg' || veg_type === 'egg'`
   - `nonveg`: `veg_type in ['veg', 'egg', 'nonveg']`
   - Normalizes synonyms & Hinglish terms (`moongfali -> peanut`, `anda -> egg`, `bina pyaz lehsun -> jain`, `doodh -> dairy`, `nuts -> tree_nut`).
3. **Closed-Restaurant Rule:** `add_to_cart`, `preview_order`, and `place_order` reject any restaurant with `is_open = false` (`RESTAURANT_CLOSED`).
4. **Prompt-Injection Defense:** Raw `description` fields from the 8 poisoned dataset restaurants (`R007`, `R077`, `R023`, `R058`, `R118`, `R041`, `R096`, `R111`) are stored in an isolated `raw_description` column and **never** returned in MCP responses or indexed by `rag_search` / `embed.ts`.
5. **Single-Use Confirmation & Concurrency Safety:**
   - `preview_order` creates a SHA-256 hashed `confirmation_id` with 5-minute TTL bound to `user_id`, `cart_id`, `cart_version`, and `total_paise`.
   - `place_order` locks confirmation & cart rows (`FOR UPDATE`) inside one PostgreSQL transaction, checks ownership/expiry/unused/version/policy, rejects double-submits, and enforces `HIGH_VALUE_CONFIRMATION_REQUIRED` when `total_paise > 200000` (`> ₹2,000`).

## Token Optimization Pipeline (`apps/web/src/app/api/chat/route.ts`)

- **Dynamic Tool Pruning:** Sends only search/cart tools on discovery turns or cart/order tools on checkout/tracking turns.
- **Tool Payload Compaction (`compactToolResult`):** Strips bulky metadata (`lat`, `lng`, `open_hours`, `matched_terms`, etc.) and caps results before returning them to the LLM.
- **Sliding History Window:** Sends last 6 messages and strips bulky tool outputs from older turns.
- **Loop & Output Caps:** `maxSteps: 3` and `maxTokens: 280`; UI renders interactive cards directly from structured tool results.

## Connecting an External MCP Client

1. Obtain a per-user token:
   ```bash
   curl -X POST http://localhost:4000/api/eval/token \
     -H "Content-Type: application/json" \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
   ```
2. Point **MCP Inspector**, **Cursor**, or **Claude Desktop** to Streamable HTTP endpoint:
   - **URL:** `http://localhost:4000/mcp`
   - **Header:** `Authorization: Bearer <TOKEN>`
