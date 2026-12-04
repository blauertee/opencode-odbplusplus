import type { Plugin } from "@opencode-ai/plugin"
import { isAbsolute, join } from "node:path"
import { datasheetText } from "./datasheet.ts"
import { AGENT_NAME, AGENT_TOOLS, agentConfig, OpencodeAgentRunner } from "./mapping/agent.ts"
import { MappingCache } from "./mapping/overlay.ts"
import { MappingService } from "./mapping/service.ts"
import { applyExploreConfig } from "./explore/agents.ts"
import { applyPartConfig, PartService } from "./part/agent.ts"
import { PartNotesStore } from "./part/notes.ts"
import { UnderstandingService } from "./explore/service.ts"
import { DesignStore } from "./store.ts"
import { createTools } from "./tools.ts"
import { v1Sessions, type Sessions, type V1Client } from "./host.ts"

/**
 * OpenCode plugin exposing PCB design inspection (ODB++, parsed in-process by
 * OdbDesign through native/libodbpp) as tool calls.
 *
 * Configuration (plugin options take precedence over environment):
 *   designsDir   / ODB_DESIGNS_DIR       where the *.tgz / *.zip archives live,
 *                                        default "designs" in the project
 *   design       / ODB_DESIGN            default design for all tools
 *   ODBPP_LIB                            path to libodbpp, default native/lib/ in this package
 *   ODB_DEBUG                            "1": OdbDesign logs everything, not just errors; a failed
 *                                        parse includes that output in its error message
 *   mappingAgent / ODB_MAPPING_AGENT     "auto" (default): repair under-mapped designs with
 *                                        the odb-mapper agent; "off": never start it on its own
 *   mappingModel / ODB_MAPPING_MODEL     "provider/model" for the agent, default OpenCode's small_model
 *   mappingDir   / ODB_MAPPING_DIR       where agent results per design are stored, default in the cache
 *   mappingWaitMs                        how long test point / datasheet tools wait for a repair (60000)
 *   mappingTimeoutMs                     max agent run time (180000)
 *   mpnLookup    / ODB_MPN_LOOKUP        "datasheet": also verify MPNs against datasheet text
 *                                        (downloads PDFs, no credentials); default "off"
 *   understandingDir / ODB_UNDERSTANDING_DIR  where explore results per design are stored,
 *                                        default in the cache
 *   schematic    / ODB_SCHEMATIC         extra schematic files or folders (comma-separated or a
 *                                        list), besides <design>.schematic.* next to the archive
 *   exploreModel / ODB_EXPLORE_MODEL     "provider/model" for the explore agents, default the session's
 *   blockExploreModel, fixModel          per-agent overrides of exploreModel
 *   exploreMaxSubagents                  block subagents per odb-explore run (12)
 *   partModel    / ODB_PART_MODEL        "provider/model" for odb-part (odb_part_ask), default the caller's
 *   partWeb      / ODB_PART_WEB          "off": odb-part does not look for datasheets on the web
 *   partDir      / ODB_PART_DIR          where per-part notes are stored, default in the cache
 *   partTimeoutMs                        max time for one odb_part_ask (300000)
 *   partContextTokens                    a part session bigger than this starts over from its notes (60000)
 */
export function createPlugin(directory: string, options: Record<string, unknown>, sessions?: Sessions) {
  const opt = (key: string, env?: string) => (options[key] as string | undefined) ?? (env ? process.env[env] : undefined)
  const num = (key: string, fallback: number) => Number(options[key] ?? fallback)
  const path = (p: string) => (isAbsolute(p) ? p : join(directory, p))

  const designsDir = path(opt("designsDir", "ODB_DESIGNS_DIR") ?? "designs")
  const mappingDir = opt("mappingDir", "ODB_MAPPING_DIR")
  const model = opt("mappingModel", "ODB_MAPPING_MODEL")

  // Without a host (the standalone MCP server and CLI, src/standalone.ts) no agent of ours runs: the
  // caller's own subagents do that work through the standalone tools (skills/odbplusplus).
  const agent = sessions ? new OpencodeAgentRunner(sessions, { timeoutMs: num("mappingTimeoutMs", 180_000) }) : undefined
  const mapping = new MappingService({
    cache: new MappingCache(undefined, mappingDir ? path(mappingDir) : undefined),
    designsDir,
    agent,
    mode: !agent || opt("mappingAgent", "ODB_MAPPING_AGENT") === "off" ? "off" : "auto",
    waitMs: num("mappingWaitMs", 60_000),
    datasheetText: opt("mpnLookup", "ODB_MPN_LOOKUP") === "datasheet" ? datasheetText : undefined,
  })
  const store = new DesignStore(designsDir, opt("design", "ODB_DESIGN"), undefined, mapping)

  const understandingDir = opt("understandingDir", "ODB_UNDERSTANDING_DIR")
  const schematic = (options.schematic as string | string[] | undefined) ?? process.env.ODB_SCHEMATIC
  const understanding = new UnderstandingService({
    designsDir,
    cacheDir: understandingDir ? path(understandingDir) : undefined,
    schematics: (Array.isArray(schematic) ? schematic : typeof schematic === "string" ? schematic.split(",") : [])
      .map((s: string) => s.trim())
      .filter(Boolean)
      .map(path),
  })
  const exploreModel = opt("exploreModel", "ODB_EXPLORE_MODEL")

  const partModel = opt("partModel", "ODB_PART_MODEL")
  const partWeb = opt("partWeb", "ODB_PART_WEB") !== "off"
  const partDir = opt("partDir", "ODB_PART_DIR")
  const part = new PartService({
    sessions,
    notes: new PartNotesStore(partDir ? path(partDir) : undefined),
    datasheetText,
    model: partModel,
    web: partWeb,
    timeoutMs: num("partTimeoutMs", 300_000),
    contextBudget: num("partContextTokens", 60_000),
  })

  const exploreOptions = {
    exploreModel,
    blockModel: opt("blockExploreModel"),
    fixModel: opt("fixModel"),
    maxSubagents: num("exploreMaxSubagents", 12),
  }
  const tools = createTools(store, agent, understanding, part, { external: !sessions })
  return { tools, store, understanding, part, model, exploreOptions, partModel, partWeb }
}

/** OpenCode 1.x: a function that gets the SDK client and returns hooks. */
export const OdbPlusPlusPlugin: Plugin = async (input, options = {}) => {
  const p = createPlugin(input.directory, options, v1Sessions(input.client as unknown as V1Client))
  return {
    tool: p.tools,

    // Register the agents and keep their write tools away from every other agent.
    async config(config) {
      const own = agentConfig(p.model ?? config.small_model)
      config.agent = { ...config.agent, [AGENT_NAME]: { ...own, ...config.agent?.[AGENT_NAME] } }
      config.tools = { ...config.tools, ...Object.fromEntries(AGENT_TOOLS.map((t) => [t, false])) }
      // Current OpenCode reads permissions, not tools, once plugins have run; last matching rule wins.
      const perm = (config as Record<string, any>).permission
      const deny = Object.fromEntries(AGENT_TOOLS.map((t) => [t, "deny" as const]))
      ;(config as Record<string, any>).permission = typeof perm === "string" ? { "*": perm, ...deny } : { ...perm, ...deny }

      applyExploreConfig(config as Record<string, any>, p.exploreOptions)
      applyPartConfig(config as Record<string, any>, { model: p.partModel, web: p.partWeb })
    },
  }
}
