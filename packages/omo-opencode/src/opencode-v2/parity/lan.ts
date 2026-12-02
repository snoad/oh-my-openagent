// Number of parity waves whose hermetic rows have fully landed. The wave gate
// bumps this only after every hermetic row of that wave is checked (Definition
// of done item 8 of the opencode-v2-compat plan). Wave 5 raises it at wave
// start so its rows can be checked, and the hook coverage test stays red
// until every wave-5 hook key is invoked.
export const LANDED_WAVES = 5
