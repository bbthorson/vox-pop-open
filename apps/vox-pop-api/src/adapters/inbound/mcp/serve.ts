import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createVoxPopMcpServer, type McpToolContext } from './tools.js';

/**
 * Answer one stateless Streamable HTTP MCP request.
 *
 * Mirrors `bbthorson/cotidal`'s `src/lib/mcp/serve.ts`: a fresh `McpServer`
 * and transport per request, no session id, plain JSON responses (no SSE
 * stream, no Durable Objects, nothing held across requests).
 */
export async function serveMcp(request: Request, ctx: McpToolContext): Promise<Response> {
    const server = createVoxPopMcpServer(ctx);
    const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
        return await transport.handleRequest(request);
    } finally {
        await server.close();
    }
}
