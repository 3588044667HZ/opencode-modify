export * as McpClient from "./client"

import path from "node:path"
import { pathToFileURL } from "node:url"
import { Client, type ClientOptions } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { InstallationVersion } from "../installation/version"

export const DEFAULT_TIMEOUT = 30_000

const CLIENT_OPTIONS = {
  capabilities: {
    roots: {},
  },
} satisfies ClientOptions

export type Transport = StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport

export function createClient(directory: string) {
  const client = new Client({ name: "opencode", version: InstallationVersion }, CLIENT_OPTIONS)
  client.setRequestHandler(ListRootsRequestSchema, () =>
    Promise.resolve({ roots: [{ uri: pathToFileURL(directory).href }] }),
  )
  return client
}

export async function connectTransport(transport: Transport, directory: string, timeout = DEFAULT_TIMEOUT) {
  const client = createClient(directory)
  try {
    await withTimeout(client.connect(transport), timeout)
    return client
  } catch (error) {
    await transport.close().catch(() => {})
    await client.close().catch(() => {})
    throw error
  }
}

export function localTransport(input: {
  readonly command: ReadonlyArray<string>
  readonly cwd: string
  readonly environment?: Readonly<Record<string, string>>
}) {
  const [cmd, ...args] = input.command
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  return new StdioClientTransport({
    stderr: "pipe",
    command: cmd,
    args,
    cwd: input.cwd,
    env: {
      ...env,
      ...(cmd === "opencode" ? { BUN_BE_BUN: "1" } : {}),
      ...input.environment,
    },
  })
}

export function localCwd(directory: string, cwd?: string) {
  return cwd ? path.resolve(directory, cwd) : directory
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label?: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer)
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(label ?? `Operation timed out after ${ms}ms`)), ms)
    }),
  ])
}
