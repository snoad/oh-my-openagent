#!/usr/bin/env bash
# v2-installed-package-smoke.sh - live row L-19 (plan task 42): the
# installed-package smoke on a shared-machine layout.
#
# Flow (everything under the QA sandbox libraries; the real machine is never
# configured, and the real opencode DB is only read for the session count):
#   1. `npm pack --ignore-scripts` the repo root into a temp dir
#   2. `npm install <tarball> --ignore-scripts --omit=optional` into a temp
#      sandbox project (postinstall never runs, so no cache is pruned)
#   3. L-01/L-02 via the UNMODIFIED v2-plugin-probe.sh pointed at the
#      installed package directory (reuse, no duplication)
#   4. one OpenCode 2 sandbox configured EXACTLY as the installer writes the
#      entry today - the legacy `plugin` array form - must list the plugin
#      with status "active" (IS-10)
#   5. a V1 sandbox pointed at the same installed directory, compared against
#      the V1 baseline fixtures (the v2-v1-regression.sh conventions: agent
#      list byte-equal, tool ids equal minus interactive_bash, no
#      [opencode-v2] marker, leak-based isolation)
#   6. ONE verdict line `L-19 (PASS): ...` / `L-19 (FAIL): ...`; exit 0 only
#      on PASS
#
# Usage:
#   v2-installed-package-smoke.sh               # the live smoke
#   v2-installed-package-smoke.sh --self-test   # fake-layout detection proof
#   v2-installed-package-smoke.sh -h|--help
#
# Env:
#   OQA_V2_PLUGIN_ID   expected plugin id (default oh-my-openagent)
#   OQA_IP_WAIT_PLUGIN seconds to wait for the plugin (default 120)
#
# System dependencies: bash, npm, node, curl, jq, sqlite3, the system V1
# `opencode` binary (1.x). Network: the npm registry for the tarball's three
# regular dependencies (zod, detect-libc, @opentui/solid), each step under
# `timeout -k 5 240`; the platform optionals are omitted.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SCRIPT_DIR/lib/common.sh"
. "$SCRIPT_DIR/lib/v2-sandbox.sh"
. "$SCRIPT_DIR/lib/v2-installed-package-lib.sh"
. "$SCRIPT_DIR/lib/v2-v1-sandbox-config.sh"

REPO_ROOT="${OQA_IP_REPO_ROOT:-$(cd "$SCRIPT_DIR/../../../.." && pwd)}"
FIXTURES_DIR="$REPO_ROOT/packages/omo-opencode/src/opencode-v2/parity/fixtures/v1-baseline"
PLUGIN_ID="${OQA_V2_PLUGIN_ID:-oh-my-openagent}"
WAIT_PLUGIN="${OQA_IP_WAIT_PLUGIN:-120}"
BASELINE_MODEL_PROVIDER="anthropic"
BASELINE_MODEL="claude-opus-5-5"

FAILS=0
OQA_IP_LEAK_COUNT=0
OQA_IP_WORK=""

oqa_ip_log()  { printf '[v2-installed-package-smoke] %s\n' "$*" >&2; }
oqa_ip_pass() { printf 'PASS: %s\n' "$*"; }
oqa_ip_fail() { printf 'FAIL: %s\n' "$*" >&2; FAILS=$((FAILS + 1)); return 1; }

oqa_ip_require_v1_host() {
  local ver
  ver="$(opencode --version 2>/dev/null | tail -1)"
  case "$ver" in
    1.*) oqa_ip_log "system opencode is V1 ($ver)"; return 0 ;;
    *)   oqa_ip_fail "system opencode version '$ver' does not start with 1."; return 1 ;;
  esac
}

# Bounded, observable wait for the V1 /global/health endpoint. The common.sh
# poll helper has no per-attempt timeout, and a curl that connects during the
# server boot (the listener accepts before the app answers) would hang
# forever; curl's own --retry pacing bounds every attempt instead (no fixed
# waits in this file). Worst case: 14 attempts x (5s attempt + 2s delay).
oqa_ip_wait_v1_health() {
  local code
  code="$(timeout -k 5 100 curl -s -m 5 --retry 14 --retry-delay 2 --retry-all-errors \
    -o /dev/null -w '%{http_code}' -u "opencode:$OQA_SERVER_PASS" \
    "$OQA_SERVER_URL/global/health" 2>/dev/null)"
  [ "$code" = "200" ]
}

