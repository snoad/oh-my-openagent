#!/usr/bin/env bash
# v2-live-self-test.sh - self-test of v2-parity-live.sh.
#
# Runs V2/parity/live-runner.ts against a tiny stub API (canned responses
# served by lib/v2-live-stub.mjs) and proves PASS and FAIL detection for
# every implemented check. The stub models the FIXED runtime with the REAL
# 2.4.1 host shapes (live runtime capture): the scenario B read result
# carries hashline LINE# tags as the whole content text ("1#NS|..."), the
# scenario C shell call is the real vetoed envelope
# {"status":"error","content":null,"error":{"type":"unknown","message":...}}
# with the V1 guard message byte-for-byte, and the cleanup stats lines are
# present in serve.out. Coverage:
 #   good live run    L-01/L-02/L-03/L-04/L-05/L-06/L-07/L-08/L-09/L-11/L-20/
 #                    L-21/L-22/L-23/L-24 PASS (the stub models the registered
 #                    state: the agents captures derive from the V1 baseline
 #                    fixtures, the main scenario A request carries the
 #                    sisyphus system first line and the registered tool set
 #                    minus the disabled_tools entry, GET /api/mcp lists the
 #                    four tier-1 servers and the connected secret probe, the
 #                    L-05 tools/list half speaks the real MCP stdio handshake
 #                    against the fixture lsp responder (the
 #                    OQA_V2_LSP_MCP_CLI redirect; the live run keeps the repo
 #                    dist default), and
 #                    GET /api/command lists the expected fixture commands
 #                    with the stub appending the interception marker on a
 #                    command submission),
 #                    L-15/L-18 pending
 #   good post run    L-15 PASS (ambient sessions tolerated; absent system
 #                    opencode = version clause not applicable), L-11 PASS
 #                    (stats line, translated > 0), L-24 PASS (bound holds),
 #                    L-10 PASS (scripted grep call, string result), L-16 PASS
 #                    (disabled_tools entry across the host config change)
 #   wave-4 run       L-13 PASS at --wave 4 (scenario f: the sync
 #                    task tool result carries the V1 <task_metadata> block,
 #                    the session list carries the child bound to the parent
 #                    with the explore title, and the f2 task_id continuation
 #                    carries the SECOND answer without the stale first);
 #                    FAIL when the metadata block is stripped from the parent
 #                    context, the child session is removed from the session
 #                    list, or the continuation answer is gone
#   broken runs      one targeted mutation per FAIL case (see the case list
#                    in main: L-05 server/tool missing, L-23 token leak plus
#                    the two vacuous-pass guards) plus the L-15
#                    absent-opencode PASS case (with its evidence line), the
#                    L-15 version-changed FAIL case and the L-22
#                    process-wide STOP verdict
#   driver tests     truthful final line, --strict gate, verdict write-back
#                    (L-18, L-17, L-19), bun/ junk guard, reload-for-stats trigger
#                    (step 1, step 2, never), V1 baseline recapture switch
#                    (runs with the switch via a stubbed capture script,
#                    never without it, fails fast on a failed capture),
#                    registration idle window (PASS quiet, FAIL on a streamed
#                    reload event, FAIL on a recompute landing in the log)
#                    (driver sourced in import mode; no OC2 dependency)

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB_DIR="$SCRIPT_DIR"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../../../.." && pwd)"
RUNNER="$REPO_ROOT/packages/omo-opencode/src/opencode-v2/parity/live-runner.ts"
FIXTURES_ROOT="$REPO_ROOT/packages/omo-opencode/src/opencode-v2/parity/fixtures/v1-baseline"
# shellcheck source=common.sh
. "$LIB_DIR/common.sh"

oqa_st_log()  { printf '[v2-live-self-test] %s\n' "$*" >&2; }
oqa_st_pass() { printf 'PASS: %s\n' "$*"; }
oqa_st_fail() { printf 'FAIL: %s\n' "$*" >&2; FAILS=$((FAILS + 1)); return 1; }
FAILS=0

STUB_PID=""
STUB_PORT=""
SSE_PIDFILE=""
TMP=""

# Kills one backgrounded SSE stub by pid. The stub is started under a process
# substitution, so it is not a child of this shell and wait cannot join it;
# confirm death with a bounded kill -0 poll and escalate to -9.
oqa_st_stop_sse_pid() {
  local pid="$1" i
  [ -n "$pid" ] || return 0
  kill "$pid" 2>/dev/null || true
  for i in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -9 "$pid" 2>/dev/null || true
}

cleanup() {
  if [ -s "$SSE_PIDFILE" ]; then
    oqa_st_stop_sse_pid "$(cat "$SSE_PIDFILE" 2>/dev/null || true)"
    rm -f "$SSE_PIDFILE"
  fi
  [ -n "$STUB_PID" ] && kill "$STUB_PID" 2>/dev/null || true
  if [ -z "${OQA_ST_KEEP:-}" ]; then
    [ -n "$TMP" ] && rm -rf "$TMP" || true
  else
    oqa_st_log "keeping self-test artifacts at $TMP (OQA_ST_KEEP)"
  fi
  oqa_cleanup
}
trap cleanup EXIT

start_stub() {
  local dir="$1" i
  [ -n "$STUB_PID" ] && { kill "$STUB_PID" 2>/dev/null || true; sleep 0.2; STUB_PID=""; }
  STUB_PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()' 2>/dev/null || printf '41000')"
  node "$LIB_DIR/v2-live-stub.mjs" "$STUB_PORT" "$dir" > "$TMP/stub.out" 2>&1 &
  STUB_PID=$!
  for i in $(seq 1 40); do
    curl -sf -m 2 "http://127.0.0.1:$STUB_PORT/health" >/dev/null 2>&1 && return 0
    kill -0 "$STUB_PID" 2>/dev/null || { oqa_st_log "stub died: $(cat "$TMP/stub.out")"; return 1; }
    sleep 0.25
  done
  return 1
}

run_runner() {
  local dir="$1" manifest="$2" out="$3" extra="${4:-}"
  mkdir -p "$out"
  ( cd "$REPO_ROOT" && OQA_V2_LSP_MCP_CLI="$LSP_MCP_STUB" bun "$RUNNER" --wave 3 \
      --api "http://127.0.0.1:$STUB_PORT" \
      --password stub-pass --plugin-log "$dir/serve.out" --host-log "$dir/host.log" \
      --manifest "$manifest" --out "$out" $extra ) > "$out/runner.out" 2>&1
  return $?
}

# The wave-4 variant: same runner invocation at a different wave so
# the wave-4 live rows (L-13) execute against the stub.
run_runner_wave() {
  local wave="$1" dir="$2" manifest="$3" out="$4" extra="${5:-}"
  mkdir -p "$out"
  ( cd "$REPO_ROOT" && OQA_V2_LSP_MCP_CLI="$LSP_MCP_STUB" bun "$RUNNER" --wave "$wave" \
      --api "http://127.0.0.1:$STUB_PORT" \
      --password stub-pass --plugin-log "$dir/serve.out" --host-log "$dir/host.log" \
      --manifest "$manifest" --out "$out" $extra ) > "$out/runner.out" 2>&1
  return $?
}

row_pass() {
  local results="$1" row="$2"
  jq -r --arg row "$row" '.[] | select(.row == $row) | .pass |
    if . == true then "true" elif . == false then "false" elif . == "partial" then "partial"
    elif . == "stop" then "stop" else "pending" end' "$results" 2>/dev/null
}

expect_row() {
  local results="$1" row="$2" want="$3" label="$4" got
  got="$(row_pass "$results" "$row")"
  if [ "$got" = "$want" ]; then
    oqa_st_pass "$label: $row is $want"
  else
    oqa_st_fail "$label: $row reported '${got:-missing}' (want $want)"
  fi
}

expect_row_summary() {
  local results="$1" row="$2" want="$3" label="$4" got
  got="$(jq -r --arg row "$row" '.[] | select(.row == $row) | .summary' "$results" 2>/dev/null | head -1)"
  if [ "$got" = "$want" ]; then
    oqa_st_pass "$label: $row summary is '$want'"
  else
    oqa_st_fail "$label: $row summary is '${got:-missing}' (want '$want')"
  fi
}

# ---- canned good data (models the FIXED runtime) ----------------------------

GUARD_MESSAGE="Prefer the Read tool over \`cat\`/\`head\`/\`tail\` for reading file contents. The Read tool provides line numbers and hash anchors for precise editing."

# Rewrites the stats line of <projdir> inside a serve.out copy.
oqa_st_set_stats() {
  local f="$1" pd="$2" es="$3" tr="$4" fw="$5" cb="$6" cf="$7" cff="$8"
  local prefix='[opencode-v2] event stats '
  local newline="${prefix}{\"directory\":\"$pd\",\"eventsSeen\":$es,\"translated\":$tr,\"fetchWorthy\":$fw,\"coalesceBatches\":$cb,\"contextFetches\":$cf,\"contextFetchFailures\":$cff}"
  awk -v pd="$pd" -v nl="$newline" -v px="$prefix" '
    index($0, px) == 1 {
      tail = substr($0, length(px) + 1)
      if (index(tail, "{\"directory\":\"" pd "\"") == 1) { print nl; next }
    }
    { print }
  ' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
}

oqa_st_del_stats_lines() { sed -i '/^\[opencode-v2\] event stats /d' "$1"; }

oqa_st_write_ctx_b_notag() {
  cat > "$1/context-ses_stub_b.json" <<'JSON'
{"data":[{"id":"m1","type":"user","text":"Read parity-file.txt"},{"id":"m2","type":"assistant","agent":"build","content":[{"type":"tool","id":"call_1","name":"read","state":{"status":"completed","content":[{"type":"text","text":"Read file /tmp/probe.txt, lines 1-2\n1: hello\n2: world"}]}}]}]}
JSON
}

oqa_st_write_ctx_c_plain() {
  cat > "$1/context-ses_stub_c.json" <<'JSON'
{"data":[{"id":"m1","type":"user","text":"cat"},{"id":"m2","type":"assistant","agent":"build","content":[{"type":"tool","id":"call_1","name":"shell","state":{"status":"completed","content":[{"type":"text","text":"parity row nine file\nsecond line\n"}]}}]}]}
JSON
}

oqa_st_write_ctx_c_leak() {
  cat > "$1/context-ses_stub_c.json" <<JSON
{"data":[{"id":"m1","type":"user","text":"cat"},{"id":"m2","type":"assistant","agent":"build","content":[{"type":"tool","id":"call_1","name":"shell","state":{"status":"error","content":null,"error":{"type":"unknown","message":"$GUARD_MESSAGE\nparity row nine file\nsecond line"}}}]}]}
JSON
}

oqa_st_write_ctx_c_executed() {
  cat > "$1/context-ses_stub_c.json" <<JSON
{"data":[{"id":"m1","type":"user","text":"cat"},{"id":"m2","type":"assistant","agent":"build","content":[{"type":"tool","id":"call_1","name":"shell","state":{"status":"completed","content":[{"type":"text","text":"parity row nine file\nsecond line"}]}}]}]}
JSON
}

oqa_st_sisyphus_first_line() {
  jq -r '.sisyphus' "$FIXTURES_ROOT/agent-prompts.json" 2>/dev/null | head -1
}

oqa_st_sisyphus_identity_line() {
  jq -r '.sisyphus | split("</omo-model-core>")[1] | split("\n") | map(select(startswith("You are \""))) | .[0] // empty' \
    "$FIXTURES_ROOT/agent-prompts.json" 2>/dev/null
}

write_lsp_mcp_stub() {
  # The fixture lsp MCP responder: the same newline-delimited JSON-RPC stdio
  # protocol the L-05 handshake speaks, answering initialize and tools/list
  # with the nine lsp tool names the real dist serves; the self-test points
  # OQA_V2_LSP_MCP_CLI at it so no built dist is ever required.
  LSP_MCP_STUB="$TMP/lsp-mcp-stub.mjs"
  cat > "$LSP_MCP_STUB" <<'MCP'
import { createInterface } from "node:readline"

const TOOL_NAMES = [
  "diagnostics",
  "find_references",
  "format",
  "goto_definition",
  "install_decision",
  "prepare_rename",
  "rename",
  "status",
  "symbols",
]
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

createInterface({ input: process.stdin }).on("line", (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message.id === 1) {
    write({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "lsp-mcp-stub", version: "0.0.0" },
      },
    })
  }
  if (message.id === 2) {
    write({
      jsonrpc: "2.0",
      id: 2,
      result: {
        tools: TOOL_NAMES.map((name) => ({
          name,
          description: "stub lsp tool",
          inputSchema: { type: "object", properties: {} },
        })),
      },
    })
    process.exit(0)
  }
})
MCP
}

