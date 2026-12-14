// Quản lý điều hướng, dữ liệu kho tài liệu, lịch sử và luồng gửi câu hỏi của ứng dụng.

import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import i18n, { translateApiError } from './i18n';
import Sidebar from './components/layout/Sidebar';
import ChatPage from './pages/ChatPage';
import DocumentLibraryPage from './pages/DocumentLibraryPage';
import AdminPage from './pages/AdminPage';
import Icon from './components/Icon';
import BrandLogo from './components/BrandLogo';
import type { DocumentListState } from './types/document';
import type { Attachment, Conversation, RagSourceFromApi, RagStreamEvent, Source } from './types/chat';
import {
  checkHealth,
  deleteConversation,
  deleteDocument,
  getConversationMessagePage,
  getConversations,
  getDocuments,
  logoutUser,
  restoreSession,
  setAuthExpiredHandler,
  streamRagQuestion,
  uploadDocumentStream,
  type DocumentUploadStage,
  type UserProfile,
} from './services/api';
import LoginPage from './pages/LoginPage';

function requestWorkspaceOverview() {
  return {
    health: checkHealth(AbortSignal.timeout(5000)),
    conversations: getConversations(),
  };
}

function displaySources(sources: RagSourceFromApi[]): Source[] {
  return sources.map(source => ({
    id: source.chunk_id,
    filename: source.filename,
    page: source.page_number ?? undefined,
    excerpt: source.text,
    number: source.source_number ?? undefined,
  }));
}

// Bản nháp dùng id null. Backend chỉ tạo hội thoại khi người dùng gửi câu hỏi đầu tiên.
function freshConversation(): Conversation {
  return {
    id: null,
    title: String(i18n.t('conversations.defaultTitle')),
    messages: [],
  };
}
function getInitialTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem('vit-ai-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Bỏ qua khi trình duyệt chặn truy cập localStorage.
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export default function App() {
  const { t } = useTranslation();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [status, setStatus] = useState<'checking' | 'ready' | 'error'>('checking');
  const [loggingOut, setLoggingOut] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);
  const restoreRequest = useRef<Promise<UserProfile | null> | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('vit-ai-theme', theme);
    } catch {
      // Bỏ qua nếu không thể lưu tùy chọn giao diện.
    }
  }, [theme]);

  useEffect(() => {
    setAuthExpiredHandler(() => {
      setUser(null);
    });
    return () => setAuthExpiredHandler(null);
  }, []);

  useEffect(() => {
    let active = true;

    if (restoreRequest.current === null) {
      restoreRequest.current = restoreSession();
    }

    restoreRequest.current
      .then(profile => {
        if (!active) return;
        setUser(profile);
        setStatus('ready');
      })
      .catch(() => {
        if (active) setStatus('error');
      });

    return () => {
      active = false;
    };
  }, []);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutUser();
    } catch {
      // Vẫn xóa phiên trên client để người dùng thoát ngay cả khi mạng gián đoạn.
    } finally {
      setUser(null);
      setLoggingOut(false);
    }
  }

  function retryRestore() {
    restoreRequest.current = restoreSession();
    setStatus('checking');
    restoreRequest.current
      .then(profile => {
        setUser(profile);
        setStatus('ready');
      })
      .catch(() => setStatus('error'));
  }

  if (status === 'checking') {
    return (
      <div className="auth-shell">
        <div className="auth-card auth-status-card" role="status">
          <span className="status-spinner" />
          <p>{t('auth.checkingSession')}</p>
        </div>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="auth-shell">
        <main className="auth-card auth-status-card">
          <div className="auth-brand">
            <span className="brand-mark"><BrandLogo size={26} /></span>
            <strong>VIT AI</strong>
          </div>
          <p className="auth-alert is-error" role="alert">{t('auth.checkSessionError')}</p>
          <button type="button" className="primary auth-submit" onClick={retryRestore}>{t('common.retry')}</button>
        </main>
      </div>
    );
  }

  if (user === null) {
    return <LoginPage onLogin={setUser} />;
  }

  function handleToggleTheme(event?: MouseEvent<HTMLButtonElement>) {
    const nextTheme: 'light' | 'dark' = theme === 'dark' ? 'light' : 'dark';
    const root = document.documentElement;
    const rect = event?.currentTarget?.getBoundingClientRect();
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    const y = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );

    root.style.setProperty('--theme-x', `${x}px`);
    root.style.setProperty('--theme-y', `${y}px`);
    root.style.setProperty('--theme-r', `${endRadius}px`);

    const doc = document as Document & {
      startViewTransition?: (update: () => void) => { finished: Promise<void> };
    };

    if (typeof doc.startViewTransition === 'function') {
      doc.startViewTransition(() => {
        flushSync(() => {
          setTheme(nextTheme);
        });
        root.dataset.theme = nextTheme;
      });
      return;
    }

    // Fallback cho trình duyệt chưa hỗ trợ View Transitions API.
    const ripple = document.createElement('span');
    ripple.className = 'theme-ripple-fallback';
    ripple.style.setProperty('--theme-x', `${x}px`);
    ripple.style.setProperty('--theme-y', `${y}px`);
    ripple.style.setProperty('--theme-r', `${endRadius}px`);
    ripple.style.background = nextTheme === 'dark' ? '#0c131d' : '#e8f3fc';
    document.body.appendChild(ripple);

    window.setTimeout(() => {
      setTheme(nextTheme);
      root.dataset.theme = nextTheme;
    }, 260);
    window.setTimeout(() => {
      ripple.remove();
    }, 680);
  }

  return (
    <Workspace
      key={user.id}
      user={user}
      loggingOut={loggingOut}
      theme={theme}
      onToggleTheme={handleToggleTheme}
      onLogout={handleLogout}
    />
  );
}

