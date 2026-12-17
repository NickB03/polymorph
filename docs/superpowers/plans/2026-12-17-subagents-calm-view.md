# Subagents, Calm View and Under the Hood Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Research mode delegates web research to parallel subagents, the chat shows one calm status line per subagent, and an opt-in "Under the hood" switch shows the run tree and an owner-only trace link.

**Architecture:** A subagent is a `ToolLoopAgent` wrapped in `tool()` with an async generator `execute` that yields the subagent's `UIMessage` (preliminary output) and a `toModelOutput` that gives the lead only the final summary. The client routes subagent tool parts to a new status line instead of the research buffer, and the existing activity panel gains run-tree items behind a cookie-backed switch. No new tables, providers or tracing backends.

**Tech Stack:** Next.js 16, React 19, AI SDK 7 (`ToolLoopAgent`, `readUIMessageStream`, `toUIMessageStream`), `@ai-sdk/anthropic`, Zod, Vitest (`ai/test` `MockLanguageModelV3`), shadcn/Tailwind v4, Phoenix (OTel).

**Spec:** "Build plan: real subagents, calm view and Under the hood switch" in the Polymorph recommendations doc (https://claude.ai/artifact/K1oNHtj3s9gNBLUS6kiRud), as corrected by the requirements review below. Mockups: https://claude.ai/artifact/KVWLjqhAa3ARhmiRqHC9Kt. Copy this file to `docs/superpowers/plans/2026-12-17-subagents-calm-view.md` in the repo before executing. Written against commit `d18a435`.

**Execution:** subagent-driven (chosen by Nick on 2026-12-16): a fresh implementer and a fresh reviewer per task, then a whole-branch review.

**Out of scope (separate plan later):** Phase 4 (share page, replay, pinned runs).

## Requirements review (2026-12-17)

Checked the doc's build plan against the code at `d18a435`. Five corrections; the tasks below follow them.

1. **Keep `competitorResearch` as it is.** It is deterministic (no model call) and has its own result card (`components/tool-ui/competitor-research-result.tsx`, registered in `components/tool-ui/registry.tsx`). Turning it into a streaming subagent would change its output shape and break that card. Add a new `webResearcher` subagent instead; the lead calls it several times in one step for parallel work.
2. **History must carry summaries, not whole subagent messages.** The full nested `UIMessage` is saved in the message `jsonb`. On the next turn, `convertToModelMessages` must apply the tool's `toModelOutput`, or the lead re-reads every page the subagent read. All three conversion sites change: `lib/streaming/create-chat-stream-response.ts:262`, `lib/streaming/create-ephemeral-chat-stream-response.ts:90`, `lib/streaming/eval-chat-runner.ts:243`.
3. **There is no owner flag in the client.** `app/(chat)/search/[id]/page.tsx` shows public chats to any visitor through the same `<Chat>`. The trace link needs a new `isOwner` prop computed on the server.
4. **The models config validator rejects unknown shapes.** A new `subagent` entry must be added to both `config/models/default.json` and `config/models/cloud.json` and to `validateModelsConfigStructure`, or config loading throws.
5. **UI parts carry no timestamps.** The run tree shows times only for runs watched live (times recorded by the client when a part first appears and when it completes). Saved runs show order and status without times; exact timing stays in the trace.

Decisions made where the spec was silent: subagents run in Research mode only; one subagent type ships (`webResearcher`); the lead's own search and fetch rows keep their current rendering (they shrink naturally once the lead delegates); the run tree lives inside the existing activity panel, renamed "Under the hood", not in the inspector slot.

## Global Constraints

- Prettier: no semicolons, single quotes, no trailing commas, 2-space indent.
- `bun lint`, `bun typecheck` and `bun run test` pass before any task is marked done.
- Subagent tools never use approvals (`toolApproval`); approvals stay on the lead agent.
- Subagents get no subagent tools (no nesting).
- Subagent model: copy the `relatedQuestions` entry's model and provider options in each config file, with `effort: "low"`. Do not write a model name into UI copy.
- The Under the hood switch is off by default. With it off, the chat looks the same as after Milestone B.
- Visitors (not the chat owner) never see a trace link.
- No new database tables or columns.

## Review Focus

1. **Stop pressed mid-run.** The saved subagent part can be left with `preliminary: true`. Expected: once the message is no longer streaming, the line reads "Stopped", not a spinner. Test in Task 5.
2. **A subagent fails** (search error, rate limit, abort). Expected: a failure line naming the task, and the lead still finishes its answer. Tests in Task 2 and Task 5.
3. **The turn after a subagent run.** Expected: the lead's input holds the summary text only. Test in Task 4.
4. **Old saved chats with no subagent parts.** Expected: rendering is unchanged. Test in Task 6.
5. **A visitor opens a public chat.** Expected: no trace link even with the switch on. Test in Task 11.

---

## Milestone A: real subagents (Phase 1)

### Task 1: Subagent model entry in the models config

**Files:**

- Modify: `config/models/default.json`, `config/models/cloud.json`, `lib/config/load-models-config.ts`
- Test: `lib/config/__tests__/load-models-config.test.ts`

**Interfaces:**

- Produces: `ModelsConfig['models']['subagent']: Model`; `getSubagentModelConfig(): Model` (sync, uses `getModelsConfig()`).

- [ ] **Step 1: Write the failing tests**

```ts
it('exposes a subagent model in both profiles', () => {
  const model = getSubagentModelConfig()
  expect(model.id).toBeTruthy()
  expect(model.providerOptions?.anthropic?.effort).toBe('low')
})
it('rejects a config without models.subagent', () => {
  expect(() =>
    validateWith({ ...valid, models: { ...valid.models, subagent: undefined } })
  ).toThrow('Invalid models config: missing required sections')
})
```

(Use the file's existing helper for validating a config object; add one if none exists.)

- [ ] **Step 2: Run** `bun run test lib/config/__tests__/load-models-config.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Add `subagent` to both JSON files (copy `relatedQuestions`, `effort: "low"`), add it to `ModelsConfig` and to the required-sections check, and export `getSubagentModelConfig()`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(models): add subagent model role`.

### Task 2: The `webResearcher` subagent tool

**Files:**

- Create: `lib/agents/chat/subagents/web-researcher.ts`, `lib/agents/chat/subagents/names.ts`
- Test: `lib/agents/chat/__tests__/web-researcher.test.ts`

**Interfaces:**

- Consumes: `getSubagentModelConfig()` (Task 1); `createSearchTool`, `fetchTool`; `getModel`, `createModelId`; `isTracingEnabled`, `telemetryRecordingOptions`.
- Produces:
  - `names.ts` (client-safe, no server imports): `export const SUBAGENT_TOOL_NAMES = ['webResearcher'] as const`, `export type SubagentToolName = (typeof SUBAGENT_TOOL_NAMES)[number]`, `export function isSubagentToolName(name: string): name is SubagentToolName`.
  - `web-researcher.ts`: `webResearcherInputSchema = z.object({ task: z.string().min(1).max(2000) })`; `WEB_RESEARCHER_SYSTEM_PROMPT: string`; `createWebResearcherTool(args: { searchTool: ReturnType<typeof createSearchTool>; fetchTool: typeof fetchTool; model?: LanguageModel }): Tool<{ task: string }, UIMessage>`.

- [ ] **Step 1: Write the failing tests** with a `MockLanguageModelV3` passed as `model`:

```ts
it('yields growing UIMessages and ends with the final text', async () => {
  const outputs = await collectAll(tool.execute!({ task: 'Find X' }, ctx))
  expect(outputs.length).toBeGreaterThan(1)
  expect(outputs.at(-1)!.parts.findLast(p => p.type === 'text')?.text).toBe(
    'Summary of X'
  )
})
it('gives the lead only the last text part', () => {
  expect(tool.toModelOutput!({ output: messageWithSearchAndText })).toEqual({
    type: 'text',
    value: 'Summary of X'
  })
})
it('falls back when the subagent wrote no text', () => {
  expect(tool.toModelOutput!({ output: messageWithNoText })).toEqual({
    type: 'text',
    value: 'Task completed.'
  })
})
it('stops when the parent aborts', async () => {
  const controller = new AbortController()
  const run = collectAll(
    tool.execute!({ task: 'slow' }, { ...ctx, abortSignal: controller.signal })
  )
  controller.abort()
  await expect(run).rejects.toThrow()
})
it('surfaces a model error as a thrown error', async () => {
  await expect(
    collectAll(failingTool.execute!({ task: 'x' }, ctx))
  ).rejects.toThrow()
})
```

- [ ] **Step 2: Run** `bun run test lib/agents/chat/__tests__/web-researcher.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Inside `execute`, build a `ToolLoopAgent` with `tools: { search, fetch }`, `instructions: WEB_RESEARCHER_SYSTEM_PROMPT`, `stopWhen: isStepCount(8)`, the subagent model's `providerOptions`, and `telemetry.functionId: 'web-researcher-subagent'`. Stream with the parent's `abortSignal`, and `yield` each message from `readUIMessageStream({ stream: toUIMessageStream({ stream: result.stream }) })`. The prompt tells the subagent to end with a summary of findings with source URLs, under 300 words. Use the AI SDK subagents page for exact API shape: https://ai-sdk.dev/v7/docs/agents/subagents
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(agents): add webResearcher subagent tool`.

### Task 3: Wire the subagent into Research mode

**Files:**

- Modify: `lib/agents/chat/toolset.ts`, `lib/agents/chat/research.ts`, `lib/agents/chat/specialists.ts`, `lib/agents/prompts/search-mode-prompts.ts`
- Test: `lib/agents/chat/__tests__/registry.test.ts`, `lib/agents/chat/__tests__/specialists.test.ts`

**Interfaces:**

- Consumes: `createWebResearcherTool` (Task 2).
- Produces: `ChatAgentTools['webResearcher']`; `webResearcherSpecialist` (via `defineChatSpecialist`, `systemPrompt: WEB_RESEARCHER_SYSTEM_PROMPT`, `toolNames: ['webResearcher']`) added to `chatSpecialistFixtures`.

- [ ] **Step 1: Write the failing tests**

```ts
expect(createResearchAgentDefinition().activeTools).toContain('webResearcher')
expect(createSearchAgentDefinition().activeTools).not.toContain('webResearcher')
expect(createBuildAgentDefinition().activeTools).not.toContain('webResearcher')
expect(chatSpecialistFixtures.map(s => s.name)).toContain('webResearcher')
expect(getResearchModePrompt()).toContain('webResearcher')
```

- [ ] **Step 2: Run** `bun run test lib/agents/chat/__tests__`. Expected: FAIL.
- [ ] **Step 3: Implement.** Build the tool in `createChatAgentTools` with the paced `activeSearchTool`; add `'webResearcher'` to `RESEARCH_AGENT_ACTIVE_TOOLS`. In `getResearchModePrompt()` add a short section: delegate independent research questions to `webResearcher`, call it several times in one step when questions are independent, give each call one self-contained task, then write the answer from the summaries.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(research): delegate to webResearcher subagents`.

### Task 4: Convert history with summaries only

**Files:**

- Create: `lib/streaming/helpers/convert-chat-messages.ts`
- Modify: the three conversion sites named in review item 2
- Test: `lib/streaming/helpers/__tests__/convert-chat-messages.test.ts` (or beside the existing helper tests)

**Interfaces:**

- Produces: `convertChatMessages(messages: UIMessage[], tools?: ToolSet): Promise<ModelMessage[]>`, which calls `convertToModelMessages(messages, { tools, ignoreIncompleteToolCalls: true })`. Confirm the `tools` option name in `node_modules/ai` type definitions; the test below fails if it is wrong.

- [ ] **Step 1: Write the failing tests**

```ts
it('replaces a finished subagent output with its summary', async () => {
  const model = await convertChatMessages(
    [userMsg, assistantWithWebResearcherPart],
    { webResearcher: tool }
  )
  const json = JSON.stringify(model)
  expect(json).toContain('Summary of X')
  expect(json).not.toContain('raw page text from fetch')
})
it('drops tool calls that never finished', async () => {
  const model = await convertChatMessages(
    [userMsg, assistantWithInputOnlyPart],
    {}
  )
  expect(JSON.stringify(model)).not.toContain('tool-call')
})
```

- [ ] **Step 2: Run** the test file. Expected: FAIL.
- [ ] **Step 3: Implement** the helper and use it at all three sites, passing `chatAgent.tools` (or the agent's tool set) as `tools`. While in the two stream test files, delete the stale `vi.mock('@/lib/agents/researcher', ...)` blocks; that module no longer exists.
- [ ] **Step 4: Run** `bun run test lib/streaming`. Expected: PASS, including the existing stream tests.
- [ ] **Step 5: Commit** `fix(streaming): send subagent summaries, not whole runs, in history`.

**Milestone A gate (manual, no commit):** run a Research question locally with tracing on. In Phoenix, the `chat-response` span shows two or more `web-researcher-subagent` spans under one lead step, and the next turn's lead input has no fetched page text. Run the research evals and compare with the last baseline; scores must not drop.

## Milestone B: the calm view (Phase 2)

### Task 5: `SubagentStatusLine`

**Files:**

- Create: `components/subagent-status-line.tsx`, `lib/types/subagent.ts`
- Test: `components/subagent-status-line.test.tsx`

**Interfaces:**

- Consumes: `ResearchStatusLine`, `ProcessHeader`, `CollapsibleMessage` patterns; `SubagentToolName` (Task 2).
- Produces: `type SubagentToolPart = ToolUIPart & { type: \`tool-${SubagentToolName}\`; preliminary?: boolean; input?: { task?: string }; output?: UIMessage }`; `SubagentStatusLine(props: { part: SubagentToolPart; isMessageStreaming: boolean; onSelect?: (toolCallId: string) => void })`; `countSourcesRead(output?: UIMessage): number`(finished nested`tool-search`and`tool-fetch` parts).

- [ ] **Step 1: Write the failing tests**

```tsx
it('shows a spinner and the task while running', ...)        // preliminary + streaming → role="status", text 'Find X'
it('shows a check and "Read 3 sources" when done', ...)
it('shows "Stopped" when not streaming but still preliminary', ...)
it('shows the error text when the part failed', ...)          // state 'output-error'
it('expands to the nested steps on click', ...)
it('calls onSelect with the toolCallId on click', ...)
```

- [ ] **Step 2: Run** `bun run test components/subagent-status-line.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** to match the "Main calm chat" screen in the mockups. Collapsed by default.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): subagent status line`.

### Task 6: Route subagent parts and count them in the plan card

**Files:**

- Modify: `components/render-message.tsx` (tool branch near lines 909 to 934; `scanTodoWriteParts`, lines 37 to 82)
- Test: `components/render-message.test.tsx`

**Interfaces:**

- Consumes: `isSubagentToolName` (Task 2), `SubagentStatusLine` (Task 5).

- [ ] **Step 1: Write the failing tests**

```tsx
it('renders one status line per subagent part, not a research section row', ...)
it('renders two parallel subagent parts as two lines in order', ...)
it('counts finished subagents as completed plan progress', ...)   // ResearchPlan shows N-1 cap rule unchanged
it('renders an old message with only search and fetch parts exactly as before', ...)
```

- [ ] **Step 2: Run** `bun run test components/render-message.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** In the `tool-*` branch, check `isSubagentToolName(toolName)` before `isRegisteredToolUI`: flush the buffer and push a `SubagentStatusLine`. In `scanTodoWriteParts`, count subagent parts without `preliminary` as completed calls and a `preliminary` one as active.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): calm view for subagent runs`.

**Milestone B gate (manual):** at a 390 px wide viewport, a research answer with three subagents shows the plan card plus three lines and no search or fetch rows from the subagents.

## Milestone C: Under the hood (Phase 3)

### Task 7: The switch and its setting

**Files:**

- Create: `hooks/use-under-the-hood.ts`, `components/under-the-hood-switch.tsx`
- Modify: `components/user-menu.tsx`, `components/header.tsx`
- Test: `hooks/use-under-the-hood.test.tsx`, `components/user-menu.test.tsx`

**Interfaces:**

- Produces: `UNDER_THE_HOOD_COOKIE = 'underTheHood'`; `useUnderTheHood(): { enabled: boolean; setEnabled: (on: boolean) => void }` (reads `getCookie`, writes `setCookie(name, on ? '1' : '0', 365)`); `UnderTheHoodSwitch()` using `components/ui/switch.tsx`, label "Under the hood".

- [ ] **Step 1: Write the failing tests:** off when no cookie; `setEnabled(true)` writes `underTheHood=1`; a fresh hook reads it back as on; the user menu shows the switch.
- [ ] **Step 2: Run** the two test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): Under the hood setting`.

### Task 8: Run tree data

**Files:**

- Create: `lib/utils/run-tree.ts`
- Modify: `components/activity/activity-context.tsx`, `hooks/use-activity-feed.ts`
- Test: `lib/utils/run-tree.test.ts`, `hooks/use-activity-feed.test.tsx`

**Interfaces:**

- Consumes: `isSubagentToolName`, `SubagentToolPart`, `useUnderTheHood`.
- Produces:
  - `type RunNode = { id: string; parentId: string | null; kind: 'lead' | 'subagent' | 'tool'; label: string; status: 'running' | 'done' | 'error' | 'stopped'; startedAt?: number; endedAt?: number }`
  - `buildRunNodes(message: UIMessage, isStreaming: boolean): RunNode[]` (pure; ids are `toolCallId`s, the lead node id is the message id; no times).
  - Activity state gains `runNodes: RunNode[]` and `selectedNodeId: string | null`; actions `SET_RUN_NODES` and `SELECT_NODE`; context value gains `selectNode(id: string | null)`.

- [ ] **Step 1: Write the failing tests:** lead → two subagents → their nested search and fetch as children; a failed subagent maps to `error`; preliminary while not streaming maps to `stopped`; the hook stamps `startedAt` when a node first appears and `endedAt` when it finishes; the panel does not auto-open in research mode when the switch is off.
- [ ] **Step 2: Run** `bun run test lib/utils/run-tree.test.ts hooks/use-activity-feed.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `use-activity-feed.ts`, gate the research auto-open (lines 220 to 227) on `useUnderTheHood().enabled`, and keep client-observed times in a ref keyed by node id.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(activity): run tree data`.

### Task 9: `RunTree` in the activity panel

**Files:**

- Create: `components/activity/run-tree.tsx`
- Modify: `components/activity/activity-panel.tsx`, `components/activity/activity-drawer.tsx`
- Test: `components/activity/run-tree.test.tsx`

**Interfaces:**

- Consumes: `RunNode`, `selectNode`, `selectedNodeId` (Task 8).
- Produces: `RunTree(props: { nodes: RunNode[]; selectedId: string | null; onSelect: (id: string) => void })`.

- [ ] **Step 1: Write the failing tests:** renders nested rows with status icons; shows duration only when both times exist; the selected row is marked `aria-current`; clicking calls `onSelect`.
- [ ] **Step 2: Run** the test. Expected: FAIL.
- [ ] **Step 3: Implement** to match the "Under the hood" mockup screen. Rename the panel title from "Research Activity" to "Under the hood"; render `RunTree` above the existing feed when `runNodes` is not empty.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(activity): Under the hood run tree`.

### Task 10: Status line opens the tree

**Files:**

- Modify: `components/render-message.tsx`
- Test: `components/render-message.test.tsx`

**Interfaces:**

- Consumes: `SubagentStatusLine.onSelect` (Task 5), `selectNode`, `open`, `useUnderTheHood`.

- [ ] **Step 1: Write the failing tests:** with the switch on, clicking a status line calls `selectNode(toolCallId)` and `open()`; with it off, clicking only expands the line.
- [ ] **Step 2–4:** run (FAIL), implement, run (PASS).
- [ ] **Step 5: Commit** `feat(ui): link status lines to the run tree`.

### Task 11: Owner-only trace link

**Files:**

- Create: `lib/observability/trace-url.ts`
- Modify: `app/(chat)/search/[id]/page.tsx`, `app/(chat)/page.tsx`, `components/chat.tsx`, `components/render-message.tsx`, `components/message-actions.tsx`, `.env.local.example`
- Test: `lib/observability/trace-url.test.ts`, `components/message-actions.test.tsx`

**Interfaces:**

- Produces: `buildTraceUrl(traceId: string): string | null`, reading `NEXT_PUBLIC_PHOENIX_TRACE_URL_TEMPLATE` (must contain `{traceId}`; returns null when unset or missing the token). New prop `isOwner: boolean` on `Chat` → `RenderMessage` → `MessageActions` (default `false`).

- [ ] **Step 1: Write the failing tests**

```ts
expect(buildTraceUrl('abc')).toBeNull() // env unset
// with template 'https://phoenix.example/projects/p/traces/{traceId}'
expect(buildTraceUrl('abc')).toBe(
  'https://phoenix.example/projects/p/traces/abc'
)
```

```tsx
it('shows "Open trace" for the owner with the switch on', ...)
it('hides it for a visitor even with the switch on', ...)
it('hides it when the switch is off', ...)
```

- [ ] **Step 2: Run** the two test files. Expected: FAIL.
- [ ] **Step 3: Implement.** `search/[id]/page.tsx` passes `isOwner={!!userId && chat.userId === userId}`; the new-chat page passes `isOwner={!!userId}`. Add the env var, commented, to `.env.local.example`.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): owner-only trace link`.

**Milestone C gate (manual):** switch off by default; after turning it on and reloading it stays on; the tree shows lead, subagents and their tool calls, with times on a live run; signed in as a second account, a public chat shows no trace link. Run `bun lint`, `bun typecheck`, `bun run test`.
