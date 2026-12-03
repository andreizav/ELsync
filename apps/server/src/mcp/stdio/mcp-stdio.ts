import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Readable, Writable } from 'node:stream';
import { canonicalNodeKey, nodeMcpToolName, nodeMcpToolNames } from '@elsync/shared';

export const MCP_PROTOCOL_VERSION = '2025-06-18';

export interface McpHttpResponse {
  status: number;
  text: string;
}

export type McpHttpPostFn = (
  url: string,
  headers: Record<string, string>,
  body: string,
) => Promise<McpHttpResponse>;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface ParsedMcpCliArgs {
  /** `--node <key>` (V3); `--element <key>` — переходный алиас до V3-28. */
  nodeKey: string | null;
}

const NODE_FLAGS = ['--node', '--element'] as const;

export function parseMcpCliArgs(argv: readonly string[]): ParsedMcpCliArgs {
  let nodeKey: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    const flag = NODE_FLAGS.find((f) => arg === f);
    if (flag) {
      const next = argv[i + 1]?.trim();
      if (!next || next.startsWith('-')) {
        throw new Error(`Флаг ${flag} требует ключ узла, например ${flag} image.grayscale.action`);
      }
      nodeKey = next;
      i++;
      continue;
    }
    const inline = NODE_FLAGS.find((f) => arg.startsWith(`${f}=`));
    if (inline) {
      const val = arg.slice(inline.length + 1).trim();
      if (!val) {
        throw new Error(`Флаг ${inline}= требует непустой ключ узла`);
      }
      nodeKey = val;
      continue;
    }
    throw new Error(`Неизвестный аргумент CLI: ${arg}`);
  }

  return { nodeKey };
}

export function normalizeApiBaseUrl(rawUrl: string | undefined): string {
  const trimmed = rawUrl?.trim();
  const base = (trimmed && trimmed.length > 0 ? trimmed : 'http://127.0.0.1:3000').replace(
    /\/+$/,
    '',
  );
  return base.endsWith('/api/v1') ? base.slice(0, -'/api/v1'.length) : base;
}

/** Основное имя MCP-инструмента узла: `node__<key V3>` (§10.3). */
export function nodeKeyToToolName(key: string): string {
  return nodeMcpToolName(canonicalNodeKey(key));
}

/**
 * HTTP POST без встроенного 300-секундного таймаута заголовков undici `fetch`,
 * чтобы длительный long-poll `ask_user` (15+ мин) не обрывался на стороне клиента.
 */
export function nodeHttpPost(
  urlString: string,
  headers: Record<string, string>,
  body: string,
): Promise<McpHttpResponse> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const requester = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    const payload = Buffer.from(body, 'utf8');

    const req = requester(
      parsed,
      {
        method: 'POST',
        headers: {
          ...headers,
          'content-length': String(payload.byteLength),
        },
        timeout: 0,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 500,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', reject);
      },
    );

    req.setTimeout(0);
    req.on('error', reject);
    req.end(payload);
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mapHttpError(status: number, text: string): JsonRpcErrorObject {
  let code = `HTTP_${status}`;
  let message = `HTTP ${status}`;
  let details: unknown;

  try {
    const parsed = JSON.parse(text) as unknown;
    if (isPlainObject(parsed) && isPlainObject(parsed['error'])) {
      const errObj = parsed['error'];
      if (typeof errObj['code'] === 'string') code = errObj['code'];
      if (typeof errObj['message'] === 'string') message = errObj['message'];
      if (errObj['details'] !== undefined) details = errObj['details'];
    }
  } catch {
    if (text.trim()) message = text.trim().slice(0, 300);
  }

  let rpcCode = -32603;
  if (status === 401) rpcCode = -32001;
  else if (status === 403) rpcCode = -32003;
  else if (status === 400 || status === 404) rpcCode = -32602;

  return {
    code: rpcCode,
    message,
    data: {
      httpStatus: status,
      code,
      ...(details !== undefined && { details }),
    },
  };
}

export interface McpStdioConfig {
  apiUrl: string;
  token: string;
  nodeKey: string | null;
  httpPost?: McpHttpPostFn;
  stderr?: Writable;
}

export interface McpMessageHandler {
  handleLine(line: string): Promise<JsonRpcResponse | null>;
}

