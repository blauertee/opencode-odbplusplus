// What the plugin needs from OpenCode to run its own agent sessions
// (odb-mapper, odb-part), with one implementation per OpenCode major:
// 1.x hands plugins an SDK client, 2.x a context with a session domain.

export interface ModelRef {
  providerID: string
  modelID: string
}

export interface PromptResult {
  /** The agent's last text reply. */
  text?: string
  error?: string
}

export interface Sessions {
  /** A child session of `parentID`, so the user can watch it from their chat. 2.x binds the agent and model here. */
  create(input: { parentID?: string; title: string; agent: string; model?: ModelRef }): Promise<{ id?: string; error?: string }>
  /** Send one message to `agent` and resolve when it ends its turn. */
  prompt(input: { sessionID: string; agent: string; model?: ModelRef; text: string }): Promise<PromptResult>
  abort(sessionID: string): Promise<void>
  parent(sessionID: string): Promise<string | undefined>
  /** Tokens of the session's context at its last reply (0 before any); undefined when the session is gone. */
  contextTokens(sessionID: string): Promise<number | undefined>
  /** Model of an assistant message, so a subagent can run on its caller's model. */
  messageModel(sessionID: string, messageID: string): Promise<ModelRef | undefined>
}

/** "provider/model" from plugin options, as OpenCode 1.x writes models. */
export function parseModel(model: string | undefined): ModelRef | undefined {
  const i = model?.indexOf("/") ?? -1
  if (!model || i <= 0 || i === model.length - 1) return undefined
  return { providerID: model.slice(0, i), modelID: model.slice(i + 1) }
}

const message = (e: unknown) => (e instanceof Error ? e.message : JSON.stringify(e))

// ---------------------------------------------------------------- OpenCode 1.x

/** The parts of the 1.x SDK client (`PluginInput["client"]`) the plugin calls. */
export interface V1Client {
  session: {
    create(opts: { body: { parentID?: string; title?: string } }): Promise<{ data?: { id: string }; error?: unknown }>
    prompt(opts: {
      path: { id: string }
      body: { agent?: string; model?: ModelRef; parts: { type: "text"; text: string }[] }
    }): Promise<{ data?: { parts?: unknown }; error?: unknown }>
    abort(opts: { path: { id: string } }): Promise<unknown>
    get(opts: { path: { id: string } }): Promise<{ data?: unknown }>
    messages(opts: { path: { id: string } }): Promise<{ data?: unknown; error?: unknown }>
    message(opts: { path: { id: string; messageID: string } }): Promise<{ data?: unknown }>
  }
}

export function v1Sessions(client: V1Client): Sessions {
  return {
    async create({ parentID, title }) {
      const created = await client.session.create({ body: { parentID, title } })
      return created.data?.id ? { id: created.data.id } : { error: JSON.stringify(created.error ?? "no session id") }
    },
    prompt({ sessionID, agent, model, text }) {
      return client.session
        .prompt({ path: { id: sessionID }, body: { agent, ...(model ? { model } : {}), parts: [{ type: "text", text }] } })
        .then((r) => (r.error ? { error: `prompt failed: ${JSON.stringify(r.error)}` } : { text: lastText(r.data?.parts) }))
        .catch((e) => ({ error: `prompt failed: ${message(e)}` }))
    },
    async abort(sessionID) {
      await client.session.abort({ path: { id: sessionID } }).catch(() => undefined)
    },
    async parent(sessionID) {
      const r = await client.session.get({ path: { id: sessionID } }).catch(() => undefined)
      return (r?.data as { parentID?: string } | undefined)?.parentID
    },
    async contextTokens(sessionID) {
      const r = await client.session.messages({ path: { id: sessionID } }).catch(() => undefined)
      if (!r || r.error || !Array.isArray(r.data)) return undefined
      const last = (r.data as { info: { role: string; tokens?: { input: number; cache?: { read: number } } } }[])
        .map((m) => m.info)
        .reverse()
        .find((i) => i.role === "assistant" && i.tokens)
      return last?.tokens ? last.tokens.input + (last.tokens.cache?.read ?? 0) : 0
    },
    async messageModel(sessionID, messageID) {
      const r = await client.session.message({ path: { id: sessionID, messageID } }).catch(() => undefined)
      const info = (r?.data as { info?: { role: string; providerID?: string; modelID?: string } } | undefined)?.info
      return info?.role === "assistant" && info.providerID && info.modelID ? { providerID: info.providerID, modelID: info.modelID } : undefined
    },
  }
}

