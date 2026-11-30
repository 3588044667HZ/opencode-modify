import { describe, expect, it } from "bun:test"
import { McpCatalog } from "@opencode-ai/core/mcp/catalog"

describe("McpCatalog", () => {
  it("paginates until the server stops returning a cursor", async () => {
    const pages = [
      { items: ["a", "b"], nextCursor: "one" },
      { items: ["c"], nextCursor: "two" },
      { items: ["d"] },
    ]
    let index = 0
    const result = await McpCatalog.paginate(
      async () => pages[index++]!,
      (page) => page.items,
    )
    expect(result).toEqual(["a", "b", "c", "d"])
    expect(index).toBe(3)
  })

  it("rejects duplicate cursors", async () => {
    await expect(
      McpCatalog.paginate(
        async () => ({ items: [], nextCursor: "same" }),
        (page) => page.items,
      ),
    ).rejects.toThrow("duplicate cursor")
  })

  it("sanitizes names and keeps the registry limit", () => {
    expect(McpCatalog.toolName("my server", "read file")).toBe("my_server_read_file")
    expect(McpCatalog.toolName("9server", "9tool")).toStartWith("mcp_")
    const long = McpCatalog.toolName("server", "x".repeat(200))
    expect(long.length).toBeLessThanOrEqual(64)
    expect(long).toMatch(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
    expect(long).toBe(McpCatalog.toolName("server", "x".repeat(200)))
  })

  it("allocates deterministic collision names", () => {
    const used = new Set<string>()
    const first = McpCatalog.uniqueToolName("server", "read file", used)
    const second = McpCatalog.uniqueToolName("server", "read/file", used)
    expect(first).not.toBe(second)
    expect(McpCatalog.uniqueToolName("server", "read file", new Set())).toBe(first)
  })
})