export function createMcpJsonRpcHandler(config: McpStdioConfig): McpMessageHandler {
  const baseUrl = normalizeApiBaseUrl(config.apiUrl);
  const httpPost = config.httpPost ?? nodeHttpPost;
  const token = config.token.trim();
  const nodeKey = config.nodeKey;

  const postGateway = async (endpoint: '/tools/list' | '/tools/call', body: unknown) => {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
    return httpPost(`${baseUrl}/api/v1/mcp${endpoint}`, headers, JSON.stringify(body));
  };

  const handleLine = async (line: string): Promise<JsonRpcResponse | null> => {
    const trimmed = line.trim();
    if (!trimmed) return null;

    let raw: unknown;
    try {
      raw = JSON.parse(trimmed);
    } catch {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      };
    }

    if (!isPlainObject(raw)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const hasId = Object.prototype.hasOwnProperty.call(raw, 'id') && raw['id'] !== undefined;
    const rawId = raw['id'];
    const validId =
      rawId === null || typeof rawId === 'string' || typeof rawId === 'number' ? rawId : null;

    if (hasId && validId === null && rawId !== null) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request: unsupported id type' },
      };
    }

    if (
      raw['jsonrpc'] !== '2.0' ||
      typeof raw['method'] !== 'string' ||
      raw['method'].length === 0
    ) {
      return {
        jsonrpc: '2.0',
        id: hasId ? validId : null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const method = raw['method'];
    const params = raw['params'];

    // Уведомления (без id) не должны получать ответ по спецификации JSON-RPC 2.0.
    if (!hasId) {
      return null;
    }

    const id = validId;

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'elsync-mcp', version: '0.1.0' },
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      try {
        const payload = nodeKey ? { elementKey: canonicalNodeKey(nodeKey) } : {};
        const res = await postGateway('/tools/list', payload);
        if (res.status < 200 || res.status >= 300) {
          return { jsonrpc: '2.0', id, error: mapHttpError(res.status, res.text) };
        }
        const parsed = JSON.parse(res.text) as unknown;
        if (!isPlainObject(parsed) || !Array.isArray(parsed['tools'])) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32603, message: 'Invalid response from gateway tools/list' },
          };
        }
        return { jsonrpc: '2.0', id, result: { tools: parsed['tools'] } };
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    if (method === 'tools/call') {
      if (!isPlainObject(params) || typeof params['name'] !== 'string' || !params['name'].trim()) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Invalid params: tool name is required' },
        };
      }
      const rawArgs = params['arguments'];
      if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Invalid params: arguments must be an object' },
        };
      }
      const toolName = params['name'];
      const toolArgs = rawArgs ?? {};

      if (nodeKey && token && !nodeMcpToolNames(nodeKey).includes(toolName)) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32003,
            message: `Инструмент ${toolName} недоступен в режиме --node ${nodeKey}`,
          },
        };
      }

      try {
        const res = await postGateway('/tools/call', { name: toolName, arguments: toolArgs });
        if (res.status < 200 || res.status >= 300) {
          return { jsonrpc: '2.0', id, error: mapHttpError(res.status, res.text) };
        }
        const parsed = JSON.parse(res.text) as unknown;
        if (!isPlainObject(parsed) || !Array.isArray(parsed['content'])) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32603, message: 'Invalid response from gateway tools/call' },
          };
        }
        return { jsonrpc: '2.0', id, result: parsed };
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  };

  return { handleLine };
}

export interface RunMcpStdioOptions extends McpStdioConfig {
  input: Readable;
  output: Writable;
}

/**
 * Запускает цикл чтения JSON-RPC 2.0 построчно из `input` и записи ответов в `output`.
 * Логи и диагностика пишутся строго в `stderr`, никогда в `stdout`.
 */
export async function runMcpStdioServer(options: RunMcpStdioOptions): Promise<void> {
  const handler = createMcpJsonRpcHandler(options);
  const inFlight = new Set<Promise<void>>();
  let buffer = '';

  const dispatchLine = (line: string): void => {
    const task = handler
      .handleLine(line)
      .then((response) => {
        if (response !== null) {
          options.output.write(`${JSON.stringify(response)}\n`);
        }
      })
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error);
        options.stderr?.write(`[elsync-mcp] internal error: ${msg}\n`);
      })
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  };

  await new Promise<void>((resolve, reject) => {
    options.input.setEncoding('utf8');

    options.input.on('data', (chunk: string) => {
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        dispatchLine(line);
        nl = buffer.indexOf('\n');
      }
    });

    options.input.on('end', () => {
      if (buffer.trim().length > 0) {
        dispatchLine(buffer.replace(/\r$/, ''));
        buffer = '';
      }
      resolve();
    });

    options.input.on('error', reject);
  });

  if (inFlight.size > 0) {
    await Promise.all([...inFlight]);
  }
}