function Workspace({
  user,
  loggingOut,
  theme,
  onToggleTheme,
  onLogout,
}: {
  user: UserProfile;
  loggingOut: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: (event?: MouseEvent<HTMLButtonElement>) => void;
  onLogout: () => void;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState<'chat' | 'documents' | 'admin'>('chat');
  const [conversations, setConversations] = useState<Conversation[]>(() => [freshConversation()]);
  const overviewRequestsRef = useRef<ReturnType<typeof requestWorkspaceOverview> | null>(null);
  const sendingRef = useRef(false);
  const loadingMessagesRef = useRef(new Set<string>());
  const loadingDocumentsRef = useRef(false);
  const streamControllerRef = useRef<AbortController | null>(null);
  const [streamConversationId, setStreamConversationId] =
    useState<string | null>(null);

  function stopGenerating() {
    streamControllerRef.current?.abort();
  }

  const [activeId, setActiveId] = useState<string | null>(null);
  const [documentsError, setDocumentsError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    filename: string;
    fileIndex: number;
    totalFiles: number;
    stage: DocumentUploadStage;
    percent: number;
    completed?: number;
    total?: number;
  } | null>(null);
  const [documentList, setDocumentList] = useState<DocumentListState | undefined>(undefined);
  const [health, setHealth] = useState<'checking' | 'online' | 'offline'>('checking');
  const active =
    conversations.find(
      conversation =>
        conversation.id === activeId,
    ) ?? conversations[0];
  const visibleConversations =
    conversations.filter(conversation => {
      const isSaved =
        conversation.id !== null;

      const isActiveDraft =
        conversation.id === active.id;

      const hasMessages =
        conversation.messages.length > 0;

      return (
        isSaved ||
        isActiveDraft ||
        hasMessages
      );
    });

  useEffect(() => {
    let cancelled = false;
    // Dùng lại các promise khởi động khi React StrictMode chạy lại effect trong lúc phát triển.
    const requests = overviewRequestsRef.current ??= requestWorkspaceOverview();

    void requests.health.then(ok => {
      if (!cancelled) setHealth(ok ? 'online' : 'offline');
    }).catch(() => {
      if (!cancelled) setHealth('offline');
    });

    // Danh sách ban đầu chỉ cần tiêu đề. Nội dung được tải theo hội thoại khi người dùng mở.
    void requests.conversations.then(savedConversations => {
      if (cancelled) return;

      const history: Conversation[] = savedConversations.map(conversation => ({
        id: conversation.id,
        title: conversation.title,
        messages: [],
        messagesState: 'unloaded',
      }));
      setConversations(current => [
        ...current,
        ...history.filter(saved => !current.some(item => item.id === saved.id)),
      ]);
      setHistoryError('');
    }).catch((error: unknown) => {
      if (!cancelled) setHistoryError(error instanceof Error ? error.message : t('conversations.loadHistoryFailed'));
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Tải danh sách tài liệu của thư viện cá nhân khi mở trang Kho tài liệu.
  async function loadDocuments(force = false) {
    if ((!force && documentList?.status === 'loaded') || loadingDocumentsRef.current) return;

    loadingDocumentsRef.current = true;
    setDocumentList({ status: 'loading' });

    try {
      const files = await getDocuments();
      setDocumentList({ status: 'loaded', files });
    } catch (error) {
      setDocumentList({ status: 'error' });
      if (error instanceof Error && error.message !== t('documents.loadFailed')) {
        setDocumentsError(error.message);
      }
    } finally {
      loadingDocumentsRef.current = false;
    }
  }

  async function handleUpload(files: File[]) {
    if (files.length === 0) return;

    setUploading(true);
    setDocumentsError('');

    try {
      // Gửi lần lượt từng file và cập nhật % tiến độ từng bước (lưu, chia chunk, embedding, lập chỉ mục).
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        setUploadProgress({
          filename: file.name,
          fileIndex: index + 1,
          totalFiles: files.length,
          stage: 'uploading',
          percent: 5,
        });

        const uploadedFile = await uploadDocumentStream(file, progress => {
          setUploadProgress({
            filename: file.name,
            fileIndex: index + 1,
            totalFiles: files.length,
            ...progress,
          });
        });

        setDocumentList(current => {
          if (current?.status !== 'loaded') return current;
          return { status: 'loaded', files: [uploadedFile, ...current.files] };
        });
      }
    } catch (error) {
      setDocumentsError(
        error instanceof Error
          ? error.message
          : t('documents.uploadFailed'),
      );
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  }

  async function handleDeleteDocument(fileId: string) {
    const confirmed = window.confirm(t('documents.deleteConfirm'));

    if (!confirmed) return;

    setDocumentsError('');

    try {
      await deleteDocument(fileId);

      setDocumentList(current => {
        if (current?.status !== 'loaded') return current;
        return {
          status: 'loaded',
          files: current.files.filter(file => file.id !== fileId),
        };
      });
    } catch (error) {
      setDocumentsError(
        error instanceof Error
          ? error.message
          : t('documents.deleteFailed'),
      );
    }
  }
async function handleDeleteConversation(
  conversationId: string | null,
) {
  
  if (sendingRef.current) {
    setHistoryError(t('conversations.waitBeforeDelete'));
    return;
  }

  const confirmed = window.confirm(t('conversations.deleteConfirm'));

  if (!confirmed) return;

  setHistoryError('');

  try {
    if (conversationId !== null) {
      await deleteConversation(conversationId);
    }

    const nextConversation =
      conversations.find(
        conversation =>
          conversation.id !==
          conversationId,
      );

    setConversations(old => {
      const remaining = old.filter(
        conversation =>
          conversation.id !==
          conversationId,
      );

      return remaining.length > 0
        ? remaining
        : [freshConversation()];
    });

    if (active.id === conversationId) {
      setActiveId(nextConversation?.id ?? null);
      void loadConversationMessages(nextConversation?.id ?? null);
    }    
  } catch (error) {
    setHistoryError(
      error instanceof Error
        ? error.message
        : t('conversations.deleteFailed'),
    );
  }
}
function newChat() {
  if (sendingRef.current) {
    setHistoryError(t('conversations.waitBeforeNew'));
    return;
  }

  setHistoryError('');

  const draft =
    freshConversation();

  setConversations(old => [
    draft,

    ...old.filter(
      conversation =>
        conversation.id !== null,
    ),
  ]);

  setActiveId(null);
  setPage('chat');
}
async function loadConversationMessages(id: string | null, beforeId?: string, beforePrepend?: () => void) {
  if (id === null || loadingMessagesRef.current.has(id)) return;

  const conversation = conversations.find(item => item.id === id);
  if (!conversation) return;
  if (beforeId ? conversation.olderMessagesCursor !== beforeId : (
    conversation.messagesState !== 'unloaded' &&
    conversation.messagesState !== 'error'
  )) return;

  loadingMessagesRef.current.add(id);
  if (!beforeId) {
    setConversations(old => old.map(item =>
      item.id === id ? { ...item, messagesState: 'loading' } : item,
    ));
  } else {
    setHistoryError('');
  }

  try {
    // Lần đầu lấy trang mới nhất. Khi có beforeId, tải tin đứng trước và chèn lên đầu.
    const messagePage = await getConversationMessagePage(id, beforeId);
    const messages = messagePage.messages.map(message => ({
      id: message.id,
      role: message.role,
      content: message.content,
      thinking: message.thinking ?? undefined,
      sources: displaySources(message.sources),
    }));

    // Cho ChatPage ghi lại vị trí cuộn ngay trước khi chèn các tin cũ.
    beforePrepend?.();
    setConversations(old => old.map(item => {
      if (item.id !== id) return item;
      return {
        ...item,
        messages: beforeId ? [...messages, ...item.messages] : messages,
        messagesState: 'loaded',
        olderMessagesCursor: messagePage.next_before_id,
      };
    }));
  } catch {
    if (beforeId) {
      setHistoryError(t('conversations.loadOlderFailed'));
    } else {
      setConversations(old => old.map(item =>
        item.id === id ? { ...item, messagesState: 'error' } : item,
      ));
    }
  } finally {
    loadingMessagesRef.current.delete(id);
  }
}

function handleSelectConversation(id: string | null) {
  setActiveId(id);
  setPage('chat');
  void loadConversationMessages(id);
}

function handleDraftChange(draft: string) {
  setConversations(old => old.map(conversation => (
    conversation.id === active.id ? { ...conversation, draft } : conversation
  )));
}

async function send(
  content: string,
  attachments: Attachment[],
) {
  if (!content.trim()) return;
  if (sendingRef.current) {
    setHistoryError(t('conversations.waitBeforeSend'));
    return;
  }

  sendingRef.current = true;
  setHistoryError('');
  const initialId = active.id;
  const submittedDraft = active.draft;
  const tempUserId = `pending-${crypto.randomUUID()}`;
  const controller = new AbortController();
  streamControllerRef.current = controller;
  setStreamConversationId(initialId ?? '__draft__');

  // Optimistic UI: hiển thị ngay câu hỏi của người dùng và trạng thái đang trả lời (0ms).
  setConversations(old => old.map(conversation => {
    if (conversation.id !== initialId) return conversation;
    return {
      ...conversation,
      draft: '',
      messages: [
        ...conversation.messages,
        {
          id: tempUserId,
          role: 'user',
          content,
          attachments,
        },
        {
          id: null,
          role: 'assistant',
          replyToMessageId: tempUserId,
          content: '',
          streaming: true,
        },
      ],
    };
  }));

  let started: Extract<RagStreamEvent, { type: 'started' }> | undefined;
  let answer = '';
  let thinking = '';
  let sources: Source[] = [];
  let streamProgress: string | undefined;
  let renderFrame: number | null = null;

  function rollbackOptimistic() {
    setConversations(old => old.map(conversation => {
      if (conversation.id !== initialId) return conversation;
      return {
        ...conversation,
        draft: conversation.draft ? conversation.draft : (submittedDraft ?? content),
        messages: conversation.messages.filter(
          message => message.id !== tempUserId && message.replyToMessageId !== tempUserId,
        ),
      };
    }));
  }

  function renderAssistant(streaming: boolean, assistantId?: string) {
    if (renderFrame !== null) {
      cancelAnimationFrame(renderFrame);
      renderFrame = null;
    }
    if (!started) return;

    const { conversation_id, user_message_id } = started;
    const update = {
      content: answer,
      thinking,
      streaming,
      streamProgress: streaming ? streamProgress : undefined,
      sources,
    };

    setConversations(old => old.map(conversation => {
      if (conversation.id !== conversation_id) return conversation;
      return {
        ...conversation,
        messages: conversation.messages.map(message => (
          message.id === null &&
          message.role === 'assistant' &&
          message.replyToMessageId === user_message_id
        ) ? { ...message, ...update, id: assistantId ?? null } : message),
      };
    }));
  }

  function showStreamError(detail: string, assistantId?: string) {
    if (!started) {
      rollbackOptimistic();
      setHistoryError(detail);
      return;
    }
    answer += `${answer ? '\n\n' : ''}${t('chat.message.errorPrefix', { detail })}`;
    renderAssistant(false, assistantId);
  }

  try {
    await streamRagQuestion(content, initialId, event => {
      switch (event.type) {
        case 'started':
          started = event;
          setStreamConversationId(event.conversation_id);
          setConversations(old => old.filter(conversation => (
            initialId !== null || conversation.id !== event.conversation_id
          )).map(conversation => {
            if (conversation.id !== initialId) return conversation;
            return {
              ...conversation,
              id: event.conversation_id,
              title: event.title ?? conversation.title,
              messages: conversation.messages.map(message => {
                if (message.id === tempUserId) {
                  return { ...message, id: event.user_message_id };
                }
                if (message.id === null && message.replyToMessageId === tempUserId) {
                  return { ...message, replyToMessageId: event.user_message_id };
                }
                return message;
              }),
            };
          }));
          if (initialId === null) {
            setActiveId(current => current === null ? event.conversation_id : current);
          }
          return;
        case 'sources':
          sources = displaySources(event.sources.map((source, index) => ({
            ...source,
            source_number: source.source_number ?? index + 1,
          })));
          break;
        case 'progress':
          streamProgress = event.content;
          break;
        case 'thinking':
          thinking += event.content;
          break;
        case 'token':
          answer += event.content;
          break;
        case 'done':
          renderAssistant(false, event.assistant_message_id);
          return;
        case 'error':
          showStreamError(
            translateApiError(event.error_code, undefined, event.content),
            event.assistant_message_id,
          );
          return;
      }

      // Gom các sự kiện đến liên tiếp thành một lần cập nhật giao diện mỗi khung hình.
      if (renderFrame === null) {
        renderFrame = requestAnimationFrame(() => {
          renderFrame = null;
          renderAssistant(true);
        });
      }
    }, controller.signal);
  } catch (error) {
    if (controller.signal.aborted) {
      if (!started) {
        rollbackOptimistic();
      } else {
        answer = answer.trim()
          ? `${answer}\n\n${t('chat.message.stoppedSuffix')}`
          : t('chat.message.stopped');
        renderAssistant(false);
      }
    } else {
      showStreamError(error instanceof Error ? error.message : t('chat.message.sendFailed'));
    }
  } finally {
    streamControllerRef.current = null;
    setStreamConversationId(null);
    sendingRef.current = false;
  }
}

const chatContent =
  active.messagesState === 'error' ? (
    <div className="chat-load-state">
      <span className="page-icon"><Icon name="chat" size={24} /></span>
      <h1>{t('chat.loadFailed')}</h1>
      <button type="button" className="secondary" onClick={() => void loadConversationMessages(active.id)}>
        {t('common.retry')}
      </button>
    </div>
  ) : active.messagesState === 'loading' || active.messagesState === 'unloaded' ? (
    <div className="chat-load-state" role="status">
      <span className="status-spinner" />
      <p>{t('chat.loadingMessages')}</p>
    </div>
  ) : (
    <ChatPage
      key={active.id ?? 'unsaved-draft'}
      conversation={active}
      onDraftChange={handleDraftChange}
      onLoadOlder={(beforeId, beforePrepend) => loadConversationMessages(active.id, beforeId, beforePrepend)}
      onSend={send}
      onUploadFiles={handleUpload}
      uploading={uploading}
      canStop={
        (active.id === null && streamConversationId === '__draft__') ||
        (active.id !== null && active.id === streamConversationId)
      }
      onStop={stopGenerating}
    />
  );
  return (
    <div className="app">
      <a className="skip-link" href="#workspace-main">{t('common.skipToContent')}</a>
      <Sidebar
        page={page}
        health={health}
        theme={theme}
        user={user}
        loggingOut={loggingOut}
        onNavigate={destination => {
          setPage(destination);
          if (destination === 'documents') {
            void loadDocuments();
          }
        }}
        conversations={visibleConversations}
        activeId={active.id}
        onSelect={handleSelectConversation}
        onNew={newChat}
        onDelete={handleDeleteConversation}
        onToggleTheme={onToggleTheme}
        onLogout={onLogout}
      />
      <main className="main" id="workspace-main" tabIndex={-1}>
        {(documentsError || historyError || uploading) && (
          <div className="workspace-notices">
            {documentsError && (
              <div className="notice-row" role="alert">
                <p className="error">{documentsError}</p>
                <button type="button" className="icon-button notice-dismiss" aria-label={t('common.closeNotice')} onClick={() => setDocumentsError('')}>
                  <Icon name="close" size={16} />
                </button>
              </div>
            )}
            {historyError && (
              <div className="notice-row" role="alert">
                <p className="error">{historyError}</p>
                <button type="button" className="icon-button notice-dismiss" aria-label={t('common.closeNotice')} onClick={() => setHistoryError('')}>
                  <Icon name="close" size={16} />
                </button>
              </div>
            )}
            {uploading && (
              <div className="upload-progress-box" role="status" aria-live="polite">
                <div className="upload-progress-head">
                  <span className="upload-progress-label">
                    <i className="status-spinner" />
                    {uploadProgress ? (
                      <>
                        <strong>{uploadProgress.filename}</strong>
                        {uploadProgress.totalFiles > 1 && ` (${uploadProgress.fileIndex}/${uploadProgress.totalFiles})`}
                        {' · '}
                        {uploadProgress.stage === 'embedding' && uploadProgress.completed != null && uploadProgress.total != null
                          ? t('documents.progress.embeddingCount', { completed: uploadProgress.completed, total: uploadProgress.total })
                          : uploadProgress.stage === 'chunking' && uploadProgress.total != null
                            ? t('documents.progress.chunkingDone', { total: uploadProgress.total })
                            : t(`documents.progress.${uploadProgress.stage}`)}
                      </>
                    ) : t('documents.uploadingNotice')}
                  </span>
                  <span className="upload-progress-percent">{uploadProgress?.percent ?? 0}%</span>
                </div>
                <div
                  className="upload-progress-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={uploadProgress?.percent ?? 0}
                >
                  <div
                    className="upload-progress-fill"
                    style={{ width: `${uploadProgress?.percent ?? 0}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}
        {page === 'chat' ? chatContent : page === 'admin' && user.role === 'admin' ? (
          <AdminPage currentUserId={user.id} />
        ) : (
          <DocumentLibraryPage
            documentList={documentList}
            uploading={uploading}
            onRetry={() => void loadDocuments(true)}
            onAdd={handleUpload}
            onDelete={handleDeleteDocument}
          />
        )}
      </main>
    </div>
  );
}
