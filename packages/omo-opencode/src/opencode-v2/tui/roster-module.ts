import type { TuiModuleRegistration } from "./module-list"

// Leaf slot of plan task 38 (sidebar roster): task 38 replaces this value
// with the roster registration. The module list consumes the slot as-is, so
// an undefined value registers nothing and behavior is unchanged.
export const rosterModule: TuiModuleRegistration | undefined = undefined
