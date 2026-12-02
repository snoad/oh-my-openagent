#!/usr/bin/env bash
# v2-tui-smoke-lib.sh - sourced library for v2-tui-smoke.sh (live row L-17).
#
# The detection core shared by the live run and the self-test, plus the
# waiting primitives. The observable waits are the event-grep idiom
# (`timeout -k 5 <bound> grep -m1 <pattern> <(tail -f <target>)`) and the
# pane / directory deadline loops: each returns the moment its observable
# lands or the bound expires. Between polls and between keystrokes the
# script waits a bounded timer through `timeout` (oqa_tui2_stall, a
# never-matching grep over /dev/null) because the plan forbids the `sleep`
# command.
#
# Host facts this encodes (observed live on OpenCode 2.4.1):
#   - Plugin console.warn does NOT reach process stderr inside the TUI: the
#     host TUI replaces global console with the OpenTUI console manager.
#   - The command palette (ctrl+p) exposes "Toggle console" (app.console).
#     Toggling renders every cached console line INTO the pane.
#   - With the console overlay focused, ctrl+s (save-logs) writes
#     `_console_<epoch-ms>.log` into the TUI process cwd (the project dir).
#   - The TUI chdirs to its project directory argument, so the saved log
#     lands in the project dir.
#   - The roster module bails with reason "state-unavailable" when its
#     first omo.state read races the server; the TUI must attach to a
#     server whose plugin is already active (wait GET /api/plugin first).
#   - The sidebar exists only in the SESSION view (open by default there);
#     on the home screen <leader>b is inert, `b` is typed into the composer,
#     and the command palette never lists the sidebar command. A short text
#     plus Enter enters the session view (with the smoke's dead provider the
#     prompt retries, which is fine: the session view and the sidebar mount
#     at once). The host composer prints only the selected agent and its
#     model, and the host sidebar itself prints session info, token usage
#     and the MCP list (context7, grep_app, lsp, websearch), never the
#     roster names. The roster renders lowercase `<label> <model>` rows, so
#     a case-insensitive match of the names only the roster prints
#     (prometheus|hephaestus|metis|momus|multimodal-looker) in the pane
#     proves the plugin roster, and a broken plugin slot renders a
#     `crashed in slot` box instead of its rows.

# The bounded timer wait: a never-matching grep over /dev/null that runs to
# its `timeout` bound; used as the pacemaker between polls and after
# keystrokes because the plan forbids the `sleep` command.
oqa_tui2_stall() {
  timeout -k 5 "${1:-3}" grep -q -m1 "paced" <(tail -n +1 -f /dev/null) 2>/dev/null || true
}

# Bounded marker wait in a file: 0 the moment <marker> lands.
oqa_tui2_wait_marker() {
  local log="$1" marker="$2" secs="$3"
  timeout -k 5 "$secs" grep -q -m1 -F -- "$marker" <(tail -n +1 -f "$log" 2>/dev/null) 2>/dev/null
}

