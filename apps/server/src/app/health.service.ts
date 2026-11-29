import { readFileSync } from 'node:fs';
import { Injectable } from '@nestjs/common';
import type { HealthResponse } from '@elsync/shared';

// src/app → dist/app: в обоих случаях package.json сервера на два уровня выше.
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

@Injectable()
export class HealthService {
  /** Коммит, из которого собран сервер; выставляет entrypoint контейнера. */
  private readonly gitCommit = normalizeCommit(process.env['ELSYNC_GIT_COMMIT']);

  check(): HealthResponse {
    return {
      status: 'ok',
      version: pkg.version,
      gitCommit: this.gitCommit,
      // Флаг публикации появится вместе с publish в T08a.
      publishing: false,
      components: {},
    };
  }
}

function normalizeCommit(value: string | undefined): string | null {
  const commit = value?.trim().toLowerCase();
  return commit && /^[0-9a-f]{7,64}$/.test(commit) ? commit : null;
}
