import { describe, expect } from "bun:test"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { AgentV2 } from "@opencode-ai/core/agent"
import { Config } from "@opencode-ai/core/config"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { EventV2 } from "@opencode-ai/core/event"
import { Location } from "@opencode-ai/core/location"
import { Mcp } from "@opencode-ai/core/mcp/index"
import { McpAuth } from "@opencode-ai/core/mcp/auth"
import { McpTools } from "@opencode-ai/core/mcp/tool"
import { PermissionV2 } from "@opencode-ai/core/permission"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionMessage } from "@opencode-ai/core/session/message"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { ToolRegistry } from "@opencode-ai/core/tool/registry"
import { Tools } from "@opencode-ai/core/tool/tools"
import { location } from "../fixture/location"
import { testEffect } from "../lib/effect"

const directory = path.dirname(fileURLToPath(import.meta.url))
const fixture = path.join(directory, "fixture-server.ts")
const info = Schema.decodeUnknownSync(Config.Info)({
  experimental: { mcp: { enabled: true } },
  mcp: { servers: { fixture: { type: "local", command: [process.execPath, fixture] } } },
})
const configLayer = Layer.succeed(
  Config.Service,
  Config.Service.of({ entries: () => Effect.succeed([Config.Document.make({ type: "document", info })]) }),
)
const locationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ directory: AbsolutePath.make(directory) })),
)
const authLayer = Layer.succeed(McpAuth.Service, McpAuth.Service.of({} as unknown as McpAuth.Interface))
const eventLayer = Layer.succeed(
  EventV2.Service,
  EventV2.Service.of({ publish: () => Effect.void } as unknown as EventV2.Interface),
)
const permission = { assert: () => Effect.void } as unknown as PermissionV2.Interface

const layer = AppNodeBuilder.build(LayerNode.group([Mcp.node, ToolRegistry.node]), [
  [Config.node, configLayer],
  [Location.node, locationLayer],
  [McpAuth.node, authLayer],
  [EventV2.node, eventLayer],
])
const it = testEffect(layer)

describe("MCP tool registry integration", () => {
  it.effect("advertises and settles a discovered MCP tool", () =>
    Effect.gen(function* () {
      const mcp = yield* Mcp.Service
      const tools = yield* Tools.Service
      const registry = yield* ToolRegistry.Service
      yield* mcp.ensure()
      const mcpTool = (yield* mcp.tools()).fixture_echo!
      const scope = yield* Effect.acquireRelease(Scope.make(), (scope) => Scope.close(scope, Exit.void))
      yield* tools
        .register({ fixture_echo: McpTools.createTool("fixture_echo", mcpTool, permission) })
        .pipe(Scope.provide(scope))
      const materialization = yield* registry.materialize([])
      expect(materialization.definitions.map((definition) => definition.name)).toContain("fixture_echo")
      const settlement = yield* materialization.settle({
        sessionID: SessionSchema.ID.make("ses_test"),
        agent: AgentV2.ID.make("build"),
        assistantMessageID: SessionMessage.ID.make("msg_test"),
        call: { type: "tool-call", id: "call_1", name: "fixture_echo", input: { text: "hello" } },
      })
      expect(settlement.result).toEqual({ type: "text", value: "hello" })
    }),
  )
})
