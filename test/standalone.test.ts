// The tools without OpenCode: tool set, MCP protocol and CLI parsing. The
// end-to-end part (real boards through the CLI and the MCP server as
// processes) is skipped until native/build.sh has produced native/lib.
import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { coerce, parseArgv } from "../src/cli.ts"
import { mcpHandler } from "../src/mcp.ts"
import { createStandalone, HOSTED_ONLY } from "../src/standalone.ts"

const root = join(import.meta.dir, "..")
const built = existsSync(process.env.ODBPP_LIB ?? join(root, "native", "lib", "libodbpp.so"))

describe("standalone tool set", () => {
  const s = createStandalone(root, { designsDir: "testdata" })
  const names = s.tools.map((t) => t.name)

  test("has the public tools and none that need OpenCode", () => {
    for (const n of ["odb_designs", "odb_component", "odb_net", "odb_overview", "odb_testpoints", "odb_understanding", "odb_mapping"]) {
      expect(names).toContain(n)
    }
    for (const n of HOSTED_ONLY) expect(names).not.toContain(n)
    expect(names).not.toContain("odb_part_ask")
  })

  test("input schemas are JSON Schema objects", () => {
    const c = s.tools.find((t) => t.name === "odb_component")!
    expect(c.inputSchema.type).toBe("object")
    expect(c.inputSchema.required).toEqual(["refdes"])
    expect(c.inputSchema.$schema).toBeUndefined()
  })

  test("odb_designs lists archives", async () => {
    const r = await s.call("odb_designs", {})
    expect(r.isError).toBe(false)
    expect(r.text).toContain("jetson-orin-baseboard.tgz")
  })

  test("bad arguments and unknown tools are errors, not throws", async () => {
    expect((await s.call("odb_component", {})).isError).toBe(true)
    expect((await s.call("odb_part_ask", { refdes: "U1", question: "?" })).text).toStartWith("Unknown tool")
    const missing = await s.call("odb_overview", { design: "nope" })
    expect(missing.isError).toBe(true)
    expect(missing.text).toContain("not found")
  })

  test("mapping repair says there is no agent", async () => {
    const r = await createStandalone(root, { designsDir: "testdata", design: "jetson-orin-baseboard" }).call("odb_mapping", { action: "repair" })
    expect(r.text).toContain("odb_mapping_submit")
  })
})

describe("MCP handler", () => {
  const handle = mcpHandler(createStandalone(root, { designsDir: "testdata" }))

  test("initialize negotiates the protocol version", async () => {
    const r: any = await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } })
    expect(r.result.protocolVersion).toBe("2025-06-18")
    expect(r.result.capabilities.tools).toBeDefined()
    const unknown: any = await handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } })
    expect(unknown.result.protocolVersion).toBe("2025-11-25")
  })

  test("notifications get no response", async () => {
    expect(await handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined()
  })

  test("tools/list and tools/call", async () => {
    const list: any = await handle({ jsonrpc: "2.0", id: 3, method: "tools/list" })
    expect(list.result.tools.map((t: any) => t.name)).toContain("odb_net")
    const call: any = await handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "odb_designs", arguments: {} } })
    expect(call.result.isError).toBe(false)
    expect(call.result.content[0].text).toContain("pixhawk")
    const bad: any = await handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "odb_component", arguments: {} } })
    expect(bad.result.isError).toBe(true)
    const unknown: any = await handle({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "nope" } })
    expect(unknown.error.code).toBe(-32602)
  })

  test("unknown methods", async () => {
    const r: any = await handle({ jsonrpc: "2.0", id: 7, method: "resources/list" })
    expect(r.error.code).toBe(-32601)
  })
})

describe("CLI arguments", () => {
  const tool = createStandalone(root).tools.find((t) => t.name === "odb_signal_path")!

  test("parses flags and coerces types from the schema", () => {
    const p = parseArgv(["odb_signal_path", "--from", "U5", "--to=J3", "--max-pins-through", "6", "--include_rails"])
    expect(p.command).toBe("odb_signal_path")
    expect(coerce(tool, p.args)).toEqual({ from: "U5", to: "J3", max_pins_through: 6, include_rails: true })
  })

  test("rejects unknown arguments", () => {
    expect(() => coerce(tool, { nope: "1" })).toThrow("has no argument nope")
  })
})

