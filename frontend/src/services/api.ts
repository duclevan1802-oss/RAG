// Tập trung các lời gọi FastAPI và đọc phản hồi JSON thường hoặc luồng NDJSON.

import type { Document, DocumentStatus } from '../types/document';
import type {
  ConversationFromApi,
  MessagePageFromApi,
  RagStreamEvent,
} from '../types/chat';
import i18n from '../i18n';


export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');

export type AuthFieldErrors = Record<string, string>;

export interface UserProfile {
  id: string;
  full_name: string;
  email: string;
  role: 'user' | 'admin';
  is_active: boolean;
  is_verified: boolean;
  created_at: string;
  updated_at: string;
  email_verified_at: string | null;
}

export class ApiValidationError extends Error {
  fieldErrors: AuthFieldErrors;

  constructor(message: string, fieldErrors: AuthFieldErrors = {}) {
    super(message);
    this.name = 'ApiValidationError';
    this.fieldErrors = fieldErrors;
  }
}

let refreshInFlight: Promise<boolean> | null = null;
let authExpiredHandler: (() => void) | null = null;

export function setAuthExpiredHandler(handler: (() => void) | null) {
  authExpiredHandler = handler;
}

function cleanValidationMessage(message: string): string {
  return message.replace(/^Value error,\s*/i, '').trim();
}

function parseValidationDetail(detail: unknown): { message: string; fieldErrors: AuthFieldErrors } {
  if (typeof detail === 'string') {
    return { message: detail, fieldErrors: {} };
  }
  if (!Array.isArray(detail) || detail.length === 0) {
    return { message: '', fieldErrors: {} };
  }

  const fieldErrors: AuthFieldErrors = {};
  let firstMessage = '';

  for (const item of detail) {
    if (!item || typeof item !== 'object') continue;
    const rawMsg = 'msg' in item && typeof item.msg === 'string' ? cleanValidationMessage(item.msg) : '';
    if (!rawMsg) continue;
    if (!firstMessage) firstMessage = rawMsg;

    const loc = 'loc' in item && Array.isArray(item.loc) ? item.loc : [];
    const field = typeof loc[1] === 'string' ? loc[1] : null;
    if (field && !fieldErrors[field]) {
      fieldErrors[field] = rawMsg;
    } else if (!field && rawMsg.toLowerCase().includes('xác nhận mật khẩu') && !fieldErrors.confirm_password) {
      fieldErrors.confirm_password = rawMsg;
    }
  }

  return { message: firstMessage, fieldErrors };
}

interface ApiErrorBody {
  code?: unknown;
  detail?: unknown;
  params?: unknown;
}

function withLanguageHeader(headers?: HeadersInit): Headers {
  const merged = new Headers(headers);
  if (!merged.has('Accept-Language')) {
    merged.set('Accept-Language', i18n.language || 'vi');
  }
  return merged;
}

function resolveErrorMessage(body: ApiErrorBody | null, fallbackMessage: string): string {
  // Backend đã dịch sẵn thông báo lỗi theo header Accept-Language (fastapi-babel).
  const detail = typeof body?.detail === 'string' ? body.detail.trim() : '';
  return detail || fallbackMessage;
}

async function readErrorMessage(response: Response, fallbackMessage: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
  return resolveErrorMessage(body, fallbackMessage);
}

