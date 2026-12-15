# GEMINI.md - Polymorph Project Context

> **Purpose:** Architecture-first context for Google's Gemini CLI. Describes the system structure, technologies, and data flow. For workflow guidance (skill invocation, behavioral guardrails, investigation standards), see [`CLAUDE.md`](./CLAUDE.md). The two files intentionally diverge — keep architecture changes here, workflow changes there.

## Project Overview

Polymorph is an AI platform with a generative UI for research, creation, and exploration. Research is its first capability, with code generation, image creation, and multimodal features expanding the platform.

**Stack:** Next.js 16 (App Router), React 19, TypeScript (strict), Bun, Tailwind CSS v4, shadcn/ui

### Core Technologies

- **Framework:** Next.js 16 (App Router), React 19, TypeScript (strict)
- **Runtime:** Bun
- **AI Orchestration:** Vercel AI SDK (`ToolLoopAgent`)
- **Database:** PostgreSQL (via Supabase) with Drizzle ORM
- **Auth:** Supabase Auth
- **Storage:** Supabase Storage
- **Caching/Rate Limiting:** Upstash Redis
- **Search:** Brave (primary), Tavily (fallback), Exa, SearXNG, Firecrawl
- **App AI Providers:** DeepSeek V4 Flash/Pro via OpenRouter for text; Google Gemini image generation via Vercel AI Gateway
- **Evals Judge Provider:** OpenRouter-backed `google/gemini-3.1-flash-lite-preview` in `services/evals`
- **Styling:** Tailwind CSS v4 + shadcn/ui
- **Testing:** Vitest
- **Tracing:** Arize Phoenix

## Architecture

### AI Agent Pipeline

The core flow is: `app/api/chat/route.ts` → `lib/agents/chat/route-handler.ts` → `lib/agents/chat/registry.ts` → selected chat agent → tools → streaming response.

- **Chat agents** (`lib/agents/chat/*`): Use Vercel AI SDK's `ToolLoopAgent` through a shared factory:
  - **Search agent**: max 20 steps, forced optimized search, display tools, geo helpers, and conditional canvas/image tools
  - **Research agent**: max 50 steps, full search types, `todoWrite`, `competitorResearch`, display tools, geo helpers, and conditional canvas/image tools
  - **Build agent**: max 20 steps, artifact-intake prompting, search/display/geo helpers, and conditional canvas/image tools
- **Canvas artifact tools** (conditional): `createCanvasArtifact`, `updateCanvasArtifact`, `readCanvasArtifact` — generate, iterate, and read React SPA artifacts compiled server-side via esbuild + Tailwind CSS v4
- **Image generation** (conditional): `generateImage` — generates images via Gemini 2.5 Flash Image when image context is available
- **Tools** (`lib/tools/`): `search` (Brave primary, Tavily fallback, plus Exa, SearXNG, Firecrawl), `fetch` (web content extraction), `todoWrite` (task management), `dynamic` (MCP/runtime-defined tools)
- **Model selection** (`lib/utils/model-selection.ts`): Resolves model by search mode + model type (speed/quality). Defaults: DeepSeek V4 Flash (speed) and DeepSeek V4 Pro (quality), both via OpenRouter. If OpenRouter is unavailable and Gateway is enabled, OpenRouter model IDs can be routed through Gateway. The factory at `lib/agents/chat/factory.ts` upgrades Speed → Quality automatically when a canvas tool context is present.
- **Provider registry** (`lib/utils/registry.ts`): Wraps multiple AI providers (openrouter, gateway, openai, anthropic, google, openai-compatible, ollama) via `createProviderRegistry`

### Database (Drizzle + Supabase PostgreSQL)

Schema in `lib/db/schema.ts` with core tables:

- **chats** → **messages** (cascade delete; `messages.ui_message` stores the canonical AI SDK UIMessage)
- **canvasArtifacts** → **canvasArtifactVersions** (cascade delete)
- **feedback** — user feedback storage
- User-scoped tables use Row-Level Security (RLS) via `current_setting('app.current_user_id')`; public cache/feedback and authenticated eval reads use narrower policies
- Server actions in `lib/actions/chat.ts` use `unstable_cache` with revalidation tags

