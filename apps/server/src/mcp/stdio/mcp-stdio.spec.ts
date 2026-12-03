import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  MCP_PROTOCOL_VERSION,
  createMcpJsonRpcHandler,
  normalizeApiBaseUrl,
  parseMcpCliArgs,
  runMcpStdioServer,
  type McpHttpPostFn,
} from './mcp-stdio.js';

describe('elsync-mcp JSON-RPC stdio framing', () => {
  it('parseMcpCliArgs и normalizeApiBaseUrl разбирают аргументы и URL', () => {
    expect(parseMcpCliArgs([])).toEqual({ nodeKey: null });
    expect(parseMcpCliArgs(['--node', 'image.grayscale.action'])).toEqual({
      nodeKey: 'image.grayscale.action',
    });
    expect(parseMcpCliArgs(['--node=image.grayscale.action'])).toEqual({
      nodeKey: 'image.grayscale.action',
    });
    // Переходный алиас V2 (до V3-28).
    expect(parseMcpCliArgs(['--element', 'image.grayscale'])).toEqual({
      nodeKey: 'image.grayscale',
    });
    expect(parseMcpCliArgs(['--element=image.grayscale'])).toEqual({
      nodeKey: 'image.grayscale',
    });
    expect(() => parseMcpCliArgs(['--node'])).toThrow();
    expect(() => parseMcpCliArgs(['--element'])).toThrow();
    expect(() => parseMcpCliArgs(['--unknown'])).toThrow();

    expect(normalizeApiBaseUrl('http://127.0.0.1:4000/')).toBe('http://127.0.0.1:4000');
    expect(normalizeApiBaseUrl('http://127.0.0.1:4000/api/v1/')).toBe('http://127.0.0.1:4000');
  });

  it('обрабатывает initialize, notifications/initialized, ping, некорректный JSON и неизвестный метод', async () => {
    const handler = createMcpJsonRpcHandler({
      apiUrl: 'http://127.0.0.1:3000',
      token: 'elsync_job_test',
      nodeKey: null,
      httpPost: vi.fn(),
    });

    expect(await handler.handleLine('   ')).toBeNull();
    expect(await handler.handleLine('{broken json')).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });

    expect(
      await handler.handleLine(
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      ),
    ).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'elsync-mcp', version: '0.1.0' },
      },
    });

    // Уведомление не возвращает ответ
    expect(
      await handler.handleLine(
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      ),
    ).toBeNull();

    expect(
      await handler.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })),
    ).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: {},
    });

    expect(
      await handler.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'nope/method' })),
    ).toEqual({
      jsonrpc: '2.0',
      id: 3,
      error: { code: -32601, message: 'Method not found: nope/method' },
    });
  });

  it('проксирует tools/list и tools/call с Bearer-токеном и корректно маппит HTTP ошибки', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const httpPost: McpHttpPostFn = vi.fn(async (url, headers, body) => {
      calls.push({ url, headers, body });
      if (url.endsWith('/tools/list')) {
        return {
          status: 200,
          text: JSON.stringify({
            tools: [{ name: 'element__image_grayscale', description: 'bw', inputSchema: {} }],
          }),
        };
      }
      const parsed = JSON.parse(body) as { name: string };
      if (parsed.name === 'element__image_grayscale') {
        return {
          status: 200,
          text: JSON.stringify({
            content: [{ type: 'text', text: '{"ok":true}' }],
            isError: false,
          }),
        };
      }
      return {
        status: 403,
        text: JSON.stringify({ error: { code: 'MCP_TOOL_FORBIDDEN', message: 'Forbidden' } }),
      };
    });

    const input = new PassThrough();
    const output = new PassThrough();
    const stderr = new PassThrough();
    const outChunks: string[] = [];
    output.on('data', (c: Buffer) => outChunks.push(c.toString('utf8')));

    const serverPromise = runMcpStdioServer({
      input,
      output,
      stderr,
      apiUrl: 'http://127.0.0.1:4567',
      token: 'elsync_mcp_token_xyz',
      nodeKey: 'image.grayscale',
      httpPost,
    });

    // Отправляем несколько сообщений, включая частичный чанк без завершающего \n до конца
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list' }) + '\n');
    input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    input.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'element__image_grayscale',
          arguments: { config: {}, input: { kind: 'image' } },
        },
      }) + '\n',
    );
    input.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'get_job_context', arguments: {} },
      }),
    );
    input.end();

    await serverPromise;

    const lines = outChunks
      .join('')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);

    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({
      id: 10,
      result: { tools: [{ name: 'element__image_grayscale' }] },
    });
    expect(lines[1]).toMatchObject({
      id: 11,
      result: { content: [{ type: 'text', text: '{"ok":true}' }] },
    });
    expect(lines[2]).toMatchObject({
      id: 12,
      error: { code: -32003 },
    });

    expect(calls[0]).toMatchObject({
      url: 'http://127.0.0.1:4567/api/v1/mcp/tools/list',
      headers: { authorization: 'Bearer elsync_mcp_token_xyz' },
      body: JSON.stringify({ elementKey: 'image.grayscale.action' }),
    });
  });

  it('маппит HTTP 401/403 в JSON-RPC коды -32001 / -32003', async () => {
    const httpPost: McpHttpPostFn = vi.fn(async () => ({
      status: 401,
      text: JSON.stringify({ error: { code: 'MCP_TOKEN_MISSING', message: 'No token' } }),
    }));

    const handler = createMcpJsonRpcHandler({
      apiUrl: 'http://127.0.0.1:3000',
      token: '',
      nodeKey: 'image.grayscale.action',
      httpPost,
    });

    const resp = await handler.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    );
    expect(resp).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      error: {
        code: -32001,
        message: 'No token',
        data: { httpStatus: 401, code: 'MCP_TOKEN_MISSING' },
      },
    });
  });
});
