export * as McpCatalog from "./catalog"

import { createHash } from "node:crypto"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import {
  ListToolsResultSchema,
  ToolSchema,
  type Resource,
  type ResourceTemplate,
  type Tool as MCPToolDef,
} from "@modelcontextprotocol/sdk/types.js"

const MAX_LIST_PAGES = 1_000
const MAX_TOOL_NAME = 64

export async function paginate<T, R extends { nextCursor?: string }>(
  list: (cursor?: string) => Promise<R>,
  items: (result: R) => T[],
) {
  const result: T[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined

  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const resultPage = await list(cursor)
    result.push(...items(resultPage))
    if (resultPage.nextCursor === undefined) return result
    if (cursors.has(resultPage.nextCursor)) throw new Error(`MCP list returned duplicate cursor: ${resultPage.nextCursor}`)
    cursors.add(resultPage.nextCursor)
    cursor = resultPage.nextCursor
  }

  throw new Error(`MCP list exceeded ${MAX_LIST_PAGES} pages`)
}

export function sanitize(value: string) {
  const clean = value.replace(/[^a-zA-Z0-9_-]/g, "_")
  return clean.length > 0 ? clean : "_"
}

function shortHash(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 8)
}

/**
 * Produces a valid V2 tool name. Names that would exceed the registry limit
 * include a deterministic suffix so reconnects keep the same identity.
 */
export function toolName(server: string, tool: string) {
  const raw = `${sanitize(server)}_${sanitize(tool)}`
  const valid = raw.match(/^[A-Za-z]/) ? raw : `mcp_${raw}`
  if (valid.length <= MAX_TOOL_NAME && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(valid)) return valid
  const prefix = valid.slice(0, MAX_TOOL_NAME - 9).replace(/[^A-Za-z0-9_-]/g, "_")
  return `${prefix}_${shortHash(`${server}\0${tool}`)}`.slice(0, MAX_TOOL_NAME)
}

export function uniqueToolName(server: string, tool: string, used: Set<string>) {
  const base = toolName(server, tool)
  if (!used.has(base)) {
    used.add(base)
    return base
  }

  for (let index = 1; index < 1_000; index++) {
    const suffix = `_${shortHash(`${server}\0${tool}\0${index}`)}`
    const candidate = `${base.slice(0, MAX_TOOL_NAME - suffix.length)}${suffix}`
    if (!used.has(candidate)) {
      used.add(candidate)
      return candidate
    }
  }

  throw new Error(`Unable to allocate a unique MCP tool name for ${server}/${tool}`)
}

export function resourceKey(server: string, uri: string) {
  return `${server.replaceAll("%", "%25").replaceAll(":", "%3A")}:${uri}`
}

export async function prompts(client: Client, timeout?: number) {
  if (!client.getServerCapabilities()?.prompts) return []
  return paginate(
    (cursor) => client.listPrompts(cursor === undefined ? undefined : { cursor }, { timeout }),
    (result) => result.prompts,
  )
}

export async function resources(client: Client, timeout?: number) {
  if (!client.getServerCapabilities()?.resources) return [] as Resource[]
  return paginate(
    (cursor) => client.listResources(cursor === undefined ? undefined : { cursor }, { timeout }),
    (result) => result.resources,
  )
}

export async function resourceTemplates(client: Client, timeout?: number) {
  if (!client.getServerCapabilities()?.resources) return [] as ResourceTemplate[]
  return paginate(
    (cursor) => client.listResourceTemplates(cursor === undefined ? undefined : { cursor }, { timeout }),
    (result) => result.resourceTemplates,
  )
}

export async function listTools(client: Client, timeout?: number) {
  return paginate(
    async (cursor) => {
      const params = cursor === undefined ? undefined : { cursor }
      try {
        return await client.listTools(params, { timeout })
      } catch (error) {
        if (!(error instanceof Error) || !isOutputSchemaValidationError(error)) throw error
        return client.request({ method: "tools/list", params }, TolerantListToolsResultSchema, { timeout })
      }
    },
    (result) => result.tools,
  )
}

export async function toolDefinitions(client: Client, timeout?: number): Promise<MCPToolDef[]> {
  if (!client.getServerCapabilities()?.tools) return []
  return listTools(client, timeout)
}

const TolerantListToolsResultSchema = ListToolsResultSchema.extend({
  tools: ToolSchema.omit({ outputSchema: true }).array(),
})

function isOutputSchemaValidationError(error: Error) {
  return /can't resolve reference|resolves to more than one schema|outputSchema|schema.*reference|reference.*schema/i.test(
    error.message,
  )
}

export async function fetch<T extends { name?: string; uri?: string; uriTemplate?: string }>(
  clientName: string,
  client: Client,
  list: (client: Client) => Promise<T[]>,
  label: string,
  key?: (item: T) => string,
) {
  try {
    const items = await list(client)
    const sanitizedClient = sanitize(clientName)
    const resourceClient = clientName.replaceAll("%", "%25").replaceAll(":", "%3A")
    return Object.fromEntries(
      items.map((item) => [
        key ? resourceClient + ":" + key(item) : sanitizedClient + ":" + sanitize(item.name ?? ""),
        { ...item, client: clientName },
      ]),
    ) as Record<string, T & { client: string }>
  } catch (error) {
    console.warn(`failed to get MCP ${label}`, {
      clientName,
      error: error instanceof Error ? error.message : String(error),
    })
    return undefined
  }
}
