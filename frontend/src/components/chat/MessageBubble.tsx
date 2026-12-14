// Hiển thị một tin nhắn, phần suy nghĩ và nguồn của câu trả lời AI.

import { lazy, memo, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Message, Source } from '../../types/chat';
import AttachmentList from './AttachmentList';
import SourcePanel from './SourcePanel';
import SourceViewerModal from './SourceViewerModal';
import Icon from '../Icon';
import BrandLogo from '../BrandLogo';

const activityDots = <span className="activity-dots" aria-hidden="true"><i /><i /><i /></span>;

function PlainMessage({ content, streaming }: { content: string; streaming?: boolean; sources?: Source[]; onOpenSource?: (source: Source) => void }) {
  return <p className={streaming ? 'message-text is-streaming' : 'message-text'}>{content}</p>;
}

// Chỉ tải bộ định dạng khi có câu trả lời AI. Văn bản thường hiện ngay trong lúc chờ.
const AnswerMarkdown = lazy(() =>
  import('./AnswerMarkdown').catch(() => ({ default: PlainMessage })),
);

export default memo(function MessageBubble({ message }: { message: Message }) {
  const { t } = useTranslation();
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [activeSource, setActiveSource] = useState<Source | null>(null);

  function handleOpenSource(source: Source) {
    // Hiển thị tài liệu gốc (PDF hoặc DOCX) đã bôi vàng đúng chunk ngay trong giao diện.
    setActiveSource(source);
  }
  const user = message.role === 'user';
  const hasAnswer = Boolean(message.content.trim());
  const showThinking = Boolean(message.thinking?.trim());
  const isThinking = message.streaming && !hasAnswer;

  async function copyAnswer() {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('error');
    }
  }

  return (
    <article className={'message ' + message.role + (message.replyToMessageId ? ' is-new-reply' : '')}>
      {!user && <span className="message-avatar"><BrandLogo size={22} /></span>}
      <div className="message-body">
        {!user && <strong className="message-author">VIT AI</strong>}
        {showThinking && (
          <details className="thinking">
            <summary>
              {isThinking ? activityDots : <Icon name="spark" size={15} />}
              {isThinking ? t('chat.message.thinking') : t('chat.message.thinkingProcess')}
              <span className="thinking-chevron"><Icon name="chevron" size={15} /></span>
            </summary>
            <p>{message.thinking}</p>
          </details>
        )}
        {isThinking && !showThinking && (
          <p className="message-progress" role="status">
            {activityDots}
            {message.streamProgress ?? t('chat.message.generating')}
          </p>
        )}
        {(user || hasAnswer) && (
          <div className="message-bubble">
            {user && <strong className="message-author">{t('chat.message.you')}</strong>}
            {hasAnswer && (user ? <PlainMessage content={message.content} /> : (
              <Suspense fallback={<PlainMessage content={message.content} streaming={message.streaming} />}>
                <AnswerMarkdown
                  content={message.content}
                  streaming={message.streaming}
                  sources={message.sources}
                  onOpenSource={handleOpenSource}
                />
              </Suspense>
            ))}
            <AttachmentList attachments={message.attachments ?? []} />
            {!message.streaming && (
              <SourcePanel
                sources={message.sources ?? []}
                answer={message.content}
                onOpenSource={handleOpenSource}
              />
            )}
            {!user && !message.streaming && hasAnswer && (
              <div className="message-actions">
                <button className="copy-answer" type="button" onClick={copyAnswer}>
                  <Icon name={copyStatus === 'copied' ? 'check' : 'copy'} size={16} />
                  {copyStatus === 'copied' ? t('chat.message.copied') : t('chat.message.copy')}
                </button>
                {copyStatus === 'error' && <small className="error" role="status">{t('chat.message.copyError')}</small>}
                {copyStatus === 'copied' && <span className="sr-only" role="status">{t('chat.message.copiedSr')}</span>}
              </div>
            )}
          </div>
        )}
      </div>
      <SourceViewerModal source={activeSource} onClose={() => setActiveSource(null)} />
    </article>
  );
});