oqa_ip_check_pack_and_install() {
  local work="$1" repo_root="$2" tarball pkg_name install_dir rc
  oqa_ip_log "npm pack (ignore-scripts) of $repo_root"
  timeout -k 5 240 npm pack --ignore-scripts --loglevel=error --pack-destination "$work" "$repo_root" \
    > "$work/npm-pack.out" 2> "$work/npm-pack.err"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    oqa_ip_fail "npm pack exited $rc: $(tail -3 "$work/npm-pack.err" 2>/dev/null)"
    return 1
  fi
  tarball="$(ls "$work"/oh-my-*.tgz 2>/dev/null | head -1)"
  if [ -z "$tarball" ]; then
    oqa_ip_fail "npm pack produced no oh-my-*.tgz tarball"
    return 1
  fi
  oqa_ip_pass "npm pack produced $(basename "$tarball")"

  pkg_name="$(oqa_ip_package_name "$repo_root")"
  mkdir -p "$work/proj"
  oqa_ip_log "npm install of the tarball into $work/proj (ignore-scripts, omit-optional)"
  (cd "$work/proj" && timeout -k 5 240 npm install --loglevel=error --no-audit --no-fund --ignore-scripts --omit=optional \
    "$tarball" > "$work/npm-install.out" 2> "$work/npm-install.err")
  rc=$?
  if [ "$rc" -ne 0 ]; then
    oqa_ip_fail "npm install exited $rc: $(tail -3 "$work/npm-install.err" 2>/dev/null)"
    return 1
  fi
  install_dir="$(oqa_ip_find_install "$work/proj" "$pkg_name")" || {
    oqa_ip_fail "installed package unusable at $work/proj/node_modules/$pkg_name (package.json or dist/index.js missing)"
    return 1
  }
  oqa_ip_pass "installed package detected at $install_dir"
  printf '%s\n' "$install_dir" > "$work/install-dir.txt"
  return 0
}

# L-01/L-02: the unmodified plugin probe pointed at the installed directory.
oqa_ip_check_v2_probe() {
  local work="$1" install_dir="$2" out rc
  oqa_ip_log "running v2-plugin-probe.sh against the installed package"
  out="$(OQA_V2_PLUGIN_DIR="$install_dir" OQA_V2_PLUGIN_ID="$PLUGIN_ID" \
    OQA_V2_WAIT_PLUGIN="$WAIT_PLUGIN" OQA_V2_WAIT_READY=30 \
    timeout -k 5 290 bash "$SCRIPT_DIR/v2-plugin-probe.sh" 2> "$work/probe.err")"
  rc=$?
  printf '%s\n' "$out" > "$work/probe.json"
  if [ "$rc" -ne 0 ]; then
    oqa_ip_fail "v2-plugin-probe exited $rc (L-01/L-02): $(printf '%s' "$out" | jq -c '{loaded, loadErrors}' 2>/dev/null)"
    return 1
  fi
  local loaded errs
  loaded="$(printf '%s' "$out" | jq -r '.loaded' 2>/dev/null)"
  errs="$(printf '%s' "$out" | jq -r '.loadErrors | length' 2>/dev/null)"
  if [ "$loaded" = "true" ] && [ "${errs:-1}" -eq 0 ]; then
    oqa_ip_pass "L-01/L-02: installed package loads with no load errors"
    return 0
  fi
  oqa_ip_fail "L-01/L-02: loaded=$loaded loadErrors=${errs:-?}"
  return 1
}

