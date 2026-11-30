import { Mcp } from "@opencode-ai/core/mcp/index"
import { McpServerNotFoundError } from "@opencode-ai/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/unstable/httpapi"
import { Api } from "../api"
import { response } from "../location"

export const McpHandler = HttpApiBuilder.group(Api, "server.mcp", (handlers) =>
  Effect.succeed(
    handlers
      .handle(
        "mcp.list",
        Effect.fn(function* () {
          const mcp = yield* Mcp.Service
          yield* mcp.ensure()
          const status = yield* mcp.status()
          return yield* response(
            Effect.succeed(
              Object.entries(status)
                .toSorted(([left], [right]) => left.localeCompare(right))
                .map(([name, value]) => ({ name, status: value })),
            ),
          )
        }),
      )
      .handle(
        "mcp.connect",
        Effect.fn(function* (ctx) {
          const mcp = yield* Mcp.Service
          yield* requireServer(mcp, ctx.params.server)
          yield* mcp.connect(ctx.params.server)
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "mcp.disconnect",
        Effect.fn(function* (ctx) {
          const mcp = yield* Mcp.Service
          yield* requireServer(mcp, ctx.params.server)
          yield* mcp.disconnect(ctx.params.server)
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "mcp.resource.catalog",
        Effect.fn(function* () {
          const mcp = yield* Mcp.Service
          const [resources, templates] = yield* Effect.all([mcp.resources(), mcp.resourceTemplates()], {
            concurrency: 2,
          })
          return yield* response(
            Effect.succeed({
              resources: Object.values(resources).map((resource) => ({
                server: resource.client,
                name: resource.name,
                uri: resource.uri,
                description: resource.description,
                mimeType: resource.mimeType,
              })),
              templates: Object.values(templates).map((template) => ({
                server: template.client,
                name: template.name,
                uriTemplate: template.uriTemplate,
                description: template.description,
                mimeType: template.mimeType,
              })),
            }),
          )
        }),
      ),
  ),
)

function requireServer(mcp: Mcp.Interface, server: string) {
  return Effect.gen(function* () {
    const status = yield* mcp.status()
    if (!(server in status))
      return yield* new McpServerNotFoundError({
        server,
        message: `MCP server not found: ${server}`,
      })
  })
}
