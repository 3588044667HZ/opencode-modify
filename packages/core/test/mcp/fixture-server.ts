import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"

const server = new McpServer(
  { name: "fixture", version: "1.0.0" },
  { instructions: "Use the fixture echo tool when asked to repeat text." },
)

server.tool("echo", "Echo text back", async () => ({
  content: [{ type: "text", text: "hello" }],
}))

server.tool("fail", "Return an MCP tool error", async () => ({
  isError: true,
  content: [{ type: "text", text: "fixture failure" }],
}))

server.registerResource(
  "readme",
  "fixture://readme",
  { description: "Fixture resource", mimeType: "text/plain" },
  async (uri) => ({ contents: [{ uri: uri.href, text: "hello from fixture" }] }),
)

const template = new ResourceTemplate("fixture://items/{id}", { list: undefined })
server.registerResource(
  "template",
  template,
  { description: "Fixture template", mimeType: "text/plain" },
  async (uri) => ({ contents: [{ uri: uri.href, text: `item ${uri.href}` }] }),
)

await server.connect(new StdioServerTransport())