# The installer's config form on OpenCode 2: legacy `plugin` array entry, and
# the plugin must report state.status == "active".
oqa_ip_check_legacy_form_active() {
  local install_dir="$1" evidence_dir="$2" cfg_dir status resp
  oqa_v2_mk_sandbox || return 1
  cfg_dir="$(oqa_v2_config_path)" || return 1
  oqa_ip_write_legacy_plugin_config "$cfg_dir" "$install_dir" || return 1
  if oqa_ip_config_is_legacy_array_form "$cfg_dir/opencode.json" "$install_dir"; then
    oqa_ip_pass "sandbox config on disk is the legacy plugin array form"
  else
    oqa_ip_fail "sandbox config is NOT the legacy plugin array form"
  fi
  oqa_v2_serve_start || return 1
  oqa_ip_log "legacy-form sandbox server started"
  if ! oqa_v2_wait_ready 60; then
    oqa_ip_fail "legacy-form sandbox server never became ready"
    cat "$OQA_V2_SANDBOX/serve.out" >&2 2>/dev/null || true
    return 1
  fi
  oqa_ip_log "legacy-form sandbox server ready; waiting for the plugin"
  if ! oqa_v2_wait_plugin "$PLUGIN_ID" "$WAIT_PLUGIN"; then
    oqa_ip_fail "plugin '$PLUGIN_ID' never reached GET /api/plugin in the legacy-form sandbox"
    return 1
  fi
  oqa_ip_log "plugin present in the API; reading its status"
  resp="$(oqa_v2_api GET /api/plugin 2>/dev/null)" || resp=""
  status="$(oqa_ip_plugin_status "$resp" "$PLUGIN_ID")"
  if [ "$status" = "active" ]; then
    oqa_ip_pass "installer's config form on OpenCode 2 reports status: active (IS-10)"
  else
    oqa_ip_fail "plugin status is '$status' (expected active)"
  fi
  printf '%s\n' "$resp" > "$evidence_dir/legacy-form-plugin.json" 2>/dev/null || true
  oqa_v2_serve_stop
  return 0
}

oqa_ip_dump_db_sessions() {
  local db="$1" out="$2"
  if [ -f "$db" ]; then
    sqlite3 "$db" "SELECT id || '|' || COALESCE(directory,'') FROM session" 2>/dev/null > "$out" || : > "$out"
  else
    : > "$out"
  fi
}

# Read-only session count of the real DB - the isolation gate the tui-smoke
# convention uses (the file digest moves with any ambient writer on a shared
# machine, the count does not).
oqa_ip_real_db_session_count() {
  local db="$OQA_V2_REAL_HOME/.local/share/opencode/opencode.db"
  sqlite3 "$db" 'SELECT count(*) FROM session' 2>/dev/null || printf '?'
}

