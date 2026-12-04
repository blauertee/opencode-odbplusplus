// Tool definitions shared by both OpenCode majors. This is the shape of 1.x's
// `tool()` from @opencode-ai/plugin, kept here so the plugin needs no OpenCode
// package at run time (2.x does not provide @opencode-ai/plugin). src/v2.ts
// turns the same definitions into 2.x tools.

import { z } from "zod"

/** What a tool call gets from OpenCode: the fields both majors provide (2.x ones mapped in src/v2.ts). */
export interface ToolContext {
  sessionID: string
  messageID: string
  agent: string
  abort: AbortSignal
  metadata(input: { title?: string; metadata?: Record<string, any> }): void
}

export interface ToolDefinition<Args extends z.ZodRawShape = z.ZodRawShape> {
  description: string
  args: Args
  execute(args: z.infer<z.ZodObject<Args>>, context: ToolContext): Promise<string>
}

export function tool<Args extends z.ZodRawShape>(input: ToolDefinition<Args>): ToolDefinition<Args> {
  return input
}
tool.schema = z

/** A tool's arguments as one zod object and as JSON Schema (without `$schema`), for hosts that take JSON Schema. */
export function inputSchema(args: z.ZodRawShape) {
  const schema = z.object(args)
  const { $schema: _, ...json } = z.toJSONSchema(schema) as Record<string, unknown>
  return { schema, json }
}
