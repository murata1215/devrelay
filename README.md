# 🌉 DevRelay

> [日本語版はこちら](README_JA.md)

> A remote development hub that connects any messaging app to any AI CLI tool

Control Claude Code, Gemini CLI, Devin CLI, and more from Discord, Telegram, or LINE.
Turn your phone into a remote terminal for AI-powered development.

## ✨ Features

- **Shared Investigation Mode (2026-12-05)**: For projects where cross-user ask's blanket Bash ban doesn't fit (e.g. a dedicated read-only investigation machine shared by a team), owners can opt a project in (Agent Settings → "Shared Investigation" toggle + an "Edit rules" textarea for an explicit allowlist of `Bash(cmd *)` rules) so cross-user ask runs only those exact commands, still fully denying `cat`'s implicit readonly fallback and any path escaping the project (absolute paths, `..`, `~`, variable expansion, the existing deny-list). Off by default at every level (org kill switch `DEVRELAY_SHARED_INVESTIGATION`, per-project flag, and the destination Agent must declare support) — any one being unmet degrades silently to the prior Read/Grep/Glob-only behavior rather than failing the ask. Executed/denied commands are captured by the existing ToolApproval audit trail with no new logging added
- **opencode models (2026-12-08)**: The opencode model catalog now lists 28 models, each verified to answer on a real machine (some need "Global regions" enabled in the opencode.ai console). An error reported mid-turn after a reply has already arrived now shows as a one-line warning instead of "failed to start model"
- **Organization Feature Settings (2026-12-08)**: Admins can toggle cross-member teams, team publishing, question memory, shared investigation, and public share links (plus their time limits) per organization from Settings → Organization, overriding the server's environment variables without a restart. A member's personal share-link retention is locked while the organization sets one. Kill switch `DEVRELAY_ORG_FEATURE_DEFAULTS=0`
- **Multi-Agent**: Register and switch between ubuntu-dev/user1, ubuntu-prod/user2, windows01/dev...
- **Multi-Project**: Manage multiple projects on each agent
- **Color Themes (2026-11-21)**: Pick from 30 themes (classic / pastel / vivid / deep) in a swatch panel opened from the header icon; derived themes get their CSS variables generated and contrast auto-corrected
- **Backlog Integration (2026-11-21)**: Pick a Backlog issue from the chat's 🏷 case bar (`Backlog▼`; the list opens on "mine + unassigned" open/in-progress issues, switchable to mine only / unassigned only / everyone) — the thread's case becomes the issue key, with the summary and a Backlog-colored status badge (click to change status) shown beside it. The AI can list issues, read an issue's body/comments, and move its status through per-project stages (start / test / done → e.g. 処理中 / 結合テスト / リリース待ち, auto-guessed from status names and editable) via the `devrelay-backlog` skill, which also works in plan mode; going backwards needs `--force`; every status change adds a `*AI自動追記 <JST timestamp>：<what was done, incl. commit hash>` comment in the same update (the issue body is never edited), and moving to "start" assigns the issue to the key owner and sets today as the start date when those are empty; the "done" comment also notes how many AI turns the thread took (cost is never posted), and AI commits are prefixed with the issue key. Each user registers any number of **connections** (space URL + personal API key, encrypted + allowed projects) so one person can work across several Backlog spaces (company / customers); the connection is resolved from the issue's project key. Clicking an issue in the picker expands its body/due date inline and "この課題を案件にする" takes it; the ✕ beside the status badge removes it from the case (Backlog status unchanged). The thread list shows each Backlog-linked thread's last known status (a cache refreshed whenever DevRelay talks to Backlog; listing threads never calls Backlog). Connections are managed under Settings → 🔗 Integrations. Kill switch `DEVRELAY_BACKLOG=0`; `DEVRELAY_BACKLOG_SPACE` only pre-fills the "add connection" form
- **Multi-AI**: Support for Claude Code, Gemini CLI, Devin CLI, Aider. If the server requests an AI tool that isn't actually installed on the target machine (e.g. Claude is requested on a Devin-only machine), the Agent automatically falls back to an available tool (last manually-selected → config default → first available) instead of failing with "Claude Code is not logged in" — so single-tool machines keep using their tool without re-selecting via `a`. The AI selected via `a` also survives an Agent disconnect/reconnect (e.g. sleep, network drop) — the session's `aiTool` is carried forward to any auto-created reconnect session and persisted to `Project.defaultAi`, so `ask`/`teamexec`/MCP execs pick it up too, instead of silently reverting to Claude (#307)
- **Gemini CLI Approval-Mode Probing (2026-10-27 fix)**: A chat turn to a Gemini-backed machine could fail outright with `Unknown arguments: approval-mode, approvalMode` and no response at all, on any Gemini CLI version old enough to lack the `--approval-mode` flag — the 2026-10-26 exec-yolo change (below) had added a probe for the flag's support, but the plan-turn fallback branch never actually checked the probe result and unconditionally passed `--approval-mode auto_edit` anyway. The probe/argv logic was pulled out into pure, unit-tested functions (`packages/shared/src/gemini-args.ts`: `parseGeminiCapabilities()` / `buildGeminiApprovalArgs()`, shared by all three OS agents) so a plan turn on an unsupported CLI now starts flag-free instead of crashing, with a one-time warning rather than a silent downgrade. A second safety net catches the same `Unknown arguments` error live (even if the probe itself mis-detects) and retries once with that flag dropped, mirroring the existing Devin `unexpected argument` auto-retry (#329)
- **Gemini Model Catalog Fix + Retired-Model 404 Diagnostics (2026-10-27 fix)**: Following the approval-mode fix above, re-testing hit a second wall — a raw, double-escaped `[API Error: ...]` 404 blob saying the model was "no longer available to new users." Server logs showed DevRelay wasn't passing `-m` at all, so this traced to the old CLI's *own* built-in default model (`gemini-2.5-pro`) having been retired by Google — not a DevRelay bug (newer CLIs route around it server-side). But probing every ID in `AI_MODEL_CATALOG.gemini` against the real API to confirm that turned up a real one: 2 of the 6 catalog entries were hard 404s for every user on every machine — `gemini-3.1-pro` (the catalog's first entry, labeled "latest flagship," so the most likely to be picked; the correct ID needs a `-preview` suffix: `gemini-3.1-pro-preview`) and `gemini-2.5-pro` itself (permanently retired server-side, unlike the Devin catalog's "keep unverified IDs for old CLIs" convention — a server-side retirement doesn't get fixed by updating the CLI, so it was removed rather than kept). This was the third time an unverified Gemini/Devin catalog ID has shipped broken (`constants.ts`'s own top-of-file comment already warns about exactly this). The catalog now ships only API-verified IDs (plus two previously-uncataloged ones confirmed working: `gemini-3.8-flash`, `gemini-3.5-flash-lite`), and a new pure-function detector (`detectGeminiModelUnavailable()`) turns any future retired-model 404 into a one-line diagnostic ("update this machine's CLI, or run `l <model>` to pin a working one now") instead of a raw JSON dump
- **Gemini Workspace Trust Auto-Grant (2026-10-27 fix)**: Third wall in the same investigation — after a machine restart, Gemini started dying with `Gemini CLI is not running in a trusted directory` (stderr showing `Approval mode overridden to "default"`). Turns out Gemini CLI silently forces its approval mode down to `default` in any directory it hasn't seen trusted before, regardless of what flag was passed — which means the 2026-10-26 exec-yolo fix (above) was being silently defeated on any new, never-interactively-opened project directory the whole time; it only looked like it worked on the dev machine because that directory happened to already be in `~/.gemini/trustedFolders.json` from earlier interactive use. DevRelay already made the equivalent call for Devin (#345, `--respect-workspace-trust false`) on the grounds that a non-interactive Agent has no human present to answer a trust prompt, so granting it costs nothing in practice; the same reasoning now applies Gemini's spawn env (`GEMINI_CLI_TRUST_WORKSPACE=true`, Gemini's own documented headless/automated-environment setting — not the `--skip-trust` flag, since an unrecognized env var is silently ignored by older CLIs while an unrecognized flag is not, learned the hard way two fixes ago). Unlike the two fixes above, this one changes a security default rather than just fixing broken behavior, so — also unlike those — it ships behind a kill switch, `DEVRELAY_GEMINI_TRUST_WORKSPACE` (on by default)
- **Gemini plan→exec Resume via MCP (2026-10-27 fix)**: MCP `submit_instruction` → `get_plan` → `approve_implementation` always rejected Gemini-backed projects with `planAiSessionMissing`, even on an up-to-date Agent. Root cause: the server is genuinely tool-agnostic (it just needs an `aiSessionId` echoed back on the plan turn to save and later resume), but the Gemini branch in `ai-runner.ts` never had a session-ID concept at all — it never set `result.extractedSessionId` and never read `options.resumeSessionId`, unlike Claude (SDK `session_id`) or Codex (`thread.started` event). Real-device testing against gemini-cli 0.65.0 confirmed `--session-id <uuid>` (pre-mint a new session) and `-r/--resume <uuid>` (headless-capable) both work, collision/invalid-resume both fail fast with exit code 42 and a clear stderr message, and first output takes ~23s. The fix mirrors the same "resume with `--resume`, else pre-mint a UUID with `--session-id`" pattern already used for Claude's terminal mode (core#383), gated by two safety rules: new-session minting only happens on an MCP plan turn (so a regular chat turn's argv is byte-for-byte unchanged), and `--resume` is only used when the server explicitly supplied the ID (not a locally-stored one from a prior turn, which could belong to a different AI tool entirely if the thread switched tools mid-conversation). The existing tool-agnostic 60-second resume-startup watchdog is skipped for Gemini specifically, since its real startup latency would otherwise trip it as a false hang. `planAiSessionMissing`'s error message is now also tool-aware: Claude/Codex/Gemini (resume-capable) keep the original "agent may be outdated" wording, while genuinely resume-incapable tools (Devin, Aider) get a clearer "this tool doesn't support plan→exec handoff yet, send `e` from the chat instead" message. Kill switch: `DEVRELAY_GEMINI_SESSION_ID` (on by default)
- **Per-Project / Per-Thread Model Pinning (2026-12-07)**: `l <number|model>` pins the model for the current project, `l! <number|model>` pins it for the current thread only, `l off` / `l! off` removes the pin (mirrors `a` / `a!` for AI tools; also a "Model" column in Agent Settings). Precedence: thread → project → personal setting → organization default. Personal defaults are now changed with `l me:<model>` (a bare `l sonnet` pins the project). Kill switch `DEVRELAY_PROJECT_MODEL`; DB change 0043
- **AI Model Selection (Claude / Codex / Gemini / Devin)**: Choose the model per Plan/Exec mode via the `l` command (`l me:sonnet`, `l me:plan:haiku`, `l me:exec:opus`, or tool-scoped `l codex`, `l me:codex:plan:gpt-5.6-terra`) or the Settings page — both share the same `<tool>_model_plan` / `<tool>_model_exec` UserSettings (last-write-wins). Originally Claude-only (#251-#253), extended to codex/gemini/devin in #309. Full model IDs (`claude-fable-5-1`, `claude-opus-5-5`, `claude-fable-5`, `claude-opus-5`, `claude-opus-4-8`, `claude-sonnet-5`, `claude-haiku-4-5`, etc.) bypass CLI alias resolution and hit the API directly — but this only works if the Agent's bundled Claude Code (from `@anthropic-ai/claude-agent-sdk`) is new enough to recognize the ID; it is **not** upgrade-free by itself. `claude-fable-5-1` (Claude Fable 5.1, released 2026-09-01) was added in #353 and required bundled Claude Code ≥2.1.251; `claude-opus-5-5` (Claude Opus 5.5, $4/$20 per MTok, released 2026-09-22) required a further SDK bump to ≥2.1.280 (verified: the older SDK rejects it with an explicit "version 2.1.280 or newer is required" 400 error). `claude-opus-5-6` and `claude-sonnet-5-6` (released 2026-12-21, $4/$20 and $2/$10 per MTok) were added in 2026-12 and verified to work on the existing SDK 0.3.332 with no bump; `gemini-helium` was added to the Gemini list at the same time. No other Claude models were removed in either cycle since all were still Active per Anthropic's deprecation table at the time. Catalog-external IDs are accepted with a warning (no hard allowlist). The selectable list is centralized in `packages/shared/src/constants.ts` (`AI_MODEL_CATALOG`, one source of truth shared by server and WebUI — previously two manually-synced constants). Per-CLI flag: Claude uses SDK `sdkOptions.model`, Codex uses `-c model="..."` (same reasoning as `sandbox_mode` — `codex exec resume` has no `-m`), Gemini uses `-m`, Devin uses `--model` (fuzzy name match). Applied on **all Agent OSes** (Linux/macOS/Windows, including the Windows Electron GUI agent which had never wired `model` through at all until #309). Terminal-mode projects are out of scope (the CLI manages its own model). Cross-project `ask`/`teamexec` and MCP `submit_instruction`/`approve_implementation` now also resolve the per-tool plan/exec setting when no explicit model is passed (#306, extended to all 4 tools in #309) — previously these paths silently fell back to the SDK's own default, which shows up as `opus-4-6[1m]` on 1M-context-beta accounts regardless of the configured setting. The model is also carried through the Agent's resume-failure retry (2026-10-13 fix: the `agents/linux` retry — which Windows CLI installs also run — dropped `model`, so a Devin `-r` resume that came back empty silently re-ran on Devin's own default model, e.g. `swe-2-high`, ignoring the org default)
- **Multi-Platform**: Operate from Discord, Telegram (LINE coming soon)
- **Conversation Rail (2026-10-18)**: A third tab ("History"/会話) next to `Servers`/`Agents` in the right rail shows the 20 most recently active threads across **all** projects, newest first — unlike the left thread pane (current project only, full history) or the top project tabs (open tabs only, project-grained), this is the one place to glance at "what changed since I last looked." Each row shows a status icon matching the top tab bar's convention: a spinner while the AI is actively running (`isSessionRunning()` OR the in-flight-turn registry originally added for the self-update busy guard, which also covers MCP exec/crossquery/teamexec — not just the chat path), a green ✓ for an unseen AI response, or nothing once read. "Unseen" is derived from a new server-computed `lastAiAt` (the latest `role:'ai'` Message timestamp) compared against a per-browser localStorage read-marker — `Session.lastActiveAt` can't be used for this since it's only touched on user/MCP submission, never on the AI's own reply. Clicking a row jumps straight to that thread (opening its project tab if not already open) without going through `//connect` (which would otherwise re-pick the project's *latest* active thread and race the intended one) — `switchThread`'s `POST /api/sessions/:id/switch` alone establishes the full context. No DB schema change (read-state is local-only for now); kill switch `DEVRELAY_CONVERSATION_RAIL` (default on) drops the two new `GET /api/threads` fields entirely when off, so the response stays byte-identical to before
- **Startup No Longer Blocks on Discord/Telegram (2026-10-18 fix)**: A machine reboot left the server process alive but not listening on its port for ~6.5 hours — `main()` awaited `client.login()`/`bot.getMe()` (both external network calls) *before* `app.listen()`, so if Discord/Telegram weren't reachable yet (common right after a reboot), the whole server — Web UI, Agent WebSocket, REST API — stayed down even though PostgreSQL and everything else was fine. Fixed by moving bot startup to run only *after* `app.listen()` succeeds, via a new background supervisor (`services/bot-supervisor.ts`) that retries indefinitely with a 30s-per-attempt timeout and exponential backoff (10s → capped at 5min, jittered) rather than giving up after a fixed attempt count — a non-fatal, non-fixed-token error (e.g. network/DNS) is retried forever, while a fatal one (invalid token) stops retrying and surfaces in `/health`. The pre-listen DB maintenance (stale-session cleanup, `restoreSessionParticipants()`, FCM init) that remained ahead of `app.listen()` was also wrapped in a 20s timeout + non-fatal handling, since a `.catch()` on `main()` alone would have just traded one startup hang (bot) for another (DB not yet up post-reboot). Telegram's bot is now constructed with `polling:false` and only starts long-polling after `getMe()` succeeds — previously `{polling:true}` started polling at construction time, so a failed `getMe()` left an orphaned polling instance behind (a 409 Conflict risk on retry). `/health` now reports each bot's `phase` (`disabled`/`connecting`/`ready`/`failed`) and always returns 200 regardless of bot state, so the installer's connectivity probe and external monitors keep working even while bots are reconnecting. Kill switch: `DEVRELAY_BOT_SUPERVISOR` (default on; `0` reverts to a single attempt with no retry, while still keeping bot startup non-blocking)
- **WebUI Localization**: English is the default interface language, with Japanese available from the Settings language selector. The preference is stored per account and synchronized across signed-in browsers.
- **Chat Language (#316, #318, #319, #320)**: The same `UserSettings.language` preference now also applies to chat command replies (`a`/`h`/`m`/`p`/`s`/`c`/`x`/`w`/`link`/`agreement`/`log`/`summary`/`kill`/`u`/`quit`/disconnect/`session`/`build` etc., resolved fresh on every `getUserContext()` call, or via `resolveSessionLanguage(sessionId)` for handlers that only have a sessionId), the live progress box (`🤖 Processing... / ⏱️ Ns elapsed / 🔧 Using Bash...` / `✅ Done`), the DevRelay Agreement status line (`✅ DevRelay Agreement up to date`), the async `u` (agent update) completion/failure/timeout notices that fire after the Agent reconnects (carried via `pendingUpdateNotify`'s stored `language`, since those handlers have neither a `UserContext` nor a `sessionId`, #320), Codex/Devin step summaries in the Agent's live output, and the AI itself — when set to English, a short "respond in English" directive is appended to the prompt sent to the Agent so Claude/Codex/Gemini/Devin answer in English too. Unlike the WebUI (`'en'` default), the chat default is `'ja'` so existing users aren't suddenly switched to English. Note: `testflight`, cross-project `ask`/`teamexec`, tool-approval timeout/deny text, and FCM mobile push notification text are not yet localized (testflight also writes Japanese scaffolding templates to disk as `CLAUDE.md`/rules files for the AI, which is a separate concern from chat replies).
- **Organized Settings**: Settings are grouped into General, AI, Agent, Integrations, Organization, and System tabs. Deep-link directly to a category (for example, `/settings?tab=ai`) without losing unsaved form state while switching tabs.
- **Decluttered Header Navigation (#359)**: Dev Reports, Projects, and Settings are grouped under a single gear-icon dropdown in the header (shared with the mobile menu), cutting the header nav from 9 items to 6 (5 for non-supervisors) so it no longer wraps to two lines at ~1500px width. The dropdown closes on outside click, `Escape`, or item click, and highlights when any of its three routes is active. Username and logout remain directly in the header. The "Open Manager" button label was shortened to "Manager", with the full text preserved as a tooltip.
- **Natural Language Commands**: "reconnect to last project" auto-translates to the right command (OpenAI / Anthropic / Gemini)
- **Plan / Execute Mode**: AI plans first, you review, then it implements
- **DevRelay Agreement v6**: Rules in `rules/devrelay.md`, lightweight CLAUDE.md hub, issue tracking, cross-project collaboration
- **Real-time Progress**: Watch AI's progress live on Discord/Telegram
- **Bidirectional File Transfer**: Send and receive files between chat and dev machines
- **History Export**: Download conversation history as daily ZIP files
- **Proxy Support**: Connect through HTTP/HTTPS/SOCKS5 proxies
- **Build Log**: Auto-track every exec with AI-generated summaries
- **Conversations Analytics**: View all AI interactions with token usage breakdown (Terminal Mode sessions show duration; SDK sessions include full token details)
- **Model Column**: Shows the model the Agent recorded for each turn. Because Claude's `modelUsage` is cumulative per session, it is only used (as a delta from the previous turn) when the recorded value is missing or Haiku — so switching models mid-thread is reflected immediately (2026-12-23 fix)
- **Cost Column (Devin Cost Visualization, 2026-09-29)**: The Conversations table now shows an estimated/actual cost per turn (`resolveMessageCost()`, `packages/shared/src/model-pricing.ts`), prioritized as: ① Claude Agent SDK's actual `modelUsage[model].costUSD` (shown without a tilde — as a side effect, this also surfaces Claude's real spend, which was already stored but never displayed), ② a Devin estimate (token count × published per-model pricing, shown as `~$0.42`) only when `usageData.tool === 'devin'` is explicitly set — `Session.aiTool` is deliberately **not** trusted as a fallback signal, since the `l` command can overwrite it mid-session, causing old Claude turns to be misattributed to a Devin session, ③ otherwise `-` (never `$0.00`, to avoid implying a turn was free when its cost is simply unknown). Unpriced models (catalog-external IDs, `-fast` variants without a documented fast price) are never given a fallback price. This cycle also fixed a bug where Devin's real ATIF export uses `total_prompt_tokens`/`total_completion_tokens`/`total_cached_tokens` — not the `total_input_tokens`/etc. keys the parser expected — so `Message.usageData` for Devin turns was silently all-zero in production; `extractAtifUsage()` now returns `null` (not a zero-filled object) when no recognized key is present, and Devin's `durationMs` (previously never set due to a block-scope bug) is now recorded even when token usage can't be determined. Devin's actual ACU/billing API is Enterprise-only (`/v3/enterprise/consumption/*`); self-serve/Team plans have no programmatic cost access, so token × published pricing is the best available approximation (cache-write pricing, which Devin doesn't publish, is assumed at 1.25× the input price — calibrated by reverse-engineering a real Claude `costUSD` value)
- **Usage — Cost Aggregation & Signage (2026-11-19)**: A new `/usage` page (next to Activity, visible to everyone in the organization) totals AI cost per JST calendar month along five axes — group (a per-person tag such as CIT / BIT) → user → project (display name, same-named projects on different machines merged) → case (a per-thread tag, separate from the Knowledge `compartment` so it never affects access control) → thread. It shows this/last month and month-over-month change, per-axis subtotals, a per-thread detail table with filters, sorting and CSV export, and inline editing of groups (self or admin) and cases (thread owner or admin). Admins can issue a login-free signage URL `/signage/usage?token=…[&by=user]` that renders a 1920×1080 dashboard (totals plus one card per group with per-case bars, auto-refreshing every 5 minutes; only names, tags and amounts are exposed). Cost uses the same `resolveMessageCost()` as the Conversations cost column; unknown-cost turns count as $0 and are reported as "unknown n". DB: new `UserUsageGroup`, `Session.usageCase`, `Organization.usageSignageToken`. Kill switch `DEVRELAY_USAGE` (default on). Devin full-seat users show their full usage, which exceeds the on-demand amount on Devin's billing page (the seat's included portion is not billed there)
- **Case Tag in Chat (2026-11-19)**: The chat and Lite composers show a "🏷 案件" (case) field above the input to tag the current thread for Usage cost aggregation, with suggestions from previously used names; the thread list shows each thread's case. With `DEVRELAY_USAGE_CASE_REQUIRED=1` (default off), AI prompts are blocked in the WebUI until the thread has a case — commands (`e`, `x`, `h`, `n make`, `u`, numeric picks, … via the shared `isTraditionalCommand()`) and `//` internal commands still go through; Discord/Telegram/MCP are unaffected
- **Case Tag Organization Setting (2026-12-05)**: The old `DEVRELAY_USAGE_CASE_REQUIRED` env var was a single server-wide on/off switch — no way for different organizations sharing the same deployment to choose differently, and no way to hide the field entirely short of disabling Usage altogether. Added `Organization.usageCaseMode` (`'hidden' | 'optional' | 'required'`), settable per-organization by an admin from Settings → 🏢 Organization (new `GET`/`PUT /api/org/usage-case`). Precedence is a single pure function, `decideUsageCaseMode()`: org setting → new env var `DEVRELAY_USAGE_CASE_MODE` → legacy `DEVRELAY_USAGE_CASE_REQUIRED=1` (read as `'required'`, kept for backward compatibility) → default `'optional'`. Organizations that haven't set anything, and users with no organization at all, fall through to the env-var behavior unchanged. The case bar hides itself when the resolved mode is `'hidden'` — `ChatPage.tsx`/`LitePage.tsx` needed no changes
- **Project Settings Moved Into Agent Settings Modal (2026-12-05)**: The chat header used to show five always-visible toggle switches ("auto-approve" / "ask disabled" / "terminal" / "sandbox" / "reply summary") copy-pasted as identical raw `<div>`-based switches, taking up header space even for settings a project never uses and with no line-wrap handling for when more get added. The three **project-scoped** toggles (terminal / sandbox / reply summary) were relocated into a new "Project Settings" section of the per-machine Agent Settings modal (`MachinesPage.tsx`), backed by a new read-only aggregate route `GET /api/machines/:id/project-settings` (one call instead of 3 API calls per project) that reuses the existing `GET /projects/:id/sandbox` / `GET /projects/:id/reply-summary` logic verbatim; the two **machine-scoped** toggles (auto-approve / ask-disabled) were left exactly where they already were. The chat header now has a single ⚙ button that deep-links to `/machines?settings=<machineId>` and auto-opens that machine's modal. No DB changes (all three project settings already defaulted to `false`)
- **Devin Cumulative Usage Fix (2026-11-19)**: On machines where a resumed Devin session re-exports the whole trajectory, ATIF `final_metrics` is a session-cumulative total; the Agent recorded it as one turn, overstating cost by more than 10× (one user showed $1,090 vs. an $83 invoice). The Agent now records only this turn's share (`resolveAtifTurnUsage()`: per-step metrics after the step offset when they reconcile with `final_metrics`, otherwise "cumulative − previous turn's cumulative", applied only when the export demonstrably contains earlier turns), storing `usageData.usageMode` and the raw `cumulativeUsage`. Already-recorded rows can be repaired per machine with `pnpm --filter @devrelay/server devin:cumulative-fix` (dry-run by default; `--machine <name> --apply` rewrites, keeping the original in `cumulativeUsage`; idempotent)
- **Personal Access Tokens**: Issue long-lived tokens for MCP endpoints — use with scripts, CI/CD, or automation agents. Managed from Settings; SHA-256 hashed (plaintext shown once at creation)
- **Multi-Provider AI**: Register OpenAI, Anthropic, Gemini API keys with per-feature provider selection
- **Agreement Template Editor**: Customize AI rules from Settings page
- **Message File Storage**: Attached files stored in DB (PostgreSQL bytea) with inline image preview and lightbox
- **Agent Doc Folder**: Upload documents via DocPanel, auto-synced to agent filesystem via WebSocket
- **Soft Delete**: Machine deletion preserves all conversation history
- **Kill Command**: Cancel running AI process mid-execution from chat. On the Claude SDK execution path, `c` now actually aborts the run via `AbortController` (previously it reported success even though the SDK subprocess kept running) and honestly reports failure if the abort didn't succeed (#355)
- **Auto-Compact Loop Guard**: Detects and stops Claude SDK runs stuck repeating `compact_boundary` with no real progress (observed incident: 138 minutes, 79 consecutive compacts). "Progress" is defined as either 1+ character of new assistant text or 2+ distinct tools used since the last compact; without either, the run is aborted after 3 no-progress compacts, 5 repeats of the same tool, or 120 minutes wall-clock (ahead of the server's 150-minute hard timeout, raised from 45/60 minutes in #366). If a turn hits 3+ auto-compacts but still completes normally, the resume session is discarded before the next turn so the next prompt starts fresh instead of resuming a bloated context (#355)
- **Remote Config**: Configure agent project search paths from WebUI (auto-sync via WebSocket)
- **Plan Mode Log Access**: Read-only Bash commands (pm2 logs, git status, journalctl, etc.) available during plan mode via `--allowedTools`
- **Allowed Tools Management**: Edit plan mode allowed tools from WebUI Settings page (Linux/Windows side-by-side, real-time sync to agents)
- **Remote Agent Update**: Update agents remotely via `u` command with version check and completion notification. On Windows, dependency commands (`pnpm`/`node`/`git`) are verified by actually running them (not just checking that they resolve), and the build artifact freshness gate checks both `packages/shared` and the agent `dist` by `LastWriteTime`, closing a self-perpetuating stale-dist update loop caused by PowerShell resolving bare `pnpm` to a silent `.ps1` shim (#352). The dependency probe's version-match check was itself buggy (a quoted variable never expanded, plus an anchored regex that didn't match real `git`/`pnpm` version output), causing a second self-perpetuating lockout; it now only hard-aborts on "executable not found" or "timeout" and treats exit-code/version mismatches as non-fatal warnings, since the build artifact freshness gate already independently guarantees a build actually ran (#356). The `runningCodeStale` check itself compares multiple files (entry point + core `services/*.js`) against the git commit date, not just `dist/index.js` alone, so a partial build failure that only regenerates the entry file no longer reads as "up to date" (#354)
- **Windows Installer pnpm Detection Fix (2026-09-18)**: The one-liner installer's pnpm dependency check could report `pnpm が必要です` and abort even right after `npm install -g pnpm` succeeded. Two independent causes: (1) the PATH refresh wholesale-replaced `$env:Path` from the registry instead of merging, dropping process-only entries and never consulting the real `npm prefix -g` (which can differ from the default under a corporate `.npmrc`); (2) `2>$null` on the install command is a PowerShell-side redirect that, combined with `$ErrorActionPreference="Stop"`, turned any npm stderr notice (common in proxy environments) into a terminating error that skipped PATH re-resolution entirely and landed in an empty `catch {}`. Both are fixed: PATH updates now merge instead of replace, pnpm's real location is resolved via `npm prefix -g` + on-disk `.cmd`/`.exe` probing (never `.ps1`, matching the resolver used by the Agent's own self-update), and the install command's stderr redirect is contained inside `cmd.exe` so it can't trip the PowerShell error path. Failure diagnostics now show the actual npm prefix and every directory searched instead of just re-suggesting the command that already succeeded
- **Agent Auto Update**: Server-driven — idle agents pull the latest commit automatically (2h bake time, max 3 concurrent, dev repos excluded). Self-disables after 2 failed attempts on the same commit. Per-machine toggle on the Agents page, global kill switch in Settings. Rollout is driven by an initial sweep 5 min after server start plus a 30-min recurring sweep (kept shorter than the bake window so a deploy's reconnect burst isn't silently skipped); each sweep logs a one-line `update/disable/skip` breakdown, and updates left `pending` for >2h are surfaced as `timeout`
- **Agent Version Status**: The Agents page shows each agent's code freshness in a Version column — up-to-date agents (local == remote) show the latest commit date in **green**, outdated agents show their own commit date in **grey**, unchecked agents show `—`. Hover reveals the local/remote short hashes and dates (same info as `u`). Persisted from every version-check (connect / sweep / manual `u`) so it refreshes without an extra git fetch
- **Dev Reports**: AI-generated development reports from conversation history (multi-provider, markdown export)
- **PWA + Push Notifications**: Install as app, receive push notifications when AI completes (even with tab closed)
- **Completion Sound**: Discord-like notification sound on AI response completion (customizable mp3)
- **raw-completion API (Phase 1: Claude, Phase 2: + Codex)**: `POST /api/agent/raw-completion` — a dedicated, machine-token-authenticated endpoint for external callers (e.g. an LLM board-game engine) that want a project's Agent to act as a bare completion API for one turn, with a fully-replaced `system` prompt and zero DevRelay preamble/Agreement/plan-mode instructions mixed in. Built as a structural bypass of `ask`/`teamexec`/MCP exec (separate `server:raw:prompt`/`agent:raw:result` WebSocket channel, separate `raw_`-prefixed session ID, in-memory per-seat concurrency=1 + rate limiting) so the existing chat/MCP code paths are untouched. Body accepts an optional `ai: "claude" | "codex"` (default `"claude"`) — the route selects **by request, not by the project's `defaultAi`**, so a Claude seat and a Codex seat can be used in the same match against the same project. An unsupported/uninstalled `ai` returns `400 aiUnavailable` (no silent fallback). Linux/macOS Agents only — the Windows Electron agent doesn't import the Claude Agent SDK and doesn't advertise either capability.
  - **Claude** (`ai:"claude"`, default): four-layer tool lockdown (`tools:[]` + `disallowedTools` + unconditional `canUseTool` deny + `permissionMode:'default'`, plus `mcpServers:{}`/`strictMcpConfig:true` and `settingSources:[]`) prevents the caller-supplied prompt from reading project files; `system` fully replaces the SDK's built-in instructions. Unlike Codex, `model` has **no server-side allowlist** — it's passed straight through to the SDK's `sdkOptions.model` (any ID from `AI_MODEL_CATALOG.claude`, e.g. `claude-haiku-4-5` for a lightweight seat, or a bare CLI alias like `opus`/`sonnet`/`haiku`, all work). The response's `model` reflects what actually generated the text (Phase 1.4 `resolveRawUsedModel()`), not an echo of the request.
  - **Codex** (`ai:"codex"`, Phase 2): runs `codex exec --json` in the same neutral cwd as Claude (`/tmp/seat`, never the project path). Codex CLI has **no verified mechanism to fully replace its built-in base instructions**, so `system` is instead passed via `-c developer_instructions="..."` (a developer-role message ahead of the user prompt) — this is a materially weaker guarantee than Claude's full replacement. A best-effort set of `-c` overrides suppresses most incidental leakage (`project_doc_max_bytes=0`, `include_environment_context=false`, `skills.include_instructions=false` — this one in particular removes the `/home/<user>/.codex/skills/...` path that would otherwise leak the OS username, `include_apps_instructions=false`, `features.tool_suggest=false`, `mcp_servers={}`, `tools.web_search=false`, `history.persistence="none"` + `--ephemeral`), but two blocks have **no known removal flag and always remain**: a ~340-char `<permissions instructions>` sandbox-policy blurb, and a ~2.5K-char multi-agent boilerplate ("You are `/root`, the primary agent in a team..."). Also, unlike Claude's `canUseTool` (which blocks a tool call *before* it runs), Codex exec has no allow/deny-list concept at all — `sandbox_mode="read-only"` + `approval_policy="never"` make writes/network fail, but a read-only shell command inside the neutral cwd can still execute; raw-completion detects this **after the fact** from the `item.completed` JSONL stream and returns `ok:false` with an empty `text` if any tool actually ran, rather than surfacing the tool output. Requires the target Agent to advertise the `raw-completion-codex` capability (run `u`) *and* have `codex` in its `availableAiTools` — both are checked before dispatch, with no automatic fallback to Claude. `model` in the response is an echo of the request (validated server-side against `AI_MODEL_CATALOG.codex`'s full 14-entry list — `gpt-6.3-astra`/`gpt-6.2-sol`/`gpt-6.2-astra`/`gpt-6.1-terra`/`gpt-6.1-sol`/`gpt-6-astra`/`gpt-6-sol`/`gpt-6-luna`/`gpt-5.6-sol`/`gpt-5.6-terra`/`gpt-5.6-luna`/`gpt-5.5`/`gpt-5.4`/`gpt-5.4-mini`, including the lightweight `gpt-5.6-luna` seat — rather than something read back from the Codex CLI), and `usage.cacheWrite` is always `0` (Codex's `turn.completed` event has no equivalent field).
  - **Response contract (Phase 1.1, breaking change from Phase 1; Phase 2 adds `ai`)**: `{text, output, model, usage:{input,output,cacheRead,cacheWrite}, latencyMs, agentDurationMs, stopReason, sessionId, error?, deniedTools, ai}` — every key is always present. `output` is a deprecated alias kept equal to `text` for older callers; new integrations should read `text`. Callers **must check `stopReason !== 'success'`** before trusting `text` as a complete answer (`'max_turns'`/`'aborted'` return partial output rather than hiding the truncation, `'error'`/`'timeout'` return an empty `text` with `error` set). `deniedTools` is a deduplicated list of tool names actually denied/detected — always `[]` in the normal case; a non-empty list means the lockdown (Claude) or post-hoc detection (Codex, prefixed `codex:`) was reached, which is logged server-side (`console.warn` + a `role:'system'` Message row) since Agent's `agent.log` isn't readable by the server's OS user. Requires the target Agent to have run `u` (self-update) at or after Phase 1.1 (Claude) / Phase 2 (Codex) — older Agents omit `text` entirely or lack the relevant capability, which the server detects and surfaces as a 400 rather than a silent empty body
- **Multi-Browser Sync**: Chat syncs across browsers in real-time via server-side WebSocket broadcast. Non-AI command turns (e.g. `testflight`, `status`, `log`, `model`) are now persisted to the `Message` table the same way AI turns are (2026-10-18 fix) — previously they were WebSocket-only, so a reconnect, page reload, or thread switch (all of which rebuild the chat from DB history) would silently drop them; `testflight create` in particular reconnects ~2s after its own success message because it reloads Caddy, so the completion message (service URL/port/DB) was lost almost every time. Toggle: `DEVRELAY_WEB_COMMAND_PERSIST` (default on)
- **Team Management**: Create named teams, add projects, and enable cross-project AI queries
- **Cross-Project Query**: Ask questions to other project's agents via `ask <project>: <question>` (Discord/Telegram/Claude Code skill)
- **Cross-Project Exec**: Send execution requests to other project's agents via `teamexec <project>: <instruction>` (Discord/Telegram/Claude Code skill `--exec` flag)
- **Cross-Project Allowlist**: `ask` / `teamexec` can only target projects registered in a Team (WebUI Team page). Unregistered targets are rejected with 403 and a list of valid destinations — no more picking a same-named project on the wrong machine
- **Cross-Project Loop Guards**: Forwarding hops are blocked (a project executing a teamexec cannot re-forward it), plus per-target / per-user rate limits across machines. The `ask.sh` skill refuses to guess when a project name matches several machines — it lists candidates and expects `--machine <name>`
- **Cross-Project AI Override (`ask --ai`, #325)**: `ask.sh --project <name> --ai <claude|codex|...> --question "..."` lets a single `ask` call override the target project's `defaultAi` for that call only — groundwork for a future multi-AI Council loop (`ask --ai claude` / `ask --ai codex` alternating). Availability is checked live against the target machine (reusing the same `getAiToolList()` round-trip the `a` command uses, not a DB flag) before the session starts; if the requested AI isn't installed there, the request fails with an explicit 400 listing the available tools instead of silently falling back to `defaultAi` (unlike the Agent-side auto-fallback in #289, which is intentionally *not* invoked here). Omitting `--ai` leaves the request byte-for-byte identical to before. `--ai` cannot be combined with `--exec`; the `teamexec` route is untouched
- **Issue Tracking**: `doc/issues.md` auto-created per project, status updates integrated into `w` command
- **Tool Approval History**: Real-time tool approval with persistent history (DB + Agent JSONL log), auto-approved tools shown with 🔓 icon, survives browser refresh
- **Discord/Telegram Tool Approval**: Approve or deny AI tool executions via Discord buttons or Telegram inline keyboards, with cross-platform sync (approve on Discord → WebUI buttons auto-disabled)
- **Per-Tool Permission Rules**: "Always allow this tool" button (📌) creates persistent rules (e.g., `Edit`, `Bash(git *)`) — auto-approves matching tools in future sessions without prompting, manageable from Settings page
- **AskUserQuestion Relay**: Claude Code's questions are relayed to WebUI/Discord/Telegram with selectable option buttons + free-text "Other" input, answers sent back via deny-with-answer pattern
- **Rate Limit Display**: Captures Claude Code's `rate_limit_event` from Agent SDK, displays `📊 Rate Limit: 5h: XX% | 7d: XX%` on completion
- **Organization IP Access Control**: Enterprise admins can restrict their organization's members to a set of allowed CIDR ranges (`Organization.allowedIpRanges`, JSON array; null/empty = unrestricted). Enforced on every connection path via Fastify `trustProxy` (`request.ip` from Caddy's `X-Forwarded-For`): WebUI `/api/*` (403), MCP `/mcp` (auth null), and Agent WebSocket (`connect:ack` failure + close). Discord/Telegram cannot determine a client IP (the source is the platform's own server), so members of an IP-restricted org are blocked from issuing chat commands there — they must use the WebUI from the corporate network. IP checks are cached per-user for 60s to limit DB load. Managed from Settings (admin only): shows the current connecting IP, lets you add/remove CIDRs, and a lockout-prevention guard (400 `lockout_warning`) refuses to save a range set that excludes your current IP unless you confirm `force` (#285)
- **Protocol Version Enforcement**: Soft-rejection mechanism — outdated agents stay online (can receive `u` update command) but conversations are blocked until updated
- **Flutter Device Deploy**: Build & install a Flutter app to a USB-connected physical device straight from chat via the `devrelay-flutter-deploy` skill (e.g. "deploy mimamori to SE3", "install to the Android device"). No more typing `flutter run` over NoMachine. The agent runs `flutter devices --machine`, resolves the target by case-insensitive **partial name match** (se3 → iPhoneSE3, pixel → Pixel 7), then `flutter build ios|apk --release` → `flutter install -d <id>` (non-interactive). **iOS = macOS only; Android on all OSes** (Windows/macOS/Linux). `--debug` / `--flavor` / `--dart-define` pass through; `--list` enumerates connected real devices; emulators/desktop/web are excluded; wireless devices warn (USB recommended). Local-only skill (no server API), auto-distributed to Linux/macOS/Windows-CLI agents. USB connection + unlock (iOS Developer Mode / Android USB debugging) required
- **Agent Log Rotation**: Daily copyTruncate rotation with 7-day retention for `agent.log`
- **Per-Agent Skip Permissions**: Toggle "自動承認" switch in chat header or Agent Settings to auto-approve all tools (like `--dangerously-skip-permissions`), AskUserQuestion still prompts
- **Disable AskUserQuestion**: Toggle "Ask無効" switch per agent — uses SDK `disallowedTools` to remove the tool from Claude's context entirely (no wasted turns), for autonomous execution without questions
- **Plan Mode Self-Exit Hardening**: `ExitPlanMode` is removed from the model's toolset (via `disallowedTools`, same mechanism as Disable AskUserQuestion) whenever plan mode is active, so the AI can no longer self-approve its way out of plan mode by calling the tool — exiting plan mode requires the user to send `e`/`exec`. Backed by a second-layer `canUseTool` deny on Linux/macOS and a CLI `--disallowedTools ExitPlanMode` flag on the Windows Electron agent (#303)
- **Tool Approval/Question Card Recovery**: Pending approval cards and AskUserQuestion cards reliably survive browser reload and appear in new tabs — memory-based recovery (no DB dependency), `//connect`-triggered restoration, 12-hour timeout (forgetting ≠ rejecting)
- **Multi-Agent Routing Fix**: DB fallback for projectId resolution prevents messages from appearing in wrong project tabs
- **Xcode Project Detection**: `.xcodeproj` directories are detected as projects alongside `CLAUDE.md`
- **Plan File Viewer**: View Claude Code's plan files (`~/.claude/plans/*.md`) in the WebUI right panel — automatically shows the latest plan with Markdown rendering
- **Chat Markdown Rendering (2026-10-25)**: AI responses in the chat screen (classic Discord-style layout and the Lite shell) now render GFM tables, headings, lists, blockquotes, horizontal rules, links, and strikethrough — not just the old code-block/inline-code/bold trio. Implemented as a self-contained tokenizer (`apps/web/src/lib/markdown-rules.ts`) + a thin React renderer (`components/MarkdownBody.tsx`) rather than pulling in `react-markdown`, to avoid widening the CJS-contamination surface (see #310) and because the server prepends a `📊 Rate Limit: …` line directly to the AI's response text, which a strict GFM parser would fail to recognize a table following with no blank line. Italics (`*text*`/`_text_`) are deliberately unsupported — nearly every false-positive markdown rendering bug traces back to italics misfiring on globs (`*.ts`) or snake_case identifiers (`foo_bar_baz`), and the AI rarely uses italics for emphasis anyway, so leaving it out removes that whole bug class
- **Chat Scroll Position Fix (2026-11-17 fix)**: Scrolling up to read earlier chat history, then switching away and back (alt+tab, another browser tab, phone screen lock) used to snap the view back to the bottom and discard the very messages being read. Root cause: the tab-visibility/`WS` reconnect handler unconditionally re-fetched the latest 10 messages and force-scrolled to bottom regardless of where the user was reading, and that refetch's merge logic actively drops any locally-held message older than the newly-fetched batch — so scrollback loaded via pagination was discarded on every return to the tab. Fixed via a new pure decision module (`apps/web/src/lib/chat-scroll-rules.ts`, `decideHistoryRefresh()`): if the WebSocket stayed connected while the tab was hidden, the refresh is skipped entirely (any new messages arrived live over the socket already, so nothing was missed and not touching the DOM is what actually preserves scroll position); if the socket had dropped, history is still refreshed but the prior scroll offset is restored by the same height-delta math already used by the older-messages pagination path. No server or DB changes
- **Skip Permissions Realtime Sync**: Toggle now takes effect immediately even mid-session — dynamic getter replaces static snapshot
- **Per-Agent Remote Restart**: Restart individual agents from WebUI (table row icon + Settings modal button) via WebSocket `server:agent:restart` → Linux/macOS rely on systemd/launchd auto-restart, Windows uses delayed restart (`cmd.exe /c "ping -n 3 ... & wscript.exe start-agent.vbs"`) to avoid log file locking — `start-agent.cmd`'s `>>` holds an exclusive write lock on `agent.log`, so the new CMD must wait for the old process to exit first. Server-side `connectedAgents` registration is done immediately after token verification (before async DB operations) to prevent race conditions where the old agent's disconnect event fires mid-`handleAgentConnect` and clobbers the new connection
- **Google OAuth**: Sign in with Google on Login/Register pages — automatic account linking by email, no external library (pure fetch)
- **Google ID Token Auth**: `POST /api/auth/google/token` endpoint for Flutter/mobile native `google_sign_in` — verifies ID token server-side, returns session token
- **Cross-Project Source Display**: Cross-project queries (ask/teamexec) now show the source project name in WebUI chat (`🔗 devrelay-flutter`) and Conversations page (`🔗 devrelay-flutter → devrelay`)
- **Cross-Tab Message Routing Fix**: Command responses now include `projectId` to prevent messages from other projects leaking into the active tab
- **Phaser Audio Template**: `testflight create --phaser` now generates 2048 game with BGM (Tone.js chiptune) + SFX (jsfxr procedural), mobile-optimized (viewport-fit, dvh, safe-area), BGM/SFX mute buttons
- **TestFlight Copy**: `testflight cp <old> <new>` clones a service entirely (directory, PostgreSQL DB via pg_dump, Caddy config, PM2 process) — use with `testflight rm` for rename workflow
- **TestFlight Port Range Isolation** (2026-10-18 fix): Auto-allocated ports now come exclusively from a dedicated 9300-9499 range, separate from 9001-9299 (manually created Caddy sites + pre-existing testflight services) — fixes a collision where `testflight` issued a port already used by a manually-created site. Creation also aborts if a Caddy config already exists for the name without a matching DB row. Range start configurable via `DEVRELAY_TESTFLIGHT_PORT_START` (default `9300`)
- **Safari SourceMap Fix**: Phaser template `vite.config.ts` includes `optimizeDeps.esbuildOptions.loader: { '.map': 'json' }` to prevent iOS Safari esbuild crash
- **Progress Box Split Fix**: Removed `suppressConnectRef` guard from `clearProgressOnTab` — fixes duplicate message boxes when AI completes during tab switch
- **WebSocket Reconnect Refresh**: `onReconnect` callback re-sends `//connect` and refreshes history on WS reconnection — fixes stale messages after network interruption
- **iOS Safari Visibility Refresh**: `visibilitychange` handler auto-refreshes chat history when returning from background tab — fixes stale display on iOS Safari
- **DB Cleanup**: Bulk cleanup of 384 stale active sessions → ended, 165 stale ChannelSession records, 6 expired AuthSessions + WS disconnect now removes DB records
- **TestFlight Hyphen Name Fix**: PostgreSQL user/DB names now double-quoted in `CREATE USER`, `createdb`, `dropuser`, `dropdb`, `GRANT`, `pg_dump` — fixes SQL syntax errors for names like `tf-2048`
- **Tab Switch Progress Fix**: `clearProgressOnTab` now skips when `suppressConnectRef` is active (i.e., `//connect` response) — fixes momentary ✅ checkmark flash when switching to a tab with active AI processing
- **Cross-Project Timeout Extension**: ask/teamexec timeout extended from 5 minutes to 12 hours — allows long-running cross-project executions with tool approval waits
- **Same-Machine Project Visibility**: Removed machine-level filter from `/api/agent/members` — projects on the same machine (e.g., devrelay and nim) now appear in team member list
- **Cross-Project Approval Relay**: Tool approval cards from teamexec/ask sessions now appear in both the target project tab AND the originator's tab — approve from either side
- **Crontab PATH Fix**: `@reboot` entries now use `export PATH=...; cd` instead of `PATH=... cd` — fixes Node.js `spawn('node')` ENOENT after OS reboot. Agent `u` command auto-fixes existing crontab entries
- **Project Description Ask**: "Ask 📋" button on Team page fetches project descriptions from all online agents in parallel — stored in `Project.description`, displayed under each member row
- **Cross-Project Loop Prevention**: Same-machine → same-target queries are rate-limited (3 per 5 minutes) to prevent infinite self-referencing loops. Member list shows `[自マシン]` marker
- **Tab Restore on Server Restart**: Tabs in TAB_ORDER are now restored even when sessions are cleaned up by server restart — uses `machinesApi.list()` fallback for project info
- **Chat Header Cleanup**: Removed "h: help" and "clear" labels, toggle switches use subtle slate colors instead of amber/red
- **Project Display Name**: Rename projects via Team page inline edit — `Project.displayName` column, `PUT /api/projects/:id/display-name`, ask.sh searches both displayName and original name
- **Skip Permissions Plan Mode Fix**: Auto-approve toggle now works in plan mode (2nd+ messages after exec) — plan mode `canUseTool` now checks `getServerSkipPermissions()`, added `find`/`ls`/`locate` to plan mode allowed tools
- **Cross-Project Timeout Unification**: ask.sh curl timeout split by mode — ask: 10min, teamexec: 60min (was 5min for both). Server detects HTTP disconnect (`request.raw.on('close')`) and cleans up stuck sessions
- **Windows Installer WMI Fix**: Replaced `Get-CimInstance Win32_Process` with `tasklist /FI` in `install-agent.ps1` — fixes infinite hang at step 6/6 in corporate proxy environments where WMI queries are blocked
- **Windows Installer Debug Logging**: Added DEBUG output to step 6/6 to identify remaining hang points — removed `/V` flag from tasklist, fixed stale `Get-CimInstance` in completion message
- **Windows Installer PID-based Process Kill**: Fixed old agent process never being killed on reinstall — `tasklist /FO CSV` output doesn't contain command line, so `-match 'devrelay'` always failed. Now uses PID file (`agent.pid`) with WMI timeout fallback
- **SDK Completion on `result` Message**: Fixed a rare "response never comes back" hang where agent.log shows `[claude/sdk] ✅ Complete` yet the client times out after 5 min. In `sendPromptToAiSdk`, the completion signal (`onOutput('', true)`) was only sent *after* the `for await (query())` loop exhausts; when the SDK generator (cli.js subprocess) doesn't terminate after emitting the terminal `result` message (e.g. at an abnormal 281% context), the loop hangs and no completion reaches the server. Now the completion is sent from *inside* the `m.type === 'result'` handler (with a `completionSent` guard and `resumeFailed` deferral), then `return`s — so a hung generator can no longer block delivery. Agent-only (linux + macOS SDK paths; windows is spawn-only) (#292)
- **Plan Re-injection on Session Discard**: Fixed a stuck exec where a large implementation lost its plan and halted with "no plan found". During exec, the plan lives only inside the Claude `--resume` session (fullPrompt has no history since `needsHistoryInPrompt=false`); when context blew past the 1M limit → content-filter 400 → DevRelay's retry-without-resume discarded the session and re-sent the same plan-less prompt. Factored prompt building into `composeFullPrompt(includeHistory)` and the retry now calls `composeFullPrompt(true)` to re-inject the plan (the assistant message before the `exec` marker), so a fresh session keeps the plan (#291)
- **Context Usage Early Warning**: Wired the existing `isContextWarning` into all three agents — when context usage crosses 85% (soft) / 95% (hard) the agent sends a one-shot `⚠️ コンテキスト XX%` warning recommending `x` (clear history), preventing the 1M-limit blowout that triggers content-filter 400s. `SessionInfo.contextWarned` throttles it to once per threshold crossing (#291)
- **macOS Installer Proxy sed Fix**: Fixed `install-agent.sh` aborting the proxy-URL update on macOS with `sed: ... bad flag in substitute command: '}'` — the `/^proxy:/,/^[^ ]/{s|...|...|}` address-range + brace-block form is GNU-sed-only; BSD sed (macOS default) misreads the trailing `}` as an `s` flag. Dropped the braces (`/^proxy:/,/^[^ ]/s|...|...|`) since there's a single command, making it POSIX-portable across GNU/BSD (#290)
- **Installer Token Validation Proxy Bypass**: Fixed `install-agent.sh` hanging for minutes at "トークンを検証中..." and then failing when a corporate proxy is given and the DevRelay Server is internal. Because the script exports `HTTPS_PROXY`, the token-validation curl went through the corporate proxy, which can't reach internal hosts; the "bypass the proxy for the Server if it's directly reachable" (noProxy) check ran only *after* validation. The check now runs before validation (same order as `install-agent.ps1`) and exports `NO_PROXY`, validation curl has connect/total timeouts and reports the curl exit code and route on failure, and `NO_PROXY` is also written to the launchd/systemd/crontab environment
- **macOS Installer Token URL Truncation Fix**: Fixed `install-agent.sh` on macOS aborting token pre-validation with "サーバーに接続できません" and a truncated server URL (e.g. `.../ws/agen`). Tokens embed the server URL as base64url with `=` padding stripped; BSD `base64 -D` silently drops an unpadded trailing group, so URLs whose length isn't a multiple of 3 lost 1–2 trailing chars (GNU base64 on Linux and `install-agent.ps1` were unaffected). The script now restores padding before decoding and only accepts `ws://`/`wss://` results. Also, `--server` is now honored instead of being overwritten by the token-embedded URL
- **macOS Agent Update Build Fix**: Fixed `u` command building Linux agent (`@devrelay/agent`) instead of macOS agent (`@devrelay/agent-macos`) — caused all post-#196 features (skipPermissions, disableAsk) to not work on macOS
- **Message Dedup with DB IDs**: Fixed message duplication on tab switch — server now sends DB messageId in WS payloads, client uses it for exact dedup. DB also stores contextInfo (📊 Rate Limit) with output
- **Windows Ask/TeamExec Fix**: Fixed 400 Content-Length mismatch on Windows Git Bash + proxy — strips CRLF from jq output, uses pipe-based curl body delivery
- **FCM Push Notifications**: Firebase Cloud Messaging for iOS/Android mobile push — `POST /api/push/fcm/subscribe`, session completion + tool approval triggers, auto-cleanup of invalid tokens
- **Notification API**: Server-side notification records for mobile app badge + notification list — `GET /api/notifications`, `POST /api/notifications/read-all`, `GET /api/notifications/unread-count`
- **Claude Code Optional at Install**: The agent installer (`install-agent.sh` / `install-agent.ps1`) no longer aborts when Claude Code is missing — a Devin-only (or Gemini/Codex/opencode/Aider-only) machine can now be onboarded. If `claude` is absent but another AI CLI is present, install continues with a warning; if none is present, it still installs and warns (the agent's startup auto-detection picks up whatever is installed later). The generated `config.yaml` now emits only the AI tools actually detected and sets `default` by priority (claude > devin > gemini > codex > opencode > aider), falling back to `claude` when none are found. Agent runtime already worked without Claude — only the installer's hard precondition was blocking it (#261)
- **Devin Cost Guard (Runtime/Step Limits)**: Devin runs are auto-stopped once they hit a runtime limit (`config.yaml` → `aiTools.devin.maxRuntimeMinutes`, **default 60 min**, `0` = unlimited) or an optional ATIF step limit (`aiTools.devin.maxSteps`, default `0` = disabled, requires an `--export`-capable Devin). The agent kills the process with `SIGTERM` (same mechanism as `cancelAiSession`) and posts `⏸️ Devin を実行時間上限 N 分で停止しました（課金暴走の抑止）…` so a mis-fired prompt can't rack up a huge bill. Since `devin -p` only emits its result on completion, partial results aren't shown, but any file changes Devin already made remain — continue by re-instructing (conversation context is preserved via history injection). Devin CLI has no native ACU/budget flag for local runs (`--max-acu` is cloud-API only), so runtime is used as a cost proxy. Progress heartbeats now show the remaining budget: `⏳ Devin 実行中... (3分経過 / 上限15分)` (#277)
- **Devin Live Progress**: `devin -p` emits nothing on stdout while running, leaving the server progress box empty and risking the 5-minute no-output timeout. The agent now streams a **30-second heartbeat** (`⏳ Devin 実行中... (30秒経過)`, switching to `(N分経過)` past a minute) to keep the session alive and visible — even short sub-minute tasks now show at least one progress tick (the interval was cut from 60→30s in #278 after a 59-second task never fired the original 1-minute heartbeat). On `--export`-capable Devin builds (probed once via `devin --help`, cached), the agent also tails the ATIF export file (3-second polling) and surfaces per-step summaries. Progress chunks are prefixed with `⏳` and excluded from the final saved message in `connection.ts`, so the stored answer stays clean (#276, #278)
- **Devin Internal-Log Live Display**: While Devin runs, the agent surfaces what it is doing internally. It watches the project directory (`fs.watch`) for file changes (`⏳ 📝 <file> を更新中...`) and — with `CHISEL_LOG_STDERR=1` — parses Devin's stderr trace log to stream tool executions live (`⏳ 📝 <path> に書き込み中...`, translated to Japanese for known tools like `write`, raw English otherwise). On completion the `--export` ATIF is parsed into a `🧭 実行ステップ` summary appended to the final answer. Log-format stderr lines are kept out of `stderrOutput` so the plan-mode tool-rejection detection (now also matching the log-mode `rejecting tool ... that requires confirmation` line, since `CHISEL_LOG_STDERR` suppresses the old plaintext `A tool was rejected`) and the token-limit heuristic don't misfire (#281, #282)
- **Devin Plan Mode: Git Auto-Restore Guard (#368 Phase2a, fully supersedes the #363 `Exec()` allow/deny design)**: Devin plan turns no longer rely on any Exec() permission allow/deny list — `devin-plan-config.ts`, `resolveDevinPlanPermissionMode()`, `buildSkillExecPrefixes()`, `isDevinSmartUnavailableLine()`, and the `devinPlanConfigApplied`/`permissionModeSmart` fallback-retry code have all been **deleted**. Root cause (established across #364/#368 Phase1): Devin's non-interactive permission check decomposes compound shell commands (`a && b`, `a ; b`, pipes) into individual bare command names for its permission check, so no amount of prefix-matching allow-list tuning could ever be reliable — and if even one call in a batch of parallel tool calls is denied, Devin cancels the *entire* turn via an "Interrupting stop token," exiting 0 with zero output text (the actual "無言終了/silent termination"). The redesign (`connection.ts` × 3 OS) splits "is this a plan turn" from "should plan-restricted permissions apply": `const isDevin = sessionInfo.aiTool === 'devin'; const usePlanMode = isPlanTurn && !isDevin;` — Devin now always runs at `dangerous`-equivalent permissions, even during a plan turn (the plan/exec instruction text itself, `modeInstruction`, still switches on `isPlanTurn` as before). Three independent safety nets replace the permission list: **(1) Preamble injection** — `buildDevinPlanPreamble()` (`devin-plan-prompt.ts`, byte-for-byte identical across all three OS agents, zero external imports), prepended only when `isDevin && isPlanTurn`, instructs Devin to stick to investigation/explanation, avoid write commands, feel free to use compound commands (`&&`/`;`/pipes — deliberately *encouraged*, since avoiding them was never the actual fix), and never exit plan mode on its own initiative. **(2) Git auto-restore guard** (`git-guard.ts`/`git-guard-core.ts`, same 3-OS-identical/zero-import discipline) — before a Devin plan turn, `captureBaseline()` snapshots `git status --porcelain=v1 -z --untracked-files=all`; in a `finally` block (so it also fires on retries/early-returns/errors) `restoreToBaseline()` diffs against that baseline and mechanically reverts what the turn wrote: tracked-file changes go through `git reset` → `git checkout`, while **untracked files are never deleted** — they're moved to `.devrelay/reverted/<ISO8601>/` for inspection. `.git/`, `.devrelay/`, and `.devrelay-output/` are excluded from the diff, and pre-existing dirty files with an unchanged status are conservatively left alone. On a non-git project the guard cannot run at all, so DevRelay **continues anyway** and records the skip only in the Agent log (`Devin plan guard skipped (not a git repo)`; the former per-turn chat warning `devin.planGuardUnavailable` was removed on 2026-11-17 as noise — on non-git projects plan-turn changes are never reverted); an actual restore/quarantine notifies `devin.planGuardRestored`, a failure notifies `devin.planGuardFailed`. **(3) Resume-gate axis change** — the resume gate no longer asks "was this a plan turn," it asks "was the previous turn run under the *same permission mode*" (a new `devin-permission-mode` marker file, `session-store.ts`, saved/cleared alongside the existing session-id/model/ATIF-offset markers); for Devin this value is unconditionally `'dangerous'` after the redesign, so resume behaves consistently regardless of plan/exec framing. **Exec turns are unaffected**: once `e`/`exec` is sent, writes persist normally and the guard never runs (it's gated on `isDevin && isPlanTurn` only). Shipped across #368 Phase2a subcycles A (new modules, no callers yet) → B (permission-mode marker plumbing, unread) → C (the only behavior-changing subcycle: `usePlanMode`/resume-gate/guard actually wired in) → D (deletion of the now-dead #363-era code)
- **Devin CLI Integration**: Devin for Terminal support via `--prompt-file` + `-r <session-id>` explicit session resume + plan/exec permission mapping (plan → `--agent-config` read-only, exec → `--permission-mode dangerous`), CLAUDE.md compatible — same architecture as Gemini/Codex/Aider. Session IDs auto-saved to `.devrelay/devin-session-id`, cleared by `x` command. **`-r` resume fires whenever the saved permission-mode matches the current turn's** (not "plan-mode only" — since #368 Phase2a, Devin always runs at `dangerous`, so in normal operation this condition holds every turn; resume restarts only on a genuine permission-mode or model change). Conversation context survives via prompt-history injection (already applied to all non-Claude tools). **User-specified file paths respected**: the `OUTPUT_DIR_INSTRUCTION` prompt suffix says "save to `.devrelay-output/` unless user specifies otherwise" — so plain-text directives like 「ルートフォルダに」 ("in the root folder") override the default routing
- **Devin Thread-Bleed Fix (session ID mis-attribution, 2026-10-08)**: Fixed a bug where switching threads mid-conversation on Devin could leak the previous thread's context into the new one. Unlike Claude (SDK's own `session_id`) and Codex (`thread.started`'s `thread_id`), which each return their own run's session ID directly, Devin CLI has no such mechanism — the agent had to guess the current turn's session ID from `devin list --format json`'s "most-recent, matching `working_directory`" entry, a method with three structural flaws: (1) the filter only matched the project directory, not the thread (`agentScopeId`) within it; (2) the sort comparator `(b.last_activity_at||0)-(a.last_activity_at||0)` silently broke (`NaN`) whenever `last_activity_at` was an ISO-8601 string rather than a numeric epoch — undocumented in Devin's own CLI reference; (3) two threads in the same project running concurrently could each grab the other's ID. New pure module `devin-session-pick.ts` (zero external imports, byte-for-byte identical across all three OS agents) replaces the guesswork: a resumed turn's session ID is already known, so `devin list` isn't even queried; a brand-new turn snapshots the project's session-ID set immediately before spawning Devin and diffs it against the post-turn list to find the one that's genuinely new, falling back to the (now-fixed) timestamp sort only when the snapshot itself failed, and declining to save at all if multiple new IDs appear simultaneously or the candidate is already owned by a different thread's scope directory (`listDevinSessionOwners()`, new in `session-store.ts`). Kill switch: `DEVRELAY_DEVIN_SESSION_PICK_LEGACY=1` restores the old one-shot "most recent" behavior
- **Conversation History Race Fix (Devin memory loss, 2026-10-29)**: After a WebSocket reconnect the server re-sends `server:session:start` right before the next prompt, and the agent ran it concurrently with the prompt handler. The session-start path read `conversation.json` while the prompt path was mid-write (non-atomic truncate+write), got `Unexpected end of JSON input`, and replaced the in-memory session with an empty history — so the next turn reached Devin with no prior context and overwrote the file with 2 messages. Now `handleSessionStart` reuses an existing in-memory session for the same sessionId/projectPath/agentScopeId (`session-info-reuse.ts`), `saveConversation` always writes atomically (`writeFileAtomic`), and `loadConversation` retries once on a parse failure and backs the unreadable file up to `conversation.json.corrupt-<ts>` before returning an empty history
- **Devin Prompt-File-Only Delivery + Optimistic Capability Probing (#344)**: The positional-argument prompt fallback (`args.push('--', prompt)`) used when `--prompt-file` was thought unsupported has been **removed entirely** — it was a shell command-injection vector, since Node's `spawn(..., {shell:true})` never quotes/escapes args and DevRelay always prepends a ~170-line Agreement/plan-mode instruction (containing `\n\n` and backticks) to every prompt. Devin now always uses `--prompt-file`; if it's genuinely unsupported, the turn aborts with an explicit error instead of silently falling back. Separately, `probeDevinCapabilities()` (the `devin --help` probe that determines which flags a given Devin build supports) now treats **probe failure itself as "assume everything is supported"** rather than "assume nothing is supported" — the old pessimistic default meant a transient probe failure (stale PATH, cache pollution right after an update, non-zero `--help` exit) silently degraded every session to bare `-p` and threw a false "unsupported" warning; the existing `unexpected argument` auto-retry (now up to 3 dropped flags) safely catches genuinely-unsupported flags either way. Output-that-never-arrives on process exit is now classified by a new pure `classifyCliFailure()` (shared byte-for-byte across `agents/{linux,macos,windows}`) into `commandNotFound`/`emptyNonZero`/etc. so a missing binary or a real CLI crash surfaces its actual exit code and stderr instead of the generic `(No response from AI)`
- **Devin Tool-Rejection Detection Kept in Sync With CLI Releases + Model Catalog Refresh (#360)**: Devin's plan-mode tool-rejection message changed wording again in CLI v3000.6.14 (`rejected a tool call that requires confirmation`), which didn't match either of the two previously-known patterns. Detection is now centralized in a single pure function, `isDevinToolRejectionText()` (`devin-diagnostics.ts`, byte-for-byte identical across all three OS agents), so future wording changes only need one edit instead of hunting down scattered string/regex comparisons. Also fixed a build-breaking scope bug where `devinCurrentModelForResume` was declared as a block-scoped `const` inside the `devin` branch but read from a `proc.on('close', ...)` callback outside that block (now a function-scoped `let`, matching `devinResumedSessionId`), and restored the invariant that `clearDevinSessionId()` always clears the paired model too. `AI_MODEL_CATALOG.devin` was refreshed from 4 to 13 real-CLI-measured model IDs (dropping the non-existent `gpt-5.5` alias)
- **Devin ATIF-v1.7 Parser + Real Model/Usage Reporting (#361)**: The step-summary parser was reading the wrong key (`parsed.messages`) against the real ATIF-v1.7 shape (`parsed.steps`), and a pretty-printed JSON quirk (trailing scalar array lines parsing as standalone valid JSON) was inflating step counts (38 counted for an 8-step run). Both are fixed in a new pure module `devin-atif.ts` (byte-for-byte identical across all three OS agents, zero external imports — deliberately separated from `ai-runner.ts`'s display/`tChat()` formatting so the OS-specific `console.*`/`log.*` split never leaks into the parsing logic). Step summaries now correctly extract `tool_calls[].function_name` + `arguments.command` (with legacy `tool_name`/`tool`/`name` fallbacks) while explicitly never reading `observation.results[].content` (Devin's internal observation payloads are never surfaced to chat). The agent now also reports Devin's **actual model** used (`agent.model_name` / `steps[].extra.generation_model`) as a one-line `🧠 Devin のモデル: ...` notice, and maps ATIF's `final_metrics` into `Message.usageData` using Claude-compatible token keys, so token-usage display is no longer blank for Devin turns. Note: since ATIF is written out only at turn end, the `maxSteps` cost guard (#277) still cannot fire mid-turn via ATIF polling alone — a one-time console warning nudges toward `maxRuntimeMinutes` instead
- **Devin Plan-Mode Silent Truncation + `.svn` File-Watch Flood Fix (#362)**: Two independent defects surfaced by a user report ("something stopped working right"), diagnosed from attached logs and read-only production DB measurements. **Silent truncation**: since Devin's non-interactive mode silently drops any tool call that doesn't match an allow/deny rule (see above — at the time this included the plan-mode `Exec(**)` deny, which turned out to have never been a valid rule at all, #363), a turn could end with a preamble sentence and no further answer, looking like the AI "just stopped." A new pure function `endedWithoutAnswer(steps)` (`devin-atif.ts`, byte-for-byte identical across all three OS agents) detects turns whose last ATIF step is a tool call with no following text response, and surfaces a one-line `devin.planTurnTruncated` notice instead of finishing silently — orthogonal to (and leaving untouched) the existing `devinPlanToolRejected` empty-output retry from #329/#344. **`.svn` flood**: the `fs.watch` live file-change notice (`⏳ 📝 <file> を更新中...`) didn't exclude `.svn` working-copy directories, so SVN projects flooded chat with dozens of `.svn/pristine/**` update lines. A new pure module `devin-file-watch.ts` (byte-for-byte identical across all three OS agents, zero external imports) adds `isNoisyChangedPath()` (extending the existing 9-entry exclusion list with `.svn`/`.hg`/`.bzr`/`CVS`) plus a per-turn notice cap (`DEVRELAY_DEVIN_FILEWATCH_MAX`, default 20) with a one-time `devin.fileWatchTruncated` notice when the cap is hit; the existing 10-second same-file throttle is unchanged.
- **Devin Plan-Mode Silent-Termination Diagnosis Overhaul, Phase 2a shipped (#368)**: Root cause found for "exec が実行されず無言終了する" reports: Devin's non-interactive permission check decomposes compound shell commands (`a && b`, `a ; b`, pipes) into **individual bare command names**, so the `Exec()` prefix-matching allow-list approach used since #260 (see #363 above) was structurally unreliable — no amount of allow-list tuning could keep up with every possible command combination. Separately, if *any one* tool call in a batch of parallel tool calls is rejected, Devin cancels the entire turn via an "Interrupting stop token," exiting 0 with zero output text — this is the actual "silent termination." A 4-phase fix was scoped (superseding the abandoned `keen-purring-crystal.md` plan). **Phase 1 (visibility, no architecture change)** shipped first: `devin-atif.ts` gained `extractBlockedCommands()`, a reverse-scan of ATIF entries that surfaces the *actual rejected command string* to chat instead of a generic message (falling back to `devin.emptyExitZero` with a stderr excerpt when no evidence is available), and two previously-duplicated diagnosis code paths in `ai-runner.ts` were consolidated into a single `emitDevinPlanDiagnosis()` to prevent the drift bugs this project has repeatedly hit (#304-class sync misses). ATIF export files are now preserved on abnormal turn termination instead of being deleted immediately, for post-mortem inspection. **Phase 2a (superseding the originally-scoped Phase 2, split across 5 subcycles A–E) has since shipped**: rather than trying to fix the `Exec()` allow/deny-list approach, it was abandoned entirely in favor of the git auto-restore guard design described above (see "Devin Plan Mode: Git Auto-Restore Guard") — `devin-plan-config.ts`, `resolveDevinPlanPermissionMode()`, `buildSkillExecPrefixes()`, and the related fallback-retry code have all been deleted. **Phase 3 (`p,`/`i`/`revert` commands + verification commands) and Phase 4 (Agreement v6→v7) remain unimplemented** and are deferred to future cycles.
- **Servers Tab Auto-Registration Fix (#369)**: Fixed a report of "deleted all servers, recreated one, but Agents-tab projects can't be re-added." Root cause was not stale Team/TeamMember data (the `chat_servers` list is a single `UserSettings` JSON blob whose deletion overwrites the whole array — no residue possible) but three compounding logic bugs in `handleSelectProject`: (1) auto-registration only ran inside the `if (!existingTab)` branch, so clicking an **already-open** (★-marked) project never registered it — the exact symptom reported; (2) an early `return` for the currently-active tab skipped registration for that project too; (3) the `useCallback`'s dependency array didn't include `activeServerId`, so the closure permanently captured its initial `null` value — `if (activeServerId)` evaluated false almost always, silently disabling auto-registration in practice. A fourth, separate deadlock: a freshly-created (empty) server is auto-selected, and `visibleTabs` filtered the tab bar down to that server's (empty) `projectIds`, blanking the only drag-and-drop source the instant a server is created. Fixed by adding `activeServerIdRef`/`serversRef` (mirroring the existing `tabsRef`/`activeTabIdRef` ref pattern to avoid both the stale closure and a TDZ trap from adding forward-declared function deps), moving registration to the very top of the callback, skipping the `visibleTabs` filter when a server's `projectIds` is empty, and fixing `handleRemoveProjectFromServer` (previously always edited `activeServerId` regardless of which server's row was clicked) to take an explicit `serverId`. Frontend-only (`apps/web/src/pages/ChatPage.tsx`), no schema/DB changes
- **Servers Tab Unintended Auto-Registration Fix (#370)**: Fixed a regression introduced by #369 above, reported as "selecting server TISA and clicking a different server's project row (`devrelay/devrelay-fmv`) adds it to TISA." Because `handleSelectProject` is shared by three call sites (Agents-tab row click, Servers-tab row click, TabBar tab switch), moving auto-registration to the unconditional top of the function in #369 meant any of the three would register the clicked project to the active server, even a plain "open/switch" click. Fixed by making registration opt-in via a new `registerToActiveServer = false` parameter, gated with `if (registerToActiveServer && currentServerId)`; only the Agents-tab row (`onSelectProject(project.id, true)`) passes `true`. The Servers-tab row and TabBar's `onSelectTab` (typed `(projectId: string) => void`, called with exactly one argument) are unchanged and now correctly never auto-register. The ref-based `activeServerId`/`servers` reads and pre-early-return placement from #369 are preserved so already-open (★) or active-tab clicks still register when opted in. Frontend-only (`apps/web/src/pages/ChatPage.tsx`), no schema/DB changes
- **Codex CLI Integration**: Full non-interactive support via `codex exec` (previously fell into the generic shell-spawn fallback and hung on the interactive TUI). Prompt is always passed via stdin (`-` as the final arg) rather than argv, avoiding the ~8191-char Windows `cmd.exe` command-line limit. Plan mode enforces true read-only at the **sandbox level** via `-c sandbox_mode="read-only"`; exec mode uses `-c sandbox_mode="workspace-write" -c approval_policy="never"`. `-c` (TOML config overrides) is used uniformly instead of `-s/--sandbox` because `codex exec resume` has no `-s`/`-C` flags, so the same flag family works for both fresh and resumed runs. `--json` streams JSONL events (`thread.started` → session ID, `item.completed` → agent replies + live progress for `command_execution`/`file_change`/`web_search`/`mcp_tool_call`, `turn.completed` → token usage mapped to Claude-compatible keys, `turn.failed` → explicit error surfaced to the user) with capability probing (`codex exec --help`, cached) so older CLI builds without `--json`/`resume` degrade gracefully. Session continuity via `codex exec resume <thread_id>`, stored in `.devrelay/codex-session-id` and cleared by `x`. A 30-second heartbeat (`⏳ Codex 実行中...`) mirrors the Devin pattern to keep the server's 5-minute no-output timeout from firing during long turns. Requires bubblewrap-capable sandboxing on Linux — on Ubuntu 24.04+ with `kernel.apparmor_restrict_unprivileged_userns=1`, an AppArmor profile for `bwrap` must be installed for Codex's sandbox to function (#308). **`w` command uses `danger-full-access`**: the `workspace-write` sandbox hardcodes `.git/` as read-only, so the `w` shortcut's `git commit`/`git push` used to fail with `Unable to create '.git/index.lock': Read-only file system`. Since `--add-dir` only exists on `codex exec` (not `codex exec resume`, which `w` uses once a session exists), the server instead flags the fixed, server-controlled `w` prompt and the agent switches Codex's sandbox to `-c sandbox_mode="danger-full-access"` for that one exec only — every other Codex exec still runs under `workspace-write` (#314)
- **Remote MCP Server**: DevRelay exposes Plan/Exec/BuildLog/Conversations as MCP tools via `/mcp` Streamable HTTP endpoint. Claude mobile (voice) and Claude.ai Web can connect as custom connectors. 8 tools: `list_projects`, `search_project_context`, `get_conversation_history`, `get_attachment`, `get_plan`, `get_build_status`, `submit_instruction`, `approve_implementation`. OAuth 2.1 with Dynamic Client Registration + PKCE + Google login. Non-blocking: submit/approve return immediately, poll for results. **Personal Access Tokens** can be used for script/CI access: `curl -H "Authorization: Bearer devrelay_pat_..." https://app.devrelay.io/mcp -d '...'`
- **Multi-Platform Project Scaffold**: Create new projects on any agent via the `devrelay-create-project` skill (e.g. "create a Flutter project on the Mac"). Five templates: `vite-react-web` (Vite + React 19 + TS + Tailwind), `flutter-app` (`flutter create`), `android-kotlin` (static Gradle Kotlin DSL), `xcode-swiftui` (`xcodegen generate` → SwiftUI iOS app, **macOS-only**), and `empty` (CLAUDE.md + .gitignore). CLI-generator approach — `flutter`/`xcodegen` must be installed (fail-fast with `brew install` guidance if missing). **OS auto-restriction**: the server checks `Machine.managementInfo.os` against each template's supported OS and rejects mismatches with 400 (e.g. `xcode-swiftui` on Linux). **Every template writes a `CLAUDE.md`** so the created project is immediately recognized by the agent (`looksLikeProject()` is CLAUDE.md-based) and appears in DevRelay's project list. Single source of truth: template id/os/required-tool live in shared `SCAFFOLD_TEMPLATE_DEFS`, driving both server validation and dynamically-generated skill files
- **Raw-Create Project Recognition**: Projects created by a plain `flutter create` / `gradle init` (without going through the scaffold skill) are still recognized — `looksLikeProject()` now also matches `pubspec.yaml` (Flutter) and `settings.gradle(.kts)` (Android) in addition to `CLAUDE.md` / `.xcodeproj`. Newly-detected projects missing a `CLAUDE.md` get a minimal one auto-written (keeping the "every project has CLAUDE.md" policy; existing projects are never overwritten). Additionally, the agent re-scans `projectsDirs` after every **exec** completion, so a freshly-created project appears in DevRelay's list immediately without waiting for an agent restart
- **Same-Named Project Auto-Rename**: Auto-discovery no longer silently drops folders whose basename collides with an existing project (common with trunk/branch layouts like `d:\iap\lafit` + `d:\iap_trunk\lafit`). Path duplicates are skipped; name-only collisions are registered under a unique name — first the parent folder is appended (`lafit (iap_trunk)`), then a numeric suffix (`lafit-2`), with a `[renamed: name conflict with "..."]` log line so the reason is visible instead of an opaque `Found 0 new project(s)`. The CLI also gains `devrelay projects add <path> --name <name>` for explicit naming (#284)
- **AI Tool Auto-Detection**: Agent startup auto-detects installed AI CLIs (`which`/`where`) and adds them to `config.yaml` — no manual config needed. Preserves custom paths, never removes existing entries
- **SDK Executable Self-Heal**: The agent runs Claude via the Claude **Agent SDK**, which by default spawns its own bundled `cli.js` (~12 MB) — separate from any system-installed `claude`. If that bundled file goes missing (incomplete `pnpm install`, disk-full during extraction, corrupt pnpm store), every AI command used to fail hard with `Claude Code executable not found ... Is options.pathToClaudeCodeExecutable set?`. Now the agent detects a missing bundled `cli.js` (`createRequire(...).resolve('@anthropic-ai/claude-agent-sdk')` → sibling `cli.js`) and transparently falls back to the system `claude` (`command -v claude` → `~/.local/bin/claude` → Homebrew/usr paths) via `pathToClaudeCodeExecutable` — so a broken SDK install self-heals with a simple `u` (no manual `pnpm` surgery). A startup self-check logs the bundled-CLI status (`🩺 [SDK] bundled Claude Code cli.js: OK` / `MISSING → will use system claude: ...`) instead of leaving the cause buried behind a cryptic per-command error. When the bundled `cli.js` is healthy nothing changes (fallback fires only on absence, preserving the SDK-pinned version) (#287)
- **Terminal Interface Mode**: Per-project "端末" toggle launches `claude` via PTY (`@homebridge/node-pty-prebuilt-multiarch` + `@xterm/headless` with 10000-line scrollback) instead of Agent SDK — on-demand start/stop with no memory residency. **New projects default to OFF (SDK mode)** — `Project.terminalMode @default(false)` in `schema.prisma`; enable per-project via the WebUI toggle / API (`0b32c83` briefly defaulted this to `true` on 2026-06-21, reverted to `false` on 2026-07-17). Works on Linux + Windows (CLI install). **Session continuity** via `claude --resume <id>`: agent captures Claude CLI's session UUID at exit (from the "Resume this session with:" message) and saves it to `.devrelay/claude-session-id`. SDK and terminal mode share `~/.claude/projects/<hash>/sessions/<id>.jsonl` so continuity flows in both directions, even for terminal-mode-only projects. `Previous conversation:` prompt history injection is **skipped for terminal mode** — Claude CLI manages its own session via JSONL, and injecting history makes Claude drift to past topics instead of focusing on the new question. **Any numbered-choice prompt** (trust folder, resume-from-summary, tool approvals, AskUserQuestion with `Enter to select` ↑/↓ navigation, future CLI system prompts) is automatically bridged to the existing WS approval card flow. Cursor-based select prompts (trust folder, resume — `Enter to confirm` pattern) use arrow-key navigation + Enter (#234: number typing confuses Claude CLI's SelectInput); text-input prompts (tool approval with bare `❯`) use number typing as before. Choice prompt detection scans only the last 30 screen lines (#235: stale prompts in scrollback caused duplicate forwarding) — option extraction uses "newest (bottom-most) sequential 1,2,3,... numbering" detection (#232: changed from "longest" to prevent old scrollback lists from shadowing the current prompt) so indented descriptions and `─────` separators between options don't break the parse. **Live progress visibility**: new text bullets stream to WebUI with Set-based dedup + prefix filter + 1.5s debounce; tool-call bullets (`Bash`/`PowerShell`/`Read`/`Write`/…), `⎿` tool-output summaries, and short partial fragments are filtered out (SDK-style output). 30s heartbeats surface Claude's thinking indicator (`⏳ [60s] Doing (109 tokens)`). **Completion fires** when screen idle 5s + prompt ready + at least one new bullet (tracked by `Map<text, count>` per-text delta so it survives both scrollback trim and re-asks where the response matches existing JSONL history), OR via an extended-idle path (30s of no screen change) for cases where `❯` is hidden behind background tasks like `npm run build`. Completion check polls a fresh `extractFinalOutput(term)` each 500ms tick to avoid xterm tracker freeze. Final response extracts only the most-recent bullet block by anchoring on the input box and walking up to `Previous conversation:` / `User:` / banner boundaries. Three safety nets: 5s idle gate (raised from 1.5s in #233 to prevent premature completion during tool→response gaps), 30s extended-idle, 10min first-bullet timeout, 10min onData-based idle timeout. Windows installer auto-downloads ABI-matching `conpty.node` from GitHub Releases when `prebuild-install` skips it. **Usage data collection**: on session completion, agent reads `~/.claude/projects/<hash>/<sessionId>.jsonl` to extract model name, token counts (input/output/cache), and populates the Conversations table — same columns as SDK mode. **Bypass permissions auto-accept**: when `approveAllMode=true` (i.e. `--dangerously-skip-permissions` was passed), the CLI shows a "1. No, exit / 2. Yes, I accept" confirmation — option order inverted from trust prompt. Agent auto-detects `"Yes, I accept"` in options and selects it via arrow-key + Enter, skipping user forwarding. **Startup failure auto-retry**: if terminal mode exits within 30s without ever sending the user's prompt (`promptSent=false` — e.g. broken `--resume` session ID), the agent automatically retries once without `--resume`. PTY exit(code≠0) with `promptSent=false` dumps last 500 chars of screen to agent.log for diagnostics. **Startup choice cooldown**: 3s cooldown after any startup choice answer (bypass/trust/resume) before detecting `promptReady`, preventing premature prompt injection while Claude CLI's input handler initializes. **Submit retry**: after sending `\r` to submit prompt, monitors screen for change; retries `\r` up to 3× if screen stays static (Windows ConPTY + Ink TextInput timing). Session ID is only saved when `promptSent=true` — startup failures no longer poison next `--resume`. **Shell running completion suppression**: completion is suppressed when Claude CLI shows `✻ ... still running` indicator (background Bash tasks) — prevents `/exit` from killing long-running builds like `electron-builder`. Exec mode prompts also instruct Claude to run shell commands in the foreground (belt-and-suspenders defense). **AI Screen Analysis**: when heuristics fail (submit verification after 3s with no response, or extended-idle before completing), the agent sends the PTY screen text to the server via WebSocket, which calls Claude Haiku to interpret the screen state and return a structured action (`send_enter`, `wait`, `select_option`, `abort`). This eliminates the "whack-a-mole" pattern of adding regex fixes for every Claude CLI UI change. Cost: ~$0.0006/call, fires only on failure (1-5%). Graceful degradation: skips if no Anthropic API key configured. Extended-idle AI checks are capped at 3 retries to prevent infinite loops

## 💡 Token Efficiency

DevRelay uses Claude Code's `--resume` option to continue sessions, achieving **the same token efficiency as direct CLI usage**. In Terminal Mode, `--resume` is used **only for exec mode** — plan mode starts a fresh session to prevent context bleed from previous exec work (#238).

- **Overhead**: ~200 tokens/prompt for plan/exec mode instructions
- **Session Continuity**: `--resume` keeps conversation context in Claude Code, no history re-sending (exec mode only in Terminal Mode)
- **Context Display**: Monitor usage on Discord/Telegram (`📊 Context: 131K / 200K tokens (66%)`)

## 🏗 Architecture

```
📱 Messaging Apps          ☁️ Center Server           🖥️ Work Machines
┌──────────────┐          ┌──────────────┐          ┌──────────────┐
│ Discord      │          │              │          │ ubuntu01     │
│ Telegram     │ ←──────→ │ DevRelay    │ ←──────→ │ ubuntu02     │
│ LINE         │  HTTPS   │ Server       │    WS    │ windows01    │
└──────────────┘          └──────────────┘          └──────────────┘
                                │                         │
                         ┌──────┴──────┐         ┌───────┴────────┐
                         │ PostgreSQL  │         │ Claude Code    │
                         │ Redis       │         │ Gemini CLI     │
                         └─────────────┘         │ Aider          │
                                                 └────────────────┘
```

## 📦 Packages

```
devrelay/
├── apps/
│   ├── server/           # Center server (Fastify + WebSocket + Discord.js)
│   ├── web/              # Web UI (Vite + React)
│   └── landing/          # Landing page (devrelay.io)
├── packages/
│   └── shared/           # Shared types & constants
├── agents/
│   ├── linux/            # Cross-platform CLI Agent (Linux + Windows)
│   ├── macos/            # macOS CLI Agent (launchd management)
│   └── windows/          # Windows Agent (Electron tray app)
├── rules/
│   ├── devrelay.md       # DevRelay Agreement v6 (shared rules)
│   └── project.md        # Project-specific design decisions
├── doc/
│   ├── changelog.md      # Implementation history (#1-#183)
│   ├── devlog/           # Per-cycle dev logs (1 file per cycle + INDEX.md)
│   └── ...               # Additional docs
└── scripts/
    ├── install-agent.sh    # Linux/macOS one-liner installer
    ├── install-agent.ps1   # Windows one-liner installer
    └── update-version.js   # Batch version update script
```

## 🚀 Quick Start

### 1. Install Agent (on your dev machine)

#### Linux / macOS Agent (One-liner)

```bash
curl -fsSL https://raw.githubusercontent.com/murata1215/devrelay/main/scripts/install-agent.sh | bash -s -- --token YOUR_TOKEN
```

`git` required (macOS: Xcode Command Line Tools). An **AI CLI is optional** — Claude Code, Gemini, Codex, opencode, Aider, or Devin; any one works, and the installer no longer aborts if none is present (a Devin-only machine is fine). The generated `config.yaml` picks its `default` from whichever AI CLI is detected (priority: claude > devin > gemini > codex > opencode > aider), and the agent's startup auto-detection adds any tool installed later. Node.js 20+ and pnpm are **auto-installed** if missing (downloaded to `~/.devrelay/node/`, sudo fallback for global pnpm install). Get your token from the WebUI Agents page (click "+ Add Agent"). The agent name will be set automatically from your hostname. The installer auto-detects OS (Linux/macOS) and configures the appropriate process manager (systemd/launchd).

To clone the agent from a company private repository instead of the public one, add `--repo <URL>` (PAT via `$DEVRELAY_REPO_TOKEN` or interactive prompt; see [doc/company-repo-sync.md](doc/company-repo-sync.md)):

```bash
DEVRELAY_REPO_TOKEN=<PAT> curl -fsSL ... | bash -s -- --token YOUR_TOKEN --repo https://github.com/ORG/REPO.git
```

#### Windows CLI Agent (One-liner)

```powershell
$env:DEVRELAY_TOKEN="YOUR_TOKEN"; irm https://raw.githubusercontent.com/murata1215/devrelay/main/scripts/install-agent.ps1 | iex
```

`git` required. Node.js 20+ and pnpm are **auto-installed** if missing (downloaded to `%APPDATA%\devrelay\node\`, #327). An AI CLI (Claude Code / Gemini / Codex / Aider / Devin) is **optional** — any one works and the installer no longer aborts if none is present. ExecutionPolicy is set automatically. Installs to `%APPDATA%\devrelay\agent\` with Startup folder auto-start. Since the script is delivered via `irm | iex`, all failure paths use `return` instead of `exit` — a top-level `exit` inside an `iex`-executed script would close the caller's PowerShell window before the error message could be read (#327).

To clone from a company private repository instead, set `$env:DEVRELAY_REPO_URL` (and optionally `$env:DEVRELAY_REPO_TOKEN` for the PAT; see [doc/company-repo-sync.md](doc/company-repo-sync.md)):

```powershell
$env:DEVRELAY_TOKEN="YOUR_TOKEN"; $env:DEVRELAY_REPO_URL="https://github.com/ORG/REPO.git"; irm ... | iex
```

#### Linux Agent (Manual)

```bash
# Clone repository
git clone https://github.com/murata1215/devrelay.git
cd devrelay

# Install dependencies
pnpm install

# Generate Prisma client (required for first build)
cd apps/server && npx prisma generate && cd ../..

# Build all packages
pnpm build
```

#### Windows Agent (Two Options)

**Option 1: CLI Agent (Recommended)** - Lightweight, same codebase as Linux agent
- Install via PowerShell one-liner (see above)
- Uses Task Scheduler for auto-start
- Config: `%APPDATA%\devrelay\config.yaml`
- CLI commands: `devrelay setup`, `devrelay status`, `devrelay logs`, `devrelay uninstall`

**Option 2: Electron Tray App** - GUI-based with system tray
- Download installer from releases page
- System tray icon (green = connected, gray = disconnected)
- Settings UI, sleep prevention (blocks Modern Standby)

```powershell
# Development (Electron)
cd agents/windows && pnpm build && npx electron .

# Build installer for distribution
cd agents/windows && pnpm dist
```

### 2. Setup (Linux)

```bash
# Run setup (token only - machine name and URL auto-configured)
cd agents/linux
pnpm run setup  # Note: use "pnpm run setup", not "pnpm setup"

# Enter your connection token when prompted
# Token can be obtained from dashboard or generated manually
```

### 3. Start Agent (Linux)

```bash
# Manual start
cd agents/linux
pnpm run start

# As PM2 service (recommended for production)
pm2 start /opt/devrelay/agents/linux/dist/index.js --name devrelay-agent

# Check status
pm2 status devrelay-agent

# View logs
pm2 logs devrelay-agent

# Uninstall (removes service, config, optionally project data)
pnpm run uninstall
```

### 4. Connect from Discord/Telegram

```
You: m
Bot: 📡 Agents
     1. ubuntu-dev/pixblog 🟢
     2. ubuntu-prod/pixdraft 🟢

You: 1
Bot: ✅ Connected to ubuntu-dev/pixblog

You: p
Bot: 📁 Projects
     1. my-app
     2. another-project

You: 1
Bot: 🚀 Connected to my-app / Claude Code ready

You: Fix the CSS bug on the login page
Bot: 🤖 Working on it...
```

## 📋 Commands

| Command | Description |
|---------|-------------|
| `m` | List agents |
| `p` | List projects |
| `c` | Reconnect to last project |
| `e` / `exec` | Switch to execute mode (approve plan) |
| `e, <instruction>` | Execute custom instruction directly |
| `w` | Wrap up: update docs + commit + push (post-implementation only; reports "nothing to commit" if the tree is clean). Outside a git repo it skips commit/push and only updates docs, creating README.md / MEMORY.md if missing |
| `s` / `session` | Show session info |
| `ag` / `agreement` | Apply DevRelay Agreement v6 (creates `rules/devrelay.md`) |
| `link` | Link Discord/Telegram account to WebUI |
| `1`, `2`, `3`... | Select from list |
| `u` / `update` | Check agent version / remote update (requires double confirmation) |
| `k` / `kill` | Cancel running AI process |
| `x` | Clear conversation history (requires double confirmation) |
| `n make` | Thread handover (next thread): in the original thread, have its AI write a handover note and save it to `doc/handover/YYYYMMDD_HHmmss_<sourceThreadId>.md` (no AI call if nothing changed since the last `n make`) |
| `n` | In the new thread, list the handover notes created in this project (up to 9, newest first; ⚠️ marks notes whose thread continued afterwards) |
| `n 1` | Use that note in this thread: renamed to `..._<newThreadId>.md` and injected into the AI's context (the source thread is kept). Kill switch: `DEVRELAY_THREAD_HANDOVER=0` |
| `q` | Disconnect |
| `ask <project>: <question>` | Ask another project's agent a question |
| `teamexec <project>: <instruction>` | Send exec request to another project's agent |
| `te <project>: <instruction>` | Short alias for teamexec |
| `h` | Help |

Any other message is sent as an instruction to the AI.

## 🛠 Development

### Prerequisites

- Node.js 20+
- pnpm 8+
- Discord Bot Token (for testing)

### Setup

```bash
# Clone
git clone https://github.com/murata1215/devrelay.git
cd devrelay

# Install dependencies
pnpm install

# Setup environment
cp apps/server/.env.example apps/server/.env
# Edit .env with your tokens

# Initialize database (new DB only; see apps/server/db/changes/ for schema changes
# on an existing DB — `db:push` was removed because it drops the pgvector embedding columns)
cd apps/server
pnpm db:bootstrap:new-db-only

# Start development
pnpm dev:server   # Start server
pnpm dev:agent    # Start agent (in another terminal)
```

### PM2 Service (Production)

PM2 provides auto-restart and process management for production.

```bash
# Server
pm2 start /opt/devrelay/apps/server/dist/index.js --name devrelay-server

# Agent
pm2 start /opt/devrelay/agents/linux/dist/index.js --name devrelay-agent

# Management
pm2 status                                    # Check status
pm2 logs devrelay-server                       # View logs

# Restart the server (from the repo root): waits for in-flight conversations to finish first.
# Prefer this over `pm2 restart devrelay-server` directly.
cd /opt/devrelay && pnpm restart:server
# --status to just check, --force to restart immediately: pnpm restart:server:status / :force

# Auto-start on boot
pm2 save
pm2 startup
```

### Proxy Configuration

The one-liner installers prompt for proxy settings **before** dependency checks, so that Node.js download and pnpm auto-install also use the proxy. When a proxy is configured, `HTTP_PROXY`/`HTTPS_PROXY` are set for all operations (`git clone`, `pnpm install`, token validation), **and `npm config set proxy/https-proxy` + `pnpm config set proxy/https-proxy` are also invoked automatically** so that `npm install -g pnpm` and `pnpm install` work reliably in environments where the env vars alone don't propagate (e.g. some corporate proxies). The proxy settings are also written to the service configuration (systemd `Environment=`, macOS LaunchAgent `EnvironmentVariables`, crontab inline env) so that the claude CLI can reach Anthropic API through the proxy at runtime. You can also specify proxy via CLI arguments or environment variables:

```bash
# Linux: interactive prompt during install (answer y/N when asked)
curl -fsSL ... | bash -s -- --token YOUR_TOKEN

# Linux: skip prompt with --proxy
curl -fsSL ... | bash -s -- --token YOUR_TOKEN --proxy http://proxy:8080

# Windows: skip prompt with $env:DEVRELAY_PROXY
$env:DEVRELAY_TOKEN="YOUR_TOKEN"; $env:DEVRELAY_PROXY="http://proxy:8080"; irm ... | iex
```

For cloning the agent from a company private repository (instead of the public `murata1215/devrelay`), see [doc/company-repo-sync.md](doc/company-repo-sync.md) — `--repo <URL>` / `$env:DEVRELAY_REPO_URL`, with the PAT passed via `$DEVRELAY_REPO_TOKEN` / `$env:DEVRELAY_REPO_TOKEN` (never embedded in the URL). A company server can also distribute the PAT itself to authenticated agents (see doc §9); in that case the PAT lives only in the server's `.env` (never the database) and is delivered over an authenticated, HTTPS/WSS-only channel.

To configure proxy manually, add settings to `~/.devrelay/config.yaml`:

```yaml
proxy:
  url: http://proxy.example.com:8080  # or socks5://proxy:1080
  username: user  # optional
  password: pass  # optional
```

To remove the npm/pnpm proxy config installed by the installer:

```bash
pnpm config delete proxy && pnpm config delete https-proxy
npm  config delete proxy && npm  config delete https-proxy
```

The section above covers the **Agent's** proxy. The **Server** also supports an outbound proxy
(for on-premise deployments where the server itself can only reach the internet through a
corporate proxy — see [On-Premise / Windows Server Deployment](#-on-premise--windows-server-deployment) below):
set `HTTPS_PROXY` (or `HTTP_PROXY`) in `apps/server/.env` and the server registers an `undici`
`ProxyAgent` as the global dispatcher on startup, so OpenAI/Anthropic/Gemini SDK calls and Google
OAuth go through it. Leave it unset and behavior is unchanged (default for the hosted VPS).

### On-Premise / Windows Server Deployment

DevRelay's server core (Fastify + WebSocket + Prisma) has no Linux-only dependencies once two
optional features are disabled: **DevRelay Sites** (`DEVRELAY_SITES_HEALTH=0` /
`DEVRELAY_SITES_ACCESS_LOG=0`) and **testflight** (`DEVRELAY_TESTFLIGHT=0`) — both rely on
`sudo`/`systemctl`/Caddy config files that don't exist on Windows. With those off, the server runs
natively on Windows Server (as a Windows service via NSSM/WinSW, behind a Windows-native reverse
proxy for TLS termination and static WebUI hosting, since Fastify itself doesn't serve static
files). See **[doc/onprem-windows-setup-guide.md](doc/onprem-windows-setup-guide.md)** for the
full walkthrough (PostgreSQL/pgvector setup, `.env` configuration, Caddy for Windows, service
registration, Agent rollout). Notes:

- Google OAuth login won't work on an internal domain (Google requires a public-TLD HTTPS redirect
  URI) — use local email/password login instead.
- The Claude.ai MCP connector requires inbound access from Anthropic's cloud, so it isn't usable
  from a fully internal instance (PAT-based access to `/mcp` from inside the network still works).
- `apps/server/prisma/bootstrap.sql` (run via `pnpm db:bootstrap:new-db-only`) creates the pgvector
  extension and `embedding` columns that aren't tracked in `prisma/migrations/` — required for a
  fresh DB to match the hosted instance's schema. For DB changes on an *existing* DB, see
  `apps/server/db/changes/` and `doc/db-changes.md` (`pnpm --filter @devrelay/server db:status`).

**Two installations under one hostname:** when the WebUI is served from a sub-path (`DEVRELAY_WEB_BASE`), account-related browser storage (login token, pinned tabs, tab names, chat display, notification banner state, portal news read marker) is named per base path, e.g. `token-tsinternal-devrelay`, so signing in to one installation no longer overwrites the other. Root (`/`) deployments keep the original names; sub-path users sign in once again after updating. This prevents overwrites only — pages on the same origin can still read each other's storage, so use separate hostnames if you need isolation.

### Version Management

Update all package versions at once:
```bash
pnpm version:update 0.2.0
```

### Project Structure

```
apps/server/
├── src/
│   ├── index.ts              # Entry point
│   ├── db/client.ts          # Prisma client
│   ├── platforms/
│   │   ├── discord.ts        # Discord bot
│   │   └── telegram.ts       # Telegram bot
│   └── services/
│       ├── agent-manager.ts  # WebSocket connections
│       ├── session-manager.ts # Active sessions
│       ├── command-parser.ts # Parse user input
│       ├── command-handler.ts # Execute commands
│       ├── build-summarizer.ts # AI build summary (multi-provider)
│       ├── dev-report-generator.ts # AI dev reports (multi-provider)
│       └── natural-language-parser.ts # NLP commands (multi-provider)
└── prisma/
    └── schema.prisma         # Database schema

agents/linux/                    # Cross-platform CLI Agent (Linux + Windows)
├── src/
│   ├── index.ts              # Agent entry
│   ├── cli/                  # CLI commands
│   │   └── commands/
│   │       ├── setup.ts      # Setup (systemd / Task Scheduler)
│   │       ├── uninstall.ts  # Uninstall (cross-platform)
│   │       ├── status.ts     # Status (cross-platform)
│   │       └── projects.ts
│   └── services/
│       ├── config.ts         # Config management (cross-platform paths)
│       ├── connection.ts     # WebSocket to server
│       ├── projects.ts       # Project management
│       ├── ai-runner.ts      # AI CLI execution (cross-platform)
│       └── session-store.ts  # Session ID persistence

agents/macos/                    # macOS CLI Agent (launchd management)
├── src/
│   ├── cli/commands/
│   │   ├── setup.ts          # LaunchAgent plist registration
│   │   ├── status.ts         # launchctl-based status
│   │   └── uninstall.ts      # launchctl unload + cleanup
│   └── services/
│       ├── config.ts         # macOS config (home dir only)
│       ├── connection.ts     # WebSocket to server
│       └── management-info.ts # launchd/PM2/nohup detection

agents/windows/
├── src/
│   ├── electron/
│   │   └── main.ts           # Electron main process, tray, IPC
│   └── services/
│       ├── config.ts         # Config management (%APPDATA%\devrelay\)
│       ├── connection.ts     # WebSocket to server
│       ├── ai-runner.ts      # AI CLI execution
│       └── sleep-preventer.ts # Modern Standby prevention
└── assets/
    ├── settings.html         # Settings UI
    └── preload.js            # IPC bridge
```

## 🔐 Security

- Token-based machine authentication
- API keys encrypted with AES-256-GCM (AES-256-CBC while no key is set) (OpenAI, Anthropic, Gemini), key configured via `SETTINGS_ENCRYPTION_KEY` in `apps/server/.env`. Falls back to a public default key with a startup warning if unset — always set a unique key on a fresh deployment (a key can be added to a running instance: restart, then run `pnpm settings:rekey --apply`, see `doc/settings-encryption-key.md`; once set, never change or remove it)
- All communication over TLS
- Prompts sent via stdin (invisible to `ps aux`)
- **System Admin Allowlist (#367)**: Server-restart (`POST /api/services/restart/server`) and the Settings → System tab are gated behind a fail-closed `DEVRELAY_SYSTEM_ADMIN_EMAILS` env-var allowlist (comma-separated), deliberately kept independent of `OrganizationMember.role` (tenant-scoped org admin ≠ the person actually operating this DevRelay instance). Unset/empty → nobody is a system admin. The stale `POST /api/services/restart/agent` endpoint (which always failed silently on machines that intentionally don't register the Agent with pm2) was removed; the correct, owner-scoped Agent restart remains `POST /api/machines/:id/restart`.

## 🗺 Roadmap

- [x] Discord Bot
- [x] Telegram Bot
- [x] Linux Agent
- [x] Windows Agent
- [x] Web UI
- [x] Conversation Persistence (file-based)
- [x] Quick Reconnect (`c` command)
- [x] Real-time Progress Display
- [x] Natural Language Commands (OpenAI / Anthropic / Gemini)
- [x] Plan Mode / Exec Mode
- [x] Agent Uninstall Command
- [x] Simplified Setup (token only)
- [x] DevRelay Agreement
- [x] Proxy Support
- [x] History Export
- [x] Conversation Archive (auto-backup on clear)
- [x] Custom exec prompt (`exec, commit and push`)
- [x] Output file history (`.devrelay-output-history/`)
- [x] `w` command (wrap up: update docs + commit + push)
- [x] Landing page (devrelay.io)
- [x] Token URL embedding (server URL auto-detected from token)
- [x] Heartbeat DB batch update (60s batch instead of per-ping writes)
- [x] One-liner agent install (`curl | bash`)
- [x] Machine->Agent rename + machineName slash format (`hostname/username`)
- [x] Installer improvements (auto serverUrl extraction, `/opt` scan, nohup+crontab fallback)
- [x] Agent auto-naming (skip name input, auto-set from hostname on connect)
- [x] Agent restart session continuity (seamless session recovery after agent restart)
- [x] Windows CLI Agent (cross-platform codebase + PowerShell one-liner installer)
- [x] PowerShell installer auto-setup (ExecutionPolicy + pnpm auto-install)
- [x] Agent settings modal (token re-display, install/uninstall commands)
- [x] Installer proxy support (interactive prompt + `--proxy` / `$env:DEVRELAY_PROXY`)
- [x] Linux installer auto-install Node.js + pnpm (direct binary download, no sudo/unzip needed)
- [x] Windows installer auto-install Node.js (portable zip to `%APPDATA%\devrelay\node`) + replace `exit` with `return` so `irm | iex` failures no longer close the caller's PowerShell window (#327)
- [x] Windows installer build-failure gate: PowerShell native commands (pnpm/git) don't throw on non-zero exit, so the installer used to silently register autostart for an Agent whose build had actually failed (`MODULE_NOT_FOUND`). Now every install/build step checks `$LASTEXITCODE` via a logged wrapper (`%APPDATA%\devrelay\logs\install-build.log`), `pnpm install` falls back through 3 tiers (frozen lockfile → unfrozen → filtered to `@devrelay/agent...` only, dropping Electron/Prisma/Vite), and a final artifact gate (`Test-Path` on `dist/index.js`) blocks autostart registration entirely on any failure (#328)
- [x] `--ignore-scripts` for `pnpm install` (skip Electron postinstall in corporate networks)
- [x] Auto-restart agent on re-install (stop existing process before starting new one)
- [x] AI error handling improvement (catch errors, notify Discord/Telegram instead of crashing)
- [x] nohup stdin fix for `curl|bash` compatibility
- [x] Fix pgrep pattern for agent process detection on re-install
- [x] Use absolute node path in nohup/crontab for PATH-independent startup
- [x] Use Get-CimInstance for Windows agent process detection on re-install
- [x] Add Windows install command and setup guide URL to Claude Code error message
- [x] Pre-install token validation (prevent wrong-machine installs with `--force` override)
- [x] Stop installation when server is unreachable (proxy misconfiguration detection)
- [x] Windows uninstall fix (Start-Sleep between process kill and file removal)
- [x] Message usage data storage (token analytics per AI call)
- [x] Conversations page (usage analytics dashboard)
- [x] Build Log (auto-track exec with AI-generated summaries)
- [x] Multi-provider AI keys (OpenAI, Anthropic, Gemini with per-feature selection)
- [x] Projects page sorted by latest build date (most recently built first)
- [x] Agreement v6 + CLAUDE.md migration (rules separation, lightweight hub, issue tracking, cross-project collaboration)
- [x] Server-side Agreement template delivery (update Server once, all Agents get latest)
- [x] Exec command user message in Conversations (show `[exec]` instead of `(empty)`)
- [x] Agreement template editor in Settings page (customize AI rules from WebUI)
- [x] Message file BLOB storage (attached files in DB with image lightbox preview)
- [x] Machine soft delete (preserve conversation history on agent removal)
- [x] Kill command (`k` / `kill` to cancel running AI process)
- [x] Server-managed project search paths (configure agent `projectsDirs` from WebUI)
- [x] Plan mode read-only commands (`--allowedTools` for pm2 logs, git status, etc.)
- [x] `deploy-agent` script (copy built agent to installed location)
- [x] Allowed tools WebUI management (Server DB + Settings page, Linux/Windows split, real-time agent sync)
- [x] Agent remote update (`u` / `update` command to check version and update agent from Discord/Telegram)
- [x] Dev Reports (AI-generated development reports from conversation history)
- [x] macOS Agent (launchd management, cross-platform installer, WebUI macOS tab)
- [x] Installer proxy early detection + pnpm auto-install restoration + service env vars (systemd/launchd/crontab PATH and proxy)
- [x] "Prompt is too long" stdout detection fix + Installer Claude Code mandatory check
- [x] Document Vector Search - MessageFile pgvector embeddings + Claude Code skill for cross-project semantic search
- [x] Agent update hardening - pgrep self-kill prevention, step-by-step exit code logging, spawn error handling, timeout, Windows `isInstalledAgent` path fix
- [x] Windows PowerShell VBS wrapper - `DETACHED_PROCESS` causes PowerShell 5.1 to silently exit; fixed with `wscript.exe` + VBS `.Run` pattern
- [x] Agent stability fixes - pongCheckInterval leak, machineId empty string bug, nohup `disown` + shell operator precedence fix
- [x] WebSocket reconnect backoff fix + service setup guide
- [x] Chat history persistence - session restoration across page reload, cursor-based pagination, infinite scroll
- [x] Discord-style chat layout - left-aligned messages, colored usernames, avatar images, chat display settings
- [x] Image attachment preview - inline preview with lightbox, history image display via `/api/files/:id`
- [x] Non-ASCII (e.g. Japanese) attachment filenames download correctly — `Content-Disposition` now sends an ASCII `filename` fallback plus RFC 5987 `filename*=UTF-8''…` (previously Node.js rejected the raw header with `ERR_INVALID_CHAR` → HTTP 500)
- [x] Devin cost estimate matches Devin's actual billing — `input_tokens` from Devin already includes cache reads, so the estimate now bills `(input − cacheRead)` at the cache-write rate (input × 1.25) instead of double-counting (previously ~5× too high; verified to the cent against Devin's per-user CLI billing). Added a read-only reconciliation CLI `node apps/server/dist/scripts/devin-cost-report.js --from YYYY-MM-DD --to YYYY-MM-DD [--daily]` that aggregates per machine on Devin's billing-day boundary (US Pacific midnight)
- [x] Testflight command - automated service creation
- [x] Agent Doc Folder - file sync from DocPanel to agent local filesystem (`~/.devrelay/docs/`) via WebSocket
- [x] Resume startup timeout - auto-retry without `--resume` when Claude Code hangs on stale sessions
- [x] Dynamic remote branch detection - `u` command detects default branch instead of hardcoding `origin/main`
- [x] Team management + cross-project query (`ask <project>: <question>`)
- [x] Cross-project exec (`teamexec <project>: <instruction>`, Claude Code skill `--exec` flag)
- [x] Issue tracking (`doc/issues.md` per project, Agreement v6)
- [x] Discord/Telegram tool approval buttons (approve/deny/approve-all with cross-platform sync)
- [x] WebUI reload tool approval card restoration (pending approvals pushed on WS reconnect)
- [x] Multi-platform project scaffold (Flutter / Android / Xcode-SwiftUI / empty templates with OS auto-restriction)
- [x] Flutter device deploy skill (`devrelay-flutter-deploy` — build & install to USB device via chat, iOS/Android, partial-match device resolution)
- [x] Uninstall command hardening (Windows) — the one-liner in the Agent settings modal used to only stop `node.exe` processes, missing the Electron GUI Agent (`agents/windows`) entirely when it shares the same `%APPDATA%\devrelay\config.yaml` as the CLI Agent (`agents/linux`) on the same PC, which caused a same-token duplicate-connection loop where the AI tool list (`a`) would flip depending on which process last won the WebSocket. Fixed to match any `devrelay`-tagged process by command line (with self-kill protection for the `irm | iex` invocation itself), delete the Task Scheduler fallback entry, and default the settings-modal OS tab to the machine's actual OS instead of always Linux. Added a second "Full uninstall" script (`scripts/uninstall-agent.ps1`, dry-run by default) that additionally detects and silently uninstalls the GUI Agent via its NSIS uninstaller, clears all autostart paths (Startup shortcut, scheduled task, Registry Run key), backs up `agent.log` before deleting it, and reports (without deleting) any other-user or WSL installs it finds
- [x] Stale progress indicator fix (2026-12-03) — the WebUI "processing... (Ns)" box could survive a completed turn forever even though the server had already finished and cleaned up, because the only way to clear it (`web:response`) had to pass three gates in series (participant-list registration, strict session-id routing, an unconditional `//connect` suppress flag) with no fallback if any one failed. Added a participant-list-independent `web:turn:ended` signal broadcast to all of the owner's tabs on every turn completion, negative acks on thread switch/reconnect when nothing is actually running, a body-aware suppress check instead of an unconditional one, and a 90s self-healing watchdog as a last resort
- [ ] LINE Bot
- [ ] AI tool switching (Gemini/Aider)

## 📄 License

Licensed under the [Apache License, Version 2.0](LICENSE) (the "License");
you may not use this project except in compliance with the License.

Copyright 2026 Keisuke Murata. See the [LICENSE](LICENSE) and [NOTICE](NOTICE) files for details.

Apache-2.0 is chosen for its explicit patent grant (Section 3) and clear contribution terms (Section 5), making DevRelay easy for organizations to adopt and contribute to. Contributions submitted for inclusion in the Work are licensed under the same terms without any additional conditions.
