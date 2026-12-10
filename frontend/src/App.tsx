// Quản lý điều hướng, dữ liệu kho tài liệu, lịch sử và luồng gửi câu hỏi của ứng dụng.

import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import Sidebar from './components/layout/Sidebar';
import ChatPage from './pages/ChatPage';
import KnowledgeBasePage from './pages/KnowledgeBasePage';
import KnowledgeBaseDetailPage from './pages/KnowledgeBaseDetailPage';
import Icon from './components/Icon';
import BrandLogo from './components/BrandLogo';
import type { DocumentListState, KnowledgeBase } from './types/document';
import type { Attachment, Conversation, RagSourceFromApi, RagStreamEvent, Source } from './types/chat';
import {
  checkHealth,
  createKnowledgeBase,
  deleteConversation,
  deleteDocument,
  getConversationMessagePage,
  getConversations,
  getCurrentUser,
  getDocuments,
  getKnowledgeBases,
  logoutUser,
  restoreSession,
  setAuthTokenChangeHandler,
  streamRagQuestion,
  uploadDocument,
  type UserProfile,
} from './services/api';
import constants from '../../shared/constants.json';
import LoginPage from './pages/LoginPage';

function requestWorkspaceOverview(accessToken: string) {
  return {
    health: checkHealth(AbortSignal.timeout(5000)),
    bases: getKnowledgeBases(),
    conversations: getConversations(accessToken),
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
    title:
      constants.conversation_default_title,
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
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [status, setStatus] = useState<'checking' | 'ready' | 'error'>('checking');
  const [loggingOut, setLoggingOut] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);
  const restoreRequest = useRef<Promise<string | null> | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('vit-ai-theme', theme);
    } catch {
      // Bỏ qua nếu không thể lưu tùy chọn giao diện.
    }
  }, [theme]);

  useEffect(() => {
    setAuthTokenChangeHandler(token => {
      setAccessToken(token);
      if (token === null) setUser(null);
    });
    return () => setAuthTokenChangeHandler(null);
  }, []);

  useEffect(() => {
    let active = true;

    if (restoreRequest.current === null) {
      restoreRequest.current = restoreSession();
    }

    restoreRequest.current
      .then(token => {
        if (!active) return;
        setAccessToken(token);
        setStatus('ready');
      })
      .catch(() => {
        if (active) setStatus('error');
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!accessToken) {
      setUser(null);
      return;
    }

    let cancelled = false;
    void getCurrentUser(accessToken)
      .then(profile => {
        if (!cancelled) setUser(profile);
      })
      .catch(() => {
        // Nếu hết phiên, fetchConversationApi đã tự chuyển về màn hình đăng nhập.
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken]);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutUser();
    } catch {
      // Vẫn xóa phiên trên client để người dùng thoát ngay cả khi mạng gián đoạn.
    } finally {
      setAccessToken(null);
      setUser(null);
      setLoggingOut(false);
    }
  }

  function retryRestore() {
    restoreRequest.current = restoreSession();
    setStatus('checking');
    restoreRequest.current
      .then(token => {
        setAccessToken(token);
        setStatus('ready');
      })
      .catch(() => setStatus('error'));
  }

  if (status === 'checking') {
    return (
      <div className="auth-shell">
        <div className="auth-card auth-status-card" role="status">
          <span className="status-spinner" />
          <p>Đang kiểm tra phiên đăng nhập…</p>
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
          <p className="auth-alert is-error" role="alert">Không thể kết nối để kiểm tra phiên đăng nhập.</p>
          <button type="button" className="primary auth-submit" onClick={retryRestore}>Thử lại</button>
        </main>
      </div>
    );
  }

  if (accessToken === null) {
    return <LoginPage onLogin={setAccessToken} />;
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
      accessToken={accessToken}
      user={user}
      loggingOut={loggingOut}
      theme={theme}
      onToggleTheme={handleToggleTheme}
      onLogout={handleLogout}
    />
  );
}

