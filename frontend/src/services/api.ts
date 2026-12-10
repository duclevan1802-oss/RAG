// Tập trung các lời gọi FastAPI và đọc phản hồi JSON thường hoặc luồng NDJSON.

import type {Document, DocumentStatus, KnowledgeBase,} from '../types/document';
import type {
  ConversationFromApi,
  MessagePageFromApi,
  RagChatResponse,
  RagStreamEvent,
} from '../types/chat';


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
    throw new Error('Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại.');
  }

  authTokenChangeHandler?.(refreshedToken);
  response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: buildHeaders(refreshedToken),
  });

  if (response.status === 401) {
    authTokenChangeHandler?.(null);
    throw new Error('Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại.');
  }

  return response;
}

export async function checkHealth(signal?: AbortSignal): Promise<boolean> {
  const response = await fetch(`${API_BASE_URL}/health`, { signal });
  if (!response.ok) return false;
  const result = await response.json();
  return result.status === 'ok';
}
export async function getKnowledgeBases(): Promise<KnowledgeBase[]> {
  const response = await fetch(`${API_BASE_URL}/api/knowledge-bases`);

  if (!response.ok) {
    throw new Error('Không tải được danh sách bộ tài liệu.');
  }

  return response.json();
}
interface DocumentFromApi {
  id: string;
  filename: string;
  size: number;
  knowledge_base_id: string;
  status: DocumentStatus;
  error: string | null;
}

export async function getDocuments(
  knowledgeBaseId: string,
): Promise<Document[]> {
  const params = new URLSearchParams({
    knowledge_base_id: knowledgeBaseId,
  });

  const response = await fetch(
    `${API_BASE_URL}/api/documents?${params}`,
  );

  if (!response.ok) {
    throw new Error('Không tải được danh sách tài liệu.');
  }

  const data: DocumentFromApi[] = await response.json();

  return data.map(file => ({
    id: file.id,
    filename: file.filename,
    size: file.size,
    knowledgeBaseId: file.knowledge_base_id,
    status: file.status,
    error: file.error ?? undefined,
  }));
}

export async function uploadDocument(
  knowledgeBaseId: string,
  file: File,
): Promise<Document> {
  // Gửi file và ID bộ tài liệu dưới dạng multipart. Trình duyệt tự đặt Content-Type kèm boundary.
  const formData = new FormData();

  formData.append('knowledge_base_id', knowledgeBaseId);
  formData.append('file', file);

  const response = await fetch(`${API_BASE_URL}/api/documents`, {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    let message = `Không tải được file "${file.name}".`;

    try {
      const body = await response.json();

      if (typeof body.detail === 'string') {
        message = body.detail;
      }
    } catch {
      
    }

    throw new Error(message);
  }

  const data: DocumentFromApi = await response.json();

  return {
    id: data.id,
    filename: data.filename,
    size: data.size,
    knowledgeBaseId: data.knowledge_base_id,
    status: data.status,
    error: data.error ?? undefined,
  };
}
export async function deleteDocument(fileId: string): Promise<void> {
  const response = await fetch(
    `${API_BASE_URL}/api/documents/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
    },
  );

  if (!response.ok) {
    let message = 'Không xóa được tài liệu.';

    try {
      const body = await response.json();

      if (typeof body.detail === 'string') {
        message = body.detail;
      }
    } catch {
     
    }

    throw new Error(message);
  }
}

export async function createKnowledgeBase(
  name: string,
): Promise<KnowledgeBase> {
  const response = await fetch(`${API_BASE_URL}/api/knowledge-bases`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name,
      description: '',
    }),
  });

  if (!response.ok) {
    let message = 'Không tạo được bộ tài liệu.';

    try {
      const body = await response.json();

      if (typeof body.detail === 'string') {
        message = body.detail;
      }
    } catch {
     
    }

    throw new Error(message);
  }

  return response.json();
}

export async function sendRagQuestion(
  question: string,
  knowledgeBaseId: string,
): Promise<RagChatResponse> {
  const response = await fetch(`${API_BASE_URL}/api/chat/rag`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      question,
      knowledge_base_id: knowledgeBaseId || null,
    }),
  });

  if (!response.ok) {
    let message = 'Không gửi được câu hỏi.';

    try {
      const body = await response.json();

      if (typeof body.detail === 'string') {
        message = body.detail;
      }
    } catch {
      // Giữ thông báo mặc định nếu phản hồi không phải JSON.
    }

    throw new Error(message);
  }

  return response.json();
}

export async function streamRagQuestion(
  accessToken: string,
  question: string,
  knowledgeBaseId: string,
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
      knowledge_base_id: knowledgeBaseId || null,
      conversation_id: conversationId,
    }),
  });
  if (!response.ok) {
    let message = 'Không gửi được câu hỏi.';
    try {
      const body = await response.json();
      if (typeof body.detail === 'string') message = body.detail;
    } catch { /* Giữ thông báo mặc định. */ }
    throw new Error(message);
  }
  if (!response.body) throw new Error('Trình duyệt không nhận được luồng dữ liệu.');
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
    if (!finished) throw new Error('Luồng trả lời bị ngắt trước khi hoàn tất.');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function getConversations(accessToken: string): Promise<ConversationFromApi[]> {
  const response = await fetchConversationApi('/api/conversations', accessToken);

  if (!response.ok) {
    throw new Error('Không tải được danh sách hội thoại.');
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
    throw new Error('Không tải được tin nhắn của hội thoại.');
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
    let errorMessage = 'Không xóa được hội thoại.';

    try {
      const body = await response.json();

      if (typeof body.detail === 'string') {
        errorMessage = body.detail;
      }
    } catch {
      // Giữ thông báo mặc định nếu phản hồi không phải JSON.
    }

    throw new Error(errorMessage);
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

  if (response.status === 401) {
    throw new Error('Tên đăng nhập, email hoặc mật khẩu không đúng.');
  }
  if (response.status === 422) {
    const result = await response.json().catch(() => null);
    const parsed = parseValidationDetail(result?.detail);
    throw new ApiValidationError(
      parsed.message || 'Vui lòng kiểm tra lại thông tin đăng nhập.',
      parsed.fieldErrors,
    );
  }
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(
      typeof result?.detail === 'string'
        ? result.detail
        : 'Hiện chưa thể đăng nhập. Vui lòng thử lại.',
    );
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

  const result = await response.json().catch(() => null);
  const parsed = parseValidationDetail(result?.detail);

  if (Object.keys(parsed.fieldErrors).length > 0) {
    throw new ApiValidationError(
      parsed.message || 'Vui lòng kiểm tra lại thông tin đăng ký.',
      parsed.fieldErrors,
    );
  }

  if (parsed.message) {
    throw new Error(parsed.message);
  }

  throw new Error('Không thể tạo tài khoản. Vui lòng thử lại.');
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
      throw new Error('Không thể kiểm tra phiên đăng nhập.');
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
    throw new Error('Không tải được thông tin tài khoản.');
  }

  return response.json();
}

export async function logoutUser(): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/logout`, {
    method: 'POST',
    credentials: 'include',
  });

  if (!response.ok && response.status !== 204) {
    throw new Error('Không thể đăng xuất lúc này. Vui lòng thử lại.');
  }
}
