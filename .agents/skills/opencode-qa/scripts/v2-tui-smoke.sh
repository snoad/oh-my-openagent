#!/usr/bin/env bash
# v2-tui-smoke.sh - live row L-17 (plan task 40): the OpenCode 2 TUI smoke
# under tmux, isolated through lib/v2-sandbox.sh.
#
# Flow: sandbox (HOME + XDG_* + TMPDIR rewritten) -> plugin + provider config
# -> sandboxed serve -> wait /api/info 200 AND plugin active -> launch the
# sandboxed OC2 TUI inside a tmux session (attached with --server) -> wait
# for the composer render -> type a short text and press Enter to enter the
# session view (the sidebar exists only there; on the home screen the leader
# chord is inert and the palette never lists the sidebar command) -> wait
# for a plugin roster row, with a slot crash box checked first in every
# poll round and refused as a hard FAIL -> capture the pane -> open the
# console overlay through the command palette (ctrl+p, "toggle console") ->
# the plugin TUI markers become visible -> ctrl+s saves the console buffer
# to _console_<epoch>.log in the project dir -> assert the markers there ->
# quit (C-c C-c) -> tear the tmux session down -> real-DB leak check. Prints
# EXACTLY ONE verdict line:
#   L-17 (PASS): ...
#   L-17 (FAIL): ...
# Exit 0 only on PASS. The driver (v2-parity-live.sh) greps that line.
#
# Why the console dance: plugin console.warn does NOT reach process stderr
# inside the TUI (the host replaces global console with the OpenTUI console
# manager), so the registration markers of V2/tui/setup.ts,
# sidebar-roster.ts and btw-side-log.ts are observable only through the
# console overlay and its save-logs file. Details: lib/v2-tui-smoke-lib.sh.
#
# The roster module bails registered:false "state-unavailable" when its
# first omo.state read races the server, so the smoke attaches the TUI to an
# already-active sandboxed server instead of a cold background server.
#
# Waiting: the observable waits (the event greps and the pane loops) return
# the moment their observable lands; between polls and between keystrokes
# the script waits a bounded timer through `timeout` because the plan
# forbids the `sleep` command. Marker deadline: OQA_TUI2_DEADLINE_SECS
# (default 60); poll pace: OQA_TUI2_POLL_SECS (default 1).
#
# Self-test: `--self-test` drives a FAKE TUI command (a shell script that
# prints the marker lines on the pane, mounts the fake session view on Enter
# after typed text (the positive fake prints the roster rows, the crash fake
# prints a slot crash box), saves the console log on ctrl+s, and exits on
# ctrl+c) through the SAME detection path; the verdict comes from the same
# code path as a live run. `OQA_V2_TUI_FAKE=silent bash v2-tui-smoke.sh
# --self-test` runs the negative variant: the silent fake never prints the
# markers, so the run reports `L-17 (FAIL):` and exits non-zero (that
# non-zero exit is the expected, asserted outcome). `OQA_V2_TUI_FAKE=crash`
# is the second negative variant: the FAIL line names the crash text.
#
# Env:
#   OQA_V2_PLUGIN_DIR        plugin dir under test (default: the repo root)
#   OQA_TUI2_DEADLINE_SECS   marker deadline (default 60)
#   OQA_TUI2_POLL_SECS       seconds between poll rounds (default 1)
#   OQA_V2_TUI_FAKE=silent|crash   negative self-test variants
#   OQA_TUI2_EVIDENCE        when set, the pane capture lands at
#                            $OQA_TUI2_EVIDENCE/pane.txt
#
# System dependencies: bash, tmux, sqlite3, git, curl, jq, plus the OC2
# binary bootstrapped by v2-bootstrap.sh (sourced through lib/v2-sandbox.sh).

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
. "$SCRIPT_DIR/lib/v2-sandbox.sh"
. "$SCRIPT_DIR/lib/v2-tui-smoke-lib.sh"

TUI2_SETUP_MARKER='[opencode-v2:tui] setup {"supported":true'
TUI2_ROSTER_OK='[opencode-v2:tui] roster {"registered":true'
TUI2_ROSTER_BAD='[opencode-v2:tui] roster {"registered":false'
TUI2_BTW_OK='[opencode-v2:tui] btw-side {"registered":true'
TUI2_BTW_BAD='[opencode-v2:tui] btw-side {"registered":false'
# Names only the plugin roster prints (lowercase `<label> <model>` rows;
# matched case-insensitively). The host's own composer line names just the
# selected agent, so `sisyphus` would match without any roster, and the
# host sidebar prints session info, token usage and the MCP list
# (context7, grep_app, lsp, websearch), never these names.
TUI2_ROSTER_PANE='prometheus|hephaestus|metis|momus|multimodal-looker'
TUI2_LAUNCH_MARK="$(mktemp -t oqa-tui2-mark.XXXXXX)"
OQA_TUI2_LAUNCH_MARK="$TUI2_LAUNCH_MARK"
OQA_TUI2_DB_DUMPS=()