function Workspace({
  accessToken,
  user,
  loggingOut,
  theme,
  onToggleTheme,
  onLogout,
}: {
  accessToken: string;
  user: UserProfile | null;
  loggingOut: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: (event?: MouseEvent<HTMLButtonElement>) => void;
  onLogout: () => void;
}) {
  const [page, setPage] = useState<'chat' | 'documents'>('chat');
  const [conversations, setConversations] = useState<Conversation[]>(() => [freshConversation()]);
  const overviewRequestsRef = useRef<ReturnType<typeof requestWorkspaceOverview> | null>(null);
  const sendingRef = useRef(false);
  const loadingMessagesRef = useRef(new Set<string>());
  const loadingDocumentsRef = useRef(new Set<string>());
  const streamControllerRef = useRef<AbortController | null>(null);
  const [streamConversationId, setStreamConversationId] =
    useState<string | null>(null);

  function stopGenerating() {
    streamControllerRef.current?.abort();
  }

  const [activeId, setActiveId] = useState<string | null>(null);
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [basesError, setBasesError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [documentLists, setDocumentLists] = useState<Partial<Record<string, DocumentListState>>>({});
  const [selectedBase, setSelectedBase] = useState<string | null>(null);
  const [chatBaseId, setChatBaseId] = useState('');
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

  const selected = bases.find(b => b.id === selectedBase);
  useEffect(() => {
    let cancelled = false;
    // Dùng lại các promise khởi động khi React StrictMode chạy lại effect trong lúc phát triển.
    const requests = overviewRequestsRef.current ??= requestWorkspaceOverview(accessToken);

    void requests.health.then(ok => {
      if (!cancelled) setHealth(ok ? 'online' : 'offline');
    }).catch(() => {
      if (!cancelled) setHealth('offline');
    });

    void requests.bases.then(knowledgeBases => {
      if (cancelled) return;

      setBases(current => [
        ...knowledgeBases,
        ...current.filter(base => !knowledgeBases.some(loaded => loaded.id === base.id)),
      ]);
      setBasesError('');
    }).catch(() => {
      if (!cancelled) setBasesError('Không tải được danh sách bộ tài liệu.');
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
      if (!cancelled) setHistoryError(error instanceof Error ? error.message : 'Không tải được lịch sử hội thoại.');
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Tải file theo từng bộ khi mở, đồng thời dùng lại danh sách đã tải trong phiên.
  async function loadKnowledgeBaseDocuments(id: string) {
    if (documentLists[id]?.status === 'loaded' || loadingDocumentsRef.current.has(id)) return;

    loadingDocumentsRef.current.add(id);
    setDocumentLists(current => ({ ...current, [id]: { status: 'loading' } }));

    try {
      const files = await getDocuments(id);
      setDocumentLists(current => ({ ...current, [id]: { status: 'loaded', files } }));
    } catch {
      setDocumentLists(current => ({ ...current, [id]: { status: 'error' } }));
    } finally {
      loadingDocumentsRef.current.delete(id);
    }
  }

  function handleOpenKnowledgeBase(id: string) {
    setSelectedBase(id);
    void loadKnowledgeBaseDocuments(id);
  }

async function handleUpload(
  knowledgeBaseId: string,
  files: File[],
) 
{
  if (files.length === 0) return;

  setUploading(true);
  setBasesError('');

  try {
    // Gửi lần lượt từng file để dễ theo dõi kết quả.
    for (const file of files) {
      const uploadedFile = await uploadDocument(
        knowledgeBaseId,
        file,
      );

      setDocumentLists(current => {
        const list = current[knowledgeBaseId];
        if (list?.status !== 'loaded') return current;
        return {
          ...current,
          [knowledgeBaseId]: { status: 'loaded', files: [...list.files, uploadedFile] },
        };
      });
    }
  } catch (error) {
    setBasesError(
      error instanceof Error
        ? error.message
        : 'Không tải được file lên.',
    );
  } finally {
    setUploading(false);
  }
}
async function handleDeleteDocument(knowledgeBaseId: string, fileId: string) {
  const confirmed = window.confirm(
    'Bạn có chắc muốn xóa tài liệu này?',
  );

  if (!confirmed) return;

  setBasesError('');

  try {
    await deleteDocument(fileId);

    setDocumentLists(current => {
      const list = current[knowledgeBaseId];
      if (list?.status !== 'loaded') return current;
      return {
        ...current,
        [knowledgeBaseId]: { status: 'loaded', files: list.files.filter(file => file.id !== fileId) },
      };
    });
  } catch (error) {
    setBasesError(
      error instanceof Error
        ? error.message
        : 'Không xóa được tài liệu.',
    );
  }
}
async function handleCreateKnowledgeBase(name: string): Promise<string | null> {
  setBasesError('');

  try {
    const newBase = await createKnowledgeBase(name);

    setBases(old => [...old, { ...newBase, document_count: newBase.document_count ?? 0 }]);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Không tạo được bộ tài liệu.';
  }
}
async function handleDeleteConversation(
  conversationId: string | null,
) {
  
  if (sendingRef.current) {
    setHistoryError(
      'Hãy đợi câu trả lời hoàn tất trước khi xóa hội thoại.',
    );
    return;
  }

  const confirmed = window.confirm(
    'Bạn có chắc muốn xóa hội thoại và các tin nhắn của nó?',
  );

  if (!confirmed) return;

  setHistoryError('');

  try {
    if (conversationId !== null) {
      await deleteConversation(
        accessToken,
        conversationId
      );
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
        : 'Không xóa được hội thoại.',
    );
  }
}
function newChat() {
  if (sendingRef.current) {
    setHistoryError(
      'Hãy đợi câu trả lời hiện tại hoàn tất.',
    );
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
    const messagePage = await getConversationMessagePage(accessToken, id, beforeId);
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
      setHistoryError('Không tải được tin nhắn cũ hơn. Hãy thử lại.');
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
  knowledgeBaseId: string,
) {
  if (!content.trim()) return;
  if (sendingRef.current) {
    setHistoryError('Hãy đợi câu trả lời hiện tại hoàn tất.');
    return;
  }

  sendingRef.current = true;
  setHistoryError('');
  const initialId = active.id;
  const submittedDraft = active.draft;
  const controller = new AbortController();
  streamControllerRef.current = controller;

  let started: Extract<RagStreamEvent, { type: 'started' }> | undefined;
  let answer = '';
  let thinking = '';
  let sources: Source[] = [];
  let streamProgress: string | undefined;
  let renderFrame: number | null = null;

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
      setHistoryError(detail);
      return;
    }
    answer += `${answer ? '\n\n' : ''}Có lỗi: ${detail}`;
    renderAssistant(false, assistantId);
  }

  try {
    await streamRagQuestion(accessToken, content, knowledgeBaseId, initialId, event => {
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
              draft: conversation.draft === submittedDraft ? '' : conversation.draft,
              messages: [
                ...conversation.messages,
                { id: event.user_message_id,
                  role: 'user',
                  content,
                  attachments
                },
                {
                  id: null,
                  role: 'assistant',
                  replyToMessageId: event.user_message_id,
                  content: '',
                  streaming: true,
                },
              ],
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
          showStreamError(event.content, event.assistant_message_id);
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
      answer = answer.trim() ? `${answer}\n\n[Đã dừng tạo]` : 'Đã dừng tạo.';
      renderAssistant(false);
    } else {
      showStreamError(error instanceof Error ? error.message : 'Không nhận được câu trả lời.');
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
      <h1>Không tải được tin nhắn</h1>
      <button type="button" className="secondary" onClick={() => void loadConversationMessages(active.id)}>
        Thử lại
      </button>
    </div>
  ) : active.messagesState === 'loading' || active.messagesState === 'unloaded' ? (
    <div className="chat-load-state" role="status">
      <span className="status-spinner" />
      <p>Đang tải tin nhắn…</p>
    </div>
  ) : (
    <ChatPage
      key={active.id ?? 'unsaved-draft'}
      conversation={active}
      knowledgeBases={bases}
      selectedBaseId={chatBaseId}
      onSelectBaseId={setChatBaseId}
      onDraftChange={handleDraftChange}
      onLoadOlder={(beforeId, beforePrepend) => loadConversationMessages(active.id, beforeId, beforePrepend)}
      onSend={send}
      canStop={active.id !== null && active.id === streamConversationId}
      onStop={stopGenerating}
    />
  );
  return (
    <div className="app">
      <a className="skip-link" href="#workspace-main">Đến nội dung</a>
      <Sidebar
        page={page}
        health={health}
        theme={theme}
        user={user}
        loggingOut={loggingOut}
        onNavigate={destination => {
          setPage(destination);
          setSelectedBase(null);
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
        {(basesError || historyError || uploading) && (
          <div className="workspace-notices">
            {basesError && (
              <div className="notice-row" role="alert">
                <p className="error">{basesError}</p>
                <button type="button" className="icon-button notice-dismiss" aria-label="Đóng thông báo lỗi" onClick={() => setBasesError('')}>
                  <Icon name="close" size={16} />
                </button>
              </div>
            )}
            {historyError && (
              <div className="notice-row" role="alert">
                <p className="error">{historyError}</p>
                <button type="button" className="icon-button notice-dismiss" aria-label="Đóng thông báo lỗi" onClick={() => setHistoryError('')}>
                  <Icon name="close" size={16} />
                </button>
              </div>
            )}
            {uploading && (
              <p className="working-notice" role="status">
                <i className="status-spinner" />Đang tải và xử lý tài liệu…
              </p>
            )}
          </div>
        )}
        {page === 'chat' ? chatContent : selected ? (
          <KnowledgeBaseDetailPage
            knowledgeBase={selected}
            documentList={documentLists[selected.id]}
            uploading={uploading}
            onBack={() => setSelectedBase(null)}
            onRetry={() => void loadKnowledgeBaseDocuments(selected.id)}
            onAdd={files => handleUpload(selected.id, files)}
            onDelete={fileId => handleDeleteDocument(selected.id, fileId)}
          />
        ) : (
          <KnowledgeBasePage
            knowledgeBases={bases.map(base => {
              const list = documentLists[base.id];
              return list?.status === 'loaded' ? { ...base, document_count: list.files.length } : base;
            })}
            onOpen={handleOpenKnowledgeBase}
            onCreate={handleCreateKnowledgeBase}
          />
        )}
      </main>
    </div>
  );
}
