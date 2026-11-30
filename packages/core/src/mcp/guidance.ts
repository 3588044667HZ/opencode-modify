export * as McpGuidance from "./guidance"

import { Context, Effect, Layer, Schema } from "effect"
import { AgentV2 } from "../agent"
import { makeLocationNode } from "../effect/app-node"
import { PermissionV2 } from "../permission"
import { SystemContext } from "../system-context/index"
import { Mcp } from "./index"

const MAX_BYTES = 32 * 1024

const Summary = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String,
  tools: Schema.Array(Schema.String),
})
type Summary = typeof Summary.Type

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

function render(servers: ReadonlyArray<Summary>) {
  return [
    "MCP servers provide the following instructions and tools.",
    "<mcp_instructions>",
    ...servers.flatMap((server) => [
      `  <server name="${escapeXml(server.name)}">`,
      ...server.instructions.split("\n").map((line) => `    ${line}`),
      "  </server>",
    ]),
    "</mcp_instructions>",
  ].join("\n")
}

function truncate(text: string, maximumBytes: number) {
  const bytes = Buffer.from(text, "utf8")
  if (bytes.length <= maximumBytes) return text
  return bytes.subarray(0, maximumBytes).toString("utf8").replace(/\uFFFD$/, "")
}

function limit(servers: ReadonlyArray<Summary>) {
  const result: Summary[] = []
  let bytes = 0
  for (const server of servers) {
    let item = server
    let size = Buffer.byteLength(render([item]), "utf8")
    if (bytes + size > MAX_BYTES) {
      if (result.length > 0) break
      item = { ...server, instructions: truncate(server.instructions, MAX_BYTES - 512) }
      size = Buffer.byteLength(render([item]), "utf8")
      if (size > MAX_BYTES) break
    }
    result.push(item)
    bytes += size
  }
  return result
}

export interface Interface {
  readonly load: (agent: AgentV2.Selection) => Effect.Effect<SystemContext.SystemContext>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/MCPGuidance") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const mcp = yield* Mcp.Service

    return Service.of({
      load: Effect.fn("MCPGuidance.load")(function* (selection) {
        const agent = selection.info
        if (!agent) return SystemContext.empty
        yield* mcp.ensure()
        const available = (yield* mcp.instructions())
          .filter((server) => {
            if (server.tools.length === 0) return PermissionV2.evaluate("mcp", "*", agent.permissions).effect !== "deny"
            return server.tools.some(
              (tool) => PermissionV2.evaluate(tool, "*", agent.permissions).effect !== "deny",
            )
          })
          .map((server) => ({
            name: server.name,
            instructions: server.instructions,
            tools: server.tools,
          }))
        const servers = limit(available)
        if (servers.length === 0) return SystemContext.empty
        return SystemContext.make({
          key: SystemContext.Key.make("core/mcp-guidance"),
          codec: Schema.toCodecJson(Schema.Array(Summary)),
          load: Effect.succeed(servers),
          baseline: render,
          update: (_previous, current) =>
            [
              "The available MCP servers have changed. This guidance supersedes the previous MCP instructions.",
              render(current),
            ].join("\n"),
          removed: () => "MCP server instructions are no longer available. Do not follow previously listed MCP instructions.",
        })
      }),
    })
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [Mcp.node] })