### Streaming

- `lib/streaming/create-chat-stream-response.ts` — authenticated chat streaming
- `lib/streaming/create-ephemeral-chat-stream-response.ts` — anonymous/guest streaming
- Responses are SSE with message parts streamed incrementally

### Auth

Supabase Auth with three client patterns:

- `lib/supabase/client.ts` — browser client
- `lib/supabase/server.ts` — server-side client (cookies-based)
- `lib/supabase/middleware.ts` — session refresh in middleware
- **Guest mode**: `ENABLE_GUEST_CHAT=true` lets unauthenticated users search immediately. When unset or false, root chat requires sign-in. Guest chats are ephemeral (not persisted), new guest UI sessions default to speed-mode models, and guest traffic is rate-limited per IP via Upstash Redis in cloud deployments.

### Canvas Artifacts

Canvas is the active artifact model. It is always-on (no feature flag gating).

- **Compile pipeline** (`lib/canvas/compiler/`): Server-side esbuild + Tailwind CSS v4 compiles React SPA source into a single self-contained HTML string served via `iframe.srcdoc`
- **One-artifact-per-chat rule:** Each chat maps to at most one canvas artifact
- **Canvas service** (`lib/canvas/service.ts`): CRUD operations with optimistic concurrency (revision counter)
- **Validation** (`lib/canvas/validation/`): Source validation and normalization before compilation
- **Guest security** (`lib/canvas/guest-token.ts`): HMAC-SHA256 signed tokens for guest artifact continuity
- **Workspace UI** (`components/canvas/`): Split-view workspace with live preview, CodeMirror editor, diagnostics panel, and version history

### Observability (Arize Phoenix)

OpenTelemetry tracing to a self-hosted Arize Phoenix instance, gated by `ENABLE_TRACING=true`.

- **Instrumentation** (`instrumentation.ts`): Registers OTel with Phoenix OTLP exporter. Uses `isProductionTarget()` from `lib/config/env.ts` to enforce HTTPS on the collector endpoint in production environments (Vercel, Railway, or generic `NODE_ENV=production`). Sets `deployment_environment` attribute from `VERCEL_ENV`, `RAILWAY_ENVIRONMENT`, or `NODE_ENV`.
- **Telemetry** (`lib/utils/telemetry.ts`): `flushTraces()` forces pending spans to export before serverless shutdown via `Promise.race` with configurable timeout. Warns on timeout or missing `forceFlush` provider.
- **Production detection** (`lib/config/env.ts`): `isProductionTarget()` consolidates Vercel (`VERCEL_ENV`, `VERCEL_TARGET_ENV`), Railway (`RAILWAY_ENVIRONMENT`), and generic `NODE_ENV` checks into a single reusable function.

### Evals Service

Offline evaluation pipeline (`services/evals/`) running as a Railway cron service:

- **Sampler** (`services/evals/src/sampler.ts`): Queries recent chats from Supabase Postgres using parameterized SQL with safe `parseCitations()` JSON parsing
- **Evaluators** (`services/evals/src/evaluators/`): Five LLM-judge evaluators (faithfulness, relevance, response quality, safety, citation accuracy) built with a shared factory pattern (`create-evaluator.ts`). Shared `extractVerdict()` uses word-boundary matching to prevent substring false positives
- **Judge model** (`services/evals/src/judge-model.ts`): Uses the Anthropic provider by default (`JUDGE_PROVIDER=anthropic`) with `JUDGE_MODEL` defaulting to `claude-sonnet-5-5`; `JUDGE_PROVIDER=openrouter` keeps the OpenRouter judge
- **Config** (`services/evals/src/config.ts`): NaN-safe `validInt()` parsing for `SAMPLE_SIZE` and `LOOKBACK_HOURS`
- **Robustness**: `closeDb()` guaranteed on all exit paths; `withRetry()` validates `maxAttempts >= 1`

### Generative UI

Components render AI SDK UI message parts: `answer-section.tsx`, `search-section.tsx`, `reasoning-section.tsx`, Tool UI components, and the `canvas/` directory for canvas artifacts. Persisted messages read from the canonical `messages.ui_message` JSONB payload.

## Commands

