export * as McpResources from "./resources"

import type { ReadResourceResult, Resource, ResourceTemplate } from "@modelcontextprotocol/sdk/types.js"
import { Effect, Schema } from "effect"
import type { PermissionV2 } from "../permission"
import { Tool } from "../tool/tool"
import type { Mcp } from "./index"

const MAX_TEXT_BYTES = 256 * 1024
const TEXT_MIME = /^(?:text\/|application\/(?:json|xml|javascript|yaml|x-yaml|toml))/i

const ListInput = Schema.Struct({
  server: Schema.optional(Schema.String).annotate({ description: "Only list resources from this MCP server" }),
})

const ReadInput = Schema.Struct({
  server: Schema.String,
  uri: Schema.String.annotate({ description: "Resource URI to read" }),
})

function permissionInput(context: Tool.Context) {
  return {
    action: "read",
    resources: ["*"],
    save: ["*"],
    sessionID: context.sessionID,
    agent: context.agent,
    source: { type: "tool" as const, messageID: context.assistantMessageID, callID: context.toolCallID },
  }
}

const assertRead = (permission: PermissionV2.Interface, context: Tool.Context) =>
  permission.assert(permissionInput(context)).pipe(
    Effect.mapError(
      (error) => new Tool.Failure({ message: error instanceof Error ? error.message : "MCP resource access denied" }),
    ),
  )

function summarize(resources: ReadonlyArray<Resource & { client: string }>) {
  return JSON.stringify(
    resources.map((resource) => ({
      server: resource.client,
      uri: resource.uri,
      name: resource.name,
      description: resource.description,
      mimeType: resource.mimeType,
    })),
    null,
    2,
  )
}

function summarizeTemplates(templates: ReadonlyArray<ResourceTemplate & { client: string }>) {
  return JSON.stringify(
    templates.map((template) => ({
      server: template.client,
      uriTemplate: template.uriTemplate,
      name: template.name,
      description: template.description,
      mimeType: template.mimeType,
    })),
    null,
    2,
  )
}

function renderRead(result: ReadResourceResult | undefined) {
  if (!result) return "Resource was not found or could not be read."
  return result.contents
    .map((content) => {
      if ("text" in content) {
        const text = content.text
        return Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES
          ? `${text.slice(0, MAX_TEXT_BYTES)}\n[resource truncated after ${MAX_TEXT_BYTES} bytes]`
          : text
      }
      if ("blob" in content) {
        if (content.mimeType && TEXT_MIME.test(content.mimeType))
          return Buffer.from(content.blob, "base64").toString("utf8")
        return `[binary resource ${content.uri}${content.mimeType ? ` (${content.mimeType})` : ""} omitted]`
      }
      return "[empty resource]"
    })
    .join("\n\n")
}

export function definitions(mcp: Mcp.Interface, permission: PermissionV2.Interface): Record<string, Tool.AnyTool> {
  return {
    list_mcp_resources: Tool.make({
      description: "List resources exposed by connected MCP servers.",
      input: ListInput,
      output: Schema.String,
      execute: (input, context) =>
        Effect.gen(function* () {
          yield* assertRead(permission, context)
          return summarize(Object.values(yield* mcp.resources(input.server)))
        }),
    }),
    list_mcp_resource_templates: Tool.make({
      description: "List resource URI templates exposed by connected MCP servers.",
      input: ListInput,
      output: Schema.String,
      execute: (input, context) =>
        Effect.gen(function* () {
          yield* assertRead(permission, context)
          return summarizeTemplates(Object.values(yield* mcp.resourceTemplates(input.server)))
        }),
    }),
    read_mcp_resource: Tool.make({
      description: "Read a resource from an MCP server by its URI.",
      input: ReadInput,
      output: Schema.String,
      execute: (input, context) =>
        Effect.gen(function* () {
          yield* assertRead(permission, context)
          return renderRead(yield* mcp.readResource(input.server, input.uri))
        }),
    }),
  }
}
