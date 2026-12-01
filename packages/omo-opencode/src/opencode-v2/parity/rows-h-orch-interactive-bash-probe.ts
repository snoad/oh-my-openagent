// The child environ for the tmux-absent probe the IBASH-ABSENT row spawns.
// Kept beside the parity rows because both the check and the source-pin test
// import it, and a checks file must not become a bun-test entry (circular
// import TDZ through rows-h-reg-tools).
export function childEnvWithoutPathEntries(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toLowerCase() === "path") {
      continue
    }
    env[key] = value
  }
  env.PATH = "/nonexistent-omo-v2-ibash"
  return env
}
