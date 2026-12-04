# Setup

Needs Bun, a clone of https://github.com/blauertee/opencode-odbplusplus and its native library:

```bash
git clone https://github.com/blauertee/opencode-odbplusplus ~/.local/share/opencode-odbplusplus
cd ~/.local/share/opencode-odbplusplus
bun install --production
bun run build:native      # needs cmake, ninja, g++, protobuf, libarchive, zlib, asio, abseil (see README)
```

Register the MCP server with your harness. Claude Code:

```bash
claude mcp add odbplusplus -- bun ~/.local/share/opencode-odbplusplus/src/cli.ts mcp --designs-dir /path/to/designs
```

Any client with a JSON config:

```json
{ "mcpServers": { "odbplusplus": {
  "command": "bun",
  "args": ["/home/you/.local/share/opencode-odbplusplus/src/cli.ts", "mcp"],
  "env": { "ODB_DESIGNS_DIR": "/path/to/designs" }
} } }
```

`--design <name>` (or `ODB_DESIGN`) sets a default design. Datasheet tools need `pdftotext`
(poppler-utils). Without MCP, every tool also runs from the shell:
`bun src/cli.ts odb_component --refdes U10 --design <name>`; `bun src/cli.ts tools` lists them.

To use this skill in Claude Code, copy or link this folder to `~/.claude/skills/odbplusplus`
(or `.claude/skills/odbplusplus` in a project).