function lastText(parts: unknown): string | undefined {
  if (!Array.isArray(parts)) return undefined
  return [...(parts as { type: string; text?: string }[])].reverse().find((p) => p.type === "text")?.text
}

// ---------------------------------------------------------------- OpenCode 2.x

/** 2.x assistant message, as `session.context` and `session.message.get` return it. */
interface V2Message {
  id?: string
  type: string
  model?: { id: string; providerID: string }
  content?: readonly { type: string; text?: string }[]
  tokens?: { input: number; cache?: { read: number } }
  error?: unknown
}

/**
 * The parts of the 2.x plugin context's `session` domain the plugin calls
 * (`@opencode/plugin` `Plugin.Context["session"]`). Ids are branded strings there.
 */
export interface V2SessionDomain {
  create(input: { parentID?: any; title?: string; agent?: any; model?: any }): Promise<{ id: string }>
  get(input: { sessionID: any }): Promise<{ parentID?: string }>
  prompt(input: { sessionID: any; text: string }): Promise<unknown>
  /** Resolves once the session is idle. */
  wait(input: { sessionID: any }): Promise<void>
  interrupt(input: { sessionID: any }): Promise<unknown>
  context(input: { sessionID: any }): Promise<readonly any[]>
  switchAgent(input: { sessionID: any; agent: any }): Promise<void>
  switchModel(input: { sessionID: any; model: any }): Promise<void>
}

export function v2Sessions(session: V2SessionDomain): Sessions {
  const ref = (m?: ModelRef) => (m ? { id: m.modelID, providerID: m.providerID } : undefined)
  return {
    async create({ parentID, title, agent, model }) {
      try {
        const created = await session.create({ parentID, title, agent, ...(model ? { model: ref(model) } : {}) })
        return created?.id ? { id: created.id } : { error: "no session id" }
      } catch (e) {
        return { error: message(e) }
      }
    },
    async prompt({ sessionID, agent, model, text }) {
      try {
        // A reused session keeps its agent; switch in case the user changed it in the meantime.
        await session.switchAgent({ sessionID, agent }).catch(() => undefined)
        if (model) await session.switchModel({ sessionID, model: ref(model) }).catch(() => undefined)
        await session.prompt({ sessionID, text })
        await session.wait({ sessionID })
        const last = (await session.context({ sessionID })).filter((m: V2Message) => m.type === "assistant").at(-1) as V2Message | undefined
        if (last?.error) return { error: `prompt failed: ${message(last.error)}` }
        return { text: last?.content?.filter((c) => c.type === "text").at(-1)?.text }
      } catch (e) {
        return { error: `prompt failed: ${message(e)}` }
      }
    },
    async abort(sessionID) {
      await session.interrupt({ sessionID }).catch(() => undefined)
    },
    async parent(sessionID) {
      const s = await session.get({ sessionID }).catch(() => undefined)
      return s?.parentID
    },
    async contextTokens(sessionID) {
      const messages = await session.context({ sessionID }).catch(() => undefined)
      if (!Array.isArray(messages)) return undefined
      const last = (messages as V2Message[]).filter((m) => m.type === "assistant" && m.tokens).at(-1)
      return last?.tokens ? last.tokens.input + (last.tokens.cache?.read ?? 0) : 0
    },
    async messageModel(sessionID, messageID) {
      // The plugin context has no single-message read; the caller's message is in its session's context.
      const messages = await session.context({ sessionID }).catch(() => undefined)
      const m = (messages as (V2Message & { id?: string })[] | undefined)?.find((x) => x.id === messageID)
      return m?.type === "assistant" && m.model ? { providerID: m.model.providerID, modelID: m.model.id } : undefined
    },
  }
}