# The mark must die with the process: this EXIT trap replaces the sandbox
# lib's trap and chains it, so the sandbox teardown and the OQA_TMPDIRS
# removal keep running on every exit path. The db dump files are removed
# here too because oqa_tui2_main can return before its own rm -f.
oqa_tui2_mark_cleanup() {
  [ -n "${TUI2_LAUNCH_MARK:-}" ] && rm -f "$TUI2_LAUNCH_MARK"
  local d
  for d in "${OQA_TUI2_DB_DUMPS[@]:-}"; do [ -n "$d" ] && rm -f "$d"; done
  return 0
}
oqa_tui2_on_exit() {
  oqa_tui2_mark_cleanup
  oqa_v2_teardown
}
trap oqa_tui2_on_exit EXIT

FAILS=0
oqa_tui2_log()  { printf '[v2-tui-smoke] %s\n' "$*" >&2; }
oqa_tui2_fail() { oqa_tui2_log "FAIL: $*"; FAILS=$((FAILS + 1)); return 1; }

# The self-test drives the fake through the SAME detection path; the
# negative variant must produce the FAIL verdict and a non-zero exit.
oqa_tui2_self_test() {
  local dir fake log capture out verdict rc
  dir="$(mktemp -d -t oqa-tui2-selftest.XXXXXX)"
  OQA_TMPDIRS+=("$dir")
  fake="$dir/fake-tui.sh"
  log="$dir/fake-tui.log"
  capture="$dir/pane.txt"
  oqa_tui2_write_fake "$fake" "$dir"
  oqa_tui2_log "self-test fake: $fake (OQA_V2_TUI_FAKE=${OQA_V2_TUI_FAKE:-positive})"
  case "${OQA_V2_TUI_FAKE:-}" in
    silent) oqa_tui2_log "negative self-test: this run is EXPECTED to fail (no markers from the silent fake)" ;;
    crash) oqa_tui2_log "negative self-test: this run is EXPECTED to fail (the crash fake mounts a broken slot instead of the roster rows)" ;;
  esac
  out="$(
    oqa_tui2_detect "oqa_tui2_st_${$}_${RANDOM}" "bash '$fake' '$dir' 2>'$log'" "$log" "$capture" "$dir"
    detect_rc=$?
    OQA_TUI2_DB_OK=1
    OQA_TUI2_DB_BEFORE="n/a"
    OQA_TUI2_DB_AFTER="n/a"
    OQA_TUI2_DB_LEAKS="n/a"
    OQA_TUI2_DB_AMBIENT="n/a"
    oqa_tui2_emit_verdict || true
    exit "$detect_rc"
  )"
  rc=$?
  verdict="$(printf '%s\n' "$out" | grep -E '^L-17 \((PASS|FAIL)\):' | head -1)"
  printf '%s\n' "$out" | grep -v -E '^L-17 \((PASS|FAIL)\):' >&2 || true
  printf '%s\n' "$verdict"
  if [ "${OQA_V2_TUI_FAKE:-}" = "silent" ] || [ "${OQA_V2_TUI_FAKE:-}" = "crash" ]; then
    if [ "$rc" -ne 0 ] && printf '%s' "$verdict" | grep -q '^L-17 (FAIL):'; then
      if [ "${OQA_V2_TUI_FAKE:-}" = "crash" ] \
        && ! printf '%s' "$verdict" | grep -qF 'crashed in slot sidebar.content'; then
        oqa_log "FAIL: the crash fake verdict does not name the crash text: $verdict"
        exit 1
      fi
      exit "$rc"
    fi
    oqa_log "FAIL: the ${OQA_V2_TUI_FAKE} fake produced rc=$rc verdict='$verdict' (expected a non-zero rc with L-17 (FAIL):)"
    exit 1
  fi
  if [ "$rc" -eq 0 ] && printf '%s' "$verdict" | grep -q '^L-17 (PASS):' \
    && grep -qiE -- "$TUI2_ROSTER_PANE" "$capture"; then
    oqa_pass "positive self-test: the fake TUI passed the full detection path"
    # Cleanup proof: the EXIT trap must install the chained cleanup, and that
    # cleanup must remove a mark file created the way the script creates it.
    if ! trap -p EXIT | grep -q 'oqa_tui2_on_exit'; then
      oqa_log "FAIL: the EXIT trap does not install the mark cleanup"
      exit 1
    fi
    local probe real_mark
    real_mark="$TUI2_LAUNCH_MARK"
    probe="$(mktemp -t oqa-tui2-mark.XXXXXX)"
    TUI2_LAUNCH_MARK="$probe"
    oqa_tui2_mark_cleanup
    TUI2_LAUNCH_MARK="$real_mark"
    if [ -e "$probe" ]; then
      oqa_log "FAIL: the mark cleanup left $probe behind"
      rm -f "$probe"
      exit 1
    fi
    if [ ! -e "$real_mark" ]; then
      oqa_log "FAIL: the real launch mark vanished before the exit cleanup ran"
      exit 1
    fi
    oqa_pass "mark cleanup removes the launch mark the EXIT trap names"
    exit 0
  fi
  oqa_log "FAIL: positive self-test expected rc=0 with L-17 (PASS):, got rc=$rc verdict='$verdict'"
  printf '%s\n' "$out" | tail -10 >&2 || true
  exit 1
}

