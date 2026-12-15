# Architecture Decisions

> **Audience:** Architect | Contributor

Last updated: 2026-04-19

This document records the foundational architecture decisions for Polymorph.

## 1) Authentication and Backend

- **Provider**: Supabase
- **Local Dev**: Supabase CLI (Docker-based local backend)
- **Database**: PostgreSQL + Drizzle ORM
- **Authentication mode**: `ENABLE_AUTH=true` by default; can be disabled with `ENABLE_AUTH=false` (not allowed in cloud deployment mode)
- **Admin surface**: `ADMIN_USER_ID` env var gates `app/(admin)/admin/*` routes via `lib/auth/is-admin.ts`. Admin pages are route-group-isolated under `app/(admin)/`; the default chat shell lives under `app/(chat)/`.

## 2) Search and Content Extraction

- **Primary Search**: Brave (`BRAVE_SEARCH_API_KEY`) — default `SEARCH_API=brave` for optimized searches, and the dedicated general-search provider when its key is present. When Brave is not available for `type="general"`, the search tool falls back to the optimized provider chain.
- **Fallback / Alternative Providers**: Tavily (`TAVILY_API_KEY`), Exa (`EXA_API_KEY`), SearXNG (self-hosted, `SEARXNG_API_URL`), Firecrawl (`FIRECRAWL_API_KEY`) — any of which can be selected via `SEARCH_API`; the default optimized chain is Brave -> Tavily -> Exa.
- **Error Handling**: Typed `SearchProviderError` with HTTP status, retryable flag, and parsed `Retry-After`. Retries use jittered exponential backoff via `retrySearchOperation()` in `lib/utils/retry.ts`. See [Search Providers → Error Handling and Retries](SEARCH-PROVIDERS.md#error-handling-and-retries).
- **Extraction**: Jina Reader (`JINA_API_KEY`) when available, otherwise Tavily Extract. Recoverable extractor failures can fall back to regular HTML fetches for non-PDF URLs.

## 3) AI Model Orchestration

- **Primary Text Interface**: Anthropic API (`ANTHROPIC_API_KEY`)
- **Default Models**: Claude Opus 5.5 at low effort (Speed) and medium effort (Quality); Claude Haiku 5.5 for related questions, titles and trending suggestions — see [`config/models/default.json`](../../config/models/default.json)
- **2026-09-17 refresh**: moved from DeepSeek V4 Flash 0423 / V4 Pro 0423 to GLM-5.3 Flash / GLM-5.3. Rationale, candidate table, and rejected options (Gemini 3.8 Flash, DeepSeek V4.1 Flash, Kimi K3, Qwen3.8) in [`docs/superpowers/plans/2026-09-17-model-refresh-glm-5-3.md`](../superpowers/plans/2026-09-17-model-refresh-glm-5-3.md). GLM-5.3 thinking is forced; `reasoning.effort` accepts `low`/`high`/`max` only. Background structured-output calls (related questions, trending suggestions) pin `provider.only` to hosts verified to honor JSON schema, because the Z.AI first-party host returns markdown.
- **Image Generation**: `gateway:meta/muse-image-1.0` (Meta Muse Image) via Vercel AI Gateway (`AI_GATEWAY_API_KEY`; see `lib/tools/generate-image/server.ts`). Chosen 2026-09-18 over Gemini 2.5 Flash Image: about a quarter of the price ($0.01 vs $0.039 per image) and well ahead on the Artificial Analysis arenas (generation Elo 1112 vs 985, editing 1116 vs 987). It is a Gateway `image`-type model, so the tool calls `generateImage` rather than `generateText`.

## 4) Storage Strategy

- **Provider**: Supabase Storage
- **Bucket**: `user-uploads` (Public/RLS-protected). Generated images upload to `{userId}/chats/{chatId}/generated-{timestamp}.{ext}` via `lib/supabase/server-storage.ts`.

## 5) Deployment Target

- **Primary**: Vercel (app, API routes, Vercel cron — see §7)
- **Secondary**: Docker (containerized app + local Redis)
- **Ancillary services (Railway)**: Phoenix observability (`phoenix` service, persistent SQLite on volume `phoenix-volume-v8K9`) and the offline evals cron (`polymorph-evals`)

## 6) Observability

- **Selected**: Arize Phoenix (replaced Langfuse). OpenInference semantic conventions via OpenTelemetry.
- **Project naming convention**: `polymorph-{env}` (e.g., `polymorph-prod`, `polymorph-preview`, `polymorph-local`). Controlled via `PHOENIX_PROJECT_NAME`.
- **HTTPS enforced in production**: `instrumentation.ts` silently disables tracing if `PHOENIX_COLLECTOR_ENDPOINT` is plain HTTP and the environment is production (`VERCEL_ENV`, `VERCEL_TARGET_ENV`, `RAILWAY_ENVIRONMENT`, or `NODE_ENV` set to `production`).
- **Persistence**: Phoenix data lives on a Railway volume. Verify via `railway volume list --json`. Without an attached volume, redeploy wipes traces.

## 7) Scheduled Jobs

- **Vercel cron (user-facing refresh tasks)**: `vercel.json` declares `GET /api/suggestions/refresh` at `0 14 * * *` (14:00 UTC daily). Bearer-token auth via `CRON_SECRET`; regenerates the `trending_suggestions_cache` Postgres singleton used by `/api/suggestions`.
- **Railway cron (offline evals)**: `polymorph-evals` runs the single synthetic regression case `reg-research-mode` every Monday at 15:00 UTC (`0 15 * * 1`, managed in Railway). The baseline uses `EVAL_RUN_MODE=regression`, `EVAL_CASE_IDS=reg-research-mode`, and `EVAL_CASE_CONCURRENCY=1`, then pushes results to Phoenix as experiments and persists summaries to `eval_summaries` for the admin `/admin/evals` dashboard. The service code defaults to the Anthropic judge `claude-sonnet-5-5`, but Railway can preserve a deployed `JUDGE_MODEL` override. `LOOKBACK_HOURS` and `SAMPLE_SIZE` apply only to optional `traffic-monitor` audits.
