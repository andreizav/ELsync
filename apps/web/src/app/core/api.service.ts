import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  AiProvider,
  Alert,
  AlertActionRequest,
  AlertReplyRequest,
  ChatMessage,
  ChatThread,
  CliAgentView,
  CreateChatThreadRequest,
  CreateFolderRequest,
  CreateRoutineRequest,
  CreateRunRequest,
  Device,
  ElementCatalogItem,
  ElementsQuery,
  Folder,
  FolderTreeNode,
  HealthResponse,
  PostChatMessageRequest,
  PostChatMessageResponse,
  ProviderModelInfo,
  Routine,
  RoutineDetail,
  RoutineExport,
  RoutineGraph,
  RoutineImportRequest,
  RoutineImportResponse,
  RoutineVersionView,
  RunView,
  RunsQuery,
  SttResponse,
  UpdateChatThreadRequest,
  UpdateRoutineRequest,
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

  getFolderTree(): Promise<FolderTreeNode[]> {
    return firstValueFrom(this.http.get<FolderTreeNode[]>(`${BASE}/folders/tree`));
  }

  createFolder(body: CreateFolderRequest): Promise<Folder> {
    return firstValueFrom(this.http.post<Folder>(`${BASE}/folders`, body));
  }

  getRoutine(id: string): Promise<RoutineDetail> {
    return firstValueFrom(this.http.get<RoutineDetail>(`${BASE}/routines/${id}`));
  }

  createRoutine(body: CreateRoutineRequest): Promise<RoutineDetail> {
    return firstValueFrom(this.http.post<RoutineDetail>(`${BASE}/routines`, body));
  }

  updateRoutine(id: string, body: UpdateRoutineRequest): Promise<Routine> {
    return firstValueFrom(this.http.patch<Routine>(`${BASE}/routines/${id}`, body));
  }

  saveDraftGraph(id: string, graph: RoutineGraph): Promise<RoutineVersionView> {
    return firstValueFrom(
      this.http.put<RoutineVersionView>(`${BASE}/routines/${id}/draft-graph`, graph),
    );
  }

  exportRoutine(id: string): Promise<RoutineExport> {
    return firstValueFrom(this.http.get<RoutineExport>(`${BASE}/routines/${id}/export`));
  }

  importRoutine(body: RoutineImportRequest): Promise<RoutineImportResponse> {
    return firstValueFrom(this.http.post<RoutineImportResponse>(`${BASE}/routines/import`, body));
  }

  archiveRoutine(id: string): Promise<Routine> {
    return firstValueFrom(this.http.post<Routine>(`${BASE}/routines/${id}/archive`, {}));
  }

  startRun(routineId: string, body: Partial<CreateRunRequest> = {}): Promise<RunView> {
    return firstValueFrom(this.http.post<RunView>(`${BASE}/routines/${routineId}/runs`, body));
  }

  listRuns(query: Partial<RunsQuery> = {}): Promise<RunView[]> {
    let params = new HttpParams();
    if (query.routineId) params = params.set('routineId', query.routineId);
    if (query.status) params = params.set('status', query.status);
    if (query.limit !== undefined) params = params.set('limit', String(query.limit));
    return firstValueFrom(this.http.get<RunView[]>(`${BASE}/runs`, { params }));
  }

  listElements(query: Partial<ElementsQuery> = {}): Promise<ElementCatalogItem[]> {
    let params = new HttpParams();
    if (query.kind) params = params.set('kind', query.kind);
    if (query.status) params = params.set('status', query.status);
    return firstValueFrom(this.http.get<ElementCatalogItem[]>(`${BASE}/elements`, { params }));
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
}
