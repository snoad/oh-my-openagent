import { findOpenCodeBinary, getOpenCodeVersion } from "../doctor/checks/system-binary"

export type Opencode2HostGuardDeps = {
  readonly findBinary: () => Promise<{ readonly path: string } | null>
  readonly getVersion: (binaryPath: string) => Promise<string | null>
  readonly write: (message: string) => void
}

export type Opencode2HostGuardDecision =
  | { readonly action: "allow" }
  | { readonly action: "block"; readonly exitCode: number; readonly version: string }

export const OPENCODE2_RUN_EXIT_CODE = 1

// One line, on purpose: the runner prints it verbatim as the single refusal
// message before exiting.
export function opencode2RunGuardMessage(version: string): string {
  return (
    `omo run drives OpenCode 1.x only; this machine runs OpenCode ${version} (2.x). ` +
    "OpenCode 2 users should run: opencode run"
  )
}

function majorIs(version: string, major: number): boolean {
  const head = version.slice(0, version.indexOf("."))
  return Number(head) === major
}

// Same resolver the doctor uses (findOpenCodeBinary + getOpenCodeVersion, the
// latter bounded by spawnWithTimeout). A missing binary or an unreadable
// version allows the run so V1 behavior is unchanged on those machines.
const defaultDeps: Opencode2HostGuardDeps = {
  findBinary: async () => findOpenCodeBinary(),
  getVersion: async (binaryPath) => getOpenCodeVersion(binaryPath),
  write: (message) => console.error(message),
}

export async function guardRunAgainstOpencode2(
  deps: Opencode2HostGuardDeps = defaultDeps,
): Promise<Opencode2HostGuardDecision> {
  const binary = await deps.findBinary()
  if (binary === null) return { action: "allow" }
  const version = await deps.getVersion(binary.path)
  if (version === null) return { action: "allow" }
  if (!majorIs(version, 2)) return { action: "allow" }
  deps.write(opencode2RunGuardMessage(version))
  return { action: "block", exitCode: OPENCODE2_RUN_EXIT_CODE, version }
}
