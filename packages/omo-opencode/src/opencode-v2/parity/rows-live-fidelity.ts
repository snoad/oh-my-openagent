import type { ParityRowGroupItem } from "./rows"

// Live row L-27, kept in its own file so rows-live.ts stays within the
// 200-line file-size bound. The row asserts, against the real OpenCode
// 2.4.1 host, that the model request sent after the scenario C shell tool
// call carries the tool arguments the model sent and the tool result the
// host produced, verbatim.
export const liveFidelityRowInputs: readonly ParityRowGroupItem[] = [
  {
    suffix: "27",
    title: "the request after a tool call carries the tool arguments and the tool result verbatim",
    kind: "live",
    is: ["IS-4"],
    wave: 2,
  },
]
