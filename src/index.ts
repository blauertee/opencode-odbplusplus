import { OdbPlusPlusPlugin } from "./plugin.ts"
import { definition } from "./v2.ts"

/**
 * One default export both OpenCode majors accept:
 *   1.x reads `server` (a function returning hooks), keyed by `id`;
 *   2.x reads `setup` (it registers tools and agents on the plugin context).
 * Each ignores the other's key. Both read the `./server` export first, which points here too. Options are documented in src/plugin.ts.
 */
export default {
  ...definition,
  server: OdbPlusPlusPlugin,
}
