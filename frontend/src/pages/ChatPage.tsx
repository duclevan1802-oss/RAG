// Bố trí màn hình chat và quản lý vị trí cuộn của hội thoại.

import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Conversation, Attachment } from '../types/chat';
import MessageList from '../components/chat/MessageList';
import ChatComposer from '../components/chat/ChatComposer';
import Icon from '../components/Icon';
import BrandLogo from '../components/BrandLogo';

interface Props {
  conversation: Conversation;
  onDraftChange: (draft: string) => void;
  onLoadOlder: (beforeId: string, beforePrepend: () => void) => Promise<void>;
  onSend: (content: string, attachments: Attachment[]) => void;
  canStop: boolean;
  onStop: () => void;
}

const suggestionKeys = [
  { icon: 'file', key: 'summarize' },
  { icon: 'search', key: 'search' },
  { icon: 'spark', key: 'explain' },
  { icon: 'layers', key: 'compare' },
] as const;

function isAtChatEnd(viewport: HTMLDivElement) {
  return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 4;
}

export default function ChatPage({
  conversation, onDraftChange, onLoadOlder, onSend, canStop, onStop,
}: Props) {
  const { t } = useTranslation();
  const draft = conversation.draft ?? '';
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Tự cuộn theo câu trả lời khi người dùng ở cuối. Đọc tin cũ sẽ giữ vị trí đang xem.
  const followLatest = useRef(true);
  const olderAnchor = useRef<{ element: Element; top: number } | null>(null);
  const olderCursor = conversation.olderMessagesCursor;
  const hasMessages = conversation.messages.length > 0;

  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const list = listRef.current;
    if (!viewport || !list) return;

    const followContentSize = () => {
      if (followLatest.current) {
        viewport.scrollTop = viewport.scrollHeight;
      } else if (isAtChatEnd(viewport)) {
        followLatest.current = true;
        setShowJumpToLatest(false);
      }
    };

    followContentSize();
    const observer = new ResizeObserver(followContentSize);
    observer.observe(list);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [hasMessages]);

  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const anchor = olderAnchor.current;
    olderAnchor.current = null;
    if (viewport && anchor && viewport.contains(anchor.element)) {
      viewport.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top;
    }
  }, [olderCursor]);

  async function loadOlder() {
    if (!olderCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      await onLoadOlder(olderCursor, () => {
        const element = listRef.current?.firstElementChild;
        if (!element) return;
        followLatest.current = false;
        // Nhớ vị trí của tin đầu đang hiển thị để khôi phục sau khi chèn một trang tin cũ.
        olderAnchor.current = { element, top: element.getBoundingClientRect().top };
      });
    } finally {
      setLoadingOlder(false);
    }
  }

  function jumpToLatest() {
    const viewport = scrollRef.current;
    if (!viewport) return;

    followLatest.current = true;
    viewport.scrollTop = viewport.scrollHeight;
    setShowJumpToLatest(false);
  }

  function send(content: string, attachments: Attachment[]) {
    jumpToLatest();
    onSend(content, attachments);
  }

  function fillSuggestion(prompt: string) {
    onDraftChange(prompt);
    inputRef.current?.focus();
  }

  return (
    <section className="chat-page" aria-label={t('chat.ariaLabel')}>
      <header className="topbar">
        <div className="topbar-title">
          <span className="page-icon"><Icon name="chat" size={19} /></span>
          <h1>{hasMessages ? conversation.title : t('chat.title')}</h1>
        </div>
        <span className="model-chip" title={t('chat.modelTooltip')}>
          <Icon name="cpu" size={17} />
          GPT-OSS 20B
        </span>
      </header>

      <div
        ref={scrollRef}
        className={'chat-scroll' + (hasMessages ? '' : ' is-empty')}
        role={hasMessages ? 'region' : undefined}
        aria-label={hasMessages ? t('chat.messagesRegion') : undefined}
        tabIndex={hasMessages ? 0 : undefined}
        onScroll={hasMessages ? event => {
          const atEnd = isAtChatEnd(event.currentTarget);
          followLatest.current = atEnd;
          setShowJumpToLatest(!atEnd);
        } : undefined}
      >
        {olderCursor && (
          <div className="older-messages">
            <button className="secondary" type="button" onClick={loadOlder} disabled={loadingOlder}>
              {loadingOlder ? t('chat.loadingOlder') : t('chat.loadOlder')}
            </button>
          </div>
        )}
        {hasMessages ? <MessageList ref={listRef} messages={conversation.messages} /> : (
          <div className="welcome">
            <div className="welcome-lead">
              <div className="welcome-copy">
                <h2>
                  {t('chat.welcomeStart')}
                  <span>{t('chat.welcomeHighlight')}</span>
                  {t('chat.welcomeEnd')}
                </h2>
                <p>{t('chat.welcomeSubtitle')}</p>
              </div>
              <div className="welcome-visual" aria-hidden="true">
                <span className="welcome-node welcome-node-file"><Icon name="file" size={25} /></span>
                <span className="welcome-mark"><BrandLogo size={40} /></span>
                <span className="welcome-node welcome-node-chat"><Icon name="chat" size={22} /></span>
              </div>
            </div>
            <div className="suggestions" role="group" aria-label={t('chat.suggestionsGroup')}>
              {suggestionKeys.map(suggestion => (
                <button
                  key={suggestion.key}
                  type="button"
                  onClick={() => fillSuggestion(t(`chat.suggestions.${suggestion.key}Prompt`))}
                >
                  <span className="suggestion-icon"><Icon name={suggestion.icon} size={20} /></span>
                  <span>
                    <strong>{t(`chat.suggestions.${suggestion.key}Title`)}</strong>
                    <small>{t(`chat.suggestions.${suggestion.key}Detail`)}</small>
                  </span>
                  <span className="suggestion-arrow"><Icon name="chevron" size={16} /></span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="chat-bottom">
        {hasMessages && showJumpToLatest && (
          <button
            className="icon-button chat-jump"
            type="button"
            aria-label={t('chat.jumpToLatest')}
            title={t('chat.jumpToLatest')}
            onClick={() => {
              jumpToLatest();
              scrollRef.current?.focus({ preventScroll: true });
            }}
          >
            <Icon name="arrow" size={18} />
          </button>
        )}
        <ChatComposer
          value={draft}
          inputRef={inputRef}
          onChange={onDraftChange}
          onSend={send}
          canStop={canStop}
          onStop={onStop}
        />
      </div>
    </section>
  );
}
