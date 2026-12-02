import type { ViewNode } from "../../features/tui-sidebar/element-helpers"
import type { RosterSolidNode, RosterSolidRuntime } from "./roster-types"

// The V1 materializer port (src/tui.ts materialize + materializeNode): a
// ViewNode tree becomes live host elements through the structural solid
// runtime. Ported functions, not an import: src/tui.ts is hash-pinned
// byte-identical and the V1 tree relied on V1 slot internals.

export function materialize(nodes: readonly ViewNode[], solid: RosterSolidRuntime): RosterSolidNode {
  const root = solid.createElement("box")
  solid.setProp(root, "flexDirection", "column")
  for (const node of nodes) {
    solid.insert(root, materializeNode(node, solid))
  }
  return root
}

function materializeNode(node: ViewNode, solid: RosterSolidRuntime): RosterSolidNode {
  const element = solid.createElement(node.kind)
  for (const [name, value] of Object.entries(node.props)) {
    solid.setProp(element, name, value)
  }
  if (node.kind === "text") {
    solid.insert(element, node.text ?? "")
  }
  for (const child of node.children ?? []) {
    solid.insert(element, materializeNode(child, solid))
  }
  return element
}
