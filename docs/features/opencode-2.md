# OpenCode 1.x and 2.x

The plugin runs on OpenCode 1.x and 2.x from the same clone and the same config entry. Checked with
1.19.6 and 2.4.4: both load it from `"plugin": ["/abs/path/to/clone"]` and from
`.opencode/plugins/odbplusplus.ts`, and register the same five agents with the same tools.

## How

2.x replaced the plugin API: a plugin is a default export `{ id, setup }`, and `setup` registers tools
and agents on a context (`ctx.tool.transform`, `ctx.agent.transform`) instead of returning hooks and
editing the config in a `config` hook. 1.x (since about 1.18) reads a default export `{ id, server }`.
Both read the package's `./server` export first and fall back to the main entry, so they cannot be split
by entry point. `src/index.ts` therefore exports one object with both keys; each major ignores the other's.

| | 1.x | 2.x |
|---|---|---|
| Entry | `server` = `OdbPlusPlusPlugin` (`src/plugin.ts`) | `setup` (`src/v2.ts`) |
| Tools | zod args, returned as `tool` hooks | the same definitions, input as JSON Schema from the zod args, arguments checked with zod before `execute`; kept out of Code Mode so the subagents call them by name |
| Agents | `config.agent` + `permission` maps | `Agent.Info` edits with rulesets (`{ action, resource, effect }`), translated from the same 1.x maps (`toRules`) |
| Sessions for odb-mapper / odb-part | SDK client (`session.create/prompt/abort/get/messages/message`) | `ctx.session` (`create` with agent and model, `prompt` + `wait`, `interrupt`, `get`, `context`) |

`package.json` maps both `.` and `./server` to `src/index.ts`. The plugin needs no OpenCode package at
run time: tool definitions use zod directly (`src/tool.ts`, the shape of 1.x's `tool()`), and
`@opencode-ai/plugin` and `@opencode/plugin` are optional peers, installed as dev dependencies for types
only. `tsc` checks the 2.x setup against the real `Plugin.Context` (`definition` in `src/v2.ts`), so a
2.x API change shows up as a type error when the dev dependency is bumped.

`src/host.ts` holds the session interface both use (`Sessions`), with `v1Sessions` and `v2Sessions`.
The services, tools and agent definitions are shared (`createPlugin` in `src/plugin.ts`).

### Permissions on 2.x

- Built-in tools were renamed. The translation maps `bash` to `shell`, `task` to `subagent`, and `edit`
  to `edit`, `write` and `patch`.
- Every agent that exists when the plugin's transform runs is denied the private tools of the others
  (odb-mapper's, odb-part's, and the explore write tools), and `subagent` for `odb-part`. The tools also
  check the calling agent or session themselves, as on 1.x, so an agent added later cannot use them either.
- If the user configured one of our agents themselves, the plugin's rules go right after OpenCode's
  defaults and before the user's, so the user's rules still win (last match wins). Their `system`,
  `description`, `steps` and `model` are kept.

## Differences on 2.x

- **Nested subagents:** 2.x reads the depth from `experimental.subagent_depth` (default 1), and a plugin
  cannot set it. odb-explore then does the block work itself, as its prompt already says for a refused
  launch. Set `"experimental": { "subagent_depth": 2 }` in the OpenCode config for parallel block agents.
- **odb-mapper model:** without `mappingModel`, 1.x falls back to `small_model`; 2.x plugins cannot read
  the config, so the agent runs on the default model.
- **Temperature:** odb-mapper's `temperature: 0` has no counterpart in 2.x agent settings and is dropped.
- **Subagents run in the background on 2.x:** odb-explore launches odb-block-explore and gets their
  results back as messages when they finish. odb_part_ask is unaffected: it runs odb-part itself and waits.
- **Caller's model for odb-part:** read from the calling session's context (2.x has no single-message read
  in the plugin context).

## Tests

`test/v2.test.ts` runs `setup` against a stand-in for the 2.x context: agents and their effective
permissions, the tool conversion and argument checks, and the session adapter. The real check is
`opencode debug agents` (2.x) and `opencode debug agent <name>` (1.x) from a project that registers the clone.