# The V1 phase: the same installed directory through a V1 sandbox, compared
# against the V1 baseline (v2-v1-regression.sh conventions).
oqa_ip_check_v1_baseline() {
  local work="$1" install_dir="$2" evidence_dir="$3"
  local real_db dump_before dump_after
  real_db="$OQA_V2_REAL_HOME/.local/share/opencode/opencode.db"
  dump_before="$work/db-before.txt"
  dump_after="$work/db-after.txt"
  oqa_ip_dump_db_sessions "$real_db" "$dump_before"

  oqa_mk_isolated_xdg || return 1
  local xdg_root="$OQA_XDG_ROOT"
  oqa_v1_write_sandbox_config "$install_dir"

  local neutral="$OQA_XDG_ROOT/neutral"
  mkdir -p "$neutral"
  local port pass
  port="$(oqa_free_port)"
  pass="oqa-ip-v1"
  (cd "$neutral" && OPENCODE_SERVER_PASSWORD="$pass" exec opencode serve \
      --port "$port" --hostname 127.0.0.1 \
      > "$XDG_STATE_HOME/serve.log" 2>&1 < /dev/null) &
  OQA_SERVER_PID=$!
  disown "$OQA_SERVER_PID" 2>/dev/null || true
  export OQA_SERVER_PORT="$port" OQA_SERVER_PASS="$pass" OQA_SERVER_URL="http://127.0.0.1:$port"

  if ! oqa_ip_wait_v1_health; then
    oqa_ip_fail "V1 server did not become ready; log follows:"
    cat "$XDG_STATE_HOME/serve.log" >&2 2>/dev/null || true
    oqa_cleanup
    return 1
  fi

  local agent_raw tool_raw
  curl -sS -m 300 -u "opencode:$pass" "$OQA_SERVER_URL/agent" -o "$work/agent-raw.json" 2>/dev/null
  curl -sS -m 120 -u "opencode:$pass" \
    "$OQA_SERVER_URL/experimental/tool?directory=$neutral&provider=$BASELINE_MODEL_PROVIDER&model=$BASELINE_MODEL" \
    -o "$work/tool-raw.json" 2>/dev/null
  agent_raw="$(cat "$work/agent-raw.json" 2>/dev/null || true)"
  tool_raw="$(cat "$work/tool-raw.json" 2>/dev/null || true)"
  cp "$XDG_STATE_HOME/serve.log" "$work/v1-serve.log" 2>/dev/null || true

  oqa_cleanup
  unset OQA_SERVER_PID OQA_SERVER_URL OQA_SERVER_PASS OQA_SERVER_PORT

  oqa_ip_dump_db_sessions "$real_db" "$dump_after"
  local leak_count
  leak_count="$(awk -F'|' 'NR==FNR { seen[$1] = 1; next } !($1 in seen)' "$dump_before" "$dump_after" \
    | awk -F'|' -v root="$xdg_root" 'index($2, root "/") == 1 || $2 == root' | wc -l | tr -d ' ')"
  OQA_IP_LEAK_COUNT="$leak_count"
  if [ "${leak_count:-1}" -eq 0 ]; then
    oqa_ip_pass "isolation: no real-DB session leaked into the V1 sandbox ($(wc -l < "$dump_before" | tr -d ' ') -> $(wc -l < "$dump_after" | tr -d ' ') rows)"
  else
    oqa_ip_fail "isolation: $leak_count real-DB session row(s) created inside the V1 sandbox ($xdg_root)"
  fi

  if printf '%s' "$agent_raw" | jq -e 'type == "array"' > /dev/null 2>&1; then
    printf '%s' "$agent_raw" | jq -S '[.[] | {id: (.name | split(" - ")[0] | ascii_downcase), name, mode, hidden, native}]' \
      > "$work/agents-live.json" 2>/dev/null || true
    if [ "$(sha256sum "$work/agents-live.json" | cut -d' ' -f1)" = "$(sha256sum "$FIXTURES_DIR/agents.json" | cut -d' ' -f1)" ]; then
      oqa_ip_pass "V1 agent list equals the baseline (installed package)"
    else
      oqa_ip_fail "V1 agent list drifted from the baseline:"
      diff <(jq -S . "$FIXTURES_DIR/agents.json") <(jq -S . "$work/agents-live.json") 2>&1 | head -10 >&2 || true
    fi
  else
    oqa_ip_fail "GET /agent did not return a JSON array"
  fi

  if printf '%s' "$tool_raw" | jq -e 'type == "array"' > /dev/null 2>&1; then
    local tool_ids_live tool_ids_fix
    tool_ids_live="$(printf '%s' "$tool_raw" | jq -r '.[].id' 2>/dev/null | grep -vx interactive_bash | sort)"
    tool_ids_fix="$(jq -r '.tools[].id' "$FIXTURES_DIR/tools.json" 2>/dev/null | grep -vx interactive_bash | sort)"
    if [ "$tool_ids_live" = "$tool_ids_fix" ]; then
      oqa_ip_pass "V1 tool list equals the baseline (interactive_bash ignored as envDependent)"
    else
      oqa_ip_fail "V1 tool list drifted from the baseline (only in live | only in fixture):"
      comm -23 <(printf '%s\n' "$tool_ids_live") <(printf '%s\n' "$tool_ids_fix") >&2 || true
      echo '---' >&2
      comm -13 <(printf '%s\n' "$tool_ids_live") <(printf '%s\n' "$tool_ids_fix") >&2 || true
    fi
  else
    oqa_ip_fail "GET /experimental/tool did not return a JSON array"
  fi

  if grep -q '\[opencode-v2\] engine started' "$work/v1-serve.log" 2>/dev/null; then
    oqa_ip_fail "V1 sandbox log carries the [opencode-v2] engine started marker"
  else
    oqa_ip_pass "no [opencode-v2] marker in the V1 sandbox log"
  fi

  rm -rf "$xdg_root"
  OQA_XDG_ROOT=""
  return 0
}

oqa_ip_cleanup_work() {
  if [ -n "$OQA_IP_WORK" ] && [ -d "$OQA_IP_WORK" ]; then
    rm -rf "$OQA_IP_WORK"
  fi
  OQA_IP_WORK=""
}

