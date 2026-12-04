// OpenCode 2.x: the same tools and agents, registered through the 2.x plugin
// context instead of 1.x's returned hooks and config hook.
//
// 2.x has no config hook: agents are edited with `ctx.agent.transform`, each
// with a permission ruleset ({ action, resource, effect }, last match wins),
// and tools are added with `ctx.tool.transform`. Built-in tools were renamed
// (bash -> shell, task -> subagent), so the 1.x permission maps are
// translated here rather than written twice.

import type { Plugin } from "@opencode/plugin"
import { tool } from "./tool.ts"
import { AGENT_NAME, AGENT_TOOLS, agentConfig } from "./mapping/agent.ts"
import { exploreAgentConfigs, WRITE_TOOLS } from "./explore/agents.ts"
import { PART_AGENT, PART_TOOLS, partAgentConfig } from "./part/agent.ts"
import { parseModel, v2Sessions, type V2SessionDomain } from "./host.ts"
import { createPlugin } from "./plugin.ts"

type Action = "allow" | "ask" | "deny"
type V1Permission = Record<string, Action | Record<string, Action>>
export interface Rule {
  action: string
  resource: string
  effect: Action
}

/** The 1.x agent config the plugin builds (see agentConfig, partAgentConfig, exploreAgentConfigs). */
export interface V1Agent {
  mode: "subagent" | "primary" | "all"
  hidden?: boolean
  description: string
  prompt: string
  model?: string
  steps: number
  permission: V1Permission
}

/** 1.x permission keys that are named differently in 2.x. One 1.x key can stand for several 2.x tools. */
const RENAMED: Record<string, string[]> = {
  bash: ["shell"],
  task: ["subagent"],
  edit: ["edit", "write", "patch"],
}

/** A 1.x permission map as 2.x rules, in the same order (both are last-match-wins). */
export function toRules(permission: V1Permission): Rule[] {
  const rules: Rule[] = []
  for (const [key, value] of Object.entries(permission)) {
    for (const action of RENAMED[key] ?? [key]) {
      if (typeof value === "string") rules.push({ action, resource: "*", effect: value })
      else for (const [resource, effect] of Object.entries(value)) rules.push({ action, resource, effect })
    }
  }
  return rules
}

/** The agent-level edit 2.x expects (`Agent.Info`, mutable). */
interface V2Agent {
  model?: { id: string; providerID: string }
  system?: string
  description?: string
  mode: "subagent" | "primary" | "all"
  hidden: boolean
  steps?: number
  permissions: Rule[]
}

interface AgentEditor {
  list(): readonly { id: string }[]
  get(id: string): V2Agent | undefined
  update(id: string, fn: (agent: V2Agent) => void): void
}

/** OpenCode's own default rules for a new 2.x agent start with these; ours go right after them. */
const isDefaultRule = (r: Rule) => r.action === "*" || (r.action === "read" && r.resource.startsWith("*.env"))

/**
 * Add or update one agent. Rules of an agent the user configured stay after
 * ours, so the user's rules still win.
 */
export function applyAgent(editor: AgentEditor, id: string, cfg: V1Agent) {
  const existed = editor.get(id) !== undefined
  editor.update(id, (agent) => {
    const model = parseModel(cfg.model)
    if (model && (!existed || !agent.model)) agent.model = { id: model.modelID, providerID: model.providerID }
    if (!existed || !agent.system) agent.system = cfg.prompt
    if (!existed || !agent.description) agent.description = cfg.description
    if (!existed || !agent.steps) agent.steps = cfg.steps
    agent.mode = cfg.mode
    agent.hidden = cfg.hidden ?? false
    const at = agent.permissions.findIndex((r) => !isDefaultRule(r))
    agent.permissions.splice(at === -1 ? agent.permissions.length : at, 0, ...toRules(cfg.permission))
  })
}

/** The agents' private tools, and who may call them. */
function privateTools(): Record<string, readonly string[]> {
  return {
    ...Object.fromEntries(AGENT_TOOLS.map((t) => [t, [AGENT_NAME]])),
    ...Object.fromEntries(PART_TOOLS.map((t) => [t, [PART_AGENT]])),
    ...WRITE_TOOLS,
  }
}