oqa_tui2_main() {
  oqa_require tmux sqlite3 curl jq git || return 1
  local plugin_dir="${OQA_V2_PLUGIN_DIR:-$REPO_ROOT}"
  [ -f "$plugin_dir/dist/tui.js" ] || { oqa_tui2_fail "dist/tui.js not found under $plugin_dir (build first)"; return 1; }

  # Real DB snapshot BEFORE isolation (read-only sqlite3, the tui-smoke.sh
  # convention): the sandbox rewrites HOME/XDG_*, so the spawned hosts can
  # never reach this file; the leak check proves it.
  local realdb
  realdb="$OQA_V2_REAL_HOME/.local/share/opencode/opencode.db"
  local dump_before dump_after
  dump_before="$(mktemp -t oqa-tui2-db.XXXXXX)"
  dump_after="$(mktemp -t oqa-tui2-db.XXXXXX)"
  OQA_TUI2_DB_DUMPS+=("$dump_before" "$dump_after")
  oqa_tui2_db_dump "$realdb" "$dump_before"

  oqa_v2_mk_sandbox || { oqa_tui2_fail "sandbox creation failed"; return 1; }
  local proj="$OQA_V2_SANDBOX/proj" omo_cfg cfg_dir
  mkdir -p "$proj" "$OQA_V2_SANDBOX/tmp"
  git -C "$proj" init -q
  git -C "$proj" -c user.email=oqa@local -c user.name=oqa commit -q --allow-empty -m init
  # The unified omo user config, the driver's exact sandbox config (the
  # sidebar gate must stay enabled: never set tui.sidebar.enabled=false).
  omo_cfg="$OQA_V2_SANDBOX/home/.omo/omo.jsonc"
  mkdir -p "$(dirname "$omo_cfg")"
  printf '%s\n' '{ "agents": { "atlas": { "model": "anthropic/claude-sonnet-5" } }, "[opencode]": { "hashline_edit": true, "disabled_tools": ["look_at"], "mcp_env_allowlist": ["OQA_SECRET_TOKEN"] } }' > "$omo_cfg"
  # The host config: plugin + a session model universe (the idle roster needs
  # a resolvable model), the driver's exact shape.
  cfg_dir="$(oqa_v2_config_path)" || return 1
  mkdir -p "$cfg_dir"
  local fake_port
  fake_port="$(oqa_v2_find_free_port)"
  {
    printf '{\n'
    printf '  "model": "openai/gpt-fake",\n'
    printf '  "plugin": ["%s"],\n' "$plugin_dir"
    printf '  "provider": {\n'
    printf '    "openai": {\n'
    printf '      "options": { "apiKey": "fake-key", "baseURL": "http://127.0.0.1:%s/v1" },\n' "$fake_port"
    printf '      "models": {\n'
    printf '        "gpt-fake": { "tool_call": true, "limit": { "context": 200000, "output": 8192 } }\n'
    printf '      }\n'
    printf '    }\n'
    printf '  }\n'
    printf '}\n'
  } > "$cfg_dir/opencode.json"
  oqa_tui2_log "sandbox config written (plugin: $plugin_dir)"

  # A ready, plugin-active server: the roster module needs the omo rpc
  # contract registered before the TUI's first omo.state read.
  oqa_v2_serve_start || { oqa_tui2_fail "sandboxed serve failed to start"; return 1; }
  oqa_v2_wait_ready 60 || { oqa_tui2_fail "serve never became ready"; cat "$OQA_V2_SANDBOX/serve.out" >&2 || true; return 1; }
  oqa_v2_wait_plugin "${OQA_V2_PLUGIN_ID:-oh-my-openagent}" 90 || {
    oqa_tui2_fail "plugin never reached the active state within 90s"
    return 1
  }
  oqa_tui2_log "serve ready and plugin active at $OQA_V2_SERVER_URL"

  local tui_log capture launch
  tui_log="$OQA_V2_SANDBOX/tui-warn.log"
  if [ -n "${OQA_TUI2_EVIDENCE:-}" ]; then
    mkdir -p "$OQA_TUI2_EVIDENCE"
    capture="$OQA_TUI2_EVIDENCE/pane.txt"
  else
    capture="$OQA_V2_SANDBOX/tui-pane.txt"
  fi
  launch="cd '$proj' && HOME='$HOME' XDG_DATA_HOME='$XDG_DATA_HOME' XDG_CONFIG_HOME='$XDG_CONFIG_HOME' XDG_CACHE_HOME='$XDG_CACHE_HOME' XDG_STATE_HOME='$XDG_STATE_HOME' TMPDIR='$TMPDIR' OPENCODE_PASSWORD='$OQA_V2_SERVER_PASS' OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 '$OQA_V2_SANDBOX/bin/opencode' --server '$OQA_V2_SERVER_URL' '$proj' 2>'$tui_log'"
  oqa_tui2_log "launching the sandboxed OC2 TUI in tmux"
  oqa_tui2_detect "oqa_tui2_${$}_${RANDOM}" "$launch" "$tui_log" "$capture" "$proj" || true

  # Leak-based isolation, the v2-v1-regression.sh convention: ambient new
  # rows from unrelated processes on this box never gate; a row whose
  # directory lies inside the sandbox is a leak and FAILs.
  oqa_tui2_db_dump "$realdb" "$dump_after"
  OQA_TUI2_DB_BEFORE="$(wc -l < "$dump_before" | tr -d ' ')"
  OQA_TUI2_DB_AFTER="$(wc -l < "$dump_after" | tr -d ' ')"
  local leak_count ambient_count
  leak_count="$(awk -F'|' 'NR==FNR { seen[$1] = 1; next } !($1 in seen)' "$dump_before" "$dump_after" 2>/dev/null \
    | awk -F'|' -v sb="$OQA_V2_SANDBOX" 'index($2, sb "/") == 1 || $2 == sb' | wc -l | tr -d ' ')"
  ambient_count="$(awk -F'|' 'NR==FNR { seen[$1] = 1; next } !($1 in seen)' "$dump_before" "$dump_after" 2>/dev/null \
    | awk -F'|' -v sb="$OQA_V2_SANDBOX" 'index($2, sb "/") != 1 && $2 != sb' | wc -l | tr -d ' ')"
  leak_count="${leak_count:-0}"
  ambient_count="${ambient_count:-0}"
  OQA_TUI2_DB_LEAKS="$leak_count"
  OQA_TUI2_DB_AMBIENT="$ambient_count"
  if [ "$leak_count" -eq 0 ]; then
    OQA_TUI2_DB_OK=1
    oqa_tui2_log "real db untouched (session rows $OQA_TUI2_DB_BEFORE -> $OQA_TUI2_DB_AFTER, 0 leaked, $ambient_count ambient by other processes)"
  else
    OQA_TUI2_DB_OK=0
    oqa_tui2_fail "real db leak: $leak_count session row(s) created inside the sandbox ($OQA_V2_SANDBOX)"
  fi
  rm -f "$dump_before" "$dump_after"
  oqa_tui2_log "pane capture: $capture"

  if oqa_tui2_emit_verdict; then
    return 0
  fi
  return 1
}

case "${1:-}" in
  -h|--help)
    sed -n '2,58p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 0 ;;
  --self-test) oqa_tui2_self_test; exit $? ;;
  "") oqa_tui2_main; exit $? ;;
  *) printf 'unknown option: %s\n' "$1" >&2; exit 2 ;;
esac
