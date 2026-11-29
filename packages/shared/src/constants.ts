/** Константы контрактов без runtime-зависимости от Zod (для лёгкого initial-бандла web). */
export const API_PREFIX = 'api/v1';

export const REALTIME_NAMESPACE = '/realtime';
export const REALTIME_PATH = '/socket.io';

export const STT_MAX_BYTES = 25 * 1024 * 1024;
export const STT_MAX_DURATION_SEC = 600;
