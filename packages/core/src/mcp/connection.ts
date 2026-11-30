export * as McpConnection from "./connection"

import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { Effect } from "effect"
import { ConfigMCP } from "../config/mcp"
import { McpAuth } from "./auth"
import { connectTransport, localCwd, localTransport, type Transport } from "./client"
import { McpOAuthProvider } from "./oauth-provider"

type ServerConfig = ConfigMCP.Local | ConfigMCP.Remote

export const StatusConnected = { status: "connected" as const }
export type Status =
  | { readonly status: "connected" }
  | { readonly status: "disabled" }
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "needs_auth" }
  | { readonly status: "needs_client_registration"; readonly error: string }

export interface Connection {
  readonly client?: Client
  readonly status: Status
  readonly instructions?: string
  readonly transport?: Transport
}

export interface Connected {
  readonly client: Client
  readonly status: Extract<Status, { status: "connected" }>
  readonly instructions?: string
  readonly transport: Transport
}

export function remoteURL(value: string) {
  if (URL.canParse(value)) return new URL(value)
}

export function startupTimeout(server: ServerConfig, global?: ConfigMCP.Timeout) {
  return server.timeout?.startup ?? global?.startup ?? 30_000
}

export function requestTimeout(server: ServerConfig, global?: ConfigMCP.Timeout) {
  return server.timeout?.request ?? global?.request
}

export function connectLocal(input: {
  readonly name: string
  readonly server: ConfigMCP.Local
  readonly directory: string
  readonly globalTimeout?: ConfigMCP.Timeout
}): Effect.Effect<Connection, never> {
  const [cmd, ...args] = input.server.command
  if (!cmd)
    return Effect.succeed({
      status: { status: "failed", error: "MCP local command is empty" },
    } satisfies Connection)

  const transport = localTransport({
    command: [cmd, ...args],
    cwd: localCwd(input.directory, input.server.cwd),
    environment: input.server.environment,
  })
  return Effect.tryPromise({
    try: async () => {
      const client = await connectTransport(transport, input.directory, startupTimeout(input.server, input.globalTimeout))
      return {
        client,
        status: StatusConnected,
        instructions: client.getInstructions()?.trim(),
        transport,
      } satisfies Connected
    },
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        status: { status: "failed", error: error.message },
      } satisfies Connection),
    ),
  )
}

export function connectRemote(input: {
  readonly name: string
  readonly server: ConfigMCP.Remote
  readonly directory: string
  readonly auth: McpAuth.Interface
  readonly globalTimeout?: ConfigMCP.Timeout
}): Effect.Effect<Connection, never> {
  const url = remoteURL(input.server.url)
  if (!url)
    return Effect.succeed({
      status: { status: "failed", error: `Invalid MCP URL for "${input.name}"` },
    } satisfies Connection)

  const oauthDisabled = input.server.oauth === false
  const oauthConfig = typeof input.server.oauth === "object" ? input.server.oauth : undefined
  const authProvider = oauthDisabled
    ? undefined
    : new McpOAuthProvider(
        input.name,
        input.server.url,
        {
          clientId: oauthConfig?.client_id,
          clientSecret: oauthConfig?.client_secret,
          scope: oauthConfig?.scope,
          callbackPort: oauthConfig?.callback_port,
          redirectUri: oauthConfig?.redirect_uri,
        },
        { onRedirect: async () => {} },
        input.auth,
      )

  const transports: Array<{ readonly transport: Transport }> = [
    new StreamableHTTPClientTransport(url, {
      authProvider,
      requestInit: input.server.headers ? { headers: input.server.headers } : undefined,
    }),
    new SSEClientTransport(url, {
      authProvider,
      requestInit: input.server.headers ? { headers: input.server.headers } : undefined,
    }),
  ].map((transport) => ({ transport }))

  return Effect.gen(function* () {
    let lastStatus: Status | undefined
    for (const item of transports) {
      const result = yield* Effect.tryPromise({
        try: async () => {
          const client = await connectTransport(
            item.transport,
            input.directory,
            startupTimeout(input.server, input.globalTimeout),
          )
          return {
            client,
            status: StatusConnected,
            instructions: client.getInstructions()?.trim(),
            transport: item.transport,
          } satisfies Connected
        },
        catch: (error) => (error instanceof Error ? error : new Error(String(error))),
      }).pipe(
        Effect.match({
          onFailure: (error): { connected?: Connected; status?: Status } => {
            const authError =
              error instanceof UnauthorizedError ||
              (authProvider !== undefined && error.message.includes("OAuth")) ||
              error.name === "UnauthorizedError"
            if (authError) {
              if (error.message.includes("registration") || error.message.includes("client_id"))
                return {
                  status: {
                    status: "needs_client_registration",
                    error: "Server does not support dynamic client registration. Please provide clientId in config.",
                  },
                }
              return { status: { status: "needs_auth" } }
            }
            return { status: { status: "failed", error: error.message } }
          },
          onSuccess: (connected): { connected?: Connected; status?: Status } => ({ connected }),
        }),
      )
      if (result.connected) return result.connected
      lastStatus = result.status
      if (lastStatus?.status === "needs_auth" || lastStatus?.status === "needs_client_registration") break
    }
    return {
      status: lastStatus ?? { status: "failed", error: "Unknown error" },
    } satisfies Connection
  })
}