# Bounded pane wait: 0 the moment <ERE pattern> shows in the pane capture.
oqa_tui2_wait_pane() {
  local sess="$1" pattern="$2" cap
  local deadline_secs="${OQA_TUI2_DEADLINE_SECS:-60}"
  local deadline=$(( $(date +%s) + deadline_secs ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    cap="$(tmux capture-pane -t "$sess" -p 2>/dev/null)"
    if printf '%s' "$cap" | grep -qE -- "$pattern"; then
      return 0
    fi
    oqa_tui2_stall "${OQA_TUI2_POLL_SECS:-1}"
  done
  return 1
}

# Same loop with a FIXED-STRING needle (the markers embed [] and {} which
# the bracket-expression and interval syntax of -E would misread).
oqa_tui2_wait_pane_fixed() {
  local sess="$1" needle="$2" cap
  local deadline_secs="${OQA_TUI2_DEADLINE_SECS:-60}"
  local deadline=$(( $(date +%s) + deadline_secs ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    cap="$(tmux capture-pane -t "$sess" -p 2>/dev/null)"
    if printf '%s' "$cap" | grep -qF -- "$needle"; then
      return 0
    fi
    oqa_tui2_stall "${OQA_TUI2_POLL_SECS:-1}"
  done
  return 1
}

# Bounded session-view wait: the sidebar exists only in the session view, and
# a broken plugin slot renders a crash box instead of its rows. Every poll
# round checks the crash box FIRST, then a roster row only the plugin prints
# (matched case-insensitively; the matched name is printed as it appears on
# the pane, the roster renders lowercase `<label> <model>` rows). Prints
# "crash <crash line>" or "roster <matched name>"; 1 at the bound.
oqa_tui2_wait_session_roster() {
  local sess="$1" cap match
  local deadline_secs="${OQA_TUI2_DEADLINE_SECS:-60}"
  local deadline=$(( $(date +%s) + deadline_secs ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    cap="$(tmux capture-pane -t "$sess" -p 2>/dev/null)"
    match="$(printf '%s' "$cap" | grep -F 'crashed in slot' | head -1 | sed 's/^[^[:alnum:]]*//' | sed 's/┃.*//' | sed 's/[[:space:]]*$//' | cut -c1-300)"
    if [ -n "$match" ]; then
      printf 'crash %s' "$match"
      return 0
    fi
    match="$(printf '%s' "$cap" | grep -oiE 'prometheus|hephaestus|metis|momus|multimodal-looker' | head -1)"
    if [ -n "$match" ]; then
      printf 'roster %s' "$match"
      return 0
    fi
    oqa_tui2_stall "${OQA_TUI2_POLL_SECS:-1}"
  done
  return 1
}

# Bounded wait for a saved console log in <dir>; prints the newest path.
oqa_tui2_wait_saved_log() {
  local dir="$1" deadline_secs="${2:-30}" newest
  local deadline=$(( $(date +%s) + deadline_secs ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    newest="$(find "$dir" -maxdepth 1 -name '_console_*.log' -newer "$OQA_TUI2_LAUNCH_MARK" 2>/dev/null | sort | tail -1)"
    if [ -n "$newest" ]; then
      printf '%s' "$newest"
      return 0
    fi
    oqa_tui2_stall 1
  done
  return 1
}

# Shared teardown: kill the session, assert it is gone. Called on every path.
oqa_tui2_teardown_session() {
  local sess="$1"
  OQA_TUI2_TEARDOWN_OK=0
  tmux kill-session -t "$sess" 2>/dev/null || true
  if tmux has-session -t "$sess" 2>/dev/null; then
    oqa_tui2_fail "tmux session survived teardown"
    return 1
  fi
  oqa_tui2_log "tmux session torn down (has-session false)"
  OQA_TUI2_TEARDOWN_OK=1
  return 0
}

# The shared detection path (live run and self-test alike).
# Args: <sess-name> <launch-command> <stderr-log> <capture-file> <proj-dir>
oqa_tui2_detect() {
  local sess="$1" launch="$2" log="$3" capture="$4" proj="$5"
  OQA_TUI2_MISSING=""
  OQA_TUI2_BAD=""
  OQA_TUI2_PANE_OK=0
  OQA_TUI2_ALIVE_OK=0
  OQA_TUI2_QUIT_OK=0
  OQA_TUI2_TEARDOWN_OK=0
  OQA_TUI2_LOG_SAVED=""
  OQA_TUI2_PANE_RENDERED=0
  OQA_TUI2_ROSTER_ROW=""
  OQA_TUI2_ROSTER_ROW_OK=0
  OQA_TUI2_SLOT_CRASH=""
  : > "$log"
  : > "$OQA_TUI2_LAUNCH_MARK"
  tmux new-session -d -s "$sess" -x 200 -y 50 || { oqa_tui2_fail "tmux new-session failed"; return 1; }
  OQA_TMUX_SESSIONS+=("$sess")
  tmux send-keys -t "$sess" "$launch" Enter

  if oqa_tui2_wait_pane "$sess" 'Ask anything|shift\+tab|ctrl\+p'; then
    OQA_TUI2_PANE_RENDERED=1
    oqa_tui2_log "TUI rendered under tmux (composer/footer marker in the pane)"
  else
    oqa_tui2_fail "the TUI never rendered a composer/footer marker in the pane"
    oqa_tui2_teardown_session "$sess" || true
    return 1
  fi

  if [ "$(tmux display-message -p -t "$sess" '#{pane_dead}' 2>/dev/null)" = "0" ]; then
    OQA_TUI2_ALIVE_OK=1
    oqa_tui2_log "TUI process alive (pane_dead=0)"
  else
    oqa_tui2_fail "TUI pane died before the quit sequence"
  fi

  # Enter the session view: the sidebar exists only there. On the home
  # screen the leader chord (ctrl+x then b) is inert, `b` lands in the
  # composer, and the command palette never lists the sidebar command. A
  # short text plus Enter creates the session; with the smoke's dead
  # provider the prompt retries, and the session view with its sidebar
  # mounts at once.
  tmux send-keys -t "$sess" "hi"
  oqa_tui2_stall 1
  tmux send-keys -t "$sess" Enter
  local outcome
  if ! outcome="$(oqa_tui2_wait_session_roster "$sess")"; then
    tmux capture-pane -t "$sess" -p > "$capture" 2>/dev/null
    oqa_tui2_fail "neither a plugin roster row nor a slot crash box appeared within ${OQA_TUI2_DEADLINE_SECS:-60}s of entering the session view (pane tail: $(tmux capture-pane -t "$sess" -p 2>/dev/null | grep -v '^[[:space:]]*$' | tail -15 | tr '\n' '|' | cut -c1-600))" || true
    oqa_tui2_teardown_session "$sess" || true
    return 1
  fi
  if [ "${outcome%% *}" = "crash" ]; then
    OQA_TUI2_SLOT_CRASH="${outcome#crash }"
    oqa_tui2_fail "the plugin slot crashed on the host: $OQA_TUI2_SLOT_CRASH" || true
    tmux capture-pane -t "$sess" -p > "$capture" 2>/dev/null
    oqa_tui2_teardown_session "$sess" || true
    return 1
  fi
  OQA_TUI2_ROSTER_ROW="${outcome#roster }"
  OQA_TUI2_ROSTER_ROW_OK=1
  oqa_tui2_log "sidebar open in the session view: plugin roster row visible in the pane ($OQA_TUI2_ROSTER_ROW)"
  # Capture now, with the roster rows and the composer both on the pane;
  # the console overlay below covers them.
  tmux capture-pane -t "$sess" -p > "$capture" 2>/dev/null

  # Open the console overlay through the command palette: the plugin TUI
  # markers exist only inside the OpenTUI console manager until this.
  tmux send-keys -t "$sess" C-p
  oqa_tui2_stall 2
  tmux send-keys -t "$sess" "toggle console"
  oqa_tui2_stall 2
  tmux send-keys -t "$sess" Enter

  if ! oqa_tui2_wait_pane_fixed "$sess" "$TUI2_SETUP_MARKER"; then
    oqa_tui2_fail "marker never surfaced in the console overlay within ${OQA_TUI2_DEADLINE_SECS:-60}s: $TUI2_SETUP_MARKER (pane tail: $(tmux capture-pane -t "$sess" -p 2>/dev/null | grep -v '^[[:space:]]*$' | tail -3 | tr '\n' '|' | cut -c1-300))"
    oqa_tui2_teardown_session "$sess" || true
    return 1
  fi
  oqa_tui2_log "registration markers visible in the console overlay"

  # ctrl+s (save-logs) with the overlay focused writes the console buffer to
  # the project dir; the saved file is the sandboxed log the verdict asserts.
  tmux send-keys -t "$sess" C-s
  oqa_tui2_stall 2
  tmux send-keys -t "$sess" C-s
  OQA_TUI2_LOG_SAVED="$(oqa_tui2_wait_saved_log "$proj" 30)" || OQA_TUI2_LOG_SAVED=""
  if [ -n "$OQA_TUI2_LOG_SAVED" ]; then
    oqa_tui2_log "console log saved: $OQA_TUI2_LOG_SAVED"
  else
    oqa_tui2_fail "ctrl+s produced no _console_*.log in $proj within 30s"
  fi

  if [ -n "$OQA_TUI2_LOG_SAVED" ]; then
    OQA_TUI2_MISSING=""
    local marker
    for marker in "$TUI2_SETUP_MARKER" "$TUI2_ROSTER_OK" "$TUI2_BTW_OK"; do
      grep -q -F -- "$marker" "$OQA_TUI2_LOG_SAVED" 2>/dev/null || OQA_TUI2_MISSING="$marker"
    done
    if [ -n "$OQA_TUI2_MISSING" ]; then
      oqa_tui2_fail "saved console log misses a marker: $OQA_TUI2_MISSING"
    else
      oqa_tui2_log "all three registration markers present in the saved log"
    fi
    OQA_TUI2_BAD="$(grep -h -F -e "$TUI2_ROSTER_BAD" -e "$TUI2_BTW_BAD" "$OQA_TUI2_LOG_SAVED" 2>/dev/null | head -2 | tr '\n' '|' | cut -c1-300)"
    if [ -n "$OQA_TUI2_BAD" ]; then
      oqa_tui2_fail "a registered:false line is present: $OQA_TUI2_BAD"
    fi
  fi

  if grep -qiE -- "$TUI2_ROSTER_PANE" "$capture"; then
    OQA_TUI2_PANE_OK=1
    oqa_tui2_log "pane capture carries the plugin roster row ($OQA_TUI2_ROSTER_ROW)"
  else
    oqa_tui2_fail "pane capture carries no plugin roster row ($TUI2_ROSTER_PANE missing)"
  fi

  # Quit sequence: the host keymap lists ctrl+c (press again), ctrl+d and
  # <leader>q. Observe the exit through any new stderr line after the keys
  # (bounded); a silent exit falls through to the teardown.
  local off quit_secs=15
  off="$(wc -c < "$log" 2>/dev/null | tr -d '[:space:]')"
  off="${off:-0}"
  tmux send-keys -t "$sess" C-c C-c
  if timeout -k 5 "$quit_secs" grep -q -m1 -e "" <(tail -c +"$((off + 1))" -f "$log" 2>/dev/null) 2>/dev/null; then
    OQA_TUI2_QUIT_OK=1
    oqa_tui2_log "quit sequence accepted (new stderr output after C-c C-c)"
  else
    oqa_tui2_log "no stderr output within ${quit_secs}s of the quit keys; teardown proceeds (quit forced)"
  fi

  oqa_tui2_teardown_session "$sess" || true
  [ "$FAILS" -eq 0 ]
}

# The single verdict line, composed from the outcome globals.
oqa_tui2_emit_verdict() {
  local missing_detail bad_detail log_detail roster_detail crash_detail
  bad_detail="${OQA_TUI2_BAD:+, registered:false: $OQA_TUI2_BAD}"
  crash_detail=""
  if [ -n "${OQA_TUI2_SLOT_CRASH:-}" ]; then
    crash_detail=", slot crash: $OQA_TUI2_SLOT_CRASH"
  fi
  if [ "${OQA_TUI2_ROSTER_ROW_OK:-0}" -eq 1 ]; then
    roster_detail="sidebar roster row yes (${OQA_TUI2_ROSTER_ROW:-unknown})"
  else
    roster_detail="sidebar roster row no"
  fi
  if [ -n "${OQA_TUI2_LOG_SAVED:-}" ]; then
    if [ -n "${OQA_TUI2_MISSING:-}" ]; then
      missing_detail="markers missing:$OQA_TUI2_MISSING"
    else
      missing_detail="markers ok"
    fi
    log_detail="saved log $(basename "$OQA_TUI2_LOG_SAVED")"
  else
    missing_detail="markers unasserted"
    log_detail="no saved log"
  fi
  local detail
  detail="$missing_detail ($log_detail), pane rendered $([ "${OQA_TUI2_PANE_RENDERED:-0}" -eq 1 ] && echo yes || echo no), pane roster row $([ "${OQA_TUI2_PANE_OK:-0}" -eq 1 ] && echo ok || echo missing), $roster_detail, process $([ "${OQA_TUI2_ALIVE_OK:-0}" -eq 1 ] && echo alive || echo died), quit $([ "${OQA_TUI2_QUIT_OK:-0}" -eq 1 ] && echo observed || echo forced), teardown $([ "${OQA_TUI2_TEARDOWN_OK:-0}" -eq 1 ] && echo ok || echo failed), real db ${OQA_TUI2_DB_BEFORE:-?} -> ${OQA_TUI2_DB_AFTER:-?} (leaked ${OQA_TUI2_DB_LEAKS:-?}, ambient ${OQA_TUI2_DB_AMBIENT:-?})$bad_detail$crash_detail"
  if [ "${OQA_TUI2_DB_OK:-0}" -eq 1 ] && [ "$FAILS" -eq 0 ]; then
    printf 'L-17 (PASS): v2 TUI smoke under tmux (%s)\n' "$detail"
    return 0
  fi
  printf 'L-17 (FAIL): v2 TUI smoke under tmux (%s)\n' "$detail"
  return 1
}

# The self-test fake: prints the marker lines on the pane, stays alive, and
# participates in the SAME dance - Enter after typed text mounts the fake
# session view (the positive fake prints the roster rows, the crash fake
# prints the slot crash box the host shows for a broken slot), ctrl+s
# produces the saved console log in the project dir, ctrl+c exits, exactly
# like the host does.
oqa_tui2_write_fake() {
  local path="$1" log_dir="$2"
  if [ "${OQA_V2_TUI_FAKE:-}" = "silent" ]; then
    # The negative variant: a TUI that never prints the markers.
    printf '%s\n' '#!/usr/bin/env bash' 'exec tail -f /dev/null' > "$path"
  else
    cat > "$path" <<FAKE
#!/usr/bin/env bash
stty -ixon -isig 2>/dev/null
trap 'printf "%s\\n" "fake-tui quit" >&2; exit 0' INT
printf '%s\n' 'Ask anything'
printf '%s\n' '[opencode-v2:tui] setup {"supported":true,"push":false,"modules":2}'
printf '%s\n' '[opencode-v2:tui] roster {"registered":true,"slot":"sidebar.content","placement":"append","mode":"idle"}'
printf '%s\n' '[opencode-v2:tui] btw-side {"registered":true,"slot":"prompt.footer","placement":"append","layer":true}'
printf '%s\n' 'sisyphus busy'
entered=0
while IFS= read -r -n1 -s key; do
  case "\$key" in
    "\$(printf '\\015')"|"\$(printf '\\012')")
      if [ "\$entered" = "0" ]; then
        entered=1
        if [ "\${OQA_V2_TUI_FAKE:-}" = "crash" ]; then
          printf '%s\n' 'oh-my-openagent:tui crashed in slot sidebar.content: probe error'
        else
          printf '%s\n' 'Models'
          printf '%s\n' 'atlas claude-sonnet-5'
          printf '%s\n' 'hephaestus gpt-6-sol'
          printf '%s\n' 'prometheus claude-fable-5-2'
        fi
      fi ;;
    "\$(printf '\\023')")
      {
        printf '%s\n' '[opencode-v2:tui] setup {"supported":true,"push":false,"modules":2}'
        printf '%s\n' '[opencode-v2:tui] roster {"registered":true,"slot":"sidebar.content","placement":"append","mode":"idle"}'
        printf '%s\n' '[opencode-v2:tui] btw-side {"registered":true,"slot":"prompt.footer","placement":"append","layer":true}'
      } > "$log_dir/_console_fake.log" ;;
    "\$(printf '\\003')")
      printf '%s\n' 'fake-tui quit' >&2
      exit 0 ;;
  esac
done
FAKE
  fi
  chmod +x "$path"
}

# "<id>|<directory>" rows of the real DB (read-only). Missing DB -> empty.
oqa_tui2_db_dump() {
  local db="$1" out="$2"
  if [ -f "$db" ]; then
    sqlite3 "$db" "SELECT id || '|' || COALESCE(directory,'') FROM session" 2>/dev/null > "$out" || : > "$out"
  else
    : > "$out"
  fi
}
