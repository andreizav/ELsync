import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { ErrorResponse } from '@elsync/shared';
import { Prisma } from '../generated/prisma/client.js';
import { ElsyncError, httpStatusForCode } from './elsync-error.js';

interface JsonResponse {
  status(code: number): JsonResponse;
  json(body: unknown): void;
}

const STATUS_CODES: Readonly<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMITED',
};

function codeForStatus(status: number): string {
  return STATUS_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : `HTTP_${status}`);
}

/** Ошибки body-parser и т.п. (`http-errors`): статус 4xx и `expose = true`. */
function exposedHttpError(error: unknown): { status: number; message: string } | null {
  if (typeof error !== 'object' || error === null) return null;
  const { status, expose, message } = error as {
    status?: unknown;
    expose?: unknown;
    message?: unknown;
  };
  if (typeof status !== 'number' || status < 400 || status >= 500 || expose !== true) return null;
  return { status, message: typeof message === 'string' ? message : codeForStatus(status) };
}

/**
 * Единый формат ошибок REST: `{ error: { code, message, details? } }` (§8). Внутренние ошибки
 * наружу без подробностей; в лог — через pino с SecretScrubber.
 */
@Catch()
export class ElsyncExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<JsonResponse>();
    const { status, body } = this.toResponse(error);
    if (status >= 500) this.logger.error(error instanceof Error ? error : String(error));
    else if (status === 401 || status === 403) this.logger.warn(`${status} ${body.error.code}`);
    response.status(status).json(body);
  }

  private toResponse(error: unknown): { status: number; body: ErrorResponse } {
    if (error instanceof ElsyncError) {
      return {
        status: error.status ?? httpStatusForCode(error.code),
        body: { error: error.toBody() },
      };
    }
    if (error instanceof HttpException) {
      const status = error.getStatus();
      const response = error.getResponse();
      const message =
        typeof response === 'object' && response !== null && 'message' in response
          ? String((response as { message: unknown }).message)
          : error.message;
      return { status, body: { error: { code: codeForStatus(status), message } } };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        return {
          status: 409,
          body: { error: { code: 'CONFLICT', message: 'Объект уже существует' } },
        };
      }
      if (error.code === 'P2025') {
        return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Объект не найден' } } };
      }
    }
    const exposed = exposedHttpError(error);
    if (exposed) {
      return {
        status: exposed.status,
        body: { error: { code: codeForStatus(exposed.status), message: exposed.message } },
      };
    }
    return {
      status: 500,
      body: { error: { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервера' } },
    };
  }
}