async function refreshSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const response = await fetch(`${API_BASE_URL}/api/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: withLanguageHeader(),
    });

    if (response.status === 401) return false;

    if (!response.ok && response.status !== 204) {
      throw new Error(await readErrorMessage(response, String(i18n.t('auth.checkSessionError'))));
    }

    return true;
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

async function fetchProtectedApi(path: string, options: RequestInit = {}) {
  const requestOptions: RequestInit = {
    ...options,
    headers: withLanguageHeader(options.headers),
    credentials: 'include',
  };
  let response = await fetch(`${API_BASE_URL}${path}`, requestOptions);

  if (response.status !== 401 || options.signal?.aborted) {
    return response;
  }

  const refreshed = await refreshSession().catch(() => false);
  if (!refreshed) {
    authExpiredHandler?.();
    throw new Error(String(i18n.t('errors.AUTH_SESSION_EXPIRED')));
  }

  response = await fetch(`${API_BASE_URL}${path}`, requestOptions);

  if (response.status === 401) {
    authExpiredHandler?.();
    throw new Error(String(i18n.t('errors.AUTH_SESSION_EXPIRED')));
  }

  return response;
}

export async function checkHealth(signal?: AbortSignal): Promise<boolean> {
  const response = await fetch(`${API_BASE_URL}/health`, { signal });
  if (!response.ok) return false;
  const result = await response.json();
  return result.status === 'ok';
}
interface DocumentFromApi {
  id: string;
  filename: string;
  size: number;
  status: DocumentStatus;
  error: string | null;
}

export async function getDocuments(): Promise<Document[]> {
  const response = await fetchProtectedApi('/api/documents');

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('documents.loadFailed'))));
  }

  const data: DocumentFromApi[] = await response.json();

  return data.map(file => ({
    id: file.id,
    filename: file.filename,
    size: file.size,
    status: file.status,
    error: file.error ?? undefined,
  }));
}


export type DocumentUploadStage = 'uploading' | 'chunking' | 'embedding' | 'indexing' | 'ready';

export interface DocumentUploadProgressEvent {
  stage: DocumentUploadStage;
  percent: number;
  completed?: number;
  total?: number;
}

type DocumentStreamEvent =
  | ({ type: 'progress' } & DocumentUploadProgressEvent)
  | { type: 'done'; document: DocumentFromApi }
  | { type: 'error'; code?: string; detail?: string };

export async function uploadDocumentStream(
  file: File,
  onProgress: (event: DocumentUploadProgressEvent) => void,
  signal?: AbortSignal,
): Promise<Document> {
  const formData = new FormData();
  formData.append('file', file);

  const response = await fetchProtectedApi('/api/documents/stream', {
    method: 'POST',
    body: formData,
    signal,
  });

  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, String(i18n.t('documents.uploadFileFailed', { name: file.name }))),
    );
  }

  if (!response.body) {
    throw new Error(String(i18n.t('chat.message.streamEmpty')));
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let uploaded: Document | null = null;

  function handleLine(line: string) {
    if (!line.trim()) return;
    const event = JSON.parse(line) as DocumentStreamEvent;
    if (event.type === 'progress') {
      onProgress({
        stage: event.stage,
        percent: event.percent,
        completed: event.completed,
        total: event.total,
      });
    } else if (event.type === 'done') {
      const data = event.document;
      uploaded = {
        id: data.id,
        filename: data.filename,
        size: data.size,
        status: data.status,
        error: data.error ?? undefined,
      };
    } else if (event.type === 'error') {
      throw new Error(
        resolveErrorMessage(
          { code: event.code, detail: event.detail },
          String(i18n.t('documents.uploadFileFailed', { name: file.name })),
        ),
      );
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      lines.forEach(handleLine);
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
    if (!uploaded) {
      throw new Error(String(i18n.t('documents.uploadFileFailed', { name: file.name })));
    }
    return uploaded;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export interface DocumentPageTextFromApi {
  page_number: number;
  text: string;
  has_text: boolean;
}

export interface DocumentTextBlockFromApi {
  block_number: number;
  kind: string;
  text: string;
  has_text: boolean;
}

export type DocumentExtractedText =
  | {
      id: string;
      filename: string;
      total_pages: number;
      pages: DocumentPageTextFromApi[];
    }
  | {
      id: string;
      filename: string;
      total_blocks: number;
      blocks: DocumentTextBlockFromApi[];
    };

export async function getDocumentText(fileId: string): Promise<DocumentExtractedText> {
  const response = await fetchProtectedApi(`/api/documents/${encodeURIComponent(fileId)}/text`);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('documents.loadFailed'))));
  }
  return response.json();
}

export function getDocumentFileUrl(
  fileId: string,
  page?: number,
  chunkNumber?: number,
  options?: { embed?: boolean; download?: boolean },
): string {
  const base = `${API_BASE_URL}/api/documents/${encodeURIComponent(fileId)}/file`;
  const params = new URLSearchParams();
  if (chunkNumber != null) params.set('chunk_number', String(chunkNumber));
  if (options?.embed) params.set('embed', 'true');
  if (options?.download) params.set('download', 'true');
  const query = params.toString() ? `?${params.toString()}` : '';
  const hash = page != null ? `#page=${page}` : '';
  return `${base}${query}${hash}`;
}

// Bảo đảm cookie access_token còn hiệu lực trước khi để trình duyệt tự tải URL (iframe, tab mới).
// Các URL đó không đi qua fetchProtectedApi nên không được tự refresh khi gặp 401.
export async function ensureSession(): Promise<void> {
  const response = await fetchProtectedApi('/api/me');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('auth.checkSessionError'))));
  }
}

