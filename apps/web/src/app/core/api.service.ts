import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  ChatWorkState,
  PublicationView,
  RevertPublicationResponse,
  MeResponse,
  AgentGatesResult,
  AgentInstructionLogResponse,
  AgentInstructionView,
  AgentJobView,
  AgentTaskItem,
  AgentMessage,
  AgentPrompt,
  AiProvider,
  Alert,
  AlertActionRequest,
  AlertReplyRequest,
  AnswerUserInputSecretResponse,
  AvailableModelOption,
  ChatMessage,
  ChatScopeTypeV3,
  ChatThread,
  CliAgentCheckResult,
  CliAgentView,
  CloneWorkflowRequest,
  ConfirmStepDecision,
  CreateAgentInstructionRequestV3,
  CreateAiProviderRequest,
  CreateChatThreadRequest,
  CreateFolderRequest,
  CreateRunRequest,
  CreateWorkflowRequest,
  Device,
  ExperienceSearchQuery,
  ExperienceSearchResponse,
  Folder,
  FolderTreeNode,
  FsBrowseResponse,
  GoogleAccountView,
  GoogleAuthUrlResponse,
  GoogleScopeUpgradeRequest,
  HealthResponse,
  ModelPriceView,
  ModelProfile,
  ModelPurpose,
  NodeCatalogItem,
  NodeKind,
  PatchCliAgentRequest,
  PostAgentMessageRequest,
  PostChatMessageRequest,
  PostChatMessageResponse,
  PreviewStatus,
  ProviderCheckResponse,
  ProviderModelInfo,
  ProviderType,
  PublishAgentJobResponse,
  PutModelPriceRequest,
  PutModelProfileRequest,
  RebaseAgentJobResponse,
  ResetProjectResponse,
  ExecutionSnapshotView,
  RunStepView,
  RunStepsQuery,
  RunView,
  RunsQuery,
  SandboxEvalRequest,
  SandboxEvalResponse,
  SettingDefinition,
  SettingValueView,
  LocalProviderDiscovery,
  SttResponse,
  TestProviderConnectionResponse,
  TestProviderRequest,
  UpdateAiProviderRequest,
  UpdateChatThreadRequest,
  UpdateWorkflowRequest,
  TokenBudgetListResponse,
  TokenBudgetStatus,
  UpsertTokenBudgetRequest,
  UsageSummaryQuery,
  UsageSummaryResponse,
  UserInputAnswer,
  UserInputRequest,
  UserInputRequestsQuery,
  WebhookTokenResponse,
  WebhookTriggerInfo,
  Workflow,
  WorkflowDetail,
  WorkflowExport,
  WorkflowGraph,
  WorkflowImportRequest,
  WorkflowImportResponse,
  WorkflowRun,
  WorkflowVersion,
  WorktreeDiff,
} from '@elsync/shared';
import { API_PREFIX } from '@elsync/shared/constants';
import { firstValueFrom } from 'rxjs';

const BASE = `/${API_PREFIX}`;

