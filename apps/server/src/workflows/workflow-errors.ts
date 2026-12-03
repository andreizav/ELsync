import { ElsyncError } from '../common/elsync-error.js';

/** `enabled = false` (U03): ни ручной запуск, ни триггер не создают новый `Run`. */
export function routineDisabledError(routineId: string): ElsyncError {
  return new ElsyncError(
    'ROUTINE_DISABLED',
    'Рутина выключена — включите её, чтобы запустить',
    { routineId },
    { status: 409 },
  );
}
