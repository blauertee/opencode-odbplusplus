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
`createStandalone` in `src/standalone.ts`), minus what needs OpenCode's agent sessions:

| Served | `odb_designs`, `odb_overview`, `odb_block`, `odb_interfaces`, `odb_component`, `odb_net`, `odb_signal_path`, `odb_search`, `odb_testpoints`, `odb_datasheet`, `odb_mapping`, `odb_understanding` |
|---|---|
| Left out | `odb_part_ask` (runs the odb-part subagent), and the subagents' private tools (`odb_mapping_profile/values/submit`, `odb_part_context/datasheet/answer`, `odb_explore_submit_block/board`, `odb_understanding_correct`) |

Differences from the plugin:

- **Property mapping:** the mapping agent never runs. Mappings it saved earlier (shared cache, or
  `ODB_MAPPING_DIR`), learned conventions and the user's overrides still apply. `odb_mapping` shows the
  status and can `reset`; `repair` says the agent is not available.
- **Board understanding:** `odb_understanding` reads what the explore agents saved under OpenCode and the
  user's `<design>.understanding.md` corrections; there is no way to write new results from here.
- Tool errors (unknown design, bad arguments, parse failures) come back as MCP tool results with
  `isError: true`, or from the CLI on stderr with exit code 1 (2 for usage errors).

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

`test/standalone.test.ts`: the tool set, the MCP handler and CLI argument parsing; once native/lib is built,
the CLI and the MCP server run as processes against `testdata/jetson-orin-baseboard.tgz`.

Checked by hand with the official MCP TypeScript SDK client (1.32.2: initialize, list, calls, an argument
error) and with OpenCode 2.4.4 as the MCP client (`"mcp": { "odb": { "type": "local", "command": [...] } }`;
2.x runs MCP tools through Code Mode). For checks inside OpenCode without a model, point a custom
`@ai-sdk/openai-compatible` provider at a small local server that answers with scripted tool calls.
