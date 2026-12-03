import { randomUUID } from 'node:crypto';
import {
  CodeQuickJsConfigSchema,
  executionOriginFromLegacy,
  type INodeExecutionData,
} from '@elsync/shared';
import { ElsyncError } from '../../../common/elsync-error.js';
import type { QuickJsSandboxService } from '../../../sandbox/quickjs-sandbox.service.js';
import type { ActionHandlerV3 } from '../../node-handler.js';

/**
 * Action `code.quickjs.action` (V3-16, spec §6):
 * передаёт в песочницу QuickJS только JSON-клон `items[].json` (без `binary`, секретов и host globals),
 * сохраняет `pairedItem` / `rootItemId` / `lineage` и при ошибке бросает `ElsyncError` для Alert & Resume.
 */
export function createCodeQuickJsHandler(sandbox: QuickJsSandboxService): ActionHandlerV3 {
  return {
    contract: 'v3',
    async execute(input, ctx) {
      const parsed = CodeQuickJsConfigSchema.safeParse(ctx.node.config ?? {});
      if (!parsed.success) {
        throw new ElsyncError(
          'ELEMENT_CONFIG_INVALID',
          'Некорректная конфигурация code.quickjs.action',
          {
            issues: parsed.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
          },
        );
      }
      const cfg = parsed.data;
      const inItems = input[0] ?? [];

      const res = await sandbox.run({
        code: cfg.code,
        items: inItems.map((it) => ({ json: it.json })),
        timeoutMs: cfg.timeoutMs,
        memoryMb: cfg.memoryMb,
      });

      if (res.logs.length > 0) {
        ctx.log.info('QuickJS console output captured', { lines: res.logs.length });
      }

      if (!res.ok) {
        throw new ElsyncError(
          res.error?.code ?? 'SANDBOX_RUNTIME_ERROR',
          res.error?.message ?? 'Ошибка выполнения кода в песочнице QuickJS',
          {
            ...(res.error?.line !== undefined && { line: res.error.line }),
            logsCount: res.logs.length,
            durationMs: res.durationMs,
          },
        );
      }

      const rawOut = res.items ?? res.ports?.[0] ?? [];
      const out: INodeExecutionData[] = rawOut.map((entry, idx) => {
        const srcIdx = inItems.length > 0 ? Math.min(idx, inItems.length - 1) : -1;
        const src = srcIdx >= 0 ? inItems[srcIdx] : undefined;
        const itemId = randomUUID();
        const rootItemId = src?.meta?.rootItemId ?? src?.meta?.itemId ?? itemId;
        const lineage = src?.meta
          ? src.meta.itemId
            ? [...src.meta.lineage, src.meta.itemId]
            : [...src.meta.lineage]
          : [];

        return {
          json: entry.json,
          ...(srcIdx >= 0 && { pairedItem: { item: srcIdx, input: 0 } }),
          meta: {
            itemId,
            itemKey: src?.meta?.itemKey ?? `quickjs:${idx}`,
            rootItemId,
            kind: 'json',
            origin: src?.meta?.origin ?? executionOriginFromLegacy(ctx.origin),
            lineage,
            producedBy: {
              nodeId: ctx.node.id,
              nodeKey: 'code.quickjs.action',
              nodeVersion: '1.0.0',
            },
          },
        };
      });

      return [out];
    },
  };
}
