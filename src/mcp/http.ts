import { version as packageVersion } from '../../package.json';
import { BodyError, readBoundedText } from '../http/body.js';

// Port of the JSON-RPC dispatch, version/header checks and Bearer policy from
// rcarmo/umcp v0.3.2 (MIT); see docs/umcp-NOTICE.md for provenance.
export const MCP_VERSION = '2025-03-26';
export const MCP_SCOPES = ['archive:read', 'archive:submit', 'archive:annotate'] as const;
export type Scope = (typeof MCP_SCOPES)[number];
export interface Principal { id: string; scopes: Scope[] }
export type Args = Record<string, unknown>;

type Property = {
  type: 'string' | 'integer' | ['string', 'null'];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
};

export interface Tool {
  name: string;
  description: string;
  scope: Scope;
  inputSchema: {
    type: 'object';
    properties: Record<string, Property>;
    required?: string[];
    additionalProperties: false;
  };
  run(args: Args, principal: Principal): unknown;
}

export class ToolError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

interface HandlerOptions {
  baseUrl: URL;
  authenticate(header: string | null): Principal | null;
  tools: Tool[];
}

export function createMcpHandler({ baseUrl, authenticate, tools }: HandlerOptions) {
  const registry = new Map(tools.map(tool => [tool.name, tool]));
  const descriptors = tools.map(({ name, description, inputSchema, scope }) => ({
    name, description, inputSchema,
    annotations: { readOnlyHint: scope === 'archive:read' || name === 'get_capture_job' },
  }));

  return async function handleMcp(req: Request): Promise<Response> {
    const origin = req.headers.get('origin');
    if (!matchesHost(req, baseUrl) || (origin !== null && origin !== baseUrl.origin)) {
      return httpError(403, 'Host or Origin is not allowed');
    }
    const authorization = req.headers.get('authorization');
    if (!authenticate(authorization)) return bearerRequired();
    if (req.method !== 'POST') return httpError(405, 'Method not allowed', { Allow: 'POST' });
    if (req.headers.has('mcp-session-id')) return httpError(400, 'No MCP session is supported');
    if (!acceptsJson(req.headers.get('accept'))) return httpError(406, 'Accept must allow application/json');
    if (req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json' ||
        req.headers.get('content-type')?.includes(',')) {
      return httpError(415, 'Content-Type must be application/json');
    }

    let message: unknown;
    try {
      message = JSON.parse(await readBoundedText(req, 64 * 1024));
    } catch (error) {
      if (error instanceof BodyError) return httpError(error.status, error.message);
      return rpcError(null, -32700, 'Parse error', 400);
    }
    if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
        ('id' in message && !validId(message.id))) {
      return rpcError(null, -32600, 'Invalid Request', 400);
    }
    const id = 'id' in message ? message.id as string | number : undefined;
    const method = message.method;
    const version = req.headers.get('mcp-protocol-version');
    if (version !== MCP_VERSION && (method !== 'initialize' || version !== null)) {
      return httpError(400, `MCP-Protocol-Version must be ${MCP_VERSION}`);
    }
    // Body reads yield to other requests. Recheck revocation before dispatch.
    const principal = authenticate(authorization);
    if (!principal) return bearerRequired();
    if (id === undefined) {
      // Notifications never run request-only tools or generate JSON-RPC replies.
      return new Response(null, { status: 202, headers: responseHeaders });
    }
    if ('params' in message && !isObject(message.params)) return rpcError(id, -32602, 'Invalid params');
    const params = message.params as Args | undefined;
    switch (method) {
      case 'initialize':
        if (typeof params?.protocolVersion !== 'string' || !isObject(params.capabilities) ||
            !isObject(params.clientInfo) || typeof params.clientInfo.name !== 'string' ||
            typeof params.clientInfo.version !== 'string') {
          return rpcError(id, -32602, 'Invalid initialize params');
        }
        return rpcResult(id, {
          protocolVersion: MCP_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'bun-packrat', version: packageVersion },
        });
      case 'ping': return rpcResult(id, {});
      case 'tools/list': return rpcResult(id, { tools: descriptors });
      case 'tools/call': {
        if (typeof params?.name !== 'string') return rpcError(id, -32602, 'Tool name is required');
        const tool = registry.get(params.name);
        if (!tool) return rpcError(id, -32602, 'Unknown tool');
        if (!principal.scopes.includes(tool.scope)) return httpError(403, 'Token lacks the required scope');
        const args = 'arguments' in params ? params.arguments : {};
        if (!isObject(args)) return rpcError(id, -32602, 'Tool arguments must be an object');
        const invalid = validateArgs(tool.inputSchema, args);
        if (invalid) return toolResult(id, { code: 'invalid_argument', message: invalid }, true);
        try {
          return toolResult(id, tool.run(args, principal));
        } catch (error) {
          if (error instanceof ToolError) return toolResult(id, { code: error.code, message: error.message }, true);
          console.error(JSON.stringify({ event: 'mcp.tool_failed', tool: tool.name }));
          return toolResult(id, { code: 'internal_error', message: 'Tool failed' }, true);
        }
      }
      default: return rpcError(id, -32601, 'Method not found');
    }
  };
}

