import { describe, expect } from "bun:test"
import { Effect, Layer, Stream } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { EventV2 } from "@opencode-ai/core/event"
import { Mcp } from "@opencode-ai/core/mcp/index"
import { McpTools } from "@opencode-ai/core/mcp/tool"
import { PermissionV2 } from "@opencode-ai/core/permission"
import { ToolRegistry } from "@opencode-ai/core/tool/registry"
import { Tools } from "@opencode-ai/core/tool/tools"
import type { Tool } from "@opencode-ai/core/tool/tool"
import { testEffect } from "../lib/effect"

let registered: Record<string, Tool.AnyTool> = {}
const mcpTool: Mcp.McpTool = {
  def: {
    name: "echo",
    description: "Echo",
    inputSchema: { type: "object", properties: { text: { type: "string" } } },
  },
  client: {} as never,
  server: "fixture",
}

const mcpLayer = Layer.succeed(
  Mcp.Service,
  Mcp.Service.of({
    ensure: () => Effect.void,
    tools: () => Effect.succeed({ fixture_echo: mcpTool }),
    supportsResources: () => Effect.succeed(false),
  } as unknown as Mcp.Interface),
)
const toolsLayer = Layer.succeed(
  Tools.Service,
  Tools.Service.of({
    register: (tools: Record<string, Tool.AnyTool>) =>
      Effect.sync(() => {
        registered = { ...tools }
      }) as Effect.Effect<void, never, never>,
  } as unknown as Tools.Interface),
)
const permissionLayer = Layer.succeed(
  PermissionV2.Service,
  PermissionV2.Service.of({ assert: () => Effect.void } as unknown as PermissionV2.Interface),
)
const eventLayer = Layer.succeed(
  EventV2.Service,
  EventV2.Service.of({
    subscribe: () => Stream.empty,
  } as unknown as EventV2.Interface),
)
const layer = AppNodeBuilder.build(McpTools.node, [
  [Mcp.node, mcpLayer],
  [ToolRegistry.toolsNode, toolsLayer],
  [PermissionV2.node, permissionLayer],
  [EventV2.node, eventLayer],
])
const it = testEffect(layer)

describe("McpTools", () => {
  it.effect("registers MCP tools through the Location tool registry", () =>
    Effect.gen(function* () {
      registered = {}
      const tools = yield* McpTools.Service
      yield* tools.ensure()
      expect(Object.keys(registered)).toEqual(["fixture_echo"])
      expect(registered.fixture_echo).toBeDefined()
    }),
  )
})