write_good_dir() {
  local dir="$1" start first_seen
  mkdir -p "$dir/req-a" "$dir/req-b" "$dir/proj-a" "$dir/proj-b"
  start="$(date +%s%3N)"
  first_seen=$((start + 3000))
  cat > "$dir/plugin.json" <<JSON
{"location":{"directory":"$dir"},"data":[{"id":"oh-my-openagent","source":{"type":"local","path":"$dir"},"features":{"server":true},"state":{"status":"active"}}]}
JSON
  # The real 2.4.1 GET /api/mcp answer shape is the {location, data} envelope
  # with McpServer rows ({name, status: {status}}); both stdio servers model
  # the connected state of the real lsp-tools-mcp server the driver registers
  # as the secret probe.
  cat > "$dir/mcp.json" <<JSON
{"location":{"directory":"$dir"},"data":[
 {"name":"websearch","status":{"status":"connected"}},
 {"name":"context7","status":{"status":"connected"}},
 {"name":"grep_app","status":{"status":"connected"}},
 {"name":"lsp","status":{"status":"connected"}},
 {"name":"oqa-secret-probe","status":{"status":"connected"}}]}
JSON
  # The L-23 per-run token value (a stub value, never a real secret).
  printf 'st9UBq7wXk2Rm4Zq' > "$dir/sandbox-token.txt"
  cat > "$dir/context-ses_stub_b.json" <<JSON
{"data":[{"id":"m1","type":"user","text":"Read parity-file.txt"},{"id":"m2","type":"assistant","agent":"build","content":[{"type":"tool","id":"call_1","name":"read","state":{"status":"completed","input":{"path":"$dir/proj-a/parity-file.txt"},"content":[{"type":"text","text":"1#NS|parity row nine file\n2#HP|second line"}],"metadata":{"truncated":false}}}]}]}
JSON
  cat > "$dir/context-ses_stub_c.json" <<JSON
{"data":[{"id":"m1","type":"user","text":"cat"},{"id":"m2","type":"assistant","agent":"build","content":[{"type":"tool","id":"call_1","name":"shell","state":{"status":"error","input":{"command":"cat $dir/proj-a/parity-file.txt"},"content":null,"error":{"type":"unknown","message":"$GUARD_MESSAGE"}}}]}]}
JSON
  cat > "$dir/serve.out" <<LOG
server listening on http://127.0.0.1:1
[opencode-v2] host supported 2.4.1
[oh-my-openagent] ENTRY - plugin loading
[config-migration] startup completed
[opencode-v2] engine started
[opencode-v2] hook chat.message fired
[opencode-v2] hook event fired
[opencode-v2] hook context fired
[opencode-v2] hook experimental.chat.system.transform fired
[opencode-v2] hook experimental.chat.messages.transform fired
[opencode-v2] hook chat.params fired
[opencode-v2] hook chat.headers fired
[opencode-v2] hook tool.execute.before fired
[opencode-v2] hook tool.execute.after fired
[opencode-v2] hook experimental.idle fired
[opencode-v2] hook compaction fired
[opencode-v2] hook experimental.session.compacting fired
[opencode-v2] hook experimental.compaction.autocontinue fired
[oh-my-openagent] ENTRY - plugin loading
[config-migration] startup completed
[opencode-v2] engine started
[oh-my-openagent] ENTRY - plugin loading
[config-migration] startup completed
[opencode-v2] engine started
[opencode-v2] [v2-events] session.renamed merged the title of ses_stub_locb into the session info registry
[opencode-v2] event stats {"directory":"$dir/proj-a","eventsSeen":42,"translated":40,"fetchWorthy":10,"coalesceBatches":2,"contextFetches":11,"contextFetchFailures":0}
[opencode-v2] event stats {"directory":"$dir/proj-b","eventsSeen":9,"translated":9,"fetchWorthy":3,"coalesceBatches":1,"contextFetches":3,"contextFetchFailures":0}
LOG
  cat > "$dir/host.log" <<'LOG'
timestamp=2026-11-27T00:00:00.000Z level=INFO run=1 message="database schema bootstrap started" migrations=64 role=server
timestamp=2026-11-27T00:00:00.100Z level=INFO run=1 message="location services booted" directory=/tmp role=server
LOG
  cat > "$dir/plugin-file.log" <<'LOG'
[bash-file-read-guard] warned on bash file read command {"sessionID":"ses_stub_c","command":"cat /tmp/probe.txt"}
[background-agent] Sent deferred parent wake: {"sessionID":"ses_stub_h"}
LOG
  # The registered state: the main scenario A request (tools non-empty)
  # carries the default agent's (sisyphus) system first line as the developer
  # content and the registered tool set derived from the V1 baseline fixture
  # (host-only names and the disabled_tools entry excluded); the aux request
  # keeps the host placeholder.
  printf '%s\n' '{ "[opencode]": { "disabled_tools": ["look_at"], "mcp_env_allowlist": ["OQA_SECRET_TOKEN"] } }' > "$dir/omo.jsonc"
  # The L-06 command surface: the real 2.4.1 GET /api/command answer shape
  # ({data: [{name, description}]}) over the committed expected fixture.
  jq -c '{data: [.[] | {name: ., description: "stub command"}]}' \
    "$REPO_ROOT/packages/omo-opencode/src/opencode-v2/parity/fixtures/expected/commands.json" \
    > "$dir/command.json"
  # L-13 (scenario f): the parent context carries the sync task
  # tool result with the V1 <task_metadata> block, and GET /api/session
  # carries the child session bound to the parent with the explore title.
  cat > "$dir/context-f.json" <<JSON
{"data":[{"id":"m1","type":"user","text":"Delegate a parity probe to the explore subagent"},{"id":"m2","type":"assistant","agent":"sisyphus","content":[{"type":"tool","id":"call_task_f","name":"task","state":{"status":"completed","content":[{"type":"text","text":"Task completed in 4.2s.\n\n---\n\nOQA_F_CHILD_FINAL from the fake child\n\n<task_metadata>\nsession_id: ses_stub_f_child\ntask_id: sync_ses_stu\nsubagent: explore\n</task_metadata>"}]}}]}]}
JSON
  jq -nc '{data: [
    {"id":"ses_stub_f","title":"v2 parity f","parentID":null},
    {"id":"ses_stub_f_child","title":"parity delegation probe (@explore subagent)","parentID":"ses_stub_f"},
    {"id":"ses_stub_locb","title":"v2 parity locb","parentID":null}
  ]}' > "$dir/sessions.json"
  mkdir -p "$dir/req-f"
  printf '%s\n' '{"model":"gpt-fake","input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"Delegate a parity probe"}]}],"tools":[]}' > "$dir/req-f/requests.jsonl"
  cat > "$dir/context-f2.json" <<JSON
{"data":[{"id":"m1","type":"user","text":"Continue the earlier delegation child by its task id"},{"id":"m2","type":"assistant","agent":"sisyphus","content":[{"type":"tool","id":"call_task_f2","name":"task","state":{"status":"completed","content":[{"type":"text","text":"Task completed in 2.1s.\n\n---\n\nOQA_F2_CONT_FINAL second answer\n\n<task_metadata>\nsession_id: ses_stub_f_child\ntask_id: sync_ses_stu\nsubagent: explore\n</task_metadata>"}]}}]}]}
JSON
  mkdir -p "$dir/req-f2"
  printf '%s\n' '{"model":"gpt-fake","input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"Continue the earlier delegation child"}]}],"tools":[]}' > "$dir/req-f2/requests.jsonl"
  # L-26 (scenario h): the parent context records the wake
  # notification exactly once, the notification reached the fake model
  # request, and GET /api/session carries the background child bound to the
  # parent with the explore title.
  cat > "$dir/context-h.json" <<'JSON'
{"data":[{"id":"m1","type":"user","text":"Launch a background parity probe"},{"id":"m2","type":"assistant","agent":"sisyphus","content":[{"type":"tool","id":"call_task_h","name":"task","state":{"status":"completed","content":[{"type":"text","text":"Background task launched.\n\nBackground Task ID: bg_stubh"}]}}]},{"id":"m3","type":"user","text":"<system-reminder>\n[BACKGROUND TASK COMPLETED]\n[ALL BACKGROUND TASKS COMPLETE]\n\n- `bg_stubh`: parity background probe\n</system-reminder>"},{"id":"m4","type":"assistant","agent":"sisyphus","content":[{"type":"text","text":"OQA_H_WAKE_ACK wake handled"}]}]}
JSON
  jq -nc '{data: [
    {"id":"ses_stub_h","title":"v2 parity h","parentID":null},
    {"id":"ses_stub_h_child","title":"parity background probe (@explore subagent)","parentID":"ses_stub_h"}
  ]}' > "$dir/sessions-h.json"
  mkdir -p "$dir/req-h"
  printf '%s\n' '{"model":"gpt-fake","input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"Launch a background parity probe"}]},{"type":"message","role":"user","content":[{"type":"input_text","text":"<system-reminder>\n[BACKGROUND TASK COMPLETED]\n- bg_stubh: parity background probe\n</system-reminder>"}]}],"tools":[]}' > "$dir/req-h/requests.jsonl"
  # L-12 (scenario i): the pending-todo session context with the
  # continuation directive exactly once and the completed continuation turn.
  cat > "$dir/context-i.json" <<JSON
{"data":[{"id":"m1","type":"user","text":"Write your todo list and finish what you can this turn"},{"id":"m2","type":"assistant","agent":"sisyphus","content":[{"type":"tool","id":"call_tw1","name":"todowrite","state":{"status":"completed","content":[{"type":"text","text":"1 todos"}]}}]},{"id":"m3","type":"assistant","agent":"sisyphus","content":[{"type":"text","text":"OQA_I_TURN1 closed with a pending todo"}]},{"id":"m4","type":"user","text":"[SYSTEM DIRECTIVE: OH-MY-OPENCODE - TODO CONTINUATION]\n\n[Status: 1/2 completed, 1 remaining]\n\nRemaining tasks:\n- [pending] parity todo pending"},{"id":"m5","type":"assistant","agent":"sisyphus","content":[{"type":"tool","id":"call_tw2","name":"todowrite","state":{"status":"completed","content":[{"type":"text","text":"0 todos"}]}}]},{"id":"m6","type":"assistant","agent":"sisyphus","content":[{"type":"text","text":"OQA_I_ALL_DONE every todo completed"}]}]}
JSON
  mkdir -p "$dir/req-i"
  printf '%s\n' '{"model":"gpt-fake","input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"Write your todo list and finish what you can this turn"}]}],"tools":[]}' > "$dir/req-i/requests.jsonl"
  printf '%s\n' '{"model":"gpt-fake","input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"[SYSTEM DIRECTIVE: OH-MY-OPENCODE - TODO CONTINUATION]\n\n[Status: 1/2 completed, 1 remaining]\n\nRemaining tasks:\n- [pending] parity todo pending"}]}],"tools":[]}' >> "$dir/req-i/requests.jsonl"
  # L-25 (scenario j): the explicit compaction run with the started
  # and ended events and the post-compaction continuation.
  cat > "$dir/events-j.sse" <<SSE
data: {"type":"session.created","data":{"sessionID":"ses_stub_j"}}

data: {"type":"session.execution.succeeded","data":{"sessionID":"ses_stub_j"}}

data: {"type":"session.compaction.started","data":{"sessionID":"ses_stub_j"}}

data: {"type":"session.compaction.ended","data":{"sessionID":"ses_stub_j"}}

data: {"type":"session.execution.succeeded","data":{"sessionID":"ses_stub_j"}}

SSE
  cat > "$dir/context-j.json" <<JSON
{"data":[{"id":"m1","type":"assistant","agent":"sisyphus","content":[{"type":"text","text":"OQA_J_ONE first turn before compaction"}]},{"type":"compaction","id":"msg_stub_comp","time":{"created":1},"status":"completed","reason":"manual","model":{"id":"gpt-fake","providerID":"openai"},"summary":"## Objective"},{"id":"m2","type":"assistant","agent":"sisyphus","content":[{"type":"text","text":"OQA_J_AFTER after compaction"}]}]}
JSON
  mkdir -p "$dir/req-j"
  printf '%s\n' '{"model":"gpt-fake","input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"Reply with exactly: OQA_J_ONE"}]},{"type":"message","role":"user","content":[{"type":"input_text","text":"You MUST summarize the conversation above into a structured summary"}]}],"tools":[]}' > "$dir/req-j/requests.jsonl"
  # L-14: the MCP child-process captures around the plugin reload.
  # Two lsp-tools-mcp stdio children before the reload, the same two after it.
  printf '%s\n%s\n' 'mcp_children: 2' 'child 41001' 'child 41002' > "$dir/process-baseline-before.txt"
  printf '%s\n%s\n' 'mcp_children: 2' 'child 41001' 'child 41002' > "$dir/process-baseline-after.txt"
  local sisyphus_line identity_line tools_json
  sisyphus_line="$(oqa_st_sisyphus_first_line)"
  identity_line="$(oqa_st_sisyphus_identity_line)"
  jq -c '[.tools | map({key: .id, value: {type: "function", name: .id, parameters: .parameters}}) | from_entries | to_entries[].value]
    | map(select((.name | IN("bash", "read", "write", "question", "todowrite", "webfetch", "invalid", "look_at")) | not))' \
    "$FIXTURES_ROOT/tools.json" > "$dir/req-a/tools.json"
  tools_json="$(cat "$dir/req-a/tools.json")"
  jq -n --arg line "$sisyphus_line" --arg identity "$identity_line" --argjson tools "$tools_json" '({
    model: "gpt-fake",
    input: [
      {type: "message", role: "developer", content: $line},
      {type: "message", role: "developer", content: $identity},
      {type: "message", role: "user", content: [{type: "input_text", text: "Reply with exactly: OQA_A_FINAL"}]}
    ],
    tools: $tools
  }), ({
    model: "gpt-fake",
    input: [{type: "message", role: "developer", content: "You are a host default agent prompt."}],
    tools: []
  })' -c > "$dir/req-a/requests.jsonl"
  # The L-03 default-agent session surface: scenario A ran under sisyphus.
  printf '{"data":[{"id":"msg_1","role":"assistant","agent":"sisyphus","content":[{"type":"text","text":"OQA_A_FINAL"}]}]}\n' > "$dir/context-a.json"
  # L-10 (scenario d): the scripted grep function_call with its V1-shaped
  # string function_call_output.
  mkdir -p "$dir/req-c" "$dir/req-d" "$dir/req-e"
  jq -n --arg out "Found 1 match
