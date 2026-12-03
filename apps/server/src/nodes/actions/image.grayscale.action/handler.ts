import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { NodeInput, PipelineDataPayload } from '@elsync/shared';
import sharp, { type Sharp } from 'sharp';
import { ElsyncError } from '../../../common/elsync-error.js';
import type { ElementContext, ManipulatorHandler } from '../../node-handler.js';
import {
  applyNameTemplate,
  detectKindAndMimeByName,
  readStreamToBuffer,
} from '../../file-helpers.js';

export interface ImageGrayscaleConfig {
  provider?: 'local' | 'ai';
  nameTemplate?: string;
}

function encodeByExt(pipeline: Sharp, ext: string): Sharp {
  switch (ext.toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return pipeline.jpeg({ quality: 92 });
    case '.png':
      return pipeline.png();
    case '.webp':
      return pipeline.webp({ quality: 92 });
    case '.tiff':
    case '.tif':
      return pipeline.tiff({ quality: 92 });
    case '.avif':
      return pipeline.avif({ quality: 80 });
    default:
      return pipeline;
  }
}

export function createImageGrayscaleHandler(): ManipulatorHandler {
  return {
    async process(input: NodeInput, ctx: ElementContext): Promise<PipelineDataPayload> {
      const cfg = (ctx.node.config ?? {}) as ImageGrayscaleConfig;
      if (cfg.provider === 'ai') {
        throw new ElsyncError(
          'IMAGE_AI_PROVIDER_NOT_CONFIGURED',
          'ИИ-провайдер обработки изображений зарезервирован для Фазы 2; используйте provider="local"',
        );
      }

      if (input.current.kind !== 'image' || !input.current.files?.length) {
        throw new ElsyncError(
          'INVALID_IMAGE_INPUT',
          'Манипулятор image.grayscale ожидает payload kind="image" с файлом',
          { kind: input.current.kind, itemKey: input.current.itemKey },
        );
      }

      const srcRef = input.current.files[0];
      if (!srcRef) {
        throw new ElsyncError('INVALID_IMAGE_INPUT', 'Отсутствует файл изображения');
      }

      const inputBuf = await readStreamToBuffer(ctx.artifacts.read(srcRef));
      const outName = applyNameTemplate(srcRef.name, cfg.nameTemplate ?? '{name}_bw{ext}');
      const outExt = path.extname(outName) || path.extname(srcRef.name) || '.jpg';
      const outMime = detectKindAndMimeByName(outName, srcRef.mime).mime;

      const base = sharp(inputBuf, { failOn: 'error' }).grayscale().toColorspace('b-w').keepExif();
      const outBuf = await encodeByExt(base, outExt).toBuffer();

      const outRef = await ctx.artifacts.write(outName, outBuf, outMime);

      return {
        payloadId: randomUUID(),
        origin: ctx.origin,
        kind: 'image',
        itemKey: input.current.itemKey,
        files: [outRef],
        meta: {
          ...input.current.meta,
          grayscaleProvider: 'local',
          outputFileName: outName,
        },
        lineage: [...input.current.lineage, input.current.payloadId],
        producedBy: {
          nodeId: ctx.node.id,
          elementKey: 'image.grayscale.action',
          elementVersion: '1.0.0',
        },
        createdAt: new Date().toISOString(),
      };
    },
  };
}