oqa_ip_main() {
  oqa_require npm node curl jq sqlite3 || return 1
  [ -f "$REPO_ROOT/dist/index.js" ] || { oqa_ip_fail "dist/index.js not found under $REPO_ROOT (run bun run build first)"; return 1; }
  [ -f "$FIXTURES_DIR/agents.json" ] || { oqa_ip_fail "v1-baseline fixture missing"; return 1; }
  oqa_ip_require_v1_host || return 1

  local db_count_before db_count_after
  db_count_before="$(oqa_ip_real_db_session_count)"
  oqa_ip_log "real DB before: sessions=$db_count_before digest=$(oqa_v2_real_db_digest)"

  OQA_IP_WORK="$(mktemp -d -t oqa-ip-smoke.XXXXXX)" || return 1
  local work="$OQA_IP_WORK"
  local evidence_dir="${OQA_IP_EVIDENCE:-$work/evidence}"
  mkdir -p "$evidence_dir"

  oqa_ip_log "npm registry in use: $(timeout -k 5 30 npm config get registry 2>/dev/null)"

  local install_dir=""
  if oqa_ip_check_pack_and_install "$work" "$REPO_ROOT"; then
    install_dir="$(cat "$work/install-dir.txt")"
    oqa_ip_check_v2_probe "$work" "$install_dir" || true
    oqa_ip_check_legacy_form_active "$install_dir" "$evidence_dir" || true
  else
    oqa_ip_fail "pack/install phase failed; V2 and V1 phases skipped"
  fi

  # Restore the real environment before the V1 phase: the V2 sandbox rewrote
  # HOME, the XDG vars, TMPDIR and PATH in this process (a sandboxed TMPDIR
  # would nest the V1 xdg root inside the V2 sandbox tree).
  if [ -n "${OQA_IP_REAL_HOME:-}" ]; then
    export HOME="$OQA_IP_REAL_HOME"
    [ -n "${OQA_IP_REAL_PATH:-}" ] && export PATH="$OQA_IP_REAL_PATH"
    [ -n "${OQA_IP_REAL_XDG_CONFIG:-}" ] && export XDG_CONFIG_HOME="$OQA_IP_REAL_XDG_CONFIG"
    [ -n "${OQA_IP_REAL_XDG_DATA:-}" ] && export XDG_DATA_HOME="$OQA_IP_REAL_XDG_DATA"
    [ -n "${OQA_IP_REAL_XDG_CACHE:-}" ] && export XDG_CACHE_HOME="$OQA_IP_REAL_XDG_CACHE"
    [ -n "${OQA_IP_REAL_XDG_STATE:-}" ] && export XDG_STATE_HOME="$OQA_IP_REAL_XDG_STATE"
    if [ -n "${OQA_IP_REAL_TMPDIR:-}" ]; then
      export TMPDIR="$OQA_IP_REAL_TMPDIR"
    else
      unset TMPDIR 2>/dev/null || true
    fi
  fi

  if [ -n "$install_dir" ]; then
    oqa_ip_check_v1_baseline "$work" "$install_dir" "$evidence_dir" || true
  else
    oqa_ip_fail "V1 baseline phase skipped (no installed package)"
  fi

  db_count_after="$(oqa_ip_real_db_session_count)"
  oqa_ip_log "real DB after: sessions=$db_count_after digest=$(oqa_v2_real_db_digest)"
  # The gating invariant is the leak check (0 rows inside the sandbox roots),
  # the same convention v2-v1-regression.sh uses: concurrent workers on a
  # shared machine add ambient rows, so a raw count delta alone is not a leak.
  if [ "${OQA_IP_LEAK_COUNT:-1}" -eq 0 ]; then
    oqa_ip_pass "isolation: real DB gate clean (leaked rows 0; count $db_count_before -> $db_count_after incl. ambient rows, none inside the sandbox roots)"
  else
    oqa_ip_fail "isolation: real DB gate dirty (leaked rows ${OQA_IP_LEAK_COUNT:-?}; count $db_count_before -> $db_count_after)"
  fi

  local outcome="FAIL"
  [ "$FAILS" -eq 0 ] && outcome="PASS"
  oqa_ip_cleanup_work
  oqa_ip_verdict "$outcome" "installed-package smoke (pack+install, L-01/L-02 probe, legacy array form status active, V1 baseline vs installed dir, isolation)"
  [ "$FAILS" -eq 0 ]
}

