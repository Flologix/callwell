// Dev helper: call one tool on the Callwell MCP server (current code) from the shell.
// Usage: node scripts/.mcp-call.mjs setup_status   |   node scripts/.mcp-call.mjs search_numbers '{"area_code":"305"}'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const [tool, args = "{}"] = process.argv.slice(2);
const c = new Client({ name: "cli", version: "1" });
await c.connect(new StdioClientTransport({ command: "node", args: ["mcp/server.mjs"] }));
const r = await c.callTool({ name: tool, arguments: JSON.parse(args) });
console.log((r.isError ? "ERROR: " : "") + r.content.map((x) => x.text).join("\n"));
await c.close();