$dir/proj-a/parity-file.txt:1: parity row nine file" -c '({
    model: "gpt-fake",
    input: [
      {type: "message", role: "user", content: [{type: "input_text", text: "Search the project for the word parity"}]},
      {type: "function_call", name: "grep", call_id: "call_grep_stub", arguments: "{\"pattern\":\"parity\"}"},
      {type: "function_call_output", call_id: "call_grep_stub", output: $out}
    ],
    tools: []
  })' > "$dir/req-d/requests.jsonl"
  # L-27 (scenario c): the model request after the vetoed shell call carries
  # the arguments the model sent and the guard message the host produced,
  # verbatim (arguments is the JSON TEXT of the command, as the real host
  # sends it).
  jq -n --arg out "$GUARD_MESSAGE" --arg cmd "cat $dir/proj-a/parity-file.txt" -c '({
    model: "gpt-fake",
    input: [
      {type: "message", role: "user", content: [{type: "input_text", text: "Run cat"}]},
      {type: "function_call", name: "shell", call_id: "call_shell_stub", arguments: ({command: $cmd} | tojson)},
      {type: "function_call_output", call_id: "call_shell_stub", output: $out}
    ],
    tools: []
  })' > "$dir/req-c/requests.jsonl"
  # L-16 (scenario e): the tool capture after the host config change, same
  # disabled_tools effect as scenario a.
  jq -n --argjson tools "$tools_json" -c '({
    model: "gpt-fake",
    input: [
      {type: "message", role: "developer", content: "You are a host default agent prompt."},
      {type: "message", role: "user", content: [{type: "input_text", text: "Reply with exactly: OQA_E_FINAL"}]}
    ],
    tools: $tools
  })' > "$dir/req-e/requests.jsonl"
  cat > "$dir/req-b/requests.jsonl" <<'JSONL'
{"model":"gpt-fake","input":[{"type":"message","role":"developer","content":"You are a host default agent prompt."},{"type":"message","role":"user","content":[{"type":"input_text","text":"Read parity-file.txt"}]}],"tools":[{"type":"function","name":"read"}]}
JSONL
  cat > "$dir/events-a.sse" <<'SSE'
data: {"type":"session.created","data":{"sessionID":"ses_stub_a"}}

data: {"type":"session.execution.completed","data":{"sessionID":"ses_stub_a"}}

data: {"type":"session.renamed","data":{"sessionID":"ses_stub_a"}}

SSE
  cat > "$dir/events-b.sse" <<'SSE'
data: {"type":"session.created","data":{"sessionID":"ses_stub_b"}}

data: {"type":"session.tool.called","data":{"sessionID":"ses_stub_b"}}

data: {"type":"session.step.started","data":{"sessionID":"ses_stub_b"}}

data: {"type":"session.execution.completed","data":{"sessionID":"ses_stub_b"}}

SSE
  printf 'Ask anything\n' > "$dir/tui-smoke.log"

  # The registered-state agent captures (L-03): derived from the committed V1
  # baseline fixtures, one entry per unique baseline id with the visible row's
  # flags and the fixture prompt bytes; the after capture adds the hot agent.
  # The real 2.4.1 GET /api/agent answer lists agents in insertion order, so
  # the stub keeps the fixture row order (the reduce dedupe preserves first
  # hits; group_by/unique_by would sort and break the L-03 order assertion).
  jq -c '[.[] | select(.hidden != true or .native == true)]
    | reduce .[] as $row ([]; if ([.[] | .id] | index($row.id)) == null then . + [$row] else . end)
    | .[] | {id, name, mode, hidden: (.hidden == true), request: {}}' \
    "$FIXTURES_ROOT/agents.json" > "$dir/agents-rows.jsonl"
  jq -R -s 'split("\n") | map(select(length > 0) | fromjson)' "$dir/agents-rows.jsonl" > "$dir/agents-rows.json"
  # The real 2.4.1 GET /api/agent answer shape is the {data: [...]} envelope.
  jq -c --slurpfile prompts "$FIXTURES_ROOT/agent-prompts.json" \
    '{data: map(. + {system: ($prompts[0][.id] // null), permissions: []})}' "$dir/agents-rows.json" > "$dir/agents-before.json"
  jq -c '.data + [{"id":"oqa-hot-agent","name":"Oqa-Hot-Agent","mode":"subagent","hidden":false,"system":"hot probe prompt","permissions":[]}] | {data: .}' \
    "$dir/agents-before.json" > "$dir/agents-after.json"
  cp "$dir/agents-before.json" "$dir/agents.json"
  rm -f "$dir/agents-rows.jsonl" "$dir/agents-rows.json"
  local before_count after_count
  before_count="$(jq '.data | length' "$dir/agents-before.json")"
  after_count="$(jq '.data | length' "$dir/agents-after.json")"
  [ "$before_count" -gt 0 ] || { oqa_st_log "agents-before capture is empty"; return 1; }

  cat > "$dir/manifest.json" <<JSON
{
  "wave": 2,
  "pluginId": "oh-my-openagent",
  "serverStartEpochMs": $start,
  "pluginFirstSeenEpochMs": $first_seen,
  "scenarios": {
    "a": {"sessionID": "ses_stub_a", "prompt": "Reply with exactly: OQA_A_FINAL", "requestsFile": "$dir/req-a/requests.jsonl", "eventsFile": "$dir/events-a.sse", "directory": "$dir/proj-a"},
    "b": {"sessionID": "ses_stub_b", "prompt": "Read parity-file.txt", "requestsFile": "$dir/req-b/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a"},
    "c": {"sessionID": "ses_stub_c", "prompt": "Run cat", "requestsFile": "$dir/req-c/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a", "file": "$dir/proj-a/parity-file.txt", "fileContent": "parity row nine file\nsecond line\n"},
    "d": {"sessionID": "ses_stub_d", "prompt": "Search the project for the word parity", "requestsFile": "$dir/req-d/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a", "file": "$dir/proj-a/parity-file.txt", "fileContent": "parity row nine file\nsecond line\n"},
    "e": {"sessionID": "ses_stub_e", "prompt": "Reply with exactly: OQA_E_FINAL", "requestsFile": "$dir/req-e/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a"},
    "f": {"sessionID": "ses_stub_f", "prompt": "Delegate a parity probe to the explore subagent", "requestsFile": "$dir/req-f/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a"},
    "f2": {"sessionID": "ses_stub_f2", "prompt": "Continue the earlier delegation child by its task id", "requestsFile": "$dir/req-f2/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a"},
    "h": {"sessionID": "ses_stub_h", "prompt": "Launch a background parity probe", "requestsFile": "$dir/req-h/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a"},
    "i": {"sessionID": "ses_stub_i", "prompt": "Write your todo list and finish what you can this turn", "requestsFile": "$dir/req-i/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a"},
    "j": {"sessionID": "ses_stub_j", "prompt": "Reply with exactly: OQA_J_ONE", "requestsFile": "$dir/req-j/requests.jsonl", "eventsFile": "$dir/events-j.sse", "directory": "$dir/proj-a"}
  },
  "locations": [
    {"name": "serve", "directory": "$dir/serve"},
    {"name": "a", "directory": "$dir/proj-a", "sessionID": "ses_stub_a"},
    {"name": "b", "directory": "$dir/proj-b", "sessionID": "ses_stub_locb"}
  ],
  "tuiSmokeLog": "$dir/tui-smoke.log",
  "pluginFileLog": "$dir/plugin-file.log",
  "agentsBeforeFile": "$dir/agents-before.json",
  "agentsAfterFile": "$dir/agents-after.json",
  "contextAFile": "$dir/context-a.json",
  "hotAgentId": "oqa-hot-agent",
  "sandboxOmoConfig": "$dir/omo.jsonc",
  "mcpApiCaptureFile": "$dir/mcp.json",
  "commandApiCaptureFile": "$dir/command.json",
  "secretTokenFile": "$dir/sandbox-token.txt",
  "sandboxPath": "$dir/sandbox-gone",
  "sessionsFile": "$dir/sessions.json",
  "processBaseline": { "beforeFile": "$dir/process-baseline-before.txt", "afterFile": "$dir/process-baseline-after.txt" },
  "scriptedSteps": {"a": 1, "b": 2, "c": 2, "d": 2, "e": 1, "f": 3, "f2": 2, "h": 4}
}
JSON
  mkdir -p "$dir/sandbox-gone-kept"
  cat > "$dir/post-manifest.json" <<JSON
{
  "wave": 2,
  "pluginId": "oh-my-openagent",
  "serverStartEpochMs": $start,
  "pluginFirstSeenEpochMs": $first_seen,
  "scenarios": {
    "a": {"sessionID": "ses_stub_a", "prompt": "Reply with exactly: OQA_A_FINAL", "requestsFile": "$dir/req-a/requests.jsonl", "eventsFile": "$dir/events-a.sse", "directory": "$dir/proj-a"},
    "b": {"sessionID": "ses_stub_b", "prompt": "Read parity-file.txt", "requestsFile": "$dir/req-b/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a"},
    "c": {"sessionID": "ses_stub_c", "prompt": "Run cat", "requestsFile": "$dir/req-c/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a", "file": "$dir/proj-a/parity-file.txt", "fileContent": "parity row nine file\nsecond line\n"},
    "d": {"sessionID": "ses_stub_d", "prompt": "Search the project for the word parity", "requestsFile": "$dir/req-d/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a", "file": "$dir/proj-a/parity-file.txt", "fileContent": "parity row nine file\nsecond line\n"},
    "e": {"sessionID": "ses_stub_e", "prompt": "Reply with exactly: OQA_E_FINAL", "requestsFile": "$dir/req-e/requests.jsonl", "eventsFile": "$dir/events-b.sse", "directory": "$dir/proj-a"}
  },
  "locations": [],
  "pluginFileLog": "$dir/plugin-file.log",
  "agentsBeforeFile": "$dir/agents-before.json",
  "agentsAfterFile": "$dir/agents-after.json",
  "contextAFile": "$dir/context-a.json",
  "hotAgentId": "oqa-hot-agent",
  "sandboxOmoConfig": "$dir/omo.jsonc",
  "sandboxPath": "$dir/sandbox-gone",
  "processBaseline": { "beforeFile": "$dir/process-baseline-before.txt", "afterFile": "$dir/process-baseline-after.txt" },
  "isolation": {
    "systemVersionBefore": "1.19.4",
    "systemVersionAfter": "1.19.4",
    "dbDigestBefore": "abc sessions=100",
    "dbDigestAfter": "def sessions=103",
    "sessionCountBefore": 100,
    "sessionCountAfter": 103,
    "method": "sqlite3 id+directory diff of the real opencode.db before/after the run; leak = new session row whose directory is inside the sandbox path",
    "leakedSessionDirectories": [],
    "ambientSessionDirectories": ["$dir/ambient-proj-x", "$dir/ambient-proj-y"]
  }
}
JSON
}

# Rewrites every $OLD path prefix inside the manifests and the serve.out
# stats directories to the new dir.
rebase_case() {
  local dir="$1" old="$2" new="$3"
  for f in "$dir/manifest.json" "$dir/post-manifest.json"; do
    jq --arg old "$old" --arg new "$new" \
      'walk(if type == "string" then sub("^" + $old; $new) else . end)' "$f" > "$f.tmp"
    mv "$f.tmp" "$f"
  done
  sed -i "s|$old|$new|g" "$dir/serve.out"
}

# ---- the self-test ----------------------------------------------------------