export function applyAgents(editor: AgentEditor, p: ReturnType<typeof createPlugin>) {
  const ours: Record<string, V1Agent> = {
    [AGENT_NAME]: agentConfig(p.model),
    ...exploreAgentConfigs(p.exploreOptions),
    [PART_AGENT]: partAgentConfig({ model: p.partModel, web: p.partWeb }),
  }
  for (const [id, cfg] of Object.entries(ours)) applyAgent(editor, id, cfg)
  // Private tools only for their agents, and odb-part only through odb_part_ask (its session reuse and notes).
  const owners = privateTools()
  for (const { id } of editor.list()) {
    editor.update(id, (agent) => {
      for (const [t, allowed] of Object.entries(owners)) if (!allowed.includes(id)) agent.permissions.push({ action: t, resource: "*", effect: "deny" })
      agent.permissions.push({ action: "subagent", resource: PART_AGENT, effect: "deny" })
    })
  }
}

/** A 1.x tool definition, as createTools returns them. */
interface V1Tool {
  description: string
  args: Record<string, any>
  execute(args: any, ctx: any): Promise<string>
}

/** A 1.x tool as a 2.x tool: JSON Schema input from the zod args, the 1.x context rebuilt from the 2.x one. */
export function toV2Tool(name: string, def: V1Tool) {
  const z = tool.schema
  const schema = z.object(def.args)
  const { $schema: _, ...input } = z.toJSONSchema(schema) as Record<string, unknown>
  return {
    name,
    description: def.description,
    input,
    // The subagents call these by name; keep them out of Code Mode.
    options: { codemode: false },
    execute: async (raw: unknown, ctx: { sessionID: string; messageID: string; agent: string; signal: AbortSignal; progress: (m: Record<string, unknown>) => Promise<void> }) => {
      const parsed = schema.safeParse(raw ?? {})
      if (!parsed.success) throw new Error(`Invalid arguments for ${name}: ${z.prettifyError(parsed.error)}`)
      const v1ctx = {
        sessionID: ctx.sessionID,
        messageID: ctx.messageID,
        agent: ctx.agent,
        // Read lazily: reading ctx.signal opts a 2.x tool into cooperative stop, which only odb_part_ask handles.
        get abort() {
          return ctx.signal
        },
        metadata: (m: { title?: string; metadata?: Record<string, unknown> }) => {
          void ctx.progress({ ...(m.title ? { title: m.title } : {}), ...m.metadata, ...(m.metadata?.sessionId ? { sessionID: m.metadata.sessionId } : {}) }).catch(() => undefined)
        },
      }
      return { content: await def.execute(parsed.data, v1ctx) }
    },
  }
}

/**
 * The parts of the 2.x plugin context the plugin uses. `@opencode/plugin` is only a dev dependency (for
 * types), so this is declared here and checked against the real `Plugin.Context` below.
 */
export interface V2Context {
  location: { directory: string }
  options?: Record<string, unknown>
  session: V2SessionDomain
  tool: { transform(fn: (editor: { add(tool: unknown): void }) => void): Promise<unknown> }
  agent: { transform(fn: (editor: AgentEditor) => void): Promise<unknown> }
}

/** OpenCode 2.x setup (`Plugin.define({ id, setup })`). */
export const setup = async (ctx: V2Context) => {
  const p = createPlugin(ctx.location.directory, ctx.options ?? {}, v2Sessions(ctx.session))
  await ctx.tool.transform((editor) => {
    for (const [name, def] of Object.entries(p.tools)) editor.add(toV2Tool(name, def as unknown as V1Tool))
  })
  await ctx.agent.transform((editor) => applyAgents(editor, p))
}

/** Compile-time check: the real 2.x context fits what setup expects (fails `tsc` if the 2.x API drifts). */
export const definition: { id: string; setup: (ctx: Plugin.Context) => Promise<void> } = { id: "opencode-odbplusplus", setup }
