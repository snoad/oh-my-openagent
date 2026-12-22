import { TEAM_TOOL_DENYLIST } from "./agent-tool-restrictions"

export type SessionPermissionRule = {
  permission: string
  action: "allow" | "deny"
  pattern: string
}

export const QUESTION_DENIED_SESSION_PERMISSION: SessionPermissionRule[] = [
  { permission: "question", action: "deny", pattern: "*" },
]

export function buildDelegationSessionPermission(input: { includeTeamToolDenylist: boolean }): SessionPermissionRule[] {
  if (!input.includeTeamToolDenylist) {
    return QUESTION_DENIED_SESSION_PERMISSION
  }
  return [
    ...QUESTION_DENIED_SESSION_PERMISSION,
    ...Object.keys(TEAM_TOOL_DENYLIST).map((permission): SessionPermissionRule => ({
      permission,
      action: "deny",
      pattern: "*",
    })),
  ]
}