oqa_ip_self_test() {
  local fails=0 work dir status
  oqa_require jq || return 1
  work="$(mktemp -d -t oqa-ip-selftest.XXXXXX)"

  # given a fake installed-package layout with a loadable entry
  mkdir -p "$work/proj/node_modules/oh-my-opencode/dist"
  printf '%s\n' '{"name":"oh-my-opencode","version":"0.0.0-self","main":"dist/index.js"}' \
    > "$work/proj/node_modules/oh-my-opencode/package.json"
  printf '%s\n' 'export default { id: "fake" };' > "$work/proj/node_modules/oh-my-opencode/dist/index.js"

  # when / then: the detection finds it
  if dir="$(oqa_ip_find_install "$work/proj" "oh-my-opencode")" && [ "$dir" = "$work/proj/node_modules/oh-my-opencode" ]; then
    oqa_ip_pass "self-test: usable install detected"
  else
    oqa_ip_fail "self-test: usable install NOT detected"; fails=$((fails + 1))
  fi

  # given the same layout without dist/index.js
  rm "$work/proj/node_modules/oh-my-opencode/dist/index.js"
  if oqa_ip_find_install "$work/proj" "oh-my-opencode" > /dev/null 2>&1; then
    oqa_ip_fail "self-test: broken install wrongly detected"; fails=$((fails + 1))
  else
    oqa_ip_pass "self-test: broken install (no dist/index.js) rejected"
  fi

  # given the legacy array form on disk
  oqa_ip_write_legacy_plugin_config "$work/cfg" "/tmp/fake-plugin-dir"
  if oqa_ip_config_is_legacy_array_form "$work/cfg/opencode.json" "/tmp/fake-plugin-dir"; then
    oqa_ip_pass "self-test: legacy array form detected"
  else
    oqa_ip_fail "self-test: legacy array form NOT detected"; fails=$((fails + 1))
  fi

  # given the plugins object form instead
  oqa_ip_write_object_form_config "$work/cfg-obj" "/tmp/fake-plugin-dir"
  if oqa_ip_config_is_legacy_array_form "$work/cfg-obj/opencode.json" "/tmp/fake-plugin-dir"; then
    oqa_ip_fail "self-test: object form wrongly accepted as the legacy form"; fails=$((fails + 1))
  else
    oqa_ip_pass "self-test: plugins object form rejected by the legacy-form detector"
  fi

  # given a fake /api/plugin payload
  status="$(oqa_ip_plugin_status '{"data":[{"id":"oh-my-openagent","state":{"status":"active"}}]}' "oh-my-openagent")"
  if [ "$status" = "active" ]; then
    oqa_ip_pass "self-test: active status detected"
  else
    oqa_ip_fail "self-test: active status NOT detected (got '$status')"; fails=$((fails + 1))
  fi
  status="$(oqa_ip_plugin_status '{"data":[{"id":"oh-my-openagent","state":{"status":"error"}}]}' "oh-my-openagent")"
  if [ "$status" != "active" ]; then
    oqa_ip_pass "self-test: non-active status rejected"
  else
    oqa_ip_fail "self-test: error status wrongly reported active"; fails=$((fails + 1))
  fi
  status="$(oqa_ip_plugin_status '{"data":[]}' "oh-my-openagent")"
  if [ -z "$status" ]; then
    oqa_ip_pass "self-test: absent plugin yields empty status"
  else
    oqa_ip_fail "self-test: absent plugin yielded '$status'"; fails=$((fails + 1))
  fi

  # the verdict line shape the driver parses
  if [ "$(oqa_ip_verdict PASS "x")" = "L-19 (PASS): x" ] && [ "$(oqa_ip_verdict FAIL "y")" = "L-19 (FAIL): y" ]; then
    oqa_ip_pass "self-test: verdict line shape matches L-19 (PASS|FAIL): ..."
  else
    oqa_ip_fail "self-test: verdict line shape wrong"; fails=$((fails + 1))
  fi

  rm -rf "$work"
  if [ "$fails" -eq 0 ]; then
    oqa_ip_pass "v2-installed-package-smoke self-test"
    return 0
  fi
  oqa_ip_fail "v2-installed-package-smoke self-test had $fails failure(s)"
  return 1
}

# Capture the real environment BEFORE any sandbox rewrites it.
OQA_IP_REAL_HOME="$HOME"
OQA_IP_REAL_PATH="$PATH"
OQA_IP_REAL_XDG_CONFIG="${XDG_CONFIG_HOME:-}"
OQA_IP_REAL_XDG_DATA="${XDG_DATA_HOME:-}"
OQA_IP_REAL_XDG_CACHE="${XDG_CACHE_HOME:-}"
OQA_IP_REAL_XDG_STATE="${XDG_STATE_HOME:-}"
OQA_IP_REAL_TMPDIR="${TMPDIR:-}"
# Chained teardown: the pack/install work dir first, then the sandbox
# libraries' own teardown (server stop, sandbox sweep, temp-dir sweep).
trap 'oqa_ip_cleanup_work; oqa_v2_teardown' EXIT

case "${1:-}" in
  --self-test) oqa_ip_self_test; exit $? ;;
  -h|--help)
    sed -n '2,36p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 0 ;;
  "") oqa_ip_main; exit $? ;;
  *) oqa_ip_log "unknown argument: $1 (try --help)"; exit 2 ;;
esac
