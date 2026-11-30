import { describe, expect } from "bun:test"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Layer, Schema } from "effect"
import { Config } from "@opencode-ai/core/config"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { EventV2 } from "@opencode-ai/core/event"
import { Location } from "@opencode-ai/core/location"
import { Mcp } from "@opencode-ai/core/mcp/index"
import { McpTools } from "@opencode-ai/core/mcp/tool"
import { AgentV2 } from "@opencode-ai/core/agent"
import { SessionMessage } from "@opencode-ai/core/session/message"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { Tool } from "@opencode-ai/core/tool/tool"
import { ToolOutput } from "@opencode-ai/llm"
import { McpAuth } from "@opencode-ai/core/mcp/auth"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { location } from "../fixture/location"
import { testEffect } from "../lib/effect"

const directory = path.dirname(fileURLToPath(import.meta.url))
const fixture = path.join(directory, "fixture-server.ts")

const info = Schema.decodeUnknownSync(Config.Info)({
  experimental: { mcp: { enabled: true } },
  mcp: {
    servers: {
      fixture: {
        type: "local",
        command: [process.execPath, fixture],
      },
    },
  },
})
const document = Config.Document.make({ type: "document", info })
const configLayer = Layer.succeed(
  Config.Service,
  Config.Service.of({ entries: () => Effect.succeed([document]) }),
)
const locationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ directory: AbsolutePath.make(directory) })),
)
const authLayer = Layer.succeed(McpAuth.Service, McpAuth.Service.of({} as McpAuth.Interface))
const eventLayer = Layer.succeed(EventV2.Service, EventV2.Service.of({ publish: () => Effect.void } as unknown as EventV2.Interface))

const layer = AppNodeBuilder.build(Mcp.node, [
  [Config.node, configLayer],
  [Location.node, locationLayer],
  [McpAuth.node, authLayer],
  [EventV2.node, eventLayer],
])
const it = testEffect(layer)

describe("Mcp service", () => {
  it.effect("connects on first use and exposes tools, instructions, and resources", () =>
    Effect.gen(function* () {
      const mcp = yield* Mcp.Service

      yield* mcp.ensure()
      expect((yield* mcp.status()).fixture).toEqual({ status: "connected" })

      const tools = yield* mcp.tools()
      expect(Object.keys(tools)).toContain("fixture_echo")
      expect(tools.fixture_echo?.def.name).toBe("echo")

      const instructions = yield* mcp.instructions()
      expect(instructions).toEqual([
        {
          name: "fixture",
          instructions: "Use the fixture echo tool when asked to repeat text.",
          tools: expect.arrayContaining(["fixture_echo", "fixture_fail"]),
        },
      ])

      expect(yield* mcp.supportsResources()).toBe(true)
      expect(Object.keys(yield* mcp.resources())).toContain("fixture:fixture://readme")
      expect(Object.keys(yield* mcp.resourceTemplates())).toContain("fixture:fixture://items/{id}")
      expect((yield* mcp.readResource("fixture", "fixture://readme"))?.contents[0]).toMatchObject({
        uri: "fixture://readme",
        text: "hello from fixture",
      })
    }),
  )

  it.effect("adapts MCP tools, enforces permissions, and converts MCP content", () =>
    Effect.gen(function* () {
      const mcp = yield* Mcp.Service
      yield* mcp.ensure()
      const mcpTool = (yield* mcp.tools()).fixture_echo!
      const actions: string[] = []
      const permission = {
        assert: (input: { action: string }) =>
          Effect.sync(() => {
            actions.push(input.action)
          }),
      } as unknown as import("@opencode-ai/core/permission").PermissionV2.Interface
      const tool = McpTools.createTool("fixture_echo", mcpTool, permission)
      const definition = Tool.definition("fixture_echo", tool)
      expect(definition.inputSchema).toMatchObject({ type: "object" })
      const context = {
        sessionID: SessionSchema.ID.make("ses_test"),
        agent: AgentV2.ID.make("build"),
        assistantMessageID: SessionMessage.ID.make("msg_test"),
        toolCallID: "call_1",
      }
      const output = yield* Tool.settle(
        tool,
        { type: "tool-call", id: "call_1", name: "fixture_echo", input: { text: "hello" } },
        context,
      )
      expect(actions).toEqual(["fixture_echo"])
      expect(ToolOutput.toResultValue(output)).toEqual({ type: "text", value: "hello" })
    }),
  )
})