main() {
  oqa_require node bun jq python3 curl || return 1
  TMP="$(mktemp -d -t oqa-v2-live-st.XXXXXX)"
  write_lsp_mcp_stub
  local good="$TMP/good"
  write_good_dir "$good"

  # 1. all-good live phase: executed rows PASS, pending rows stay pending
  start_stub "$good" || { oqa_st_fail "stub did not start"; return 1; }
  run_runner "$good" "$good/manifest.json" "$good/out-live" || true
  local results="$good/out-live/results.json"
  for row in L-01 L-02 L-03 L-04 L-05 L-06 L-07 L-08 L-09 L-11 L-20 L-21 L-22 L-23 L-24 L-27; do
    expect_row "$results" "$row" "true" "good live"
  done
  expect_row "$results" "L-15" "pending" "good live"
  expect_row "$results" "L-18" "pending" "good live"

  # 2. all-good post phase: L-15 PASS (ambient tolerated), L-11/L-24 PASS,
  #    L-10 (scripted grep call) and L-16 (disabled_tools) PASS
  run_runner "$good" "$good/post-manifest.json" "$good/out-live" "--post" || true
  expect_row "$good/out-live/results.json" "L-15" "true" "good post"
  expect_row "$good/out-live/results.json" "L-11" "true" "good post"
  expect_row "$good/out-live/results.json" "L-24" "true" "good post"
  expect_row "$good/out-live/results.json" "L-10" "true" "good post"
  expect_row "$good/out-live/results.json" "L-16" "true" "good post"

  # 2b. L-13 (wave-4 delegation row): PASS on the good fixtures at
  #     --wave 4; FAIL when the metadata block or the child session is gone.
  l13_case() {
    local label="$1" mutation="$2" want="$3" dir out
    dir="$TMP/case-L-13-$label"
    cp -r "$good" "$dir" || return 1
    rm -rf "$dir/out-live" "$dir/out" "$dir/sandbox-gone-kept"
    rebase_case "$dir" "$good" "$dir"
    eval "$mutation" >/dev/null 2>&1
    out="$dir/out"
    mkdir -p "$out"
    cp "$dir/context-f.json" "$out/context-f.json"
    cp "$dir/context-f2.json" "$out/context-f2.json"
    start_stub "$dir" || { oqa_st_fail "L-13 $label: stub did not start"; return 1; }
    run_runner_wave 4 "$dir" "$dir/manifest.json" "$out" || true
    expect_row "$out/results.json" "L-13" "$want" "L-13 $label"
  }
  l13_case pass "true" "true"
  l13_case metadata-block-missing 'jq ".data[1].content[0].state.content[0].text = \"Task completed in 4.2s. but the block is gone\"" "$dir/context-f.json" > "$dir/context-f.tmp" && mv "$dir/context-f.tmp" "$dir/context-f.json"' "false"
  l13_case child-session-missing 'jq ".data |= [.[] | select(.parentID != \"ses_stub_f\")]" "$dir/sessions.json" > "$dir/sessions.tmp" && mv "$dir/sessions.tmp" "$dir/sessions.json"' "false"
  l13_case continuation-missing 'jq ".data[1].content[0].state.content[0].text = \"Task completed in 2.1s. but no continuation answer\"" "$dir/context-f2.json" > "$dir/context-f2.tmp" && mv "$dir/context-f2.tmp" "$dir/context-f2.json"' "false"

  # 2c. L-26 (wave-4 background parent wake row): PASS on the good
  #     fixtures at --wave 4; FAIL when the wake never lands, when it lands
  #     twice, when no model request carries it, or when a second accepted
  #     dispatch marker appears.
  l26_case() {
    local label="$1" mutation="$2" want="$3" dir out
    dir="$TMP/case-L-26-$label"
    cp -r "$good" "$dir" || return 1
    rm -rf "$dir/out-live" "$dir/out" "$dir/sandbox-gone-kept"
    rebase_case "$dir" "$good" "$dir"
    eval "$mutation" >/dev/null 2>&1
    out="$dir/out"
    mkdir -p "$out"
    cp "$dir/context-h.json" "$out/context-h.json"
    cp "$dir/sessions-h.json" "$out/sessions-h.json"
    start_stub "$dir" || { oqa_st_fail "L-26 $label: stub did not start"; return 1; }
    run_runner_wave 4 "$dir" "$dir/manifest.json" "$out" || true
    expect_row "$out/results.json" "L-26" "$want" "L-26 $label"
  }
  l26_case pass "true" "true"
  l26_case wake-missing 'jq ".data |= [.[] | select(.id != \"m3\")]" "$dir/context-h.json" > "$dir/context-h.tmp" && mv "$dir/context-h.tmp" "$dir/context-h.json"' "false"
  l26_case wake-twice 'jq ".data += [.data[2]]" "$dir/context-h.json" > "$dir/context-h.tmp" && mv "$dir/context-h.tmp" "$dir/context-h.json"' "false"
  l26_case request-missing 'printf "%s\n" "{\"model\":\"gpt-fake\",\"input\":[{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"Launch a background parity probe\"}]}],\"tools\":[]}" > "$dir/req-h/requests.jsonl"' "false"
  l26_case dispatch-twice 'printf "%s\n%s\n" "[background-agent] Sent deferred parent wake: {\"sessionID\":\"ses_stub_h\"}" "[background-agent] Sent deferred parent wake: {\"sessionID\":\"ses_stub_h\"}" >> "$dir/plugin-file.log"' "false"
  l26_case child-missing 'jq ".data |= [.[] | select(.parentID != \"ses_stub_h\")]" "$dir/sessions-h.json" > "$dir/sessions-h.tmp" && mv "$dir/sessions-h.tmp" "$dir/sessions-h.json"' "false"

  # 2d. L-12 (wave-4 todo continuation row): PASS on the good
  #     fixtures at --wave 4; FAIL when the continuation never reached the
  #     fake model, when it landed twice, or when the todos were never
  #     completed.
  l12_case() {
    local label="$1" mutation="$2" want="$3" dir out
    dir="$TMP/case-L-12-$label"
    cp -r "$good" "$dir" || return 1
    rm -rf "$dir/out-live" "$dir/out" "$dir/sandbox-gone-kept"
    rebase_case "$dir" "$good" "$dir"
    eval "$mutation" >/dev/null 2>&1
    out="$dir/out"
    mkdir -p "$out"
    cp "$dir/context-i.json" "$out/context-i.json"
    start_stub "$dir" || { oqa_st_fail "L-12 $label: stub did not start"; return 1; }
    run_runner_wave 4 "$dir" "$dir/manifest.json" "$out" || true
    expect_row "$out/results.json" "L-12" "$want" "L-12 $label"
  }
  l12_case pass "true" "true"
  l12_case continuation-missing 'grep -v "TODO CONTINUATION" "$dir/req-i/requests.jsonl" > "$dir/req-i/requests.tmp" && mv "$dir/req-i/requests.tmp" "$dir/req-i/requests.jsonl"' "false"
  l12_case continuation-twice 'cp "$dir/req-i/requests.jsonl" "$dir/req-i/requests.head" && cat "$dir/req-i/requests.head" >> "$dir/req-i/requests.jsonl"' "false"
  l12_case done-marker-missing 'jq ".data |= [.[] | select(.id != \"m6\")]" "$dir/context-i.json" > "$dir/context-i.tmp" && mv "$dir/context-i.tmp" "$dir/context-i.json"' "false"

  # 2e. L-25 (wave-4 explicit compaction row): PASS on the good
  #     fixtures at --wave 4; FAIL when the compaction events are gone, when
  #     a hook marker fires twice, or when the session never continued.
  l25_case() {
    local label="$1" mutation="$2" want="$3" dir out
    dir="$TMP/case-L-25-$label"
    cp -r "$good" "$dir" || return 1
    rm -rf "$dir/out-live" "$dir/out" "$dir/sandbox-gone-kept"
    rebase_case "$dir" "$good" "$dir"
    eval "$mutation" >/dev/null 2>&1
    out="$dir/out"
    mkdir -p "$out"
    cp "$dir/context-j.json" "$out/context-j.json"
    start_stub "$dir" || { oqa_st_fail "L-25 $label: stub did not start"; return 1; }
    run_runner_wave 4 "$dir" "$dir/manifest.json" "$out" || true
    expect_row "$out/results.json" "L-25" "$want" "L-25 $label"
  }
  l25_case pass "true" "true"
  l25_case summary-request-missing 'jq -c ".input |= [.[] | select((.content[0].text // \"\") | contains(\"You MUST summarize\") | not)]" "$dir/req-j/requests.jsonl" > "$dir/req-j/requests.tmp" && mv "$dir/req-j/requests.tmp" "$dir/req-j/requests.jsonl"' "false"
  l25_case compaction-record-missing 'jq ".data |= [.[] | select(.type != \"compaction\")]" "$dir/context-j.json" > "$dir/context-j.tmp" && mv "$dir/context-j.tmp" "$dir/context-j.json"' "false"
  l25_case markers-missing 'sed -i "/hook experimental.session.compacting fired/d; /hook experimental.compaction.autocontinue/d" "$dir/serve.out"' "false"
  l25_case after-missing 'jq ".data |= [.[] | select(.id != \"m2\")]" "$dir/context-j.json" > "$dir/context-j.tmp" && mv "$dir/context-j.tmp" "$dir/context-j.json"' "false"

  # 2f. L-14 (wave-4 process baseline row): PASS on the good
  #     fixtures at --wave 4; FAIL when the baseline capture is missing or
  #     vacuous, when the reload leaks children, or when it loses children.
  l14_case() {
    local label="$1" mutation="$2" want="$3" dir out
    dir="$TMP/case-L-14-$label"
    cp -r "$good" "$dir" || return 1
    rm -rf "$dir/out-live" "$dir/out" "$dir/sandbox-gone-kept"
    rebase_case "$dir" "$good" "$dir"
    eval "$mutation" >/dev/null 2>&1
    out="$dir/out"
    mkdir -p "$out"
    start_stub "$dir" || { oqa_st_fail "L-14 $label: stub did not start"; return 1; }
    run_runner_wave 4 "$dir" "$dir/post-manifest.json" "$out" "--post" || true
    expect_row "$out/results.json" "L-14" "$want" "L-14 $label"
  }
  l14_case pass "true" "true"
  l14_case baseline-missing 'rm -f "$dir/process-baseline-before.txt"' "false"
  l14_case baseline-vacuous 'printf "%s\n" "mcp_children: 0" > "$dir/process-baseline-before.txt"' "false"
  l14_case after-missing 'rm -f "$dir/process-baseline-after.txt"' "false"
  l14_case reload-leak 'printf "%s\n" "mcp_children: 3" > "$dir/process-baseline-after.txt"' "false"
  l14_case reconnect-lost 'printf "%s\n" "mcp_children: 1" > "$dir/process-baseline-after.txt"' "false"

  # 2g. L-27 (wave-2 request-fidelity row): the good live run (wave 3 owns
  #     wave-2 rows) already proves PASS; FAIL with "arguments rewritten"
  #     when the captured arguments no longer match what the model sent, and
  #     with "output unfaithful" when the tool result stringified to
  #     "[object Object]".
  l27_case() {
    local label="$1" mutation="$2" want_summary="$3" dir out
    dir="$TMP/case-L-27-$label"
    cp -r "$good" "$dir" || return 1
    rm -rf "$dir/out-live" "$dir/out" "$dir/sandbox-gone-kept"
    rebase_case "$dir" "$good" "$dir"
    # rebase_case rewrites only the manifests and serve.out, so the copied
    # req-c stub still names the good dir's parity file: repoint the stub
    # command path to the case dir before the mutation lands.
    jq --arg old "$good" --arg new "$dir" -c \
      '(.input[] | select(.type == "function_call" and .name == "shell") | .arguments) |= sub($old; $new)' \
      "$dir/req-c/requests.jsonl" > "$dir/req-c/requests.tmp" &&
      mv "$dir/req-c/requests.tmp" "$dir/req-c/requests.jsonl"
    eval "$mutation" >/dev/null 2>&1
    out="$dir/out"
    mkdir -p "$out"
    start_stub "$dir" || { oqa_st_fail "L-27 $label: stub did not start"; return 1; }
    run_runner_wave 2 "$dir" "$dir/manifest.json" "$out" || true
    expect_row "$out/results.json" "L-27" "false" "L-27 $label"
    expect_row_summary "$out/results.json" "L-27" "$want_summary" "L-27 $label"
  }
  l27_case arguments-rewritten 'jq -c "(.input[] | select(.type == \"function_call\" and .name == \"shell\") | .arguments) |= \"{}\"" "$dir/req-c/requests.jsonl" > "$dir/req-c/requests.tmp" && mv "$dir/req-c/requests.tmp" "$dir/req-c/requests.jsonl"' "arguments rewritten"
  l27_case output-unfaithful 'jq -c "(.input[] | select(.type == \"function_call_output\") | .output) |= \"[object Object]\"" "$dir/req-c/requests.jsonl" > "$dir/req-c/requests.tmp" && mv "$dir/req-c/requests.tmp" "$dir/req-c/requests.jsonl"' "output unfaithful"

  # 3. broken case per strictened check (targeted row must FAIL).
  #    post=1 runs live then post so the cleanup-stats gates are evaluated.
  broken_case() {
    local row="$1" label="$2" mutation="$3" post="${4:-0}" want="false"
    local dir="$TMP/case-$row-$label"
    cp -r "$good" "$dir"
    rm -rf "$dir/out-live" "$dir/out" "$dir/sandbox-gone-kept"
    rebase_case "$dir" "$good" "$dir"
    eval "$mutation" >/dev/null 2>&1
    start_stub "$dir" || { oqa_st_fail "$label: stub did not start"; return 1; }
    run_runner "$dir" "$dir/manifest.json" "$dir/out" || true
    if [ "$post" = "1" ]; then
      run_runner "$dir" "$dir/post-manifest.json" "$dir/out" "--post" || true
    fi
    expect_row "$dir/out/results.json" "$row" "$want" "$label"
  }

  broken_case "L-01" "plugin-not-active" \
    "jq '.data[0].state.status = \"error\"' '$TMP/case-L-01-plugin-not-active/plugin.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-01-plugin-not-active/plugin.json'"
  broken_case "L-02" "plugin-error-line" \
    "printf '%s\n' 'timestamp=x level=ERROR run=1 message=\"Plugin must export a default definition with an id\" role=server' >> '$TMP/case-L-02-plugin-error-line/host.log'"
  broken_case "L-07" "chat-marker-missing" \
    "sed -i '/hook chat.message fired/d' '$TMP/case-L-07-chat-marker-missing/serve.out'"
  broken_case "L-08" "system-marker-missing" \
    "sed -i '/hook experimental.chat.system.transform fired/d' '$TMP/case-L-08-system-marker-missing/serve.out'"

  # The L-08 full-strength PASS is the good live run itself since the stub
  # models the registered state (the sisyphus first line is in the main
  # request). L-03 FAIL cases: a baseline agent dropped from the after
  # capture, a mutated prompt byte, and the missing after-capture manifest
  # entry ("not proven" never passes).
  broken_case "L-03" "after-agent-dropped" \
    "jq '.data |= map(select(.id != \"librarian\"))' '$TMP/case-L-03-after-agent-dropped/agents-after.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-03-after-agent-dropped/agents-after.json'"
  broken_case "L-03" "after-prompt-byte-mutated" \
    "jq '(.data[] | select(.id == \"sisyphus\") | .system) |= (.[0:8] + \"XX\" + .[10:])' '$TMP/case-L-03-after-prompt-byte-mutated/agents-after.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-03-after-prompt-byte-mutated/agents-after.json'"
  broken_case "L-03" "after-capture-missing" \
    "jq 'del(.agentsAfterFile)' '$TMP/case-L-03-after-capture-missing/manifest.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-03-after-capture-missing/manifest.json'"

  # L-04 FAIL cases: a baseline plugin tool dropped from the capture, and a
  # JSON Schema drift on a registered tool.
  broken_case "L-04" "tool-dropped" \
    "jq -c 'if has(\"tools\") and (.tools | type) == \"array\" then .tools |= map(select(.name != \"skill\")) else . end' '$TMP/case-L-04-tool-dropped/req-a/requests.jsonl' > '$TMP/x.jsonl' && mv '$TMP/x.jsonl' '$TMP/case-L-04-tool-dropped/req-a/requests.jsonl'"
  broken_case "L-04" "schema-drift" \
    "jq -c 'if has(\"tools\") and (.tools | type) == \"array\" then .tools |= map(if .name == \"grep\" then .parameters.type = \"string\" else . end) else . end' '$TMP/case-L-04-schema-drift/req-a/requests.jsonl' > '$TMP/x.jsonl' && mv '$TMP/x.jsonl' '$TMP/case-L-04-schema-drift/req-a/requests.jsonl'"

  # L-06 FAIL case: an expected plugin command missing from GET /api/command.
  broken_case "L-06" "command-dropped" \
    "jq -c '.data |= map(select(.name != \"goal\"))' '$TMP/case-L-06-command-dropped/command.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-06-command-dropped/command.json'"

  # L-10 FAIL cases (post phase): the function_call gone, and a result text
  # that is not the V1-shaped grep output.
  broken_case "L-10" "call-missing" \
    "jq -c '.input |= map(select(.type != \"function_call\"))' '$TMP/case-L-10-call-missing/req-d/requests.jsonl' > '$TMP/x.jsonl' && mv '$TMP/x.jsonl' '$TMP/case-L-10-call-missing/req-d/requests.jsonl'" 1
  broken_case "L-10" "output-text-drift" \
    "jq -c '(.input[] | select(.type == \"function_call_output\") | .output) |= \"unrelated text\"' '$TMP/case-L-10-output-text-drift/req-d/requests.jsonl' > '$TMP/x.jsonl' && mv '$TMP/x.jsonl' '$TMP/case-L-10-output-text-drift/req-d/requests.jsonl'" 1

  # L-16 FAIL cases (post phase): the disabled probe visible in the after
  # capture, the control tool gone, and the after scenario missing entirely.
  broken_case "L-16" "after-disabled-visible" \
    "jq -c '.tools += [{type: \"function\", name: \"look_at\"}]' '$TMP/case-L-16-after-disabled-visible/req-e/requests.jsonl' > '$TMP/x.jsonl' && mv '$TMP/x.jsonl' '$TMP/case-L-16-after-disabled-visible/req-e/requests.jsonl'" 1
  broken_case "L-16" "after-control-missing" \
    "jq -c '.tools |= map(select(.name != \"grep\"))' '$TMP/case-L-16-after-control-missing/req-e/requests.jsonl' > '$TMP/x.jsonl' && mv '$TMP/x.jsonl' '$TMP/case-L-16-after-control-missing/req-e/requests.jsonl'" 1
  broken_case "L-16" "after-scenario-missing" \
    "jq 'del(.scenarios.e)' '$TMP/case-L-16-after-scenario-missing/post-manifest.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-16-after-scenario-missing/post-manifest.json'" 1

  broken_case "L-09" "read-tag-missing" \
    "oqa_st_write_ctx_b_notag '$TMP/case-L-09-read-tag-missing'"
  broken_case "L-09" "guard-text-missing" \
    "oqa_st_write_ctx_c_plain '$TMP/case-L-09-guard-text-missing'"
  broken_case "L-09" "file-content-leak-via-error-text" \
    "oqa_st_write_ctx_c_leak '$TMP/case-L-09-file-content-leak-via-error-text'"
  broken_case "L-09" "cat-executed-completed" \
    "oqa_st_write_ctx_c_executed '$TMP/case-L-09-cat-executed-completed'"
  broken_case "L-09" "file-content-missing" \
    "jq 'del(.scenarios.c.fileContent)' '$TMP/case-L-09-file-content-missing/manifest.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-09-file-content-missing/manifest.json'"
  broken_case "L-11" "stats-line-missing" \
    "oqa_st_del_stats_lines '$TMP/case-L-11-stats-line-missing/serve.out'" 1
  broken_case "L-11" "translated-zero" \
    "oqa_st_set_stats '$TMP/case-L-11-translated-zero/serve.out' '$TMP/case-L-11-translated-zero/proj-a' 42 0 10 2 11 0" 1
  broken_case "L-20" "activation-over-budget" \
    "jq '.pluginFirstSeenEpochMs = .serverStartEpochMs + 61000' '$TMP/case-L-20-activation-over-budget/manifest.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-20-activation-over-budget/manifest.json'"
  broken_case "L-21" "host-unsupported" \
    "printf '%s\n' '[opencode-v2] host unsupported floor 2.3.9' >> '$TMP/case-L-21-host-unsupported/serve.out'"
  broken_case "L-22" "engine-count-mismatch" \
    "sed -i '0,/engine started/{/engine started/d}' '$TMP/case-L-22-engine-count-mismatch/serve.out'"
  broken_case "L-24" "no-fetch-worthy" \
    "grep -v -E 'tool.called|step.started' '$TMP/case-L-24-no-fetch-worthy/events-b.sse' > '$TMP/x.sse' && mv '$TMP/x.sse' '$TMP/case-L-24-no-fetch-worthy/events-b.sse'"
  broken_case "L-24" "stats-line-missing" \
    "oqa_st_del_stats_lines '$TMP/case-L-24-stats-line-missing/serve.out'" 1
  broken_case "L-24" "bound-violated" \
    "oqa_st_set_stats '$TMP/case-L-24-bound-violated/serve.out' '$TMP/case-L-24-bound-violated/proj-a' 42 40 10 2 999 0" 1

  # L-05 FAIL case: a tier-1 server missing from both GET /api/mcp and the
  # host log; the lsp_status tools/list half runs in every case against the
  # configured lsp MCP entry point.
  broken_case "L-05" "lsp-server-missing" \
    "jq '.data |= map(select(.name != \"lsp\"))' '$TMP/case-L-05-lsp-server-missing/mcp.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-05-lsp-server-missing/mcp.json' && sed -i '/server=lsp /d' '$TMP/case-L-05-lsp-server-missing/host.log'"

  # L-23 FAIL cases: the token value leaks into serve.out, and the two
  # vacuous-pass guards (missing token file, missing allowlist entry).
  broken_case "L-23" "token-in-serve-out" \
    "printf '%s\n' 'probe env {OQA_SECRET_TOKEN: st9UBq7wXk2Rm4Zq}' >> '$TMP/case-L-23-token-in-serve-out/serve.out'"
  broken_case "L-23" "token-file-missing" \
    "jq 'del(.secretTokenFile)' '$TMP/case-L-23-token-file-missing/manifest.json' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-23-token-file-missing/manifest.json'"
  broken_case "L-23" "allowlist-missing" \
    "jq 'del(.\"[opencode]\".\"mcp_env_allowlist\")' '$TMP/case-L-23-allowlist-missing/omo.jsonc' > '$TMP/x.json' && mv '$TMP/x.json' '$TMP/case-L-23-allowlist-missing/omo.jsonc'"

  # 4. L-15 broken post phases: sandbox still exists, and a real leak row.
  local dir="$TMP/case-L-15-sandbox"
  cp -r "$good" "$dir"; rm -rf "$dir/out-live" "$dir/out"
  rebase_case "$dir" "$good" "$dir"
  jq --arg sandbox "$dir/sandbox-gone-kept" '.sandboxPath = $sandbox' \
    "$dir/post-manifest.json" > "$dir/pm.tmp" && mv "$dir/pm.tmp" "$dir/post-manifest.json"
  start_stub "$dir" || { oqa_st_fail "L-15 sandbox: stub did not start"; return 1; }
  run_runner "$dir" "$dir/post-manifest.json" "$dir/out" "--post" || true
  expect_row "$dir/out/results.json" "L-15" "false" "L-15 sandbox still exists"

  dir="$TMP/case-L-15-leak"
  cp -r "$good" "$dir"; rm -rf "$dir/out-live" "$dir/out"
  rebase_case "$dir" "$good" "$dir"
  jq --arg d "$dir/sandbox-gone/leaked-session" '.isolation.leakedSessionDirectories = [$d]' \
    "$dir/post-manifest.json" > "$dir/pm.tmp" && mv "$dir/pm.tmp" "$dir/post-manifest.json"
  start_stub "$dir" || { oqa_st_fail "L-15 leak: stub did not start"; return 1; }
  run_runner "$dir" "$dir/post-manifest.json" "$dir/out" "--post" || true
  expect_row "$dir/out/results.json" "L-15" "false" "L-15 real leak row"

  # 4b. L-15 absent-opencode post phase: no system opencode on the runner,
  # version clause not applicable, leak clauses unchanged -> PASS with the
  # truthful evidence line.
  dir="$TMP/case-L-15-absent"
  cp -r "$good" "$dir"; rm -rf "$dir/out-live" "$dir/out"
  rebase_case "$dir" "$good" "$dir"
  jq '.isolation.systemOpencode = "absent" | .isolation.systemVersionBefore = null | .isolation.systemVersionAfter = null' \
    "$dir/post-manifest.json" > "$dir/pm.tmp" && mv "$dir/pm.tmp" "$dir/post-manifest.json"
  start_stub "$dir" || { oqa_st_fail "L-15 absent: stub did not start"; return 1; }
  run_runner "$dir" "$dir/post-manifest.json" "$dir/out" "--post" || true
  expect_row "$dir/out/results.json" "L-15" "true" "L-15 absent system opencode"
  if grep -qF 'system opencode: absent on this runner (version clause not applicable)' "$dir/out/L-15.txt" 2>/dev/null; then
    oqa_st_pass "L-15 absent: evidence states the version clause is not applicable"
  else
    oqa_st_fail "L-15 absent: evidence line missing from $dir/out/L-15.txt"
  fi

  # 4c. L-15 version-changed post phase: system opencode present with
  # unequal versions must still FAIL (the present-path branch is untouched).
  dir="$TMP/case-L-15-version-changed"
  cp -r "$good" "$dir"; rm -rf "$dir/out-live" "$dir/out"
  rebase_case "$dir" "$good" "$dir"
  jq '.isolation.systemOpencode = "present" | .isolation.systemVersionAfter = "2.4.1"' \
    "$dir/post-manifest.json" > "$dir/pm.tmp" && mv "$dir/pm.tmp" "$dir/post-manifest.json"
  start_stub "$dir" || { oqa_st_fail "L-15 version-changed: stub did not start"; return 1; }
  run_runner "$dir" "$dir/post-manifest.json" "$dir/out" "--post" || true
  expect_row "$dir/out/results.json" "L-15" "false" "L-15 version changed"

  # 5. L-22 process-wide stream: STOP verdict
  dir="$TMP/case-L-22-stop"
  cp -r "$good" "$dir"; rm -rf "$dir/out-live" "$dir/out"
  rebase_case "$dir" "$good" "$dir"
  printf '%s\n' "[opencode-v2] [v2-events] session.renamed merged the title of ses_stub_locb into the session info registry" >> "$dir/serve.out"
  start_stub "$dir" || { oqa_st_fail "L-22 stop: stub did not start"; return 1; }
  run_runner "$dir" "$dir/manifest.json" "$dir/out" || true
  expect_row "$dir/out/results.json" "L-22" "stop" "process-wide stream"

  # 6. driver-level tests: verdict table, strict gate, L-18 verdict, bun guard
  driver_tests "$good"

  if [ "$FAILS" -eq 0 ]; then
    oqa_st_pass "v2-parity-live self-test"
    return 0
  fi
  oqa_st_fail "v2-parity-live self-test had $FAILS failure(s)"
  return 1
}

