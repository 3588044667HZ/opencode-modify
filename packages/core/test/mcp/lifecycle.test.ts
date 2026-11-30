import { describe, expect, it } from "bun:test"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { ConfigMCP } from "@opencode-ai/core/config/mcp"
import { McpCatalog } from "@opencode-ai/core/mcp/catalog"
import { McpConnection } from "@opencode-ai/core/mcp/connection"
import { McpOwnership } from "@opencode-ai/core/mcp/ownership"

const directory = path.dirname(fileURLToPath(import.meta.url))
const fixture = path.join(directory, "fixture-server.ts")

describe("MCP connection", () => {
  it("claims one server per location while allowing the same name elsewhere", () => {
    const first = {}
    const second = {}
    expect(McpOwnership.claim(first, "ownership-test", "/repo/a")).toBe(true)
    expect(McpOwnership.claim(first, "ownership-test", "/repo/a")).toBe(true)
    expect(McpOwnership.claim(second, "ownership-test", "/repo/a")).toBe(false)
    expect(McpOwnership.claim(second, "ownership-test", "/repo/b")).toBe(true)
    McpOwnership.release(first, "ownership-test", "/repo/a")
    expect(McpOwnership.claim(second, "ownership-test", "/repo/a")).toBe(true)
    McpOwnership.release(second, "ownership-test", "/repo/a")
    McpOwnership.release(second, "ownership-test", "/repo/b")
  })

  it(
    "connects to a stdio server and discovers/calls tools and resources",
    async () => {
      const connection = await Effect.runPromise(
        McpConnection.connectLocal({
          name: "fixture",
          directory,
          server: ConfigMCP.Local.make({
            type: "local",
            command: [process.execPath, fixture],
            timeout: ConfigMCP.Timeout.make({ startup: 20_000, request: 5_000 }),
          }),
        }),
      )

      try {
        expect(connection.status).toEqual({ status: "connected" })
        expect(connection.client).toBeDefined()
        const client = connection.client!

        const tools = await McpCatalog.toolDefinitions(client, 5_000)
        expect(tools.map((tool) => tool.name)).toContain("echo")
        expect(tools.find((tool) => tool.name === "echo")?.inputSchema).toMatchObject({ type: "object" })

        const echo = await client.callTool({ name: "echo", arguments: { text: "hello" } })
        expect(echo.content).toEqual([{ type: "text", text: "hello" }])

        const failure = await client.callTool({ name: "fail", arguments: {} })
        expect(failure.isError).toBe(true)

        const resources = await McpCatalog.resources(client, 5_000)
        expect(resources.map((resource) => resource.uri)).toContain("fixture://readme")
        const read = await client.readResource({ uri: "fixture://readme" })
        expect(read.contents[0]).toMatchObject({ uri: "fixture://readme", text: "hello from fixture" })
      } finally {
        await connection.client?.close()
      }
    },
    30_000,
  )
})
