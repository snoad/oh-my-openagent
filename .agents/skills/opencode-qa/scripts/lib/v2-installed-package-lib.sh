#!/usr/bin/env bash
# v2-installed-package-lib.sh - helpers for v2-installed-package-smoke.sh
# (live row L-19, plan task 42): the installed-package smoke.
#
# The smoke installs the repo's own npm tarball into a throwaway project and
# points OpenCode 2 and V1 sandboxes at the installed package DIRECTORY, so
# the official "test the installed package rather than only a workspace-linked
# copy" verification step is executable.
#
# Sourced library (no $1 dispatch guard: a sourced lib sees the CALLER's
# positional parameters). Every helper is prefixed oqa_ip_.
#
# No fixed waits in this file: waits ride the existing QA library polls
# (oqa_v2_wait_ready / oqa_v2_wait_plugin / oqa_wait_http), each bounded
# under `timeout -k 5` by the caller.

# The npm manifest name of the repo root (the tarball's package name decides
# the node_modules/<name> install directory; the local manifest name rules,
# not the published alias).
oqa_ip_package_name() {
  local repo_root="$1"
  jq -r '.name' "$repo_root/package.json" 2>/dev/null
}

# Locate the installed package directory and require a loadable plugin entry.
# Prints the directory on success; exits 1 when the install is unusable.
oqa_ip_find_install() {
  local project="$1" pkg_name="$2" dir
  dir="$project/node_modules/$pkg_name"
  [ -d "$dir" ] || return 1
  [ -f "$dir/package.json" ] || return 1
  [ -f "$dir/dist/index.js" ] || return 1
  printf '%s\n' "$dir"
}

# Write the LEGACY plugin array form - exactly the config shape the installer
# writes today (the `plugin` array with one entry), pointed at an absolute
# package directory.
oqa_ip_write_legacy_plugin_config() {
  local config_dir="$1" plugin_dir="$2"
  mkdir -p "$config_dir" || return 1
  printf '{"plugin":["%s"]}\n' "$plugin_dir" > "$config_dir/opencode.json"
}

# The `plugins` object form (the newer config shape). Only used by the
# self-test as the NEGATIVE case for the form detector.
oqa_ip_write_object_form_config() {
  local config_dir="$1" plugin_dir="$2"
  mkdir -p "$config_dir" || return 1
  printf '{"plugins":{"oh-my-openagent":"%s"}}\n' "$plugin_dir" > "$config_dir/opencode.json"
}

# Positive: the file carries the legacy `plugin` array form with exactly the
# wanted entry and no `plugins` object. Negative (exit 1): any other shape.
oqa_ip_config_is_legacy_array_form() {
  local config_file="$1" plugin_dir="$2"
  [ -f "$config_file" ] || return 1
  jq -e --arg dir "$plugin_dir" \
    'has("plugin") and (.plugin == [$dir]) and ((.plugins // null) == null)' \
    "$config_file" > /dev/null 2>&1
}

# The plugin's state status from a GET /api/plugin payload: prints
# "active" / "error" / "" (empty when the id is absent).
oqa_ip_plugin_status() {
  local api_json="$1" plugin_id="$2"
  printf '%s' "$api_json" | jq -r --arg id "$plugin_id" \
    '.data[]? | select(.id == $id) | .state.status // ""' 2>/dev/null | head -1
}

# The ONE verdict line the driver parses: `L-19 (PASS): ...` / `L-19 (FAIL): ...`
oqa_ip_verdict() {
  local outcome="$1" summary="$2"
  printf 'L-19 (%s): %s\n' "$outcome" "$summary"
}
