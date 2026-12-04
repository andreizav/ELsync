import { HttpErrorResponse, HttpRequest, HttpResponse, type HttpEvent } from '@angular/common/http';
import {
  AiProviderSchema,
  FolderTreeNodeSchema,
  LocalProviderDiscoverySchema,
  parseRealtimeEnvelope,
  type AiProvider,
  type ProviderModelInfo,
} from '@elsync/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { WORKFLOW_ID } from '../../testing/fixtures';
import { MOCK_API_HEADER, MockBackend } from './mock-backend';

function backend(): MockBackend {
  window.__ELSYNC_MOCK__ = { latencyMs: 0, simulateRuns: true };
  return new MockBackend();
}

async function body(events: Observable<HttpEvent<unknown>>): Promise<HttpResponse<unknown>> {
  const event = await firstValueFrom(events);
  if (!(event instanceof HttpResponse)) throw new Error('ожидался HttpResponse');
  return event;
}

const get = (url: string) => new HttpRequest('GET', url);

describe('MockBackend (стенд dev:ui, V3-01)', () => {
  afterEach(() => {
    delete window.__ELSYNC_MOCK__;
    vi.useRealTimers();
  });

  it('populated: отдаёт фикстуры по контракту и помечает ответ заголовком mock', async () => {
    const res = await body(backend().handle(get('/api/v1/folders/tree')));
    expect(res.headers.get(MOCK_API_HEADER)).toBe('1');
    expect(() => FolderTreeNodeSchema.array().parse(res.body)).not.toThrow();
    expect((res.body as unknown[]).length).toBeGreaterThan(0);
  });

  it('empty: списки пустые, сущность — 404; health всегда отвечает', async () => {
    const b = backend();
    b.scenario.set('empty');
    expect((await body(b.handle(get('/api/v1/alerts')))).body).toEqual([]);
    await expect(
      firstValueFrom(b.handle(get(`/api/v1/workflows/${WORKFLOW_ID}`))),
    ).rejects.toMatchObject({
      status: 404,
    });
    expect((await body(b.handle(get('/api/v1/health')))).body).toMatchObject({ status: 'ok' });
  });

  it('error: 500 с телом ElsyncError; loading: ответа нет', async () => {
    const b = backend();
    b.scenario.set('error');
    const error = await firstValueFrom(b.handle(get('/api/v1/devices'))).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect((error as HttpErrorResponse).error).toEqual({
      error: { code: 'MOCK_SERVER_ERROR', message: expect.any(String) },
    });

    b.scenario.set('loading');
    const next = vi.fn();
    const sub = b.handle(get('/api/v1/devices')).subscribe(next);
    await Promise.resolve();
    expect(next).not.toHaveBeenCalled();
    sub.unsubscribe();
  });

  it('V3-11b: «Подключить» локальный сервер добавляет провайдера, его модели — свои, не облачные', async () => {
    const b = backend();
    const discovery = LocalProviderDiscoverySchema.array().parse(
      (await body(b.handle(get('/api/v1/providers/local-discovery')))).body,
    );
    const ollama = discovery.find((d) => d.type === 'OLLAMA');
    expect(ollama?.configuredProviderId).toBeNull();

    const created = AiProviderSchema.parse(
      (
        await body(
          b.handle(
            new HttpRequest('POST', '/api/v1/providers', {
              type: 'OLLAMA',
              name: 'Ollama',
              baseUrl: ollama?.baseUrl,
              enabled: true,
            }),
          ),
        )
      ).body,
    );
    const providers = (await body(b.handle(get('/api/v1/providers')))).body as AiProvider[];
    expect(providers.map((p) => p.id)).toContain(created.id);
    const after = LocalProviderDiscoverySchema.array().parse(
      (await body(b.handle(get('/api/v1/providers/local-discovery')))).body,
    );
    expect(after.find((d) => d.type === 'OLLAMA')?.configuredProviderId).toBe(created.id);

    const models = (await body(b.handle(get(`/api/v1/providers/${created.id}/models`))))
      .body as ProviderModelInfo[];
    expect(models.map((m) => m.id)).toContain('llama3.2:3b');
    expect(models.map((m) => m.id).join(',')).not.toContain('claude');
  });

  it('симулирует Realtime: core.status при подключении и пошаговый workflow.run.progress', async () => {
    vi.useFakeTimers();
    const b = backend();
    const socket = b.connectSocket();
    const events: string[] = [];
    for (const type of [
      'core.status',
      'workflow.run.queued',
      'workflow.run.progress',
      'workflow.run.finished',
    ]) {
      socket.on(type, (raw) => {
        parseRealtimeEnvelope(raw); // конверт валиден по контракту
        events.push(type);
      });
    }
    vi.advanceTimersByTime(0);
    expect(events).toEqual(['core.status']);

    const res = await body(
      b.handle(new HttpRequest('POST', `/api/v1/workflows/${WORKFLOW_ID}/runs`, {})),
    );
    expect(res.body).toMatchObject({ workflowId: WORKFLOW_ID, status: 'QUEUED' });
    vi.advanceTimersByTime(400 * 12);
    expect(events.filter((e) => e === 'workflow.run.progress')).toHaveLength(12);
    expect(events.at(-1)).toBe('workflow.run.finished');
  });

  it('удаляет сценарий (204), каскадно удаляет папку и очищает проект', async () => {
    const b = backend();
    const delWf = await body(
      b.handle(new HttpRequest('DELETE', `/api/v1/workflows/${WORKFLOW_ID}`)),
    );
    expect(delWf.status).toBe(204);
    await expect(
      firstValueFrom(b.handle(get(`/api/v1/workflows/${WORKFLOW_ID}`))),
    ).rejects.toMatchObject({ status: 404 });

    const treeBefore = FolderTreeNodeSchema.array().parse(
      (await body(b.handle(get('/api/v1/folders/tree')))).body,
    );
    const firstFolderId = treeBefore[0]?.id ?? '';
    await expect(
      firstValueFrom(b.handle(new HttpRequest('DELETE', `/api/v1/folders/${firstFolderId}`))),
    ).rejects.toMatchObject({ status: 409 });

    const delFolder = await body(
      b.handle(new HttpRequest('DELETE', `/api/v1/folders/${firstFolderId}?cascade=true`)),
    );
    expect(delFolder.status).toBe(204);

    const reset = await body(b.handle(new HttpRequest('POST', '/api/v1/project/reset', {})));
    expect(reset.body).toMatchObject({
      deletedFolders: expect.any(Number),
      deletedWorkflows: expect.any(Number),
      deletedRuns: expect.any(Number),
    });
    expect((await body(b.handle(get('/api/v1/folders/tree')))).body).toEqual([]);
  });
});
