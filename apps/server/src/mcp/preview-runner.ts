export const MCP_PREVIEW_RUNNER = Symbol('MCP_PREVIEW_RUNNER');

export interface McpPreviewRunInput {
  tenantId: string;
  jobId: string;
  reprocess?: boolean;
}

export interface McpPreviewRunResult {
  ok: boolean;
  code?: string;
  message?: string;
  runId?: string;
  status?: string;
  progress?: unknown;
  error?: unknown;
}

/**
 * Точка подключения запуска DEMO-прогона в превью (Фаза 4 реализует и биндит `MCP_PREVIEW_RUNNER` в McpModule).
 */
export interface McpPreviewRunner {
  runPreview(input: McpPreviewRunInput): Promise<McpPreviewRunResult>;
}
