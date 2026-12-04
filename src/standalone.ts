// The ODB++ tools without OpenCode: the same definitions the plugin registers
// (createPlugin in src/plugin.ts), for the MCP server (src/mcp.ts) and the
// CLI (src/cli.ts). There is no agent host here, so the tools that only the
// plugin's own subagents call are left out, as is odb_part_ask (it runs the
// odb-part subagent). The mapping agent never starts on its own; cached and
// user mappings still apply. Saved board understanding is read-only.

import { AGENT_TOOLS } from "./mapping/agent.ts"
import { PART_TOOLS } from "./part/agent.ts"
import { WRITE_TOOLS } from "./explore/agents.ts"
import { createPlugin } from "./plugin.ts"
import { inputSchema, tool, type ToolContext, type ToolDefinition } from "./tool.ts"

/** Tools that need an OpenCode session host or are private to the plugin's subagents. */
export const HOSTED_ONLY: readonly string[] = [...AGENT_TOOLS, ...PART_TOOLS, ...Object.keys(WRITE_TOOLS), "odb_part_ask"]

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
  const all = createPlugin(directory, options).tools as Record<string, ToolDefinition>
  const defs = Object.entries(all).filter(([name]) => !HOSTED_ONLY.includes(name))
  const byName = new Map(defs.map(([name, def]) => [name, { def, ...inputSchema(def.args) }]))

  return {
    tools: [...byName].map(([name, t]) => ({ name, description: t.def.description, inputSchema: t.json })),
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
