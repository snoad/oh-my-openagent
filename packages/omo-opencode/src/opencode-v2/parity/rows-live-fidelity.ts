import type { ParityRowGroupItem } from "./rows"

// Live rows kept in their own file so rows-live.ts stays within the
// 200-line file-size bound. L-27 asserts, against the real OpenCode 2.4.1
// host, that the model request sent after the scenario C shell tool call
// carries the tool arguments the model sent and the tool result the host
// produced, verbatim. L-28 is the multimodal-looker permission rule-order
// probe (GAP-2 looker share): a session created through the native
// SessionCreateInput.agent field records the observed read/grep permit-deny
// matrix of the agent's projected allowlist ruleset.
export const liveFidelityRowInputs: readonly ParityRowGroupItem[] = [
  {
    suffix: "27",
    title: "the request after a tool call carries the tool arguments and the tool result verbatim",
    kind: "live",
    is: ["IS-4"],
    wave: 2,
  },
  {
    suffix: "28",
    title:
      "a session with the multimodal-looker agent records the read/grep permit-deny matrix of its allowlist ruleset",
    kind: "live",
    is: ["IS-2"],
    wave: 6,
  },
]
