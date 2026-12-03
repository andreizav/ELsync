import { describe, expect, it } from 'vitest';
import {
  nodeManifestFromElement,
  workflowFromRoutine,
  workflowRunFromRunView,
} from './v3-views.js';

const WF = '01937a5e-0001-7000-8000-000000000001';
const RUN = '01937a5e-0002-7000-8000-000000000002';
const NODE = '01937a5e-0005-7000-8000-000000000005';
const VER = '01937a5e-0006-7000-8000-000000000006';

describe('V3-06: представления V2 → V3', () => {
  it('workflowFromRoutine: namespace и enabled по умолчанию', () => {
    expect(
      workflowFromRoutine({
        id: WF,
        tenantId: 'owner',
        folderId: WF,
        slug: 'bw',
        name: 'Ч/б',
        status: 'DRAFT',
        executionMode: 'auto',
        concurrency: 1,
        priority: 0,
      }),
    ).toMatchObject({ namespace: 'default', enabled: true });
  });

  it('nodeManifestFromElement: ключ V3, порты main, exposure asApi/asMcp, без входов у TRIGGER', () => {
    const base = {
      version: '1.0.0',
      name: { ru: 'x', en: 'x' },
      description: { ru: 'x', en: 'x' },
      configSchema: { type: 'object' },
      executionModel: 'sync' as const,
    };
    const action = nodeManifestFromElement({
      ...base,
      key: 'image.grayscale',
      kind: 'MANIPULATOR',
      inputKinds: ['image'],
      outputKinds: ['image'],
      exposure: { api: true, mcp: true, scopes: [] },
    });
    expect(action).toMatchObject({
      key: 'image.grayscale.action',
      kind: 'ACTION',
      inputPorts: [{ name: 'main' }],
      outputPorts: [{ name: 'main' }],
      exposure: { asApi: true, asMcp: true, visibility: 'private' },
    });
    const trigger = nodeManifestFromElement({
      ...base,
      key: 'local.folder.source',
      kind: 'SOURCE',
      inputKinds: [],
      outputKinds: ['file'],
    });
    expect(trigger).toMatchObject({
      key: 'local.folder.trigger',
      inputPorts: [],
      activationModes: ['manual', 'watch', 'schedule'],
      exposure: { asApi: false, asMcp: false },
    });
  });

  it('workflowRunFromRunView: ключи V3, triggerType и origin V3', () => {
    const run = workflowRunFromRunView(
      {
        id: RUN,
        tenantId: 'owner',
        routineId: WF,
        routineVersionId: VER,
        status: 'SUCCEEDED',
        target: 'MAIN',
        previewJobId: null,
        triggerType: 'CRON',
        triggerId: null,
        priority: 0,
        origin: {
          tenantId: 'owner',
          namespace: `routine:${WF}`,
          runId: RUN,
          sourceType: 'cron',
          triggeredAt: '2026-12-03T00:00:00.000Z',
        },
        itemsTotal: 1,
        itemsDone: 1,
        itemsFailed: 0,
        itemsSkipped: 0,
        reprocess: false,
        queuedAt: '2026-12-03T00:00:00.000Z',
        startedAt: null,
        finishedAt: null,
        error: null,
      },
      NODE,
    );
    expect(run).toMatchObject({
      workflowId: WF,
      workflowVersionId: VER,
      triggerType: 'schedule',
      triggerNodeId: NODE,
      origin: { workflowRunId: RUN },
    });
  });
});