export function matchesHost(req: Request, baseUrl: URL): boolean {
  const host = req.headers.get('host')?.toLowerCase();
  const expected = baseUrl.host;
  const defaultPort = baseUrl.protocol === 'https:' ? 443 : 80;
  return host === expected || (!baseUrl.port && host === `${expected}:${defaultPort}`);
}

function isObject(value: unknown): value is Args {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validId(id: unknown): boolean {
  return typeof id === 'string' || (typeof id === 'number' && Number.isSafeInteger(id));
}

function acceptsJson(accept: string | null): boolean {
  if (accept === null) return false;
  let score = -1;
  let allowed = false;
  for (const range of accept.toLowerCase().split(',')) {
    const [media, ...params] = range.split(';').map(part => part.trim());
    const specificity = ['*/*', 'application/*', 'application/json'].indexOf(media);
    if (specificity < 0 || specificity < score) continue;
    const quality = Number(params.find(param => /^q\s*=/.test(param))?.split('=')[1] ?? '1');
    const acceptable = quality > 0 && quality <= 1;
    allowed = specificity === score ? allowed || acceptable : acceptable;
    score = specificity;
  }
  return allowed;
}

function validateArgs({ properties, required }: Tool['inputSchema'], args: Args): string | null {
  for (const name of required ?? []) if (!Object.hasOwn(args, name)) return `Missing ${name}`;
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, name)) return 'Unexpected tool argument';
    const property = properties[name];
    if (property.type === 'integer') {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) ||
          value < (property.minimum ?? -Infinity) || value > (property.maximum ?? Infinity)) return `Invalid ${name}`;
    } else if (value !== null || property.type === 'string') {
      if (typeof value !== 'string' || value.length < (property.minLength ?? 0) ||
          value.length > (property.maxLength ?? Infinity)) return `Invalid ${name}`;
    }
  }
  return null;
}

const responseHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
function httpError(status: number, error: string, headers?: Record<string, string>) {
  return Response.json({ error }, { status, headers: { ...responseHeaders, ...headers } });
}
function bearerRequired() {
  return httpError(401, 'Bearer token required', { 'WWW-Authenticate': 'Bearer realm="Packrat MCP"' });
}
function rpcResult(id: string | number, result: unknown) {
  return Response.json({ jsonrpc: '2.0', id, result }, { headers: responseHeaders });
}
function rpcError(id: string | number | null, code: number, message: string, status = 200) {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status, headers: responseHeaders });
}
function toolResult(id: string | number, value: unknown, isError = false) {
  return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(value) }], ...(isError && { isError }) });
}
