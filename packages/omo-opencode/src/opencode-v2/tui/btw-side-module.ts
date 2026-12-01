import type { TuiModuleRegistration } from "./module-list"

// Leaf slot of plan task 39 (btw-side): task 39 replaces this value with the
// btw-side registration. The module list consumes the slot as-is, so an
// undefined value registers nothing and behavior is unchanged.
export const btwSideModule: TuiModuleRegistration | undefined = undefined
