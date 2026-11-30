export * as Mcp from "./index"

import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import {
  LoggingMessageNotificationSchema,
  ToolListChangedNotificationSchema,
  type Tool as MCPToolDef,
} from "@modelcontextprotocol/sdk/types.js"
import { McpEvent } from "@opencode-ai/schema/mcp-event"
import { Effect, Exit, Layer, Ref, Context } from "effect"
import { Config } from "../config"
import type { ConfigMCP } from "../config/mcp"
import { makeLocationNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { Flag } from "../flag/flag"
import { Location } from "../location"
import { McpAuth } from "./auth"
import { McpCatalog } from "./catalog"
import { McpConnection, type Status } from "./connection"
import { McpOwnership } from "./ownership"

export type { Status } from "./connection"

export interface McpTool {
  readonly def: MCPToolDef
  readonly client: Client
  readonly timeout?: number
  readonly server: string
}

export interface ServerInstructions {
  readonly name: string
  readonly instructions: string
  readonly tools: string[]
}

export interface Interface {
  readonly ensure: () => Effect.Effect<void>
  readonly connect: (server: string) => Effect.Effect<void>
  readonly disconnect: (server: string) => Effect.Effect<void>
  readonly status: () => Effect.Effect<Record<string, Status>>
  readonly tools: () => Effect.Effect<Record<string, McpTool>>
  readonly instructions: () => Effect.Effect<ServerInstructions[]>
  readonly resources: (server?: string) => Effect.Effect<
    Record<string, import("@modelcontextprotocol/sdk/types.js").Resource & { client: string }>
  >
  readonly resourceTemplates: (server?: string) => Effect.Effect<
    Record<string, import("@modelcontextprotocol/sdk/types.js").ResourceTemplate & { client: string }>
  >
  readonly supportsResources: () => Effect.Effect<boolean>
  readonly readResource: (
    server: string,
    uri: string,
  ) => Effect.Effect<import("@modelcontextprotocol/sdk/types.js").ReadResourceResult | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/MCP") {}

interface ServerEntry {
  readonly name: string
  readonly server: ConfigMCP.Local | ConfigMCP.Remote
  readonly globalTimeout?: ConfigMCP.Timeout
}

interface State {
  readonly servers: ReadonlyArray<ServerEntry>
  readonly enabled: boolean
  readonly status: Record<string, Status>
  readonly clients: Record<string, Client>
  readonly defs: Record<string, MCPToolDef[]>
  readonly instructions: Record<string, string>
  readonly timeouts: Record<string, number | undefined>
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const location = yield* Location.Service
    const auth = yield* McpAuth.Service
    const events = yield* EventV2.Service
    const entries = yield* config.entries()
    const mcp = Config.latest(entries, "mcp")
    const experimental = Config.latest(entries, "experimental")
    const enabled = Flag.OPENCODE_V2_MCP || experimental?.mcp?.enabled === true
    const servers = Object.entries(mcp?.servers ?? {}).map(([name, server]) => ({
      name,
      server,
      globalTimeout: mcp?.timeout,
    }))
    const status: Record<string, Status> = Object.fromEntries(
      servers.map(({ name, server }) => [name, server.disabled ? { status: "disabled" as const } : { status: "disabled" as const }]),
    )
    const state = yield* Ref.make<State>({
      servers,
      enabled,
      status,
      clients: {},
      defs: {},
      instructions: {},
      timeouts: {},
    })
    const owner = {}
    const scope = location.directory
    const context = yield* Effect.context()
    const runFork = Effect.runForkWith(context)

    const publish = (event: Parameters<typeof events.publish>[0], data: Parameters<typeof events.publish>[1]) =>
      events.publish(event, data).pipe(Effect.ignore)
    const statusChanged = (name: string) => publish(McpEvent.StatusChanged, { server: name })
    const toolsChanged = (name: string) => publish(McpEvent.ToolsChanged, { server: name })

    const close = (client: Client | undefined) =>
      client === undefined ? Effect.void : Effect.tryPromise(() => client.close()).pipe(Effect.ignore)

    const setStatus = (name: string, value: Status) =>
      Ref.update(state, (current): State => ({ ...current, status: { ...current.status, [name]: value } }))

    const watch = (name: string, client: Client) => {
      client.onclose = () => {
        runFork(
          Effect.gen(function* () {
            const current = yield* Ref.get(state)
            if (current.clients[name] !== client) return
            yield* Ref.update(state, (value): State => {
              const clients = { ...value.clients }
              const defs = { ...value.defs }
              const instructions = { ...value.instructions }
              delete clients[name]
              delete defs[name]
              delete instructions[name]
              return {
                ...value,
                clients,
                defs,
                instructions,
                status: { ...value.status, [name]: { status: "failed", error: "Connection closed" } as Status },
              }
            })
            McpOwnership.release(owner, name, scope)
            yield* Effect.logWarning("MCP connection closed", { server: name })
            yield* events.publish(McpEvent.ToolsChanged, { server: name }).pipe(Effect.ignore)
            yield* events.publish(McpEvent.StatusChanged, { server: name }).pipe(Effect.ignore)
          }),
        )
      }

      client.setNotificationHandler(LoggingMessageNotificationSchema, (notification) => {
        runFork(
          Effect.logInfo("MCP server log", {
            server: name,
            level: notification.params.level,
            data: notification.params.data,
          }),
        )
      })

      if (!client.getServerCapabilities()?.tools) return
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        runFork(
          Effect.gen(function* () {
            const current = yield* Ref.get(state)
            if (current.clients[name] !== client || current.status[name]?.status !== "connected") return
            const defs = yield* Effect.tryPromise({
              try: () => McpCatalog.toolDefinitions(client, current.timeouts[name]),
              catch: (error) => (error instanceof Error ? error : new Error(String(error))),
            }).pipe(
              Effect.catch((error) =>
                Effect.logWarning("failed to refresh MCP tools", { server: name, error: error.message }).pipe(
                  Effect.as(undefined),
                ),
              ),
            )
            if (!defs) return
            yield* Ref.update(state, (value) => ({ ...value, defs: { ...value.defs, [name]: defs } }))
            yield* events.publish(McpEvent.ToolsChanged, { server: name }).pipe(Effect.ignore)
          }),
        )
      })
    }

    const connectOne = Effect.fn("Mcp.connectOne")(function* (entry: ServerEntry) {
      if (!enabled || entry.server.disabled) {
        yield* setStatus(entry.name, { status: "disabled" })
        return
      }
      if (!McpOwnership.claim(owner, entry.name, scope)) {
        yield* Effect.logWarning("MCP server is already owned by another runtime", { server: entry.name })
        yield* setStatus(entry.name, { status: "failed", error: "MCP server is already owned by another runtime" })
        yield* statusChanged(entry.name)
        return
      }

      const connection =
        entry.server.type === "local"
          ? yield* McpConnection.connectLocal({
              name: entry.name,
              server: entry.server,
              directory: location.directory,
              globalTimeout: entry.globalTimeout,
            })
          : yield* McpConnection.connectRemote({
              name: entry.name,
              server: entry.server,
              directory: location.directory,
              auth,
              globalTimeout: entry.globalTimeout,
            })

      const client = connection.client
      if (!client) {
        yield* Ref.update(state, (current): State => ({
          ...current,
          status: { ...current.status, [entry.name]: connection.status },
        }))
        yield* statusChanged(entry.name)
        return
      }

      const timeout = McpConnection.requestTimeout(entry.server, entry.globalTimeout)
      const defs = yield* Effect.tryPromise({
        try: () => McpCatalog.toolDefinitions(client, timeout),
        catch: (error) => (error instanceof Error ? error : new Error(String(error))),
      }).pipe(
        Effect.catch((error) => {
          return close(client).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                yield* setStatus(entry.name, { status: "failed", error: error.message })
                yield* statusChanged(entry.name)
                McpOwnership.release(owner, entry.name, scope)
              }),
            ),
            Effect.as(undefined),
          )
        }),
      )
      if (!defs) return

      yield* Ref.update(state, (current): State => ({
        ...current,
        status: { ...current.status, [entry.name]: { status: "connected" } as Status },
        clients: { ...current.clients, [entry.name]: client },
        defs: { ...current.defs, [entry.name]: defs },
        instructions: connection.instructions
          ? { ...current.instructions, [entry.name]: connection.instructions }
          : current.instructions,
        timeouts: { ...current.timeouts, [entry.name]: timeout },
      }))
      watch(entry.name, client)
      yield* statusChanged(entry.name)
      yield* toolsChanged(entry.name)
    })

    const connectAll = Effect.gen(function* () {
      yield* Effect.forEach((yield* Ref.get(state)).servers, connectOne, { concurrency: "unbounded" })
    })
    const started = yield* Effect.cached(connectAll)

    const ensure = Effect.fn("Mcp.ensure")(function* () {
      yield* started
    })

    const connect = Effect.fn("Mcp.connect")(function* (name: string) {
      const current = yield* Ref.get(state)
      const entry = current.servers.find((item) => item.name === name)
      if (!entry) return
      const existing = current.clients[name]
      if (existing) {
        yield* close(existing)
        yield* Ref.update(state, (value): State => {
          const clients = { ...value.clients }
          const defs = { ...value.defs }
          const instructions = { ...value.instructions }
          delete clients[name]
          delete defs[name]
          delete instructions[name]
          return {
            ...value,
            clients,
            defs,
            instructions,
            status: { ...value.status, [name]: { status: "disabled" } },
          }
        })
      }
      McpOwnership.release(owner, name, scope)
      yield* connectOne(entry)
    })

    const disconnect = Effect.fn("Mcp.disconnect")(function* (name: string) {
      const current = yield* Ref.get(state)
      const client = current.clients[name]
      yield* Ref.update(state, (value): State => {
        const clients = { ...value.clients }
        const defs = { ...value.defs }
        const instructions = { ...value.instructions }
        delete clients[name]
        delete defs[name]
        delete instructions[name]
        return {
          ...value,
          clients,
          defs,
          instructions,
          status: { ...value.status, [name]: { status: "disabled" } },
        }
      })
      McpOwnership.release(owner, name, scope)
      yield* close(client)
      yield* statusChanged(name)
      yield* toolsChanged(name)
    })

    const statusOf = Effect.fn("Mcp.status")(function* () {
      return (yield* Ref.get(state)).status
    })

    const tools = Effect.fn("Mcp.tools")(function* () {
      const current = yield* Ref.get(state)
      const result: Record<string, McpTool> = {}
      const used = new Set<string>()
      for (const [server, defs] of Object.entries(current.defs)) {
        if (current.status[server]?.status !== "connected") continue
        const client = current.clients[server]
        if (!client) continue
        for (const def of defs) {
          const name = McpCatalog.uniqueToolName(server, def.name, used)
          result[name] = { def, client, timeout: current.timeouts[server], server }
        }
      }
      return result
    })

    const instructions = Effect.fn("Mcp.instructions")(function* () {
      const current = yield* Ref.get(state)
      const used = new Set<string>()
      const names = Object.fromEntries(
        Object.entries(current.defs).map(([server, defs]) => [
          server,
          defs.map((def) => McpCatalog.uniqueToolName(server, def.name, used)),
        ]),
      )
      return Object.entries(current.instructions)
        .filter(([name]) => current.status[name]?.status === "connected")
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([name, text]) => ({ name, instructions: text, tools: names[name] ?? [] }))
    })

    const connectedClients = (server?: string) => {
      return Effect.gen(function* () {
        const current = yield* Ref.get(state)
        return Object.entries(current.clients).filter(
          ([name, client]) =>
            current.status[name]?.status === "connected" &&
            (!server || name === server) &&
            (client.getServerCapabilities()?.resources !== undefined),
        )
      })
    }

    const resources = Effect.fn("Mcp.resources")(function* (server?: string) {
      yield* ensure()
      const current = yield* Ref.get(state)
      const items = yield* Effect.forEach(
        yield* connectedClients(server),
        ([name, client]) =>
          Effect.tryPromise({
            try: () => McpCatalog.resources(client, current.timeouts[name]),
            catch: (error) => (error instanceof Error ? error : new Error(String(error))),
          }).pipe(
            Effect.map((items) =>
              items.map((item) => [McpCatalog.resourceKey(name, item.uri), { ...item, client: name }] as const),
            ),
            Effect.catch((error) =>
              Effect.logWarning("failed to list MCP resources", { server: name, error: error.message }).pipe(
                Effect.as([]),
              ),
            ),
          ),
        { concurrency: "unbounded" },
      )
      return Object.fromEntries(items.flat())
    })

    const resourceTemplates = Effect.fn("Mcp.resourceTemplates")(function* (server?: string) {
      yield* ensure()
      const current = yield* Ref.get(state)
      const items = yield* Effect.forEach(
        yield* connectedClients(server),
        ([name, client]) =>
          Effect.tryPromise({
            try: () => McpCatalog.resourceTemplates(client, current.timeouts[name]),
            catch: (error) => (error instanceof Error ? error : new Error(String(error))),
          }).pipe(
            Effect.map((items) =>
              items.map(
                (item) => [McpCatalog.resourceKey(name, item.uriTemplate), { ...item, client: name }] as const,
              ),
            ),
            Effect.catch((error) =>
              Effect.logWarning("failed to list MCP resource templates", { server: name, error: error.message }).pipe(
                Effect.as([]),
              ),
            ),
          ),
        { concurrency: "unbounded" },
      )
      return Object.fromEntries(items.flat())
    })

    const supportsResources = Effect.fn("Mcp.supportsResources")(function* () {
      return (yield* connectedClients()).length > 0
    })

    const readResource = Effect.fn("Mcp.readResource")(function* (server: string, uri: string) {
      yield* ensure()
      const current = yield* Ref.get(state)
      const client = current.clients[server]
      if (!client || current.status[server]?.status !== "connected") return undefined
      return yield* Effect.tryPromise({
        try: () => client.readResource({ uri }, { timeout: current.timeouts[server] }),
        catch: (error) => (error instanceof Error ? error : new Error(String(error))),
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to read MCP resource", { server, uri, error: error.message }).pipe(
            Effect.as(undefined),
          ),
        ),
      )
    })

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        const current = yield* Ref.get(state)
        McpOwnership.releaseAll(owner)
        yield* Effect.forEach(Object.values(current.clients), close, { concurrency: "unbounded", discard: true })
        yield* Ref.set(state, {
          ...current,
          clients: {},
          defs: {},
          instructions: {},
          status: Object.fromEntries(
            Object.keys(current.status).map((name) => [name, { status: "disabled" } as Status]),
          ),
        })
      }),
    )

    return Service.of({
      ensure,
      connect,
      disconnect,
      status: statusOf,
      tools,
      instructions,
      resources,
      resourceTemplates,
      supportsResources,
      readResource,
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Config.node, Location.node, McpAuth.node, EventV2.node],
})
