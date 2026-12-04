// Model Context Protocol server over stdio (newline-delimited JSON-RPC 2.0),
// serving the standalone tool set (src/standalone.ts). Implements what a tool
// server needs: initialize, ping, tools/list, tools/call, and cancellation.
// Hand-written so the package keeps zod as its only run-time dependency.

import { createInterface } from "node:readline"
import type { Standalone } from "./standalone.ts"

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
const VERSION = "0.1.0"

type Id = string | number
interface Message {
  jsonrpc: "2.0"
  id?: Id | null
  method?: string
  params?: any
}

export interface McpServerOptions {
  /** Where responses go, one JSON object per line. Default: stdout. */
  write?: (line: string) => void
  /** Diagnostics. Default: stderr (stdout is the protocol channel). */
  log?: (line: string) => void
}

/** Handles one JSON-RPC message; resolves to the response, or undefined for notifications. */
export function mcpHandler(server: Standalone) {
  const running = new Map<Id, AbortController>()

  const result = (id: Id, value: unknown) => ({ jsonrpc: "2.0" as const, id, result: value })
  const error = (id: Id | null, code: number, message: string) => ({ jsonrpc: "2.0" as const, id, error: { code, message } })

  return async function handle(msg: Message): Promise<object | undefined> {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return msg?.id !== undefined ? error(msg.id ?? null, -32600, "Invalid request") : undefined
    }
    const { id, method, params } = msg
    if (id === undefined || id === null) {
      if (method === "notifications/cancelled") running.get(params?.requestId)?.abort()
      return undefined
    }
    switch (method) {
      case "initialize": {
        const asked = params?.protocolVersion
        return result(id, {
          protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "odbplusplus", title: "ODB++ PCB design inspection", version: VERSION },
          instructions:
            "Inspect PCB designs (ODB++ archives). Start with odb_designs and odb_overview, then drill down with " +
            "odb_block, odb_interfaces, odb_component, odb_net, odb_signal_path and odb_testpoints.",
        })
      }
      case "ping":
        return result(id, {})
      case "tools/list":
        return result(id, {
          tools: server.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
        })
      case "tools/call": {
        if (typeof params?.name !== "string") return error(id, -32602, "tools/call needs a tool name")
        if (!server.tools.some((t) => t.name === params.name)) return error(id, -32602, `Unknown tool: ${params.name}`)
        const abort = new AbortController()
        running.set(id, abort)
        try {
          const r = await server.call(params.name, params.arguments ?? {}, abort.signal)
          return result(id, { content: [{ type: "text", text: r.text }], isError: r.isError })
        } finally {
          running.delete(id)
        }
      }
      default:
        return error(id, -32601, `Method not found: ${method}`)
    }
  }
}

/** Serve MCP on stdin/stdout until stdin closes. */
export function serveStdio(server: Standalone, opts: McpServerOptions = {}): Promise<void> {
  const write = opts.write ?? ((line: string) => process.stdout.write(line + "\n"))
  const log = opts.log ?? ((line: string) => process.stderr.write(line + "\n"))
  const handle = mcpHandler(server)
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  const pending = new Set<Promise<void>>()

  rl.on("line", (line) => {
    if (!line.trim()) return
    let msg: Message
    try {
      msg = JSON.parse(line)
    } catch {
      write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }))
      return
    }
    // Requests run concurrently; each answers when it is done.
    const p = handle(msg)
      .then((res) => {
        if (res) write(JSON.stringify(res))
      })
      .catch((e) => {
        log(`odbplusplus mcp: ${e instanceof Error ? e.stack : e}`)
        if (msg.id !== undefined && msg.id !== null) write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(e) } }))
      })
      .finally(() => pending.delete(p))
    pending.add(p)
  })
  return new Promise((resolve) => rl.on("close", () => void Promise.allSettled([...pending]).then(() => resolve())))
}
