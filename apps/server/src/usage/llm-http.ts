/** DI-токен подменяемого `fetch` для HTTP-адаптеров LLM (тесты передают фейк). */
export const LLM_HTTP_FETCH = Symbol('LLM_HTTP_FETCH');
export type HttpFetchLike = typeof fetch;
