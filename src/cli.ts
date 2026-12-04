#!/usr/bin/env bun
// Command line entry for the ODB++ tools without OpenCode (src/standalone.ts):
//
//   odbplusplus mcp                         MCP server on stdio
//   odbplusplus tools [--json]              list the tools (with --json: name, description, input schema)
//   odbplusplus <tool> [--arg value ...]    run one tool and print its text
//   odbplusplus <tool> --json '{"refdes":"U10"}'
//
// Global options (before or after the tool name): --designs-dir <dir>, --design <name>, --cwd <dir>.
// Everything else the plugin reads from the environment (ODB_*, ODBPP_LIB) works the same.

import { createStandalone, type StandaloneTool } from "./standalone.ts"
import { serveStdio } from "./mcp.ts"

const USAGE = `Usage:
  odbplusplus mcp                          serve the tools over MCP (stdio)
  odbplusplus tools [--json]               list the tools
  odbplusplus <tool> [--<arg> <value>...]  run one tool, e.g. odbplusplus odb_component --refdes U10
  odbplusplus <tool> --json '<args>'       arguments as one JSON object
  odbplusplus <tool> --help                the tool's description and arguments

Options: --designs-dir <dir> (default ./designs, or ODB_DESIGNS_DIR)
         --design <name>     default design (or ODB_DESIGN)
         --cwd <dir>         directory relative paths resolve against (default: current)`

export interface Parsed {
  command?: string
  args: Record<string, string | true>
  json?: string
  help: boolean
}

/** `--key value`, `--key=value` and bare `--flag`. Repeated keys keep the last value. */
export function parseArgv(argv: string[]): Parsed {
  const out: Parsed = { args: {}, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "-h" || a === "--help") out.help = true
    else if (a.startsWith("--")) {
      const eq = a.indexOf("=")
      const key = eq === -1 ? a.slice(2) : a.slice(2, eq)
      const next = argv[i + 1]
      const value = eq !== -1 ? a.slice(eq + 1) : next !== undefined && !next.startsWith("--") ? (i++, next) : true
      if (key === "json" && typeof value === "string") out.json = value
      else out.args[key] = value
    } else if (!out.command) out.command = a
    else throw new Error(`Unexpected argument: ${a}`)
  }
  return out
}

/** CLI strings as the types the tool's JSON Schema asks for. */
export function coerce(tool: StandaloneTool, args: Record<string, string | true>): Record<string, unknown> {
  const props = (tool.inputSchema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[] }>
  const out: Record<string, unknown> = {}
  for (const [raw, value] of Object.entries(args)) {
    const key = props[raw] ? raw : raw.replaceAll("-", "_")
    const type = props[key]?.type
    if (!props[key]) throw new Error(`${tool.name} has no argument ${raw}. Arguments: ${Object.keys(props).join(", ") || "none"}`)
    if (type === "boolean") out[key] = value === true || !/^(false|0|no)$/i.test(value)
    else if (value === true) throw new Error(`--${raw} needs a value`)
    else if (type === "number" || type === "integer") out[key] = Number(value)
    else if (type === "array" || type === "object") out[key] = JSON.parse(value)
    else out[key] = value
  }
  return out
}

function toolHelp(t: StandaloneTool): string {
  const props = (t.inputSchema.properties ?? {}) as Record<string, { type?: string; description?: string; enum?: unknown[] }>
  const required = new Set((t.inputSchema.required as string[] | undefined) ?? [])
  const lines = Object.entries(props).map(
    ([k, p]) => `  --${k} <${p.enum ? p.enum.join("|") : (p.type ?? "value")}>${required.has(k) ? " (required)" : ""}  ${p.description ?? ""}`,
  )
  return `${t.name}: ${t.description}\n\n${lines.length ? lines.join("\n") : "  (no arguments)"}`
}

export async function main(argv: string[]): Promise<number> {
  let parsed: Parsed
  try {
    parsed = parseArgv(argv)
  } catch (e) {
    console.error(`${(e as Error).message}\n\n${USAGE}`)
    return 2
  }
  const { args } = parsed
  const str = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : undefined)
  const options: Record<string, unknown> = {}
  if (str("designs-dir")) options.designsDir = str("designs-dir")
  // --design is the default design for "mcp"/"tools", and the tool's own design argument otherwise.
  const isTool = parsed.command && !["mcp", "tools"].includes(parsed.command)
  if (!isTool && str("design")) options.design = str("design")
  const cwd = str("cwd") ?? process.cwd()
  delete args["cwd"]
  delete args["designs-dir"]
  if (!isTool) delete args["design"]

  if (!parsed.command || (parsed.help && !isTool)) {
    console.log(USAGE)
    return parsed.command || parsed.help ? 0 : 2
  }

  const server = createStandalone(cwd, options)

  if (parsed.command === "mcp") {
    // stdout carries the protocol; keep stray logging off it.
    console.log = console.info = console.debug = (...a: unknown[]) => console.error(...a)
    await serveStdio(server)
    return 0
  }

  if (parsed.command === "tools") {
    if (args.json) console.log(JSON.stringify(server.tools, null, 2))
    else for (const t of server.tools) console.log(`${t.name.padEnd(24)} ${t.description.split(/(?<=[a-z0-9)]\.)\s(?=[A-Z])/)[0]}`)
    return 0
  }

  const t = server.tools.find((x) => x.name === parsed.command || x.name === `odb_${parsed.command}`)
  if (!t) {
    console.error(`Unknown tool ${parsed.command}. Run "odbplusplus tools" for the list.`)
    return 2
  }
  if (parsed.help) {
    console.log(toolHelp(t))
    return 0
  }
  let input: Record<string, unknown>
  try {
    input = { ...(parsed.json ? JSON.parse(parsed.json) : {}), ...coerce(t, args) }
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  const r = await server.call(t.name, input)
  ;(r.isError ? console.error : console.log)(r.text)
  return r.isError ? 1 : 0
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
