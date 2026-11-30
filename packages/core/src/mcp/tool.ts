export * as McpTools from "./tool"

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js"
import { Context, Effect, Exit, JsonSchema, Layer, Ref, Scope, Stream } from "effect"
import { McpEvent } from "@opencode-ai/schema/mcp-event"
import { makeLocationNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { PermissionV2 } from "../permission"
import { ToolRegistry } from "../tool/registry"
import { Tools } from "../tool/tools"
import { Tool } from "../tool/tool"
import { Mcp } from "./index"
import { McpResources } from "./resources"

const MAX_BINARY_BYTES = 8 * 1024 * 1024

function permissionInput(action: string, context: Tool.Context) {
  return {
    action,
    resources: ["*"],
    save: ["*"],
    sessionID: context.sessionID,
    agent: context.agent,
    source: { type: "tool" as const, messageID: context.assistantMessageID, callID: context.toolCallID },
  }
}

function content(result: CallToolResult): ReadonlyArray<Tool.Content> {
  const parts: Tool.Content[] = []
  for (const item of result.content) {
    if (item.type === "text") {
      parts.push({ type: "text", text: item.text })
      continue
    }
    if (item.type === "image") {
      if (Buffer.byteLength(item.data, "base64") > MAX_BINARY_BYTES) {
        parts.push({ type: "text", text: `[MCP image omitted: ${item.mimeType} exceeds the size limit]` })
        continue
      }
      parts.push({ type: "file", data: item.data, mime: item.mimeType, name: "mcp-image" })
      continue
    }
    if (item.type === "audio") {
      parts.push({ type: "text", text: `[MCP audio content omitted: ${item.mimeType}]` })
      continue
    }
    if (item.type === "resource_link") {
      parts.push({ type: "text", text: `MCP resource: ${item.name} <${item.uri}>` })
      continue
    }
    if (item.type === "resource") {
      const resource = item.resource
      if ("text" in resource && typeof resource.text === "string") {
        parts.push({ type: "text", text: resource.text })
        continue
      }
      if ("blob" in resource && typeof resource.blob === "string") {
        if (Buffer.byteLength(resource.blob, "base64") > MAX_BINARY_BYTES) {
          parts.push({ type: "text", text: `[MCP resource ${resource.uri} omitted: content exceeds the size limit]` })
          continue
        }
        parts.push({
          type: "file",
          data: resource.blob,
          mime: resource.mimeType ?? "application/octet-stream",
          name: resource.uri,
        })
        continue
      }
      parts.push({ type: "text", text: `[MCP resource ${resource.uri} omitted]` })
    }
  }

  if (parts.length === 0 && result.structuredContent !== undefined && result.structuredContent !== null)
    parts.push({ type: "text", text: JSON.stringify(result.structuredContent) })
  return parts
}

function errorText(result: CallToolResult) {
  return (
    result.content
      .flatMap((item) => (item.type === "text" ? [item.text] : []))
      .filter((text) => text.trim())
      .join("\n\n") || "MCP tool returned an error"
  )
}

export function createTool(name: string, mcpTool: Mcp.McpTool, permission: PermissionV2.Interface) {
  return Tool.withPermission(
    Tool.fromJsonSchema({
      description: mcpTool.def.description ?? "",
      inputSchema: mcpTool.def.inputSchema as JsonSchema.JsonSchema,
      outputSchema: mcpTool.def.outputSchema as JsonSchema.JsonSchema | undefined,
      execute: (input, context) =>
        Effect.gen(function* () {
          yield* permission.assert(permissionInput(name, context)).pipe(
            Effect.mapError(
              (error) => new Tool.Failure({ message: error instanceof Error ? error.message : "MCP tool access denied" }),
            ),
          )
          const result = yield* Effect.tryPromise({
            try: () =>
              mcpTool.client.callTool(
                {
                  name: mcpTool.def.name,
                  arguments: (input || {}) as Record<string, unknown>,
                },
                CallToolResultSchema,
                {
                  resetTimeoutOnProgress: true,
                  timeout: mcpTool.timeout,
                  onprogress: () => {},
                },
              ),
            catch: (error) => new Tool.Failure({ message: error instanceof Error ? error.message : String(error) }),
          })
          if (result.isError) return yield* new Tool.Failure({ message: errorText(result) })
          return result
        }),
      toModelOutput: ({ output }) => content(output as CallToolResult),
    }),
    name,
  )
}

export interface Interface {
  readonly ensure: () => Effect.Effect<void>
  readonly refresh: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/MCPTools") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const mcp = yield* Mcp.Service
    const tools = yield* Tools.Service
    const permission = yield* PermissionV2.Service
    const events = yield* EventV2.Service
    const active = yield* Ref.make<Scope.Closeable | undefined>(undefined)

    const close = Effect.fnUntraced(function* () {
      const scope = yield* Ref.getAndSet(active, undefined)
      if (scope) yield* Scope.close(scope, Exit.void)
    })

    const refresh = Effect.fn("McpTools.refresh")(function* () {
      yield* mcp.ensure()
      const registered = Object.fromEntries(
        Object.entries(yield* mcp.tools()).map(([name, mcpTool]) => [name, createTool(name, mcpTool, permission)]),
      )
      if (yield* mcp.supportsResources()) {
        const resources = McpResources.definitions(mcp, permission)
        Object.assign(
          registered,
          Object.fromEntries(
            Object.entries(resources).map(([name, tool]) => [name, Tool.withPermission(tool, "read")]),
          ),
        )
      }

      if (Object.keys(registered).length === 0) {
        yield* close()
        return
      }

      const scope = yield* Scope.make()
      yield* tools.register(registered).pipe(Scope.provide(scope))
      const previous = yield* Ref.getAndSet(active, scope)
      if (previous) yield* Scope.close(previous, Exit.void)
    })
    const refreshSafe = () =>
      refresh().pipe(
        Effect.catchCause((cause) =>
          Effect.logError("failed to register MCP tools", { cause: String(cause) }).pipe(Effect.asVoid),
        ),
      )

    const started = yield* Effect.cached(refreshSafe())

    yield* Effect.forkScoped(
      events.subscribe(McpEvent.ToolsChanged).pipe(
        Stream.runForEach(() =>
          refreshSafe(),
        ),
      ),
    )

    yield* Effect.addFinalizer(() => close())

    return Service.of({
      ensure: Effect.fn("McpTools.ensure")(function* () {
        yield* started
      }),
      refresh: refreshSafe,
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Mcp.node, ToolRegistry.toolsNode, PermissionV2.node, EventV2.node],
})
