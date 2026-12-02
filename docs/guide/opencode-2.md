# OmO on OpenCode 2

OpenCode 2.4.0 and newer 2.x releases run this plugin. The same package serves both hosts: on OpenCode 1 it loads through the classic plugin entry, and on OpenCode 2 the server part registers as `oh-my-openagent` while the TUI part loads by itself through the package's `./tui` export. The old "support is limited" toast on every start is gone. What loads is the plugin's real engine, and `opencode plugin list` reports it.

This page covers what works on OpenCode 2, how to install and configure it there, what differs from OpenCode 1, and the limits the parity ledger records. OpenCode 1.x behavior is unchanged, so both hosts can share one machine.

Sections:

- [What works on OpenCode 2](#what-works-on-opencode-2)
- [Install and configure](#install-and-configure)
- [What differs from OpenCode 1](#what-differs-from-opencode-1)
- [Known limits](#known-limits)

## What works on OpenCode 2

Everything below is exercised against a real OpenCode 2.4.1 host by the parity matrix that runs in CI. A behavior that cannot match OpenCode 1 exactly is a recorded limit with a graceful fallback, not a silent change.

**Agents.** All 11 agents register on OpenCode 2 with the prompts the OpenCode 1 pipeline produces, byte for byte, plus the same modes, tool permissions, model fallback chains, canonical order and default-agent behavior. A host config change re-projects them.

**Tools.** Every registry tool answers under its OpenCode 1 name with equivalent argument schemas and text output, behind the same config gates: the always-on set, the config-gated set, and the eight `lsp_*` tools through the bundled lsp MCP.

**MCP servers.** The three MCP tiers keep their OpenCode 1 precedence: the built-in servers, the Claude Code `.mcp.json` files with `${VAR}` expansion behind the allowlist, and the skill-embedded servers. `disabled_mcps` and a user's `enabled: false` are respected.

**Hooks.** The lifecycle hooks fire at the OpenCode 2 extension points with the same effect and order. A hook the host cannot run the same way is a confirmed limit with its own fallback (see [Known limits](#known-limits)). `disabled_hooks` is respected.

**Skills and slash commands.** The `skill` and `skill_mcp` tools, the built-in commands and skills, and the plugin's own slash commands resolve from the same sources with the same precedence.

**Orchestration.** Delegation and subagents, background tasks with the parent wake, todo continuation, `/goal` with its tools, the model fallbacks and the first-prompt watchdog, team mode with its `team_*` tools, the monitor tools, openclaw, the Claude Code hooks and `interactive_bash` all run on an OpenCode 2 host. Todos survive a compaction: the plugin snapshots the list when compaction starts and restores it when it ends.

**TUI.** The sidebar roster and btw-side render in the OpenCode 2 TUI, and toasts queue through the same path OpenCode 1 uses.

## Install and configure

Install the plugin the same way you do on OpenCode 1:

```bash
bunx oh-my-openagent install
```

The installer writes the legacy `plugin` array entry into OpenCode's config (`opencode.json` or `opencode.jsonc`) and keeps writing exactly that form on OpenCode 2, because the host normalizes the array in memory. A published package installed this way was smoked on a real OpenCode 2.4.1 host and reported `status: "active"`. The host also accepts its own `plugins` object form, so both spellings carry the plugin.

The TUI part needs no second registration: the host loads the package's `./tui` export by itself when the TUI starts.

Configuration is the unified `~/.omo/omo.jsonc` (or `.json`) with its `[opencode]` block, plus a project's own `.omo/omo.jsonc`; the closest file wins. The same file configures omo on every harness.

### The minimum version

The floor is OpenCode 2.4.0. On an older 2.x host the plugin logs once and shows a short toast naming the minimum version, and it never half-activates.

### omo doctor

`omo doctor` reports the host status under its own check: the generation (`1.x` or `2.x`), the version, whether a 2.x host meets the 2.4 floor, and whether the plugin is listed by `opencode plugin list`. A below-floor version, a missing plugin entry or an unreadable version each produce a warning with the fix.

### omo run

`omo run` drives OpenCode 1.x only. On a machine whose `opencode` binary is a 2.x host it refuses with one message that names `opencode run` as the alternative and exits non-zero before any config load or server start. A missing binary or an unreadable version keeps the OpenCode 1 behavior.

### Removing the plugin

`omo cleanup --platform=opencode` (or `--platform=both`) removes the plugin's entries from every OpenCode config form a machine can carry: the legacy `plugin` array and the `plugins` object in `opencode.json` / `opencode.jsonc`, the `plugin` array in `tui.json`, and the `plugins` array in the OpenCode 2 `cli.json`. Malformed files are skipped untouched, and jsonc comments survive the rewrite.

## What differs from OpenCode 1

Most differences are invisible. The ones you can notice are recorded in the parity ledger with an id each; the table under [Known limits](#known-limits) carries the full text.

- **Model switching stays within one provider.** A per-session switch to another provider is dropped with one log line and the session keeps its model (LIM-3).
- **Session summarize runs on the session's own model.** OpenCode 1's summarize-model choice has no OpenCode 2 counterpart (LIM-5).
- **Provider errors arrive in the host's shapes.** The plugin maps the five failure classes onto its OpenCode 1 handling. Two outcomes are narrower: a mid-stream connection drop cannot be retried by the reactive lane and only advances the model-fallback chain, and a model-not-found error falls to the chain's default model instead of the parsed name (LIM-9).
- **The agent list keeps the host's order.** The default agent leads and the plugin's agents follow in canonical order, but the host's own agents sit where the host puts them (LIM-13).
- **Glob-shaped tool permission rules degrade to literals.** A rule whose action is a literal string keeps working; the context hook hides the rest instead of misapplying it (LIM-15).
- **Tools that ask a question mid-call get no ask channel.** The host passes no ask member, so the ask capability stays absent (LIM-8).
- **Todos live in plugin session metadata.** The host's own todo surfaces do not show them (LIM-11).
- **The compaction context capture rides a narrower path.** On the live host the compaction hook fires before the plugin can capture into it, so the captured context cannot ride the hook payload; capture, restore and auto-resume still run (LIM-12).
- **Provider catalog entries drop what the OpenCode 2 model schema cannot express.** The per-model cost object and the per-model npm override have no counterpart; entries carrying none of the expressible fields are skipped with one log line (LIM-21).
- **The host reserves the tool name `edit`.** A plugin tool named `edit` is accepted but never listed for the model, and calling it answers that no tool named `edit` is available. The plugin keeps the OpenCode 1 name rather than renaming the tool (LIM-22).
- **Code Mode tool calls pass under their OpenCode 2 names.** The name-keyed OpenCode 1 guards do not apply to them (LIM-19).
- **The auto-update checker is inert.** OpenCode 2 updates version-following plugins itself and offers the plugin no update surface (LIM-18).
- **Config resolves per plugin instance location.** The host starts one plugin instance per location, so startup migrations and config reads key on that instance's directory (LIM-7).
- **Three host built-in agents keep their own prompts.** The system prompts of the hidden host agents `compaction`, `summary` and `title` are host-owned bytes; the plugin preserves them (LIM-23).
- **Fewer raw keys on the TUI.** The firing escape key of a keymap command cannot be consumed, so btw-side's inline `enter` interception is replaced by the `/btw` slash command and its picker (LIM-4).
- **The automated live parity proof runs on Linux.** The parity workflow runs one ubuntu job; macOS and Windows run the hermetic checks, and live parity there is manual QA with the same scripts (VL-1).
- **`omo run` refuses on a 2.x host.** See [omo run](#omo-run) (LIM-6).

## Known limits

The table below is generated from the parity ledger (`packages/omo-opencode/src/opencode-v2/parity/v2-limits.ts`), one row per confirmed limit. The section between the markers is written only by the generator (`bun packages/omo-opencode/scripts/generate-opencode2-limits-doc.ts`) and is never hand-edited, so it cannot drift from the ledger.

<!-- opencode-2-limits:start -->
| Limit | Areas | What happens on OpenCode 2 |
|-------|-------|----------------------------|
| `LIM-3` | hooks and commands | cross-provider model switch requested by a chat.message variant: experimental.model.resolve stays within the provider, so the adapter drops the cross-provider override with one log line (task 16; task 43 close) |
| `LIM-4` | TUI | TUI raw key interception and pixel-level parity: V1 intercepted renderer._internalKeyInput keypress plus renderer.stdin data bytes and keymap.intercept raw/key sequences and registered {key,cmd} binding layers (features/btw-side/tui-keymap.ts:70-114), and the inline enter interception read the prompt draft (tui-keymap.ts:185-197); the pinned 2.4.1 TUI context offers only reactive keymap layers with commands carrying bind/palette/slash (tui/context.d.ts Keymap.layer, L343-420), no raw-key seam, no key consumption, no clearPendingSequence, no prompt-content accessor and no foreign dialog-open accessor, so the btw port drives commands through one keymap layer, replaces the inline enter interception with the btw slash command, always returns false so the host continues the dispatch, tracks only its own dialog state and claims pixel parity is out of scope (task 39) |
| `LIM-5` | orchestration | V1 session.summarize semantics: the session domain exposes compact only and the compact input names no model, so the V1 summarize-model selection is not expressible; the shim routes summarize to the session's own model (task 12, client/session-methods.ts) |
| `LIM-6` | doctor and CLI | omo run on an OpenCode 2 host: the V1 SDK session/event surface omo run drives has no OpenCode 2 counterpart, so omo run refuses with one clear message naming opencode run and a non-zero exit before any config load or server start (task 42; live refusal evidence EV/task-42/run-guard.txt) |
| `LIM-7` | configuration, reload and isolation | plugin config resolved per plugin instance location: the host creates one plugin instance per location (one setup per ctx.location), so startup migrations and config reads key on the instance directory (plan task 13, D-9) |
| `LIM-8` | tools | interactive ask of question tools: the pinned tool context adds only signal and progress and the schema Tool.Context declares no ask member, so 2.4.1 passes no ask channel and the tool codec keeps ask absent (registration/tool-codec.ts) |
| `LIM-9` | hooks and commands, orchestration | provider-error classification: SessionError carries no V1 name; the taxonomy maps the five classes |
| `LIM-11` | orchestration | todos live in plugin session metadata, so host todo surfaces do not show them (task 29) |
| `LIM-12` | hooks and commands | compaction context injection: on the live host the compaction hook fires before the plugin compaction.started capture (EV/task-32/live-run-13 serve.out order), so the captured context cannot ride the hook's event.system; capture, restore and autocontinue still run (task 19, live row L-25) |
| `LIM-13` | agents | agent list order: the host lists agents in insertion order (default agent first, then the pre-existing host agents, plugin registrations interleaved by editor update re-insertion), so GET /api/agent order never equals the V1 baseline order; the L-03 order assertion holds the reduced guarantee (default agent leads, omo ids in canonical order, host ids keep their before-capture relative order) instead (live evidence 20261127 task-28/live: captured order sisyphus,build,general,explore,compaction,title,summary,plan,hephaestus,prometheus,atlas,librarian,metis,momus,multimodal-looker,oracle,sisyphus-junior). apiEvidence: promise/agent.d.ts L5-L11 declares the AgentEditor surface list/get/default/update/remove only; update on a missing id inserts at the end and there is no reorder or insert-at operation, so a registration cannot impose the V1 list order without removing and re-adding host agents (evidence attached by task 24) |
| `LIM-18` | hooks and commands | the auto-update-checker hook is inert on OpenCode 2: the host updates version-following plugins itself and offers the plugin no update surface (list only), so the runtime wraps the config chain to force-disable the hook (plan task 13, D-9; hooks/hook-coverage.ts) |
| `LIM-19` | hooks and commands | Code Mode tool calls: a call with codemode true passes through under the OpenCode 2 name, so the name-keyed V1 guards do nothing for it; the codemode alias table stays empty until a host naming is captured (task 15) |
| `LIM-15` | agents | V1 glob tool rules: literal action strings have no pattern match; the context hook hides them (task 27) |
| `LIM-21` | configuration | V1 provider model entries the OpenCode 2 model schema cannot express: the V1 per-model cost object and the per-model provider.npm override have no OpenCode 2 model-info counterpart, so catalog entries register without them and entries that carry none of the expressible fields (name, limit, modalities, tool_call, temperature, options, headers) are skipped with one log line naming the entry (task 28) |
| `LIM-22` | hooks and commands | the OpenCode 2 host reserves the tool NAME edit: a plugin tool named edit is accepted into the editor but never listed in the model request and execution answers 'No tool named "edit" is currently available' (offline probe plugin 20261127: the same union/null-heavy args schema under another name registers, lists and executes, so the schema is not the factor). Live-only reservation: the hermetic H-REG edit-family rows keep proving the codec and the transform against the fixture-backed fake ctx. The plugin keeps the V1 name (it does not rename the tool and does not shadow patch); live row L-04 reports edit as covered by this limit |
| `LIM-23` | configuration | the system bytes of the hidden host built-ins compaction, summary and title are host-owned: the plugin preserves them (the name_only replay path never writes system), so the live prompts carry the 2.4.1 host's own bytes while the V1 baseline carries the V1 host's own bytes. Captured 20261127 (before+after, task-24-25/live L-03.txt): 6 diff lines, exactly those agents' system bytes; every agent whose prompt the pipeline produces matches the regenerated baseline byte-for-byte minus the per-process model-core ref. Live row L-03 names this limit for each native hidden row instead of printing the diff |
| `VL-1` | QA automation | live OpenCode 2 parity is automated on Linux only: the parity workflow runs one ubuntu job and the sandbox driver needs tmux and a headless host, so macOS and Windows run the hermetic rows only and live parity there is manual QA with the same scripts (IS-14; task 41 workflow) |
<!-- opencode-2-limits:end -->

See also: [Migrating from OpenCode](migrating-from-opencode.md) for moving to the standalone `omo` command, and [Team Mode](team-mode.md) for the opt-in multi-agent setup.
