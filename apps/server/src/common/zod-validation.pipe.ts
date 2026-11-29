import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { ElsyncError } from './elsync-error.js';

/** Список проблем без входных значений (в них может оказаться секрет). */
export function zodIssues(error: z.ZodError): { path: string; message: string; code: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

/**
 * Валидация DTO Zod-схемами из `@elsync/shared` (elsync-core §3), не class-validator.
 * `@Body(new ZodValidationPipe(Schema)) body: z.output<typeof Schema>`.
 */
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.output<T>> {
  constructor(
    private readonly schema: T,
    private readonly code = 'VALIDATION_FAILED',
  ) {}

  transform(value: unknown): z.output<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new ElsyncError(
        this.code,
        'Запрос не прошёл валидацию',
        { issues: zodIssues(result.error) },
        { status: 400 },
      );
    }
    return result.data;
  }
}
