import { OdbPlusPlusPlugin } from "./plugin.ts"
import { setup } from "./v2.ts"

/**
 * One default export both OpenCode majors accept:
 *   1.x reads `server` (a function returning hooks), keyed by `id`;
 *   2.x reads `setup` (it registers tools and agents on the plugin context).
 * Each ignores the other's key. Options are documented in src/plugin.ts.
 */
export default {
  id: "opencode-odbplusplus",
  server: OdbPlusPlusPlugin,
  setup,
}
