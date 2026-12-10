// Tập trung các lời gọi FastAPI và đọc phản hồi JSON thường hoặc luồng NDJSON.

import type { Document, DocumentStatus } from '../types/document';
import type {
  ConversationFromApi,
  MessagePageFromApi,
  RagStreamEvent,
} from '../types/chat';
import i18n, { translateApiError } from '../i18n';


export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');

export type AuthFieldErrors = Record<string, string>;

export interface UserProfile {
  id: string;
  full_name: string;
  username: string;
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

let refreshInFlight: Promise<string | null> | null = null;
let authTokenChangeHandler: ((token: string | null) => void) | null = null;

export function setAuthTokenChangeHandler(handler: ((token: string | null) => void) | null) {
  authTokenChangeHandler = handler;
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

function resolveErrorMessage(body: ApiErrorBody | null, fallbackMessage: string): string {
  const code = typeof body?.code === 'string' ? body.code : undefined;
  const params = body?.params && typeof body.params === 'object'
    ? (body.params as Record<string, unknown>)
    : undefined;
  const detail = typeof body?.detail === 'string' ? body.detail : undefined;
  return translateApiError(code, params, detail) || fallbackMessage;
}

async function readErrorMessage(response: Response, fallbackMessage: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
  if (!body) return fallbackMessage;
  const code = typeof body.code === 'string' ? body.code : undefined;
  const params = body.params && typeof body.params === 'object'
    ? (body.params as Record<string, unknown>)
    : undefined;
  const detail = typeof body.detail === 'string' ? body.detail : undefined;
  if (code && i18n.exists(`errors.${code}`)) {
    return String(i18n.t(`errors.${code}`, params ?? {}));
  }
  return detail || fallbackMessage;
}

async function fetchConversationApi(path: string, accessToken: string, options: RequestInit = {}) {
  const buildHeaders = (token: string) => {
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return headers;
  };

  let response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: buildHeaders(accessToken),
  });

  if (response.status !== 401 || options.signal?.aborted) {
    return response;
  }

  const refreshedToken = await restoreSession().catch(() => null);
  if (!refreshedToken) {
    authTokenChangeHandler?.(null);
    throw new Error(String(i18n.t('errors.AUTH_SESSION_EXPIRED')));
  }

  authTokenChangeHandler?.(refreshedToken);
  response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: buildHeaders(refreshedToken),
  });

  if (response.status === 401) {
    authTokenChangeHandler?.(null);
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

export async function getDocuments(accessToken: string): Promise<Document[]> {
  const response = await fetchConversationApi('/api/documents', accessToken);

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

export async function uploadDocument(
  accessToken: string,
  file: File,
): Promise<Document> {
  // Gửi file dưới dạng multipart. Trình duyệt tự đặt Content-Type kèm boundary.
  const formData = new FormData();
  formData.append('file', file);

  const response = await fetchConversationApi('/api/documents', accessToken, {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, String(i18n.t('documents.uploadFileFailed', { name: file.name }))),
    );
  }

  const data: DocumentFromApi = await response.json();

  return {
    id: data.id,
    filename: data.filename,
    size: data.size,
    status: data.status,
    error: data.error ?? undefined,
  };
}

export async function deleteDocument(
  accessToken: string,
  fileId: string,
): Promise<void> {
  const response = await fetchConversationApi(
    `/api/documents/${encodeURIComponent(fileId)}`,
    accessToken,
    {
      method: 'DELETE',
    },
  );

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('documents.deleteFailed'))));
  }
}

export async function streamRagQuestion(
  accessToken: string,
  question: string,
  conversationId: string | null,
  onEvent: (event: RagStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetchConversationApi('/api/chat/rag/stream', accessToken, {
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
export async function getConversations(accessToken: string): Promise<ConversationFromApi[]> {
  const response = await fetchConversationApi('/api/conversations', accessToken);

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('conversations.loadHistoryFailed'))));
  }

  return response.json();
}

export async function getConversationMessagePage(
  accessToken: string,
  conversationId: string,
  beforeId?: string,
): Promise<MessagePageFromApi> {
  const path = `/api/conversations/${encodeURIComponent(conversationId)}/messages/page`;
  const query = beforeId ? `?${new URLSearchParams({ before_id: beforeId })}` : '';
  const response = await fetchConversationApi(path + query, accessToken);

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('conversations.loadMessagesFailed'))));
  }

  return response.json();
}

export async function deleteConversation(
  accessToken: string,
  conversationId: string,
): Promise<void> {
  const response = await fetchConversationApi(
    `/api/conversations/${encodeURIComponent(conversationId)}`,
    accessToken,
    {
      method: 'DELETE',
    },
  );

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('conversations.deleteFailed'))));
  }
}

type LoginResponse = {
  access_token: string;
  token_type: 'bearer';
};

export async function loginUser(
  usernameOrEmail: string,
  password: string,
): Promise<LoginResponse> {
  const response = await fetch(`${API_BASE_URL}/api/login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username_or_email: usernameOrEmail,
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
  username: string;
  email: string;
  password: string;
  confirm_password: string;
};

export async function registerUser(data: RegisterRequest): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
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

export async function restoreSession(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const response = await fetch(`${API_BASE_URL}/api/refresh`, {
      method: 'POST',
      credentials: 'include',
    });

    if (response.status === 401) return null;

    if (!response.ok) {
      throw new Error(await readErrorMessage(response, String(i18n.t('auth.checkSessionError'))));
    }

    const result: LoginResponse = await response.json();
    return result.access_token;
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

export async function getCurrentUser(accessToken: string): Promise<UserProfile> {
  const response = await fetchConversationApi('/api/me', accessToken);

  if (!response.ok) {
    throw new Error(await readErrorMessage(response, String(i18n.t('auth.loadProfileFailed'))));
  }

  return response.json();
}

export async function logoutUser(): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/logout`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok && response.status !== 204) {
    throw new Error(await readErrorMessage(response, String(i18n.t('errors.AUTH_LOGOUT_FAILED'))));
  }
}