# Driver tests: source v2-parity-live.sh in import mode (no OC2 dependency,
# no trap overwrite) and exercise the verdict/strict/L-18/bun-guard logic.
# The driver shares the FAILS counter with this shell, so the driver tests
# track their own counter and the shared FAILS is restored afterwards.
driver_tests() {
  local good="$1" self_fails=$FAILS driver_fails=0 out rc
  bad() { printf 'FAIL: %s\n' "$*" >&2; driver_fails=$((driver_fails + 1)); }
  FAILS=0
  OQA_PL_IMPORT_FOR_TEST=1 . "$SCRIPT_DIR/../v2-parity-live.sh"

  # 6a. truthful final line: open rows present -> no "every executed live
  # row passed" claim; every open row of wave <= N named with its owner.
  mkdir -p "$TMP/dt"
  jq -n '[{"row":"L-01","wave":2,"pass":true,"summary":"x"},
           {"row":"L-08","wave":2,"pass":"partial","owner":"agent registration; re-proven by IS-5","summary":"x"},
           {"row":"L-18","wave":2,"pass":"pending","owner":"v2-v1-regression.sh (stays pending with --skip-v1)","summary":"x"},
           {"row":"L-22","wave":2,"pass":"stop","owner":"per-location event stream isolation (recorded limit; re-proven when the isolation lands)","summary":"x"},
           {"row":"L-03","wave":3,"pass":"pending","owner":"lands with wave 3; the runner wave 2 does not execute it yet","summary":"x"}]' \
    > "$TMP/dt/results.json"
  EV_LIVE="$TMP/dt" WAVE=2 STRICT=0
  out="$(oqa_pl_print_table)"; rc=$?
  open="$(printf '%s' "$out" | grep '^OPEN ROWS REMAIN' || true)"
  if [ "$rc" -eq 0 ] && printf '%s' "$open" | grep -qF 'OPEN ROWS REMAIN (wave <= 2)' \
     && printf '%s' "$out" | grep -qF 'partial L-08 owner: agent registration; re-proven by IS-5' \
     && printf '%s' "$out" | grep -qF 'pending L-18 owner: v2-v1-regression.sh' \
     && printf '%s' "$out" | grep -qF 'stop L-22 owner: per-location event stream isolation' \
     && ! printf '%s' "$open" | grep -qF 'L-03' \
     && ! printf '%s' "$out" | grep -qF 'every executed live row passed'; then
    oqa_st_pass "driver: final line names open rows with owners and never claims all passed"
  else
    bad "driver: final line wrong for the open-rows table (rc=$rc)"; driver_fails=$((driver_fails + 1))
  fi

  # 6b. truthful final line: no open rows -> the all-passed claim.
  jq -n '[{"row":"L-01","wave":2,"pass":true,"summary":"x"},{"row":"L-24","wave":2,"pass":true,"summary":"x"}]' \
    > "$TMP/dt/results.json"
  out="$(oqa_pl_print_table)"; rc=$?
  if [ "$rc" -eq 0 ] && printf '%s' "$out" | grep -qF 'PASS: every executed live row passed'; then
    oqa_st_pass "driver: clean table prints the every-row-passed claim"
  else
    bad "driver: clean table missing the every-row-passed claim (rc=$rc)"; driver_fails=$((driver_fails + 1))
  fi

  # 6c. strict gate: open wave<=N rows fail under --strict only.
  jq -n '[{"row":"L-08","wave":2,"pass":"partial","owner":"o","summary":"x"}]' > "$TMP/dt/results.json"
  EV_LIVE="$TMP/dt" WAVE=2 STRICT=1
  if oqa_pl_strict_gate; then
    bad "driver: strict gate passed despite an open wave-2 row"; driver_fails=$((driver_fails + 1))
  else
    oqa_st_pass "driver: strict gate fails on an open wave-2 row"
  fi
  STRICT=0
  if oqa_pl_strict_gate; then
    oqa_st_pass "driver: non-strict gate tolerates open rows"
  else
    bad "driver: non-strict gate failed on open rows"; driver_fails=$((driver_fails + 1))
  fi
  jq -n '[{"row":"L-08","wave":2,"pass":true,"summary":"x"}]' > "$TMP/dt/results.json"
  STRICT=1
  if oqa_pl_strict_gate; then
    oqa_st_pass "driver: strict gate passes with no open rows"
  else
    bad "driver: strict gate failed on a clean table"; driver_fails=$((driver_fails + 1))
  fi

  # 6d. L-18 verdict write-back into results.json.
  mkdir -p "$TMP/dt2"
  jq -n '[{"row":"L-18","wave":2,"pass":"pending","owner":"v2-v1-regression.sh","summary":"pending","evidence":"e"}]' \
    > "$TMP/dt2/results.json"
  printf 'PASS: tui\nL-18 PASS: V1 regression on system OpenCode (agents ok, tools ok, v2 marker absent, tui ok)\n' > "$TMP/dt2/v1-regression.out"
  EV_LIVE="$TMP/dt2" oqa_pl_apply_v1_verdict "$TMP/dt2/v1-regression.out"
  if [ "$(jq -r '.[] | select(.row == "L-18") | .pass' "$TMP/dt2/results.json")" = "true" ] \
     && [ "$(jq -r '.[] | select(.row == "L-18") | .evidence' "$TMP/dt2/results.json")" = "$TMP/dt2/v1-regression.out" ]; then
    oqa_st_pass "driver: L-18 PASS verdict written into results.json"
  else
    bad "driver: L-18 PASS verdict not applied"; driver_fails=$((driver_fails + 1))
  fi
  printf 'L-18 FAIL: V1 regression on system OpenCode (agents DRIFTED, tools ok, v2 marker absent, tui ok)\n' > "$TMP/dt2/v1-regression.out"
  EV_LIVE="$TMP/dt2" oqa_pl_apply_v1_verdict "$TMP/dt2/v1-regression.out"
  if [ "$(jq -r '.[] | select(.row == "L-18") | .pass' "$TMP/dt2/results.json")" = "false" ]; then
    oqa_st_pass "driver: L-18 FAIL verdict written into results.json"
  else
    bad "driver: L-18 FAIL verdict not applied"; driver_fails=$((driver_fails + 1))
  fi

  # 6d-bis. L-17 verdict write-back into results.json (mirror of 6d).
  mkdir -p "$TMP/dt3"
  jq -n '[{"row":"L-17","wave":5,"pass":"pending","owner":"v2-tui-smoke.sh (stays pending with --skip-tui)","summary":"pending","evidence":"e"}]' \
    > "$TMP/dt3/results.json"
  printf 'PASS: x\nL-17 (PASS): v2 TUI smoke under tmux (markers ok)\n' > "$TMP/dt3/tui-smoke-l17.out"
  EV_LIVE="$TMP/dt3" oqa_pl_apply_tui_verdict "$TMP/dt3/tui-smoke-l17.out"
  if [ "$(jq -r '.[] | select(.row == "L-17") | .pass' "$TMP/dt3/results.json")" = "true" ] \
     && [ "$(jq -r '.[] | select(.row == "L-17") | .evidence' "$TMP/dt3/results.json")" = "$TMP/dt3/tui-smoke-l17.out" ]; then
    oqa_st_pass "driver: L-17 PASS verdict written into results.json"
  else
    bad "driver: L-17 PASS verdict not applied"; driver_fails=$((driver_fails + 1))
  fi
  printf 'L-17 (FAIL): v2 TUI smoke under tmux (markers missing, pane roster row missing)\n' > "$TMP/dt3/tui-smoke-l17.out"
  EV_LIVE="$TMP/dt3" oqa_pl_apply_tui_verdict "$TMP/dt3/tui-smoke-l17.out"
  if [ "$(jq -r '.[] | select(.row == "L-17") | .pass' "$TMP/dt3/results.json")" = "false" ]; then
    oqa_st_pass "driver: L-17 FAIL verdict written into results.json"
  else
    bad "driver: L-17 FAIL verdict not applied"; driver_fails=$((driver_fails + 1))
  fi
  printf 'no verdict line here\n' > "$TMP/dt3/tui-smoke-l17.out"
  EV_LIVE="$TMP/dt3" oqa_pl_apply_tui_verdict "$TMP/dt3/tui-smoke-l17.out" || true
  if [ "$(jq -r '.[] | select(.row == "L-17") | .pass' "$TMP/dt3/results.json")" = "false" ]; then
    oqa_st_pass "driver: a missing L-17 verdict line leaves the row untouched (stays pending)"
  else
    bad "driver: missing-verdict case mutated the L-17 row"; driver_fails=$((driver_fails + 1))
  fi

  # 6d-ter. L-19 verdict write-back into results.json (mirror of 6d-bis).
  mkdir -p "$TMP/dt4"
  jq -n '[{"row":"L-19","wave":6,"pass":"pending","owner":"v2-installed-package-smoke.sh (stays pending with --skip-installed)","summary":"pending","evidence":"e"}]' \
    > "$TMP/dt4/results.json"
  printf 'PASS: x\nL-19 (PASS): installed-package smoke (probe ok, active ok, v1 ok)\n' > "$TMP/dt4/installed-package-l19.out"
  EV_LIVE="$TMP/dt4" oqa_pl_apply_installed_verdict "$TMP/dt4/installed-package-l19.out"
  if [ "$(jq -r '.[] | select(.row == "L-19") | .pass' "$TMP/dt4/results.json")" = "true" ] \
     && [ "$(jq -r '.[] | select(.row == "L-19") | .evidence' "$TMP/dt4/results.json")" = "$TMP/dt4/installed-package-l19.out" ]; then
    oqa_st_pass "driver: L-19 PASS verdict written into results.json"
  else
    bad "driver: L-19 PASS verdict not applied"; driver_fails=$((driver_fails + 1))
  fi
  printf 'L-19 (FAIL): installed-package smoke (probe ok, active MISSING, v1 ok)\n' > "$TMP/dt4/installed-package-l19.out"
  EV_LIVE="$TMP/dt4" oqa_pl_apply_installed_verdict "$TMP/dt4/installed-package-l19.out"
  if [ "$(jq -r '.[] | select(.row == "L-19") | .pass' "$TMP/dt4/results.json")" = "false" ]; then
    oqa_st_pass "driver: L-19 FAIL verdict written into results.json"
  else
    bad "driver: L-19 FAIL verdict not applied"; driver_fails=$((driver_fails + 1))
  fi
  printf 'no verdict line here\n' > "$TMP/dt4/installed-package-l19.out"
  EV_LIVE="$TMP/dt4" oqa_pl_apply_installed_verdict "$TMP/dt4/installed-package-l19.out" || true
  if [ "$(jq -r '.[] | select(.row == "L-19") | .pass' "$TMP/dt4/results.json")" = "false" ]; then
    oqa_st_pass "driver: a missing L-19 verdict line leaves the row untouched (stays pending)"
  else
    bad "driver: missing-verdict case mutated the L-19 row"; driver_fails=$((driver_fails + 1))
  fi

  # 6e. bun/ junk guard: FAIL only when bun/ appeared and was absent before.
  mkdir -p "$TMP/dtrepo"
  REPO_ROOT="$TMP/dtrepo" REPO_BUN_DIR_BEFORE="0"
  if oqa_pl_bun_junk_check; then
    oqa_st_pass "driver: no bun/ junk when the directory is absent"
  else
    bad "driver: bun guard tripped without junk"; driver_fails=$((driver_fails + 1))
  fi
  mkdir -p "$TMP/dtrepo/bun"
  if oqa_pl_bun_junk_check > /dev/null 2>&1; then
    oqa_st_fail "driver: bun guard missed the appeared bun/ directory"; driver_fails=$((driver_fails + 1))
  else
    oqa_st_pass "driver: bun guard FAILs when bun/ appeared during the run"
  fi
  REPO_BUN_DIR_BEFORE="1"
  if oqa_pl_bun_junk_check; then
    oqa_st_pass "driver: pre-existing bun/ does not trip the guard"
  else
    bad "driver: bun guard tripped on a pre-existing bun/"; driver_fails=$((driver_fails + 1))
  fi
  REPO_ROOT="$(cd "$SCRIPT_DIR/../../../../.." && pwd)"

  # 6f. plugin reload for the stats lines: the line appears after step 1
  # (config rewrite), after step 2 (bundle touch), and never (FAIL). The
  # append jobs are waited on by PID: a bare wait would also wait for the
  # still-running stub server of the last runner case.
  local rdir="$TMP/dtreload" stats_line fails_before marker app_pid
  mkdir -p "$rdir"
  EV_LIVE="$rdir"
  stats_line='[opencode-v2] event stats {"directory":"/probe","eventsSeen":1,"translated":1,"fetchWorthy":1,"coalesceBatches":0,"contextFetches":1,"contextFetchFailures":0}'
  OQA_PL_PLUGIN_BUNDLE="$rdir/fake-dist.js"
  OQA_PL_RELOAD_POLL_SECS=2
  touch -t 202001010000 "$rdir/fake-dist.js"

  printf 'server listening\n' > "$rdir/serve.out"
  rm -f "$rdir/cfg.json" "$rdir/stats-lines.txt"
  ( sleep 0.5; printf '%s\n' "$stats_line" >> "$rdir/serve.out" ) &
  app_pid=$!
  if oqa_pl_reload_for_stats "$rdir/serve.out" "$rdir/cfg.json" '{"model":"openai/gpt-fake"}'; then
    if grep -q 'reload_probe' "$rdir/cfg.json" && grep -qF 'event stats' "$rdir/stats-lines.txt"; then
      oqa_st_pass "driver: reload trigger finds the stats line after the config rewrite (step 1)"
    else
      bad "driver: reload step 1 passed but the probe config or the stats copy is wrong"
      driver_fails=$((driver_fails + 1))
    fi
  else
    bad "driver: reload trigger failed although the line appeared after step 1"
    driver_fails=$((driver_fails + 1))
  fi
  wait "$app_pid" 2>/dev/null || true

  printf 'server listening\n' > "$rdir/serve.out"
  marker="$rdir/step2.marker"
  touch "$marker"
  ( sleep 3; printf '%s\n' "$stats_line" >> "$rdir/serve.out" ) &
  app_pid=$!
  if oqa_pl_reload_for_stats "$rdir/serve.out" "$rdir/cfg.json" '{"model":"openai/gpt-fake"}' \
     && [ "$rdir/fake-dist.js" -nt "$marker" ]; then
    oqa_st_pass "driver: reload trigger falls back to the bundle touch and finds the line (step 2)"
  else
    bad "driver: reload step 2 (bundle touch) failed"
    driver_fails=$((driver_fails + 1))
  fi
  wait "$app_pid" 2>/dev/null || true

  printf 'server listening\n' > "$rdir/serve.out"
  fails_before=$FAILS
  if oqa_pl_reload_for_stats "$rdir/serve.out" "$rdir/cfg.json" '{"model":"openai/gpt-fake"}'; then
    bad "driver: reload trigger passed although no stats line ever appeared"
    driver_fails=$((driver_fails + 1))
  else
    if [ $((FAILS - fails_before)) -eq 1 ] && [ ! -s "$rdir/stats-lines.txt" ]; then
      oqa_st_pass "driver: reload trigger FAILs truthfully when no stats line ever appears"
    else
      bad "driver: reload never-case did not report the failure truthfully"
      driver_fails=$((driver_fails + 1))
    fi
  fi
  unset OQA_PL_PLUGIN_BUNDLE OQA_PL_RELOAD_POLL_SECS

  # 6f-bis. L-14 settle wait: the wait returns once the expected number of NEW
  # `mcp connected` lines land after the offset, and holds to its bound when
  # they never land. The landed case appends through a background node timer
  # (no sleep); the never case proves the bound through its elapsed time. The
  # bound is the OQA_PL_MCP_WAIT_SECS variable, shrunk for the self-test.
  local mdir mlog moffset m_pid m_start m_rc m_elapsed
  mkdir -p "$TMP/dtmcpwait"
  mdir="$TMP/dtmcpwait"
  mlog="$mdir/host.log"
  OQA_PL_MCP_WAIT_SECS=3
  printf 'level=INFO message="mcp connected" role=server\nlevel=INFO message="mcp connected" role=server\n' > "$mlog"
  moffset="$(awk 'END{print NR}' "$mlog")"
  node -e 'const fs=require("fs");setTimeout(()=>{for(let i=0;i<2;i++)fs.appendFileSync(process.argv[1],"level=INFO message=\"mcp connected\" role=server\n")},400)' "$mlog" &
  m_pid=$!
  m_rc=0; oqa_pl_wait_mcp_reconnected "$mlog" "$moffset" 2 || m_rc=$?
  wait "$m_pid" 2>/dev/null || true
  if [ "$m_rc" -eq 0 ] && [ "$(grep -c 'message="mcp connected"' "$mlog")" -eq 4 ]; then
    oqa_st_pass "driver: mcp wait returns once the expected new mcp connected lines land"
  else
    bad "driver: mcp wait did not return on the landed lines (rc=$m_rc)"
    driver_fails=$((driver_fails + 1))
  fi
  printf 'level=INFO message="server started" role=server\n' > "$mlog"
  m_start=$SECONDS
  m_rc=0; oqa_pl_wait_mcp_reconnected "$mlog" 1 2 || m_rc=$?
  m_elapsed=$((SECONDS - m_start))
  if [ "$m_rc" -ne 0 ] && [ "$m_elapsed" -ge 2 ] && [ "$m_elapsed" -le 8 ]; then
    oqa_st_pass "driver: mcp wait holds to its bound when the lines never land"
  else
    bad "driver: mcp wait never-case wrong (rc=$m_rc elapsed=${m_elapsed}s)"
    driver_fails=$((driver_fails + 1))
  fi
  unset OQA_PL_MCP_WAIT_SECS

  # 6g-bis. registration idle window (the PR #4 convergence pin, quiet-tail
  # rule): PASS on a quiet host, PASS when events only land in the first half
  # (one absorbed late host change), FAIL on an event in the last half, FAIL
  # on a reload-relevant plugin write in the last half. Every case asserts on
  # the message text AND on the saved digest (idle-window.txt) and capture
  # (idle-window.sse). The window length is shrunk for the self-test and the
  # endpoints are real SSE streams (a non-streaming response would end the
  # window instantly, the live phase streams /api/event).
  local idledir ev_port ev_pid app_pid fails_before out rc
  mkdir -p "$TMP/dtidle"
  idledir="$TMP/dtidle"
  EV_LIVE="$idledir"
  OQA_PL_IDLE_WINDOW_SECS=2
  # The SSE stubs record their pid here; start_sse afterEach-kills the
  # previous one and the EXIT trap kills the last one on any exit path.
  SSE_PIDFILE="$TMP/sse.pid"
  # SSE stub: sends each "type@seconds" event of the comma schedule once,
  # then heartbeats every 100 ms keep the stream open (a non-streaming
  # response would end the window instantly).
  sse_server() {
    node -e '
      const http = require("http");
      const port = Number(process.argv[1]);
      const sched = (process.argv[2] || "").split(",").filter(Boolean).map((s) => {
        const [type, at] = s.split("@");
        return { type, at: Number(at) * 1000 };
      });
      const srv = http.createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const timers = sched.map((ev) => setTimeout(
          () => res.write(`data: {"type":"${ev.type}","data":{"location":{"directory":"stub-loc"}}}\n\n`),
          ev.at,
        ));
        const hb = setInterval(() => res.write("data: {\"type\":\"heartbeat\"}\n\n"), 100);
        res.on("close", () => { timers.forEach(clearTimeout); clearInterval(hb); });
      });
      srv.listen(port, "127.0.0.1");
    ' "$1" "$2" &
  }
  wait_sse() {
    local port="$1" pid="$2" i
    for i in $(seq 1 20); do
      kill -0 "$pid" 2>/dev/null || return 1
      curl -s -m 1 -o /dev/null "http://127.0.0.1:$port/api/event" 2>/dev/null
      # rc 0 or 28 (the -m cutoff on an open stream) both prove the listener
      # is up; a refused connection retries.
      case "$?" in 0|28) return 0 ;; esac
      sleep 0.25
    done
    return 1
  }
  start_sse() {
    local port pid
    # afterEach for the previous case: kill the still-recorded stub before
    # starting the next one (covers early returns from a failing case).
    if [ -s "$SSE_PIDFILE" ]; then
      oqa_st_stop_sse_pid "$(cat "$SSE_PIDFILE" 2>/dev/null || true)"
      rm -f "$SSE_PIDFILE"
    fi
    port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()' 2>/dev/null || printf '41001')"
    sse_server "$port" "$1"
    pid=$!
    # The pid lands in the file before the readiness wait so the EXIT trap can
    # kill the stub even if this case fails mid-start.
    printf '%s\n' "$pid" > "$SSE_PIDFILE"
    wait_sse "$port" "$pid" || { oqa_st_stop_sse_pid "$pid"; rm -f "$SSE_PIDFILE"; return 1; }
    printf '%s %s\n' "$port" "$pid"
  }
  idle_run() {
    # File redirection, not command substitution: $() runs the pin in a
    # subshell and the shared FAILS increment of oqa_pl_fail would be lost.
    oqa_pl_idle_window_convergence "$1" "$2" "$3" > "$TMP/idle-msg.out" 2>&1
  }

  # case 1: quiet window -> PASS with 0/0 in both halves and a saved capture.
  printf '[ts] [opencode-v2] tool-registration: registered 14 plugin tools in 1ms\n' > "$idledir/plugin.log"
  read -r ev_port ev_pid < <(start_sse "") || { oqa_st_fail "idle case 1: stub did not start"; FAILS=$((FAILS + 1)); return 1; }
  fails_before=$FAILS
  idle_run "$idledir/plugin.log" "http://127.0.0.1:$ev_port/api/event" "stub-pass"; rc=$?
  out="$(cat "$TMP/idle-msg.out" 2>/dev/null || true)"
  if [ "$rc" -eq 0 ] && [ $((FAILS - fails_before)) -eq 0 ] \
     && printf '%s' "$out" | grep -qF 'registration idle window (2s): last 1s quiet' \
     && printf '%s' "$out" | grep -qF 'registration converged' \
     && [ -s "$idledir/idle-window.sse" ] \
     && grep -qF 'verdict=PASS' "$idledir/idle-window.txt" \
     && grep -qF 'events_last_half=0' "$idledir/idle-window.txt" \
     && grep -qF 'plugin_writes_last_half=0' "$idledir/idle-window.txt"; then
    oqa_st_pass "driver: idle window PASSes on a quiet host and saves the capture + digest"
  else
    bad "driver: idle window failed on a quiet host (rc=$rc out=$out)"
  fi
  oqa_st_stop_sse_pid "$ev_pid"

  # case 2: events only in the first half (one absorbed late host change) -> PASS.
  read -r ev_port ev_pid < <(start_sse "provider.updated@0.2,model.updated@0.4") || { oqa_st_fail "idle case 2: stub did not start"; FAILS=$((FAILS + 1)); return 1; }
  fails_before=$FAILS
  idle_run "$idledir/plugin.log" "http://127.0.0.1:$ev_port/api/event" "stub-pass"; rc=$?
  out="$(cat "$TMP/idle-msg.out" 2>/dev/null || true)"
  if [ "$rc" -eq 0 ] && [ $((FAILS - fails_before)) -eq 0 ] \
     && printf '%s' "$out" | grep -qF 'registration converged' \
     && grep -qF 'events_first_half=2' "$idledir/idle-window.txt" \
     && grep -qF 'events_last_half=0' "$idledir/idle-window.txt" \
     && grep -qF 'event ' "$idledir/idle-window.txt" \
     && grep -qF 'provider.updated' "$idledir/idle-window.txt" \
     && grep -qF 'stub-loc' "$idledir/idle-window.txt"; then
    oqa_st_pass "driver: idle window PASSes when events only land in the first half (digest names type + location)"
  else
    bad "driver: idle window failed on a first-half-only event burst (rc=$rc out=$out)"
  fi
  oqa_st_stop_sse_pid "$ev_pid"

  # case 3: one counted event in the last half -> FAIL with the digest naming it.
  read -r ev_port ev_pid < <(start_sse "command.updated@1.4") || { oqa_st_fail "idle case 3: stub did not start"; FAILS=$((FAILS + 1)); return 1; }
  fails_before=$FAILS
  idle_run "$idledir/plugin.log" "http://127.0.0.1:$ev_port/api/event" "stub-pass"; rc=$?
  out="$(cat "$TMP/idle-msg.out" 2>/dev/null || true)"
  if [ "$rc" -ne 0 ] && [ $((FAILS - fails_before)) -eq 1 ] \
     && printf '%s' "$out" | grep -qF 'registration idle window (2s): last 1s not quiet' \
     && printf '%s' "$out" | grep -qF '(events first half: 0, last half: 1; plugin writes first half: 0, last half: 0)' \
     && printf '%s' "$out" | grep -qF 'registration did not converge' \
     && grep -qF 'verdict=FAIL' "$idledir/idle-window.txt" \
     && grep -qF 'events_last_half=1' "$idledir/idle-window.txt" \
     && grep -qF 'command.updated' "$idledir/idle-window.txt" \
     && [ -s "$idledir/idle-window.sse" ]; then
    oqa_st_pass "driver: idle window FAILs truthfully on a last-half event and the digest names it"
  else
    bad "driver: idle window events-case did not fail truthfully (rc=$rc out=$out)"
  fi
  oqa_st_stop_sse_pid "$ev_pid"

  # case 4: one reload-relevant plugin write in the last half -> FAIL and the
  # digest quotes the gained line.
  read -r ev_port ev_pid < <(start_sse "") || { oqa_st_fail "idle case 4: stub did not start"; FAILS=$((FAILS + 1)); return 1; }
  printf 'seed\n' > "$idledir/plugin.log"
  ( sleep 1.3; printf '[%s] [opencode-v2] tool-registration: registered 14 plugin tools in 1ms\n' "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)" >> "$idledir/plugin.log" ) &
  app_pid=$!
  fails_before=$FAILS
  idle_run "$idledir/plugin.log" "http://127.0.0.1:$ev_port/api/event" "stub-pass"; rc=$?
  out="$(cat "$TMP/idle-msg.out" 2>/dev/null || true)"
  wait "$app_pid" 2>/dev/null || true
  if [ "$rc" -ne 0 ] && [ $((FAILS - fails_before)) -eq 1 ] \
     && printf '%s' "$out" | grep -qF '(events first half: 0, last half: 0; plugin writes first half: 0, last half: 1)' \
     && printf '%s' "$out" | grep -qF 'registration did not converge' \
     && grep -qF 'verdict=FAIL' "$idledir/idle-window.txt" \
     && grep -qF 'plugin_writes_last_half=1' "$idledir/idle-window.txt" \
     && grep -qF 'tool-registration: registered' "$idledir/idle-window.txt"; then
    oqa_st_pass "driver: idle window FAILs truthfully on a last-half plugin write and the digest quotes the line"
  else
    bad "driver: idle window write-case did not fail truthfully (rc=$rc out=$out)"
  fi
  oqa_st_stop_sse_pid "$ev_pid"
  unset OQA_PL_IDLE_WINDOW_SECS EV_LIVE

  # 6g-quater. registration steady window (the PR #4 post-activation pin):
  # PASS on a stable host log + quiet stream, FAIL on a counted *.updated
  # event in the window, FAIL on a reload-relevant plugin write gained in the
  # window, and the MCP-connect precondition is recorded (not gating) when the
  # host log carries no connected line. The grace/wait knobs shrink for the
  # self-test; the endpoints are real SSE streams.
  local steadir
  mkdir -p "$TMP/dtsteady"
  steadir="$TMP/dtsteady"
  EV_LIVE="$steadir"
  OQA_PL_STEADY_WINDOW_SECS=2
  OQA_PL_STEADY_WAIT_SECS=3
  OQA_PL_STEADY_GRACE_TICKS=1
  printf '%s\n' \
    'timestamp=stub level=INFO message="mcp connected" server=lsp tools=9 role=server' \
    > "$steadir/host.log"
  steady_run() {
    oqa_pl_steady_window_quiet "$1" "$steadir/host.log" "$2" "stub-pass" > "$TMP/steady-msg.out" 2>&1
  }

  # case 1: quiet stream -> PASS with the saved capture + digest.
  printf 'seed\n' > "$steadir/plugin.log"
  read -r ev_port ev_pid < <(start_sse "") || { oqa_st_fail "steady case 1: stub did not start"; FAILS=$((FAILS + 1)); return 1; }
  fails_before=$FAILS
  steady_run "$steadir/plugin.log" "http://127.0.0.1:$ev_port/api/event"; rc=$?
  out="$(cat "$TMP/steady-msg.out" 2>/dev/null || true)"
  if [ "$rc" -eq 0 ] && [ $((FAILS - fails_before)) -eq 0 ] \
    && printf '%s' "$out" | grep -qF 'zero *.updated events, zero reload writes' \
    && printf '%s' "$out" | grep -qF 'registration steady' \
    && [ -s "$steadir/steady-window.sse" ] \
    && grep -qF 'verdict=PASS' "$steadir/steady-window.txt" \
    && grep -qF 'events_in_window=0' "$steadir/steady-window.txt" \
    && grep -qF 'plugin_reload_writes=0' "$steadir/steady-window.txt" \
    && grep -qF 'mcp_connected_stable=1' "$steadir/steady-window.txt"; then
    oqa_st_pass "driver: steady window PASSes on a quiet host with MCP connected and saves the capture + digest"
  else
    bad "driver: steady window failed on a quiet host (rc=$rc out=$out)"
  fi
  oqa_st_stop_sse_pid "$ev_pid"

  # case 2: one counted event in the window -> FAIL, the digest names it.
  read -r ev_port ev_pid < <(start_sse "provider.updated@0.4") || { oqa_st_fail "steady case 2: stub did not start"; FAILS=$((FAILS + 1)); return 1; }
  fails_before=$FAILS
  steady_run "$steadir/plugin.log" "http://127.0.0.1:$ev_port/api/event"; rc=$?
  out="$(cat "$TMP/steady-msg.out" 2>/dev/null || true)"
  if [ "$rc" -ne 0 ] && [ $((FAILS - fails_before)) -eq 1 ] \
    && printf '%s' "$out" | grep -qF 'events=1 reload writes=0' \
    && printf '%s' "$out" | grep -qF 'registration reloaded after activation' \
    && grep -qF 'verdict=FAIL' "$steadir/steady-window.txt" \
    && grep -qF 'events_in_window=1' "$steadir/steady-window.txt" \
    && grep -qF 'provider.updated' "$steadir/steady-window.txt" \
    && [ -s "$steadir/steady-window.sse" ]; then
    oqa_st_pass "driver: steady window FAILs truthfully on a post-activation event and the digest names it"
  else
    bad "driver: steady window event-case did not fail truthfully (rc=$rc out=$out)"
  fi
  oqa_st_stop_sse_pid "$ev_pid"

  # case 3: a reload-relevant plugin write gained in the window -> FAIL.
  read -r ev_port ev_pid < <(start_sse "") || { oqa_st_fail "steady case 3: stub did not start"; FAILS=$((FAILS + 1)); return 1; }
  printf 'seed\n' > "$steadir/plugin.log"
  ( sleep 2.5; printf '[%s] [opencode-v2] agent-registration: replayed 17 agents: x\n' "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)" >> "$steadir/plugin.log" ) &
  app_pid=$!
  fails_before=$FAILS
  steady_run "$steadir/plugin.log" "http://127.0.0.1:$ev_port/api/event"; rc=$?
  out="$(cat "$TMP/steady-msg.out" 2>/dev/null || true)"
  wait "$app_pid" 2>/dev/null || true
  if [ "$rc" -ne 0 ] && [ $((FAILS - fails_before)) -eq 1 ] \
    && printf '%s' "$out" | grep -qF 'events=0 reload writes=1' \
    && grep -qF 'verdict=FAIL' "$steadir/steady-window.txt" \
    && grep -qF 'plugin_reload_writes=1' "$steadir/steady-window.txt" \
    && grep -qF 'agent-registration: replayed' "$steadir/steady-window.txt"; then
    oqa_st_pass "driver: steady window FAILs truthfully on a gained reload write and the digest quotes the line"
  else
    bad "driver: steady window write-case did not fail truthfully (rc=$rc out=$out)"
  fi
  oqa_st_stop_sse_pid "$ev_pid"

  # case 4: no mcp connected line at all -> the precondition is recorded as
  # not reached, the verdict still rides events and writes only.
  : > "$steadir/host.log"
  printf 'seed\n' > "$steadir/plugin.log"
  read -r ev_port ev_pid < <(start_sse "") || { oqa_st_fail "steady case 4: stub did not start"; FAILS=$((FAILS + 1)); return 1; }
  fails_before=$FAILS
  steady_run "$steadir/plugin.log" "http://127.0.0.1:$ev_port/api/event"; rc=$?
  out="$(cat "$TMP/steady-msg.out" 2>/dev/null || true)"
  if [ "$rc" -eq 0 ] && [ $((FAILS - fails_before)) -eq 0 ] \
    && grep -qF 'mcp_connected_stable=0' "$steadir/steady-window.txt" \
    && grep -qF 'mcp-connect stability not reached' "$TMP/steady-msg.out" \
    && grep -qF 'verdict=PASS' "$steadir/steady-window.txt"; then
    oqa_st_pass "driver: steady window records an unreachable MCP precondition without gating the verdict"
  else
    bad "driver: steady window precondition-case did not behave (rc=$rc out=$out)"
  fi
  oqa_st_stop_sse_pid "$ev_pid"
  rm -f "$SSE_PIDFILE"
  unset OQA_PL_STEADY_WINDOW_SECS OQA_PL_STEADY_WAIT_SECS OQA_PL_STEADY_GRACE_TICKS EV_LIVE

  # 6g-ter. V1 baseline recapture: with the switch the driver invokes the
  # baseline capture (stubbed capture script, no V1 host needed) before the
  # sandbox; without the switch it never runs; a failing capture fails fast
  # with the capture log in the evidence dir.
  local recdir stub marker
  mkdir -p "$TMP/dtrecap"
  recdir="$TMP/dtrecap"
  stub="$recdir/fake-v1-baseline.sh"
  marker="$recdir/capture-ran.marker"
  printf '#!/usr/bin/env bash\ntouch "%s"\n' "$marker" > "$stub"
  EV_LIVE="$recdir"
  OQA_PL_V1_BASELINE_SCRIPT="$stub"
  RECAPTURE_V1_BASELINE=0
  if oqa_pl_recapture_v1_baseline && [ ! -f "$marker" ]; then
    oqa_st_pass "driver: baseline recapture never runs without the switch"
  else
    bad "driver: baseline recapture ran without the switch or failed while off"
    driver_fails=$((driver_fails + 1))
  fi
  RECAPTURE_V1_BASELINE=1
  if oqa_pl_recapture_v1_baseline 2> "$recdir/driver-line.log" \
     && [ -f "$marker" ] && grep -qF 'V1 host' "$recdir/driver-line.log"; then
    oqa_st_pass "driver: baseline recapture runs with the switch and names the pinned host version"
  else
    bad "driver: baseline recapture did not run with the switch or missed the host version line"
    driver_fails=$((driver_fails + 1))
  fi
  printf '#!/usr/bin/env bash\nprintf "boom: capture failed\\n" >&2\nexit 1\n' > "$stub"
  rm -f "$marker"
  fails_before=$FAILS
  if oqa_pl_recapture_v1_baseline; then
    bad "driver: baseline recapture passed despite a failing capture stub"
    driver_fails=$((driver_fails + 1))
  else
    if [ $((FAILS - fails_before)) -eq 1 ] && grep -qF 'boom: capture failed' "$recdir/v1-baseline-recapture.out"; then
      oqa_st_pass "driver: baseline recapture fails fast with the capture log on failure"
    else
      bad "driver: baseline recapture failure path was not truthful"
      driver_fails=$((driver_fails + 1))
    fi
  fi
  RECAPTURE_V1_BASELINE=0
  unset OQA_PL_V1_BASELINE_SCRIPT

  # 6j. build-log cleanup: a finished run removes the build log, a failed
  # build keeps it because the failure line names the log path. The file is
  # created exactly the way the driver creates it.
  local bl
  bl="$(mktemp -t oqa-v2-parity-build.XXXXXX.log)"
  WORK_BUILD_LOG="$bl"
  OQA_PL_BUILD_FAILED=0
  oqa_pl_buildlog_cleanup
  if [ ! -e "$bl" ]; then
    oqa_st_pass "driver: the exit cleanup removes the build log on a finished run"
  else
    bad "driver: build log left behind on a finished run"
    driver_fails=$((driver_fails + 1))
    rm -f "$bl"
  fi
  bl="$(mktemp -t oqa-v2-parity-build.XXXXXX.log)"
  WORK_BUILD_LOG="$bl"
  OQA_PL_BUILD_FAILED=1
  oqa_pl_buildlog_cleanup
  if [ -e "$bl" ]; then
    oqa_st_pass "driver: a failed build keeps its log because the failure line names it"
  else
    bad "driver: failed-build log was removed"
    driver_fails=$((driver_fails + 1))
  fi
  rm -f "$bl"
  OQA_PL_BUILD_FAILED=0
  WORK_BUILD_LOG=""

  FAILS=$((self_fails + driver_fails))
}

main
exit $?
