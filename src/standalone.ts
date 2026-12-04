// The ODB++ tools without OpenCode: the same definitions the plugin registers
// (createPlugin in src/plugin.ts), for the MCP server (src/mcp.ts) and the
// CLI (src/cli.ts). There is no agent host here, so none of the plugin's
// agents run: odb_part_ask is left out and the mapping agent never starts.
// The caller's own subagents do that work instead (skills/odbplusplus): the
// explore write tools are open to them, and the odb-mapper and odb-part tools
// are replaced by versions that take the design and part as arguments
// (src/standalone-tools.ts).

import { AGENT_TOOLS } from "./mapping/agent.ts"
import { PART_TOOLS } from "./part/agent.ts"
import { createPlugin } from "./plugin.ts"
import { createExternalTools } from "./standalone-tools.ts"
import { inputSchema, tool, type ToolContext, type ToolDefinition } from "./tool.ts"

/** Plugin tools that need an OpenCode session host; the session-bound ones have standalone versions. */
export const HOSTED_ONLY: readonly string[] = ["odb_part_ask"]
const REPLACED: readonly string[] = [...AGENT_TOOLS, ...PART_TOOLS]

/** Descriptions that name the plugin's own agents, reworded for a caller that runs its own (skills/odbplusplus). */
const DESCRIPTIONS: Record<string, string> = {
  odb_understanding:
    "Saved high-level understanding of a PCB design: what the board is for, each block's title and function, " +
    "data flow and power, as worked out by explore runs and corrected by the user (corrections win). Also lists " +
    "schematic files that came with the design and which blocks are not explored or stale. With block: one block " +
    "in full. With mentions: which saved results mention a refdes, net or term. action 'reset' drops the saved " +
    "explore results (never the user's corrections file). Read-only otherwise; corrections go through " +
    "odb_understanding_correct.",
  odb_explore_submit_block:
    "Board exploration: save what one block does (title, function, key parts with roles, interfaces, rails, notes, " +
    "confidence, evidence). Checked against the board data; rejected parts come back as text so you can fix them " +
    "and submit again.",
  odb_explore_submit_board:
    "Board exploration: save the board-level understanding (title, purpose, summary, data flow between blocks, " +
    "power). Checked against the board data. Submit the blocks first.",
  odb_understanding_correct:
    "Board exploration: record a user's correction in <design>.understanding.md next to the archive. It wins over " +
    "saved explore results everywhere. Returns the saved results that mention the corrected block or parts, which " +
    "you then rewrite with the submit tools.",
  odb_mapping:
    "Show how a design's component properties are mapped to value, MPN, datasheet, description, manufacturer, " +
    "test points and rails: coverage, detected gaps and the rules in use. action 'reset' drops the stored mapping " +
    "(with conventions: true also the conventions learned on other designs). To repair gaps, use " +
    "odb_mapping_profile, odb_mapping_values and odb_mapping_submit.",
}

export interface StandaloneTool {
  name: string
  description: string
  /** JSON Schema of the arguments (an object schema). */
  inputSchema: Record<string, unknown>
}

export interface CallResult {
  text: string
  isError: boolean
}

export interface Standalone {
  tools: StandaloneTool[]
  call(name: string, args: unknown, signal?: AbortSignal): Promise<CallResult>
}

/**
 * The standalone tool set. `options` takes the plugin's options (designsDir, design, mappingDir,
 * understandingDir, schematic, mpnLookup, ...; see src/plugin.ts), with the same environment
 * fallbacks. Relative paths resolve against `directory`.
 */
export function createStandalone(directory: string, options: Record<string, unknown> = {}): Standalone {
  const p = createPlugin(directory, options)
  const plugin = Object.entries(p.tools as Record<string, ToolDefinition>).filter(([name]) => !HOSTED_ONLY.includes(name) && !REPLACED.includes(name))
  const defs = [...plugin, ...Object.entries(createExternalTools(p.store, p.part) as Record<string, ToolDefinition>)]
  const byName = new Map(defs.map(([name, def]) => [name, { def, ...inputSchema(def.args) }]))

  return {
    tools: [...byName].map(([name, t]) => ({ name, description: DESCRIPTIONS[name] ?? t.def.description, inputSchema: t.json })),
    async call(name, raw, signal) {
      const t = byName.get(name)
      if (!t) return { isError: true, text: `Unknown tool ${name}. Tools: ${[...byName.keys()].join(", ")}` }
      const parsed = t.schema.safeParse(raw ?? {})
      if (!parsed.success) return { isError: true, text: `Invalid arguments for ${name}: ${tool.schema.prettifyError(parsed.error)}` }
      const ctx: ToolContext = {
        sessionID: "standalone",
        messageID: "standalone",
        agent: "standalone",
        abort: signal ?? new AbortController().signal,
        metadata() {},
      }
      try {
        return { isError: false, text: await t.def.execute(parsed.data, ctx) }
      } catch (e) {
        return { isError: true, text: e instanceof Error ? e.message : String(e) }
      }
    },
  }
}
