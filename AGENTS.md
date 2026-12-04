# Notes for agents

- Before merging a PR that adds or changes a feature, put its doc in `docs/features/<feature>.md`
  and make it describe what is implemented, not what was planned.

## Verification

- OpenCode can run in the container: `npm i opencode-ai` in a scratch dir, then from the repo run
  `opencode debug config` and `opencode debug agent <name>` to check the plugin's agents, tools and
  permissions as OpenCode resolves them. No model is needed for that.
- OpenCode 2.x: `npm i @opencode/cli` in another scratch dir, then `opencode debug agents` from a project
  that registers the clone. Set `OPENCODE_DISABLE_MODELS_FETCH=1` if models.dev is unreachable. The plugin
  must keep working on both majors (docs/features/opencode-2.md).
- Standalone MCP server and CLI (docs/features/standalone.md): `bun src/cli.ts tools`, and
  `test/standalone.test.ts` runs both as processes once native/lib is built.