describe.skipIf(!built)("end to end via libodbpp", () => {
  const cli = join(root, "src", "cli.ts")
  const env = { ...process.env, ODB_DESIGNS_DIR: join(root, "testdata") }

  test("CLI runs a tool on a real board", () => {
    const r = Bun.spawnSync(["bun", cli, "component", "--refdes", "U10", "--design", "jetson-orin-baseboard"], { env })
    expect(r.exitCode).toBe(0)
    expect(r.stdout.toString()).toContain("TUSB1046")
  }, 60_000)

  test("CLI exits non-zero on an unknown component", () => {
    const r = Bun.spawnSync(["bun", cli, "odb_component", "--json", '{"refdes":"ZZ999","design":"jetson-orin-baseboard"}'], { env })
    expect(r.stdout.toString() + r.stderr.toString()).toContain("ZZ999")
  }, 60_000)

  test("MCP server answers over stdio", async () => {
    const proc = Bun.spawn(["bun", cli, "mcp", "--design", "jetson-orin-baseboard"], { env, stdin: "pipe", stdout: "pipe", stderr: "ignore" })
    const send = (m: object) => proc.stdin.write(JSON.stringify(m) + "\n")
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } })
    send({ jsonrpc: "2.0", method: "notifications/initialized" })
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "odb_net", arguments: { net: "+5V" } } })
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "odb_overview", arguments: {} } })
    proc.stdin.end()
    const lines = (await new Response(proc.stdout).text()).trim().split("\n").map((l) => JSON.parse(l))
    expect(lines.map((l) => l.id).sort()).toEqual([1, 2, 3])
    const byId = Object.fromEntries(lines.map((l) => [l.id, l]))
    expect(byId[2].result.isError).toBe(false)
    expect(byId[2].result.content[0].text).toContain("U17")
    expect(byId[3].result.content[0].text.length).toBeGreaterThan(200)
  }, 120_000)

  test("an orchestrator's subagents can do the plugin agents' work over MCP", async () => {
    const tmp = require("node:fs").mkdtempSync(join(require("node:os").tmpdir(), "odb-standalone-"))
    const proc = Bun.spawn(["bun", cli, "mcp"], { env: { ...env, ODB_CACHE_DIR: tmp }, stdin: "pipe", stdout: "pipe", stderr: "ignore" })
    let id = 0
    const calls: [string, object][] = [
      // mapping repair on the Altium board (no values, no test points before)
      ["odb_mapping_profile", { design: "altium.pixhawk-fmuv3", section: "gaps" }],
      ["odb_mapping_submit", {
        design: "altium.pixhawk-fmuv3",
        rules: [
          { kind: "partNameAs", field: "value", scope: { refdesPrefixes: ["R", "C"] }, confidence: "high", evidence: { note: "part names are values" } },
          { kind: "classify", feature: "testPoint", value: true, match: { part: ["PAD.04"] }, confidence: "high", evidence: { note: "single pads" } },
        ],
        unresolved: [{ target: "datasheet", reason: "absent-in-export", detail: "no datasheet property" }],
        summary: "Values for passives, test points from PAD.04.",
      }],
      ["odb_testpoints", { design: "altium.pixhawk-fmuv3" }],
      // block exploration and a correction on the KiCad board
      ["odb_explore_submit_block", { design: "jetson-orin-baseboard", block: "USB_Debug,_DP", title: "USB debug and DisplayPort", function: "FTDI USB debug port and a USB-C DP alt mode mux.", keyParts: [{ refdes: "U10", role: "USB-C DP alt mode redriver" }], interfaces: [], rails: ["+3V3"], confidence: "medium", evidence: ["odb_block"] }],
      ["odb_understanding", { design: "jetson-orin-baseboard", block: "USB_Debug,_DP" }],
      // part question saved in the notes
      ["odb_part_answer", { design: "jetson-orin-baseboard", refdes: "U10", question: "What does U10 do?", answer: "USB-C DP alt mode redriver.", source: "board", confidence: "medium" }],
      ["odb_part_context", { design: "jetson-orin-baseboard", refdes: "U10" }],
    ]
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }) + "\n")
    // One after another, like a subagent working through its steps.
    const out = proc.stdout.getReader()
    let buf = ""
    const next = async () => {
      while (!buf.includes("\n")) buf += new TextDecoder().decode((await out.read()).value)
      const i = buf.indexOf("\n")
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      return JSON.parse(line)
    }
    await next()
    const results: Record<string, string> = {}
    for (const [name, args] of calls) {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }) + "\n")
      const r = await next()
      results[name] = r.result.content[0].text
    }
    proc.stdin.end()
    expect(results.odb_mapping_profile).toContain("testPoint")
    expect(results.odb_mapping_submit).toContain("Accepted 2 rules, rejected 0")
    expect(results.odb_testpoints).toContain("FMU-SWCLK")
    expect(results.odb_explore_submit_block).not.toContain("only available")
    expect(results.odb_understanding).toContain("USB debug and DisplayPort")
    expect(results.odb_part_answer).toContain("Saved")
    expect(results.odb_part_context).toContain("USB-C DP alt mode redriver")
  }, 120_000)
})

describe("skills/odbplusplus", () => {
  const dir = join(root, "skills", "odbplusplus")
  const files = ["SKILL.md", ...require("node:fs").readdirSync(join(dir, "references")).map((f: string) => join("references", f))]
  const names = new Set(createStandalone(root).tools.map((t) => t.name))

  test("names only tools the MCP server has", () => {
    for (const f of files) {
      const text: string = require("node:fs").readFileSync(join(dir, f), "utf8")
      const unknown = [...new Set(text.match(/\bodb_[a-z_]*[a-z](?![a-z_*])/g) ?? [])].filter((n) => !names.has(n) && n !== "odb_part_ask")
      expect({ file: f, unknown }).toEqual({ file: f, unknown: [] })
    }
  })

  test("links point to existing files and the frontmatter has name and description", () => {
    const skill: string = require("node:fs").readFileSync(join(dir, "SKILL.md"), "utf8")
    expect(skill).toMatch(/^---\nname: odbplusplus\ndescription: .+\n---\n/)
    for (const [, link] of skill.matchAll(/\]\((references\/[^)]+)\)/g)) expect(existsSync(join(dir, link))).toBe(true)
  })

  test("the mapping brief carries the plugin's odb-mapper prompt", async () => {
    const { MAPPER_SYSTEM_PROMPT } = await import("../src/mapping/prompt.ts")
    const brief: string = require("node:fs").readFileSync(join(dir, "references", "mapping.md"), "utf8")
    const targets = MAPPER_SYSTEM_PROMPT.slice(MAPPER_SYSTEM_PROMPT.indexOf("## Targets"))
    expect(brief).toContain(targets)
  })
})
