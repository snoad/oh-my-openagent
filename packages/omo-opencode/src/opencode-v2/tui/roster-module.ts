import type { TuiModuleRegistration } from "./module-list"
import { registerSidebarRoster } from "./sidebar-roster"

// Leaf slot of plan task 38 (sidebar roster): the real registration of the
// sidebar.content roster module. The ordered module list consumes this leaf.
export const rosterModule: TuiModuleRegistration = { id: "sidebar-roster", register: registerSidebarRoster }
