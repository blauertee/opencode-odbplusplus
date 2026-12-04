// OpenCode 2.x registration (src/v2.ts) against a stand-in for the 2.x plugin context,
// and the one default export both majors load (src/index.ts).

import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../src/index.ts"
import { v2Sessions } from "../src/host.ts"
import { applyAgents, setup, toRules, type Rule } from "../src/v2.ts"

const tmp = mkdtempSync(join(tmpdir(), "odb-v2-"))

/** The 2.x agent editor: update() creates a missing agent from OpenCode's defaults. */
function agentEditor(ids: string[]) {
  const defaults = (): Rule[] => [
    { action: "*", resource: "*", effect: "allow" },
    { action: "read", resource: "*.env", effect: "ask" },
  ]
  const agents = new Map<string, any>(ids.map((id) => [id, { id, mode: "primary", hidden: false, permissions: defaults() }]))
  return {
    agents,
    list: () => [...agents.values()],
    get: (id: string) => agents.get(id),
    update: (id: string, fn: (a: any) => void) => {
      const a = agents.get(id) ?? { id, mode: "primary", hidden: false, permissions: defaults() }
      fn(a)
      agents.set(id, a)
    },
  }
}

/** Last matching rule wins, as in OpenCode. */
const effect = (rules: Rule[], action: string, resource = "*") =>
  rules.filter((r) => (r.action === "*" || r.action === action) && (r.resource === "*" || r.resource === resource)).at(-1)?.effect

function fakeContext() {
  const tools: any[] = []
  const editor = agentEditor(["build", "plan"])
  const ctx = {
    location: { directory: tmp },
    options: { designsDir: tmp },
    session: {},
    tool: { transform: async (fn: (e: any) => void) => fn({ add: (t: any) => tools.push(t) }) },
    agent: { transform: async (fn: (e: any) => void) => fn(editor) },
  }
  return { ctx, tools, editor }
}