export async function deleteDocument(fileId: string): Promise<void> {
  const response = await fetchProtectedApi(
    `/api/documents/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
    },
  );

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('documents.deleteFailed'))));
  }
}

export async function streamRagQuestion(
  question: string,
  conversationId: string | null,
  onEvent: (event: RagStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetchProtectedApi('/api/chat/rag/stream', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question,
      conversation_id: conversationId,
    }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('chat.message.sendFailed'))));
  }
  if (!response.body) throw new Error(String(i18n.t('chat.message.streamEmpty')));
  // Đọc byte từ cùng một request. Mỗi dòng JSON hoàn chỉnh biểu diễn một sự kiện RAG.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  function handleLine(line: string) {
    if (!line.trim()) return;
    const event = JSON.parse(line) as RagStreamEvent;
    if (event.type === 'done' || event.type === 'error') finished = true;
    onEvent(event);
  }
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      // Giữ trạng thái UTF-8 giữa các lần đọc để ký tự tiếng Việt bị chia byte vẫn ghép đúng.
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      // Phần cuối có thể là một dòng chưa hoàn chỉnh. Giữ lại để nối với lần đọc sau.
      buffer = lines.pop() ?? '';
      lines.forEach(handleLine);
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
    // Luồng phải kết thúc bằng done hoặc error để giao diện biết kết quả của lượt gửi.
    if (!finished) throw new Error(String(i18n.t('chat.message.streamInterrupted')));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function getConversations(): Promise<ConversationFromApi[]> {
  const response = await fetchProtectedApi('/api/conversations');

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('conversations.loadHistoryFailed'))));
  }

  return response.json();
}

export async function getConversationMessagePage(
  conversationId: string,
  beforeId?: string,
): Promise<MessagePageFromApi> {
  const path = `/api/conversations/${encodeURIComponent(conversationId)}/messages/page`;
  const query = beforeId ? `?${new URLSearchParams({ before_id: beforeId })}` : '';
  const response = await fetchProtectedApi(path + query);

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('conversations.loadMessagesFailed'))));
  }

  return response.json();
}

export async function deleteConversation(conversationId: string): Promise<void> {
  const response = await fetchProtectedApi(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    {
      method: 'DELETE',
    },
  );

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('conversations.deleteFailed'))));
  }
}

export async function loginUser(
  email: string,
  password: string,
): Promise<UserProfile> {
  const response = await fetch(`${API_BASE_URL}/api/login`, {
    method: 'POST',
    credentials: 'include',
    headers: withLanguageHeader({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      email,
      password,
    }),
  });

  if (response.status === 422) {
    const result = (await response.json().catch(() => null)) as ApiErrorBody | null;
    const parsed = parseValidationDetail(result?.detail);
    throw new ApiValidationError(
      parsed.message || String(i18n.t('errors.VALIDATION_ERROR')),
      parsed.fieldErrors,
    );
  }
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as ApiErrorBody | null;
    throw new Error(resolveErrorMessage(result, String(i18n.t('auth.loginFailed'))));
  }

  return response.json();
}

type RegisterRequest = {
  full_name: string;
  email: string;
  password: string;
  confirm_password: string;
};

export async function registerUser(data: RegisterRequest): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/register`, {
    method: 'POST',
    headers: withLanguageHeader({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(data),
  });

  if (response.ok) return;

  const result = (await response.json().catch(() => null)) as ApiErrorBody | null;
  if (typeof result?.code === 'string' && result.code !== 'VALIDATION_ERROR') {
    throw new Error(resolveErrorMessage(result, String(i18n.t('auth.registerFailed'))));
  }

  const parsed = parseValidationDetail(result?.detail);

  if (Object.keys(parsed.fieldErrors).length > 0) {
    throw new ApiValidationError(
      parsed.message || String(i18n.t('errors.VALIDATION_ERROR')),
      parsed.fieldErrors,
    );
  }

  if (parsed.message) {
    throw new Error(parsed.message);
  }

  throw new Error(String(i18n.t('auth.registerFailed')));
}

export async function restoreSession(): Promise<UserProfile | null> {
  let response = await fetch(`${API_BASE_URL}/api/me`, {
    credentials: 'include',
    headers: withLanguageHeader(),
  });

  if (response.status === 401) {
    const refreshed = await refreshSession();
    if (!refreshed) return null;

    response = await fetch(`${API_BASE_URL}/api/me`, {
      credentials: 'include',
      headers: withLanguageHeader(),
    });
    if (response.status === 401) return null;
  }

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('auth.checkSessionError'))));
  }

  return response.json();
}

