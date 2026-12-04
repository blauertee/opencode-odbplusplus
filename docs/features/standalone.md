# Without OpenCode: MCP server and CLI

The ODB++ tools also run outside OpenCode, for any agent harness that speaks the Model Context Protocol
(Claude Code, Claude Desktop, Cursor, Codex, OpenCode itself, ...) or for scripts:

```bash
bun src/cli.ts mcp [--designs-dir <dir>] [--design <name>]   # MCP server on stdio
bun src/cli.ts tools                                          # list the tools
bun src/cli.ts component --refdes U10 --design jetson-orin-baseboard
bun src/cli.ts odb_signal_path --json '{"from":"U5","to":"J3"}'
bun src/cli.ts component --help                               # a tool's arguments
```

`package.json` declares the CLI as the `odbplusplus` bin, so `bun link` in the clone puts it on the PATH.
The same native library is needed (`bun run build:native`), and the same environment variables apply
(`ODB_DESIGNS_DIR`, `ODB_DESIGN`, `ODBPP_LIB`, `ODB_MAPPING_DIR`, `ODB_UNDERSTANDING_DIR`, `ODB_SCHEMATIC`,
`ODB_MPN_LOOKUP`, ...). Relative paths resolve against the current directory, or `--cwd`.

## What it serves

The same tool definitions the plugin registers (`createPlugin` in `src/plugin.ts`, wrapped by
`createStandalone` in `src/standalone.ts`). None of the plugin's agents run here; the caller's own
subagents do that work instead, guided by the skill in `skills/odbplusplus` (below).

| | Tools |
|---|---|
| Read | `odb_designs`, `odb_overview`, `odb_block`, `odb_interfaces`, `odb_component`, `odb_net`, `odb_signal_path`, `odb_search`, `odb_testpoints`, `odb_datasheet`, `odb_mapping`, `odb_understanding` |
| Board exploration | `odb_explore_submit_block`, `odb_explore_submit_board`, `odb_understanding_correct`: the plugin's tools, open to any caller here (in OpenCode only the explore agents may call them) |
| Mapping repair | `odb_mapping_profile`, `odb_mapping_values`, `odb_mapping_submit` (`src/standalone-tools.ts`): odb-mapper's tools, taking `design` instead of finding the agent run by session. A submit is validated like the agent's and its accepted rules are stored as the design's mapping right away (`MappingService.submitExternal`); conventions are promoted as after an agent run |
| Part questions | `odb_part_context`, `odb_part_datasheet`, `odb_part_answer`: odb-part's tools, taking `refdes` and `design`. They use the same per-part notes (`PartService.external`): datasheet found earlier, failed links, saved answers |
| Left out | `odb_part_ask`, which starts the odb-part agent |

Descriptions that name the plugin's agents are reworded for an outside caller. `odb_mapping` action
`repair` points at the mapping tools. Tool errors (unknown design, bad arguments, parse failures) come
back as MCP tool results with `isError: true`, or from the CLI on stderr with exit code 1 (2 for usage
errors).

Results land in the same stores the plugin uses (the cache under `ODB_CACHE_DIR`, or the configured
`ODB_MAPPING_DIR`, `ODB_UNDERSTANDING_DIR`, `ODB_PART_DIR`), so work done from another harness shows up in
OpenCode and the other way round.

## Skill for other orchestrators

`skills/odbplusplus/` is an Agent Skill (`SKILL.md` with `name` and `description`, plus `references/`)
for harnesses that load skills, such as Claude Code (`~/.claude/skills/odbplusplus`). It tells the
orchestrator which questions to answer directly with the read tools and which workflows to hand to
subagents it launches itself, with a ready-to-fill brief for each:

| Reference | Plugin counterpart |
|---|---|
| `explore.md`: orchestrator steps plus the block subagent brief, block subagents in parallel | odb-explore + odb-block-explore |
| `understanding-fix.md` | odb-understanding-fix |
| `part-questions.md`: check the notes first, then one subagent per part | odb_part_ask + odb-part |
| `mapping.md`: the odb-mapper prompt itself, plus the design line | odb-mapper |
| `setup.md`: building, registering the MCP server, installing the skill | |

The briefs follow the prompts in `src/explore/prompts.ts`, `src/part/prompt.ts` and `src/mapping/prompt.ts`.
`test/standalone.test.ts` checks that the skill names only tools the server has, that its links resolve,
and that `mapping.md` still carries the odb-mapper prompt's rules verbatim. When a prompt changes, update
the brief with it.

## MCP server

`src/mcp.ts` implements MCP over stdio (newline-delimited JSON-RPC 2.0) by hand, so the package keeps zod as
its only run-time dependency: `initialize` (protocol versions 2024-11-05 to 2025-11-25), `ping`,
`tools/list`, `tools/call` and `notifications/cancelled` (aborts the call's signal). Input schemas are the
JSON Schema of each tool's zod arguments, as on OpenCode 2.x (`inputSchema` in `src/tool.ts`). Requests are
answered concurrently. stdout carries only the protocol: `console.log` goes to stderr, and the native
library already logs to stderr only.

Registering it, e.g. in Claude Code:

```bash
claude mcp add odbplusplus -- bun /path/to/clone/src/cli.ts mcp --designs-dir /path/to/designs
```

or in any client's JSON config:

```json
{ "mcpServers": { "odbplusplus": { "command": "bun", "args": ["/path/to/clone/src/cli.ts", "mcp"], "env": { "ODB_DESIGNS_DIR": "/path/to/designs" } } } }
```

## Tests

`test/standalone.test.ts`: the tool set, the MCP handler, CLI argument parsing and the skill; once native/lib
is built, the CLI and the MCP server run as processes against the test boards, including one session that does
what the subagents would: a mapping repair on the Altium board (values and test points), a block result and a
saved part answer on the KiCad board.

Checked by hand with the official MCP TypeScript SDK client (1.32.2: initialize, list, calls, an argument
error) and with OpenCode 2.4.4 as the MCP client (`"mcp": { "odb": { "type": "local", "command": [...] } }`;
2.x runs MCP tools through Code Mode). For checks inside OpenCode without a model, point a custom
`@ai-sdk/openai-compatible` provider at a small local server that answers with scripted tool calls.
