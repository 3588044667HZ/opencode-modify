import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AgentV2 } from "@opencode-ai/core/agent"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Mcp } from "@opencode-ai/core/mcp/index"
import { McpGuidance } from "@opencode-ai/core/mcp/guidance"
import { SystemContext } from "@opencode-ai/core/system-context/index"
import { testEffect } from "../lib/effect"

let instructions: Mcp.ServerInstructions[] = []
const mcpLayer = Layer.succeed(
  Mcp.Service,
  Mcp.Service.of({
    ensure: () => Effect.void,
    instructions: () => Effect.sync(() => instructions),
  } as unknown as Mcp.Interface),
)
const layer = AppNodeBuilder.build(McpGuidance.node, [[Mcp.node, mcpLayer]])
const it = testEffect(layer)

const selection = (permissions: AgentV2.Info["permissions"]): AgentV2.Selection => {
  const id = AgentV2.ID.make("build")
  return { id, info: { ...AgentV2.Info.empty(id), permissions } }
}

describe("McpGuidance", () => {
  it.effect("renders available MCP instructions", () =>
    Effect.gen(function* () {
      instructions = [{ name: "fixture", instructions: "Use the fixture.", tools: ["fixture_echo"] }]
      const guidance = yield* McpGuidance.Service
      const generation = yield* SystemContext.initialize(yield* guidance.load(selection([])))
      expect(generation.baseline).toContain("<mcp_instructions>")
      expect(generation.baseline).toContain('<server name="fixture">')
      expect(generation.baseline).toContain("Use the fixture.")
    }),
  )

  it.effect("omits instructions when every tool is denied", () =>
    Effect.gen(function* () {
      instructions = [{ name: "fixture", instructions: "Use the fixture.", tools: ["fixture_echo"] }]
      const guidance = yield* McpGuidance.Service
      const generation = yield* SystemContext.initialize(
        yield* guidance.load(
          selection([
            { action: "fixture_echo", resource: "*", effect: "deny" },
            { action: "mcp", resource: "*", effect: "deny" },
          ]),
        ),
      )
      expect(generation.baseline).toBe("")
    }),
  )

  it.effect("limits the rendered instructions", () =>
    Effect.gen(function* () {
      instructions = [
        { name: "large", instructions: "x".repeat(20 * 1024), tools: [] },
        { name: "small", instructions: "small", tools: [] },
      ]
      const guidance = yield* McpGuidance.Service
      const generation = yield* SystemContext.initialize(yield* guidance.load(selection([])))
      expect(Buffer.byteLength(generation.baseline)).toBeLessThanOrEqual(33 * 1024)
    }),
  )
})