export async function logoutUser(): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/logout`, {
    method: 'POST',
    credentials: 'include',
    headers: withLanguageHeader(),
  });

  if (!response.ok && response.status !== 204) {
    throw new Error(await readErrorMessage(response, String(i18n.t('errors.AUTH_LOGOUT_FAILED'))));
  }
}

export interface AdminStats {
  total_users: number;
  active_users: number;
  admin_users: number;
  total_documents: number;
  total_conversations: number;
}

export interface AdminUserList {
  total: number;
  users: UserProfile[];
}

export async function getAdminStats(): Promise<AdminStats> {
  const response = await fetchProtectedApi('/api/admin/stats');
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('admin.loadFailed'))));
  }
  return response.json();
}

export async function getAdminUsers(search?: string): Promise<AdminUserList> {
  const query = search?.trim() ? `?${new URLSearchParams({ search: search.trim(), limit: '50' })}` : '?limit=50';
  const response = await fetchProtectedApi(`/api/admin/users${query}`);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('admin.loadFailed'))));
  }
  return response.json();
}

export async function updateAdminUserStatus(userId: string, isActive: boolean): Promise<UserProfile> {
  const response = await fetchProtectedApi(`/api/admin/users/${encodeURIComponent(userId)}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_active: isActive }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('admin.updateFailed'))));
  }
  return response.json();
}

export async function updateAdminUserRole(userId: string, role: 'user' | 'admin'): Promise<UserProfile> {
  const response = await fetchProtectedApi(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('admin.updateFailed'))));
  }
  return response.json();
}

export type RagasEvalStatus = 'pending' | 'completed' | 'skipped' | 'failed';

export interface RagasSourceSnapshot {
  source_number: number;
  filename: string;
  distance: number;
  page_number: number | null;
  excerpt: string;
}

export interface RagasEvalLogItem {
  id: string;
  message_id: string;
  conversation_id: string;
  user_id: string;
  trace_id: string | null;
  trace_url: string | null;
  question: string;
  answer: string;
  sources: RagasSourceSnapshot[];
  citation_pass: boolean;
  citation_comment: string | null;
  retrieval_avg_distance: number | null;
  ragas_faithfulness: number | null;
  ragas_answer_relevancy: number | null;
  ragas_context_precision: number | null;
  ragas_model: string | null;
  status: RagasEvalStatus;
  error: string | null;
  created_at: string;
  evaluated_at: string | null;
}

export interface RagasEvalSummary {
  total_logs: number;
  completed_ragas: number;
  pending_ragas: number;
  citation_pass_rate: number | null;
  avg_retrieval_distance: number | null;
  avg_faithfulness: number | null;
  avg_answer_relevancy: number | null;
  avg_context_precision: number | null;
  alert_count: number;
}

export interface RagasEvalConfigInfo {
  langfuse_enabled: boolean;
  langfuse_base_url: string;
  ragas_configured: boolean;
  ragas_model: string;
  sample_rate: number;
}

export interface RagasEvalDashboardResponse {
  config: RagasEvalConfigInfo;
  summary: RagasEvalSummary;
  items: RagasEvalLogItem[];
}

export async function getAdminRagasEvals(limit = 30): Promise<RagasEvalDashboardResponse> {
  const response = await fetchProtectedApi(`/api/admin/ragas-evals?limit=${limit}`);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('admin.ragas.loadFailed'))));
  }
  return response.json();
}

export async function subscribeAdminRagasStream(
  onItem: (item: RagasEvalLogItem) => void,
  onConnected: (connected: boolean) => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetchProtectedApi('/api/admin/ragas-evals/stream', { signal });
  if (!response.ok || !response.body) {
    onConnected(false);
    return;
  }

  onConnected(true);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const lines = block.split(/\r?\n/);
        let eventName = 'message';
        const dataParts: string[] = [];
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataParts.push(line.slice(5).trim());
        }
        if (eventName === 'eval' && dataParts.length > 0) {
          try {
            const parsed = JSON.parse(dataParts.join('\n')) as RagasEvalLogItem;
            onItem(parsed);
          } catch {
            // Bỏ qua frame lỗi định dạng.
          }
        }
      }
    }
  } finally {
    onConnected(false);
    reader.releaseLock();
  }
}