- `bun dev` — dev server on port 43100
- `bun run build` — production build
- `bun lint` — ESLint
- `bun typecheck` — TypeScript checking
- `bun format` — Prettier format
- `bun format:check` — Prettier check
- `bun run test` — Vitest (single run)
- `bun run test -- path/to/file.test.ts` — run a single test file
- `bun run test:watch` — Vitest watch mode
- `bun run migrate` — run Drizzle migrations
- `bun run chat` — CLI chat tool (`scripts/chat-cli.ts`)
- `npx supabase start` — local Supabase (DB:44322, API:44321, Studio:44323)

## Code Conventions

### Formatting (Prettier)

No semicolons, single quotes, no trailing commas, 2-space indent, avoid arrow parens, LF line endings.

### Import Order (ESLint enforced)

Strict import sorting via `simple-import-sort`:

1. `react`, `next`
2. Third-party (`@?\\w`)
3. Internal in order: `@/types` → `@/config` → `@/lib` → `@/hooks` → `@/components/ui` → `@/components` → `@/registry` → `@/styles` → `@/app`
4. Side effects, parent imports, relative imports, styles

### Path Aliases

`@/*` maps to project root. Use `@/lib/...`, `@/components/...`, etc.

### Quality Standards

- Fix every warning and error encountered. Run `bun lint` and `bun typecheck` before claiming any task is complete.
- New tools go in `lib/tools/` and are exposed through `lib/agents/chat/toolset.ts` plus the relevant per-agent active-tool list in `lib/agents/chat/{search,research,build}.ts`.
- Database changes go in `lib/db/schema.ts` with Drizzle Kit migrations.

## Environment

See `docs/getting-started/ENVIRONMENT.md` for full reference. Key variables:

- `DATABASE_URL` — PostgreSQL connection
- `ANTHROPIC_API_KEY` — default text model provider
- `AI_GATEWAY_API_KEY` — Vercel AI Gateway for image generation and optional model routing
- `JUDGE_API_KEY` — optional key for offline eval judge calls in `services/evals`; falls back to `ANTHROPIC_API_KEY`
- `BRAVE_SEARCH_API_KEY` — search (Brave is default provider)
- `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Supabase
- `DATABASE_SSL_DISABLED=true` — for local dev with Supabase CLI
- `GUEST_CANVAS_SECRET` — HMAC secret for guest canvas artifact tokens

## Key Files

- `app/api/chat/route.ts` — main chat API endpoint (300s timeout)
- `lib/agents/chat/route-handler.ts` — route-level agent dispatch for authenticated and guest streams
- `lib/agents/chat/registry.ts` — resolves search/research/build agent selection
- `lib/agents/chat/factory.ts` — shared ToolLoopAgent creation
- `lib/agents/prompts/` — system prompts for search modes
- `lib/tools/search.ts` — multi-provider search tool
- `lib/db/schema.ts` — Drizzle schema with RLS
- `lib/streaming/` — SSE response creation
- `lib/utils/registry.ts` — AI provider registry
- `config/models/` — model configuration JSON files (default.json, cloud.json)
- `proxy.ts` — Supabase session + base URL propagation (Next.js middleware entry point)
- `next.config.mjs` — Next.js configuration
- `lib/canvas/` — canvas artifact compile pipeline, validation, service, guest tokens
- `lib/tools/create-canvas-artifact.ts` — AI tool: create a new canvas artifact
- `lib/tools/update-canvas-artifact.ts` — AI tool: update existing canvas artifact source
- `lib/tools/read-canvas-artifact.ts` — AI tool: read current canvas artifact source (no side effects)
- `app/api/canvas-artifacts/` — REST routes for canvas artifact state, drafts, versions, export
- `components/canvas/` — canvas workspace shell, live preview, CodeMirror editor, diagnostics
- `instrumentation.ts` — OTel registration with Phoenix exporter and HTTPS enforcement
- `lib/config/env.ts` — environment validation, `isProductionTarget()` for Vercel/Railway detection
- `lib/utils/telemetry.ts` — `flushTraces()` for serverless span export with timeout
- `services/evals/` — offline LLM-judge evaluation pipeline (Railway cron)
- `docs/architecture/DECISIONS.md` — architectural decisions