describe("OpenCode 2.x", () => {
  test("one default export for both majors", () => {
    expect(plugin.id).toBe("opencode-odbplusplus")
    expect(typeof plugin.server).toBe("function")
    expect(typeof plugin.setup).toBe("function")
  })

  test("1.x permission maps become 2.x rules with the renamed tools", () => {
    expect(toRules({ "*": "deny", bash: "ask", task: { "*": "deny", "odb-block-explore": "allow" }, edit: "deny" })).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "shell", resource: "*", effect: "ask" },
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "odb-block-explore", effect: "allow" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "write", resource: "*", effect: "deny" },
      { action: "patch", resource: "*", effect: "deny" },
    ])
  })

  test("registers the agents and keeps private tools with their agents", async () => {
    const { ctx, editor } = fakeContext()
    await setup(ctx as never)
    const get = (id: string) => editor.agents.get(id)!
    for (const id of ["odb-mapper", "odb-part", "odb-explore", "odb-block-explore", "odb-understanding-fix"]) {
      expect(get(id)).toMatchObject({ mode: "subagent" })
      expect(get(id).system.length).toBeGreaterThan(100)
    }
    expect(get("odb-mapper").hidden).toBe(true)

    const build = get("build").permissions
    for (const t of ["odb_mapping_submit", "odb_part_answer", "odb_explore_submit_board", "odb_understanding_correct"]) expect(effect(build, t)).toBe("deny")
    expect(effect(build, "odb_component")).toBe("allow")
    expect(effect(build, "subagent", "odb-part")).toBe("deny")

    const part = get("odb-part").permissions
    expect(effect(part, "odb_part_answer")).toBe("allow")
    expect(effect(part, "odb_mapping_submit")).toBe("deny")
    expect(effect(part, "shell")).toBe("ask")
    expect(effect(part, "odb_part_ask")).toBe("deny")

    const mapper = get("odb-mapper").permissions
    expect(effect(mapper, "odb_mapping_submit")).toBe("allow")
    expect(effect(mapper, "odb_net")).toBe("allow")
    expect(effect(mapper, "read")).toBe("deny")

    const explore = get("odb-explore").permissions
    expect(effect(explore, "odb_explore_submit_board")).toBe("allow")
    expect(effect(explore, "odb_understanding_correct")).toBe("deny")
    expect(effect(explore, "subagent", "odb-block-explore")).toBe("allow")
    expect(effect(explore, "subagent", "general")).toBe("deny")
  })

  test("a user's own rules for one of our agents still win", () => {
    const editor = agentEditor(["build", "odb-part"])
    editor.agents.get("odb-part")!.permissions.push({ action: "shell", resource: "*", effect: "allow" })
    applyAgents(editor, { model: undefined, exploreOptions: { maxSubagents: 12 }, partModel: undefined, partWeb: true } as never)
    expect(effect(editor.agents.get("odb-part")!.permissions, "shell")).toBe("allow")
  })

  test("tools: JSON Schema input, checked arguments, 1.x context from the 2.x one", async () => {
    const { ctx, tools } = fakeContext()
    await setup(ctx as never)
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    expect(Object.keys(byName)).toContain("odb_part_ask")
    expect(byName.odb_component.options).toEqual({ codemode: false })
    expect(byName.odb_component.input).toMatchObject({ type: "object", properties: { refdes: { type: "string" } }, required: ["refdes"] })
    expect(byName.odb_component.input.$schema).toBeUndefined()

    const call = { sessionID: "ses_1", messageID: "msg_1", agent: "build", signal: new AbortController().signal, progress: async () => {} }
    expect(await byName.odb_designs.execute({}, call)).toEqual({ content: "No ODB++ archives in the designs directory." })
    expect(byName.odb_component.execute({}, call)).rejects.toThrow(/Invalid arguments for odb_component/)
    const denied = await byName.odb_explore_submit_board.execute({ design: "x", result: {} }, call).catch((e: Error) => e.message)
    expect(String(denied.content ?? denied)).toMatch(/only available to|Invalid arguments/)
  })

  test("sessions: prompt waits for the turn and returns the last text", async () => {
    const calls: string[] = []
    const domain = {
      create: async (i: any) => (calls.push(`create ${i.parentID} ${i.agent}`), { id: "ses_child" }),
      get: async () => ({ parentID: "ses_root" }),
      switchAgent: async (i: any) => void calls.push(`agent ${i.agent}`),
      switchModel: async (i: any) => void calls.push(`model ${i.model.providerID}/${i.model.id}`),
      prompt: async () => void calls.push("prompt"),
      wait: async () => void calls.push("wait"),
      interrupt: async () => (calls.push("interrupt"), { interrupted: true }),
      context: async () => [
        { id: "msg_u", type: "user" },
        { id: "msg_a", type: "assistant", model: { id: "m", providerID: "p" }, content: [{ type: "text", text: "first" }, { type: "tool" }, { type: "text", text: "last" }], tokens: { input: 1200, cache: { read: 300 } } },
      ],
    }
    const s = v2Sessions(domain as never)
    expect(await s.create({ parentID: "ses_root", title: "t", agent: "odb-part" })).toEqual({ id: "ses_child" })
    expect(await s.prompt({ sessionID: "ses_child", agent: "odb-part", model: { providerID: "p", modelID: "m" }, text: "q" })).toEqual({ text: "last" })
    await s.abort("ses_child")
    expect(calls).toEqual(["create ses_root odb-part", "agent odb-part", "model p/m", "prompt", "wait", "interrupt"])
    expect(await s.parent("ses_child")).toBe("ses_root")
    expect(await s.contextTokens("ses_child")).toBe(1500)
    expect(await s.messageModel("ses_child", "msg_a")).toEqual({ providerID: "p", modelID: "m" })
    expect(await s.messageModel("ses_child", "msg_u")).toBeUndefined()
  })
})