/** Типизированный REST-клиент /api/v1 на базе контрактов @elsync/shared (§8). */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);

  getHealth(): Promise<HealthResponse> {
    return firstValueFrom(this.http.get<HealthResponse>(`${BASE}/health`));
  }

  /** Текущий пользователь и tenant (V3-05: `owner`). */
  getMe(): Promise<MeResponse> {
    return firstValueFrom(this.http.get<MeResponse>(`${BASE}/me`));
  }

  getFolderTree(): Promise<FolderTreeNode[]> {
    return firstValueFrom(this.http.get<FolderTreeNode[]>(`${BASE}/folders/tree`));
  }

  createFolder(body: CreateFolderRequest): Promise<Folder> {
    return firstValueFrom(this.http.post<Folder>(`${BASE}/folders`, body));
  }

  async deleteFolder(id: string, options: { cascade?: boolean } = {}): Promise<void> {
    let params = new HttpParams();
    if (options.cascade) params = params.set('cascade', 'true');
    await firstValueFrom(this.http.delete(`${BASE}/folders/${id}`, { params }));
  }

  listWorkflows(): Promise<Workflow[]> {
    return firstValueFrom(this.http.get<Workflow[]>(`${BASE}/workflows`));
  }

  getWorkflow(id: string): Promise<WorkflowDetail> {
    return firstValueFrom(this.http.get<WorkflowDetail>(`${BASE}/workflows/${id}`));
  }

  createWorkflow(body: CreateWorkflowRequest): Promise<WorkflowDetail> {
    return firstValueFrom(this.http.post<WorkflowDetail>(`${BASE}/workflows`, body));
  }

  updateWorkflow(id: string, body: UpdateWorkflowRequest): Promise<Workflow> {
    return firstValueFrom(this.http.patch<Workflow>(`${BASE}/workflows/${id}`, body));
  }

  saveDraftGraph(id: string, graph: WorkflowGraph): Promise<WorkflowVersion> {
    return firstValueFrom(
      this.http.put<WorkflowVersion>(`${BASE}/workflows/${id}/draft-graph`, graph),
    );
  }

  exportWorkflow(id: string): Promise<WorkflowExport> {
    return firstValueFrom(this.http.get<WorkflowExport>(`${BASE}/workflows/${id}/export`));
  }

  importWorkflow(body: WorkflowImportRequest): Promise<WorkflowImportResponse> {
    return firstValueFrom(this.http.post<WorkflowImportResponse>(`${BASE}/workflows/import`, body));
  }

  cloneWorkflow(id: string, body: CloneWorkflowRequest = {}): Promise<WorkflowImportResponse> {
    return firstValueFrom(
      this.http.post<WorkflowImportResponse>(`${BASE}/workflows/${id}/clone`, body),
    );
  }

  archiveWorkflow(id: string): Promise<Workflow> {
    return firstValueFrom(this.http.post<Workflow>(`${BASE}/workflows/${id}/archive`, {}));
  }

  async deleteWorkflow(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(`${BASE}/workflows/${id}`));
  }

  resetProject(): Promise<ResetProjectResponse> {
    return firstValueFrom(this.http.post<ResetProjectResponse>(`${BASE}/project/reset`, {}));
  }

  startWorkflowRun(workflowId: string, body: Partial<CreateRunRequest> = {}): Promise<WorkflowRun> {
    return firstValueFrom(
      this.http.post<WorkflowRun>(`${BASE}/workflows/${workflowId}/runs`, body),
    );
  }

  listWorkflowRuns(
    workflowId: string,
    query: Omit<Partial<RunsQuery>, 'routineId'> = {},
  ): Promise<WorkflowRun[]> {
    let params = new HttpParams();
    if (query.status) params = params.set('status', query.status);
    if (query.limit !== undefined) params = params.set('limit', String(query.limit));
    return firstValueFrom(
      this.http.get<WorkflowRun[]>(`${BASE}/workflows/${workflowId}/runs`, { params }),
    );
  }

  /** V3-15: URL, метод и статус токена `webhook.http.trigger`. */
  getWebhookTriggerInfo(workflowId: string, nodeId: string): Promise<WebhookTriggerInfo> {
    return firstValueFrom(
      this.http.get<WebhookTriggerInfo>(
        `${BASE}/workflows/${workflowId}/triggers/${nodeId}/webhook`,
      ),
    );
  }

  /** V3-15: одноразовый выпуск/ротация токена вебхука (в БД — только SHA-256). */
  issueWebhookToken(workflowId: string, nodeId: string): Promise<WebhookTokenResponse> {
    return firstValueFrom(
      this.http.post<WebhookTokenResponse>(
        `${BASE}/workflows/${workflowId}/triggers/${nodeId}/webhook/token`,
        {},
      ),
    );
  }

  listRuns(query: Partial<RunsQuery> = {}): Promise<RunView[]> {
    let params = new HttpParams();
    if (query.routineId) params = params.set('routineId', query.routineId);
    if (query.status) params = params.set('status', query.status);
    if (query.limit !== undefined) params = params.set('limit', String(query.limit));
    return firstValueFrom(this.http.get<RunView[]>(`${BASE}/runs`, { params }));
  }

  /** V2-вид запуска (`GET /runs/:id`) — карточка запуска в ленте пульта (V3-11). */
  getRun(runId: string): Promise<RunView> {
    return firstValueFrom(this.http.get<RunView>(`${BASE}/runs/${runId}`));
  }

  listRunSteps(runId: string, query: Partial<RunStepsQuery> = {}): Promise<RunStepView[]> {
    let params = new HttpParams();
    if (query.status) params = params.set('status', query.status);
    if (query.limit !== undefined) params = params.set('limit', String(query.limit));
    if (query.offset !== undefined) params = params.set('offset', String(query.offset));
    return firstValueFrom(this.http.get<RunStepView[]>(`${BASE}/runs/${runId}/steps`, { params }));
  }

  /** Снапшот входа/выхода шага для журнала (§18, журнал шагов). */
  getRunSnapshot(runId: string, snapshotId: string): Promise<ExecutionSnapshotView> {
    return firstValueFrom(
      this.http.get<ExecutionSnapshotView>(`${BASE}/runs/${runId}/snapshots/${snapshotId}`),
    );
  }

  cancelRun(runId: string): Promise<RunView> {
    return firstValueFrom(this.http.post<RunView>(`${BASE}/runs/${runId}/cancel`, {}));
  }

  confirmRunStep(runId: string, stepId: string, decision: ConfirmStepDecision): Promise<RunView> {
    return firstValueFrom(
      this.http.post<RunView>(`${BASE}/runs/${runId}/steps/${stepId}/confirm`, { decision }),
    );
  }

  listNodes(
    query: { kind?: NodeKind; status?: NodeCatalogItem['status'] } = {},
  ): Promise<NodeCatalogItem[]> {
    let params = new HttpParams();
    if (query.kind) params = params.set('kind', query.kind);
    if (query.status) params = params.set('status', query.status);
    return firstValueFrom(this.http.get<NodeCatalogItem[]>(`${BASE}/nodes`, { params }));
  }

  listAlerts(status?: Alert['status']): Promise<Alert[]> {
    const params = status ? new HttpParams().set('status', status) : undefined;
    return firstValueFrom(this.http.get<Alert[]>(`${BASE}/alerts`, { params }));
  }

  applyAlertAction(id: string, body: AlertActionRequest): Promise<Alert> {
    return firstValueFrom(this.http.post<Alert>(`${BASE}/alerts/${id}/actions`, body));
  }

  replyAlert(id: string, body: AlertReplyRequest): Promise<Alert> {
    return firstValueFrom(this.http.post<Alert>(`${BASE}/alerts/${id}/reply`, body));
  }

  listDevices(): Promise<Device[]> {
    return firstValueFrom(this.http.get<Device[]>(`${BASE}/devices`));
  }

  transcribeAudio(
    audio: Blob,
    filename = 'recording.webm',
    language?: string,
  ): Promise<SttResponse> {
    const form = new FormData();
    form.append('audio', audio, filename);
    if (language) {
      form.append('language', language);
    }
    return firstValueFrom(this.http.post<SttResponse>(`${BASE}/stt`, form));
  }

  listChatThreads(): Promise<ChatThread[]> {
    return firstValueFrom(this.http.get<ChatThread[]>(`${BASE}/chat/threads`));
  }

  createChatThread(body: CreateChatThreadRequest): Promise<ChatThread> {
    return firstValueFrom(this.http.post<ChatThread>(`${BASE}/chat/threads`, body));
  }

  updateChatThread(id: string, body: UpdateChatThreadRequest): Promise<ChatThread> {
    return firstValueFrom(this.http.patch<ChatThread>(`${BASE}/chat/threads/${id}`, body));
  }

  deleteChatThread(id: string): Promise<void> {
    // 204 No Content: тело не нужно.
    return firstValueFrom(this.http.delete(`${BASE}/chat/threads/${id}`)).then(() => undefined);
  }

  /** WORK-сессия треда: ветка-worktree, дифф и превью (`session: null` — ветки нет). */
  getChatWork(threadId: string): Promise<ChatWorkState> {
    return firstValueFrom(this.http.get<ChatWorkState>(`${BASE}/chat/threads/${threadId}/work`));
  }

  /** Публикации — ветки, влитые в main. */
  listPublications(): Promise<PublicationView[]> {
    return firstValueFrom(this.http.get<PublicationView[]>(`${BASE}/publications`));
  }

  /** Безопасный откат публикации: revert-коммит проходит гейты, затем вливается в main. */
  revertPublication(id: string): Promise<RevertPublicationResponse> {
    return firstValueFrom(
      this.http.post<RevertPublicationResponse>(`${BASE}/publications/${id}/revert`, {}),
    );
  }

  listChatMessages(threadId: string): Promise<ChatMessage[]> {
    return firstValueFrom(
      this.http.get<ChatMessage[]>(`${BASE}/chat/threads/${threadId}/messages`),
    );
  }

  postChatMessage(
    threadId: string,
    body: PostChatMessageRequest,
  ): Promise<PostChatMessageResponse> {
    return firstValueFrom(
      this.http.post<PostChatMessageResponse>(`${BASE}/chat/threads/${threadId}/messages`, body),
    );
  }

  listProviders(): Promise<AiProvider[]> {
    return firstValueFrom(this.http.get<AiProvider[]>(`${BASE}/providers`));
  }

  listProviderModels(providerId: string): Promise<ProviderModelInfo[]> {
    return firstValueFrom(
      this.http.get<ProviderModelInfo[]>(`${BASE}/providers/${providerId}/models`),
    );
  }

  listCliAgents(): Promise<CliAgentView[]> {
    return firstValueFrom(this.http.get<CliAgentView[]>(`${BASE}/cli-agents`));
  }

  listCliAgentModels(id: string): Promise<ProviderModelInfo[]> {
    return firstValueFrom(this.http.get<ProviderModelInfo[]>(`${BASE}/cli-agents/${id}/models`));
  }

  // ── Агентские задачи (§8.2, T08a/T08b) и инструкции V3-19 ───────────

  listAgentInstructions(
    query: {
      scopeType?: ChatScopeTypeV3;
      scopeId?: string;
      workflowId?: string;
      chatSessionId?: string;
      limit?: number;
    } = {},
  ): Promise<AgentInstructionView[]> {
    let params = new HttpParams();
    if (query.scopeType) params = params.set('scopeType', query.scopeType);
    if (query.scopeId) params = params.set('scopeId', query.scopeId);
    if (query.workflowId) params = params.set('workflowId', query.workflowId);
    if (query.chatSessionId) params = params.set('chatSessionId', query.chatSessionId);
    if (query.limit !== undefined) params = params.set('limit', String(query.limit));
    return firstValueFrom(
      this.http.get<AgentInstructionView[]>(`${BASE}/agent-instructions`, { params }),
    );
  }

  getAgentInstruction(id: string): Promise<AgentInstructionView> {
    return firstValueFrom(this.http.get<AgentInstructionView>(`${BASE}/agent-instructions/${id}`));
  }

  getAgentInstructionLog(id: string, tail?: number): Promise<AgentInstructionLogResponse> {
    let params = new HttpParams();
    if (tail !== undefined) params = params.set('tail', String(tail));
    return firstValueFrom(
      this.http.get<AgentInstructionLogResponse>(`${BASE}/agent-instructions/${id}/log`, {
        params,
      }),
    );
  }

  createAgentInstruction(body: CreateAgentInstructionRequestV3): Promise<AgentInstructionView> {
    return firstValueFrom(this.http.post<AgentInstructionView>(`${BASE}/agent-instructions`, body));
  }

  /** Текущие (незавершённые) агентские задачи для экрана «Задачи». */
  listAgentTasks(): Promise<AgentTaskItem[]> {
    return firstValueFrom(this.http.get<AgentTaskItem[]>(`${BASE}/agent-jobs`));
  }

  createAgentJob(body: AgentPrompt): Promise<AgentJobView> {
    return firstValueFrom(this.http.post<AgentJobView>(`${BASE}/agent-jobs`, body));
  }

  getAgentJob(id: string): Promise<AgentJobView> {
    return firstValueFrom(this.http.get<AgentJobView>(`${BASE}/agent-jobs/${id}`));
  }

  listAgentMessages(jobId: string): Promise<AgentMessage[]> {
    return firstValueFrom(this.http.get<AgentMessage[]>(`${BASE}/agent-jobs/${jobId}/messages`));
  }

  postAgentMessage(jobId: string, body: PostAgentMessageRequest): Promise<AgentMessage> {
    return firstValueFrom(
      this.http.post<AgentMessage>(`${BASE}/agent-jobs/${jobId}/messages`, body),
    );
  }

  approveNode(jobId: string, nodeId: string): Promise<{ approved: true; nodeId: string }> {
    return firstValueFrom(
      this.http.post<{ approved: true; nodeId: string }>(
        `${BASE}/agent-jobs/${jobId}/nodes/${nodeId}/approve`,
        {},
      ),
    );
  }

  getJobDiff(jobId: string): Promise<WorktreeDiff> {
    return firstValueFrom(this.http.get<WorktreeDiff>(`${BASE}/agent-jobs/${jobId}/diff`));
  }

  runGates(jobId: string): Promise<AgentGatesResult> {
    return firstValueFrom(
      this.http.post<AgentGatesResult>(`${BASE}/agent-jobs/${jobId}/gates`, {}),
    );
  }

  rebaseJob(jobId: string): Promise<RebaseAgentJobResponse> {
    return firstValueFrom(
      this.http.post<RebaseAgentJobResponse>(`${BASE}/agent-jobs/${jobId}/rebase`, {}),
    );
  }

  searchExperience(
    query: Partial<ExperienceSearchQuery> & { query: string },
  ): Promise<ExperienceSearchResponse> {
    let params = new HttpParams().set('query', query.query);
    if (query.limit !== undefined) params = params.set('limit', String(query.limit));
    if (query.kinds) {
      const kinds = Array.isArray(query.kinds) ? query.kinds : [query.kinds];
      for (const k of kinds) params = params.append('kinds', k);
    }
    return firstValueFrom(
      this.http.get<ExperienceSearchResponse>(`${BASE}/memory/experience`, { params }),
    );
  }

  publishJob(jobId: string): Promise<PublishAgentJobResponse> {
    return firstValueFrom(
      this.http.post<PublishAgentJobResponse>(`${BASE}/agent-jobs/${jobId}/publish`, {}),
    );
  }

  discardJob(jobId: string): Promise<{ discarded: true }> {
    return firstValueFrom(
      this.http.post<{ discarded: true }>(`${BASE}/agent-jobs/${jobId}/discard`, {}),
    );
  }

  getPreview(jobId: string): Promise<PreviewStatus> {
    return firstValueFrom(this.http.get<PreviewStatus>(`${BASE}/agent-jobs/${jobId}/preview`));
  }

  restartPreview(jobId: string): Promise<PreviewStatus> {
    return firstValueFrom(
      this.http.post<PreviewStatus>(`${BASE}/agent-jobs/${jobId}/preview/restart`, {}),
    );
  }

  // ── Карточки запросов агента ────────────────────────────────────────

  listUserInputRequests(query: UserInputRequestsQuery = {}): Promise<UserInputRequest[]> {
    let params = new HttpParams();
    if (query.status) params = params.set('status', query.status);
    if (query.jobId) params = params.set('jobId', query.jobId);
    return firstValueFrom(
      this.http.get<UserInputRequest[]>(`${BASE}/user-input-requests`, { params }),
    );
  }

  answerUserInput(id: string, body: UserInputAnswer): Promise<UserInputRequest> {
    return firstValueFrom(
      this.http.post<UserInputRequest>(`${BASE}/user-input-requests/${id}/answer`, body),
    );
  }

  /** Значение секрета уходит прямо в сервер; агент получит только `secret://<id>`. */
  submitUserInputSecret(id: string, value: string): Promise<AnswerUserInputSecretResponse> {
    return firstValueFrom(
      this.http.post<AnswerUserInputSecretResponse>(`${BASE}/user-input-requests/${id}/secret`, {
        value,
      }),
    );
  }

  // ── Провайдеры, модели, цены, учёт ──────────────────────────────────

  createProvider(body: CreateAiProviderRequest): Promise<AiProvider> {
    return firstValueFrom(this.http.post<AiProvider>(`${BASE}/providers`, body));
  }

  updateProvider(id: string, body: UpdateAiProviderRequest): Promise<AiProvider> {
    return firstValueFrom(this.http.patch<AiProvider>(`${BASE}/providers/${id}`, body));
  }

  deleteProvider(id: string): Promise<void> {
    return firstValueFrom(this.http.delete(`${BASE}/providers/${id}`)).then(() => undefined);
  }

  checkProvider(id: string): Promise<ProviderCheckResponse> {
    return firstValueFrom(
      this.http.post<ProviderCheckResponse>(`${BASE}/providers/${id}/check`, {}),
    );
  }

  testProvider(body: TestProviderRequest): Promise<TestProviderConnectionResponse> {
    return firstValueFrom(
      this.http.post<TestProviderConnectionResponse>(`${BASE}/providers/test`, body),
    );
  }

  testProviderById(id: string): Promise<TestProviderConnectionResponse> {
    return firstValueFrom(
      this.http.post<TestProviderConnectionResponse>(`${BASE}/providers/${id}/test`, {}),
    );
  }

  discoverLocalProviders(): Promise<LocalProviderDiscovery[]> {
    return firstValueFrom(
      this.http.get<LocalProviderDiscovery[]>(`${BASE}/providers/local-discovery`),
    );
  }

  testMagnitudeProvider(baseUrl?: string): Promise<TestProviderConnectionResponse> {
    return firstValueFrom(
      this.http.post<TestProviderConnectionResponse>(`${BASE}/providers/magnitude/test`, {
        ...(baseUrl?.trim() ? { baseUrl: baseUrl.trim() } : {}),
      }),
    );
  }

  listMagnitudeModels(): Promise<ProviderModelInfo[]> {
    return firstValueFrom(this.http.get<ProviderModelInfo[]>(`${BASE}/providers/magnitude/models`));
  }

  listAvailableModels(): Promise<AvailableModelOption[]> {
    return firstValueFrom(
      this.http.get<AvailableModelOption[]>(`${BASE}/providers/available-models`),
    );
  }

  listModelProfiles(): Promise<ModelProfile[]> {
    return firstValueFrom(this.http.get<ModelProfile[]>(`${BASE}/model-profiles`));
  }

  putModelProfile(purpose: ModelPurpose, body: PutModelProfileRequest): Promise<ModelProfile> {
    return firstValueFrom(this.http.put<ModelProfile>(`${BASE}/model-profiles/${purpose}`, body));
  }

  listModelPrices(): Promise<ModelPriceView[]> {
    return firstValueFrom(this.http.get<ModelPriceView[]>(`${BASE}/model-prices`));
  }

  putModelPrice(
    provider: ProviderType,
    modelId: string,
    body: PutModelPriceRequest,
  ): Promise<ModelPriceView> {
    return firstValueFrom(
      this.http.put<ModelPriceView>(
        `${BASE}/model-prices/${provider}/${encodeURIComponent(modelId)}`,
        body,
      ),
    );
  }

  getUsageSummary(query: Partial<UsageSummaryQuery> = {}): Promise<UsageSummaryResponse> {
    let params = new HttpParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params = params.set(key, String(value));
    }
    return firstValueFrom(this.http.get<UsageSummaryResponse>(`${BASE}/usage/summary`, { params }));
  }

  // ── Бюджеты токенов (V3-17) ─────────────────────────────────────────

  listTokenBudgets(): Promise<TokenBudgetListResponse> {
    return firstValueFrom(this.http.get<TokenBudgetListResponse>(`${BASE}/token-budgets`));
  }

  putTokenBudget(body: UpsertTokenBudgetRequest): Promise<TokenBudgetStatus> {
    return firstValueFrom(this.http.put<TokenBudgetStatus>(`${BASE}/token-budgets`, body));
  }

  deleteTokenBudget(id: string): Promise<void> {
    return firstValueFrom(this.http.delete(`${BASE}/token-budgets/${id}`)).then(() => undefined);
  }

  // ── CLI-агенты ──────────────────────────────────────────────────────

  updateCliAgent(id: string, body: PatchCliAgentRequest): Promise<CliAgentView> {
    return firstValueFrom(this.http.patch<CliAgentView>(`${BASE}/cli-agents/${id}`, body));
  }

  checkCliAgent(id: string): Promise<CliAgentCheckResult> {
    return firstValueFrom(
      this.http.post<CliAgentCheckResult>(`${BASE}/cli-agents/${id}/check`, {}),
    );
  }

  // ── Интеграции Google ───────────────────────────────────────────────

  listGoogleAccounts(): Promise<GoogleAccountView[]> {
    return firstValueFrom(
      this.http.get<GoogleAccountView[]>(`${BASE}/integrations/google/accounts`),
    );
  }

  getGoogleAuthUrl(): Promise<GoogleAuthUrlResponse> {
    return firstValueFrom(
      this.http.get<GoogleAuthUrlResponse>(`${BASE}/integrations/google/auth-url`),
    );
  }

  deleteGoogleAccount(id: string): Promise<void> {
    return firstValueFrom(this.http.delete(`${BASE}/integrations/google/accounts/${id}`)).then(
      () => undefined,
    );
  }

  requestGoogleScopeUpgrade(
    id: string,
    body: GoogleScopeUpgradeRequest,
  ): Promise<GoogleAuthUrlResponse> {
    return firstValueFrom(
      this.http.post<GoogleAuthUrlResponse>(
        `${BASE}/integrations/google/accounts/${id}/scope-upgrade`,
        body,
      ),
    );
  }

  // ── Настройки и ФС сервера ──────────────────────────────────────────

  listSettingDefinitions(): Promise<SettingDefinition[]> {
    return firstValueFrom(this.http.get<SettingDefinition[]>(`${BASE}/settings/definitions`));
  }

  listSettingValues(): Promise<SettingValueView[]> {
    return firstValueFrom(this.http.get<SettingValueView[]>(`${BASE}/settings/values`));
  }

  putSettingValue(key: string, value: unknown): Promise<SettingValueView> {
    return firstValueFrom(
      this.http.put<SettingValueView>(`${BASE}/settings/values/${encodeURIComponent(key)}`, {
        value,
      }),
    );
  }

  browseFs(path?: string, deviceId?: string): Promise<FsBrowseResponse> {
    let params = new HttpParams();
    if (path) params = params.set('path', path);
    if (deviceId) params = params.set('deviceId', deviceId);
    return firstValueFrom(this.http.get<FsBrowseResponse>(`${BASE}/fs/browse`, { params }));
  }

  /** V3-16: проверка кода QuickJS на образце входа в инспекторе узла. */
  evalSandbox(body: SandboxEvalRequest): Promise<SandboxEvalResponse> {
    return firstValueFrom(this.http.post<SandboxEvalResponse>(`${BASE}/sandbox/eval`, body));
  }
}
