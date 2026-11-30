import { afterAll, describe, expect } from "bun:test"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Layer, Schema } from "effect"
import { Config } from "@opencode-ai/core/config"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { EventV2 } from "@opencode-ai/core/event"
import { Location } from "@opencode-ai/core/location"
import { McpAuth } from "@opencode-ai/core/mcp/auth"
import { Mcp } from "@opencode-ai/core/mcp/index"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { location } from "../fixture/location"
import { testEffect } from "../lib/effect"

const directory = path.dirname(fileURLToPath(import.meta.url))
const fixture = path.join(directory, "fixture-server.ts")
const previous = process.env.OPENCODE_V2_MCP
process.env.OPENCODE_V2_MCP = "1"

const info = Schema.decodeUnknownSync(Config.Info)({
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
const configLayer = Layer.succeed(Config.Service, Config.Service.of({ entries: () => Effect.succeed([document]) }))
const locationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ directory: AbsolutePath.make(directory) })),
)
const authLayer = Layer.succeed(McpAuth.Service, McpAuth.Service.of({} as McpAuth.Interface))
const eventLayer = Layer.succeed(
  EventV2.Service,
  EventV2.Service.of({ publish: () => Effect.void } as unknown as EventV2.Interface),
)
const layer = AppNodeBuilder.build(Mcp.node, [
  [Config.node, configLayer],
  [Location.node, locationLayer],
  [McpAuth.node, authLayer],
  [EventV2.node, eventLayer],
])
const it = testEffect(layer)

afterAll(() => {
  if (previous === undefined) delete process.env.OPENCODE_V2_MCP
  else process.env.OPENCODE_V2_MCP = previous
})

describe("Mcp flag", () => {
  it.effect("enables configured servers from OPENCODE_V2_MCP", () =>
    Effect.gen(function* () {
      const mcp = yield* Mcp.Service

      yield* mcp.ensure()
      expect((yield* mcp.status()).fixture).toEqual({ status: "connected" })
    }),
  )
})
