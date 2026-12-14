// Hiển thị các đoạn RAG tìm được, đánh dấu đoạn AI đã dẫn và cho phép bấm xem trực tiếp trong tài liệu.

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Source } from '../../types/chat';
import Icon from '../Icon';

const citationPattern = /\[\s*(?:ngu[ồo]n|source)\s+(\d+)\b[^\[\]\r\n]*\]/giu;

export default function SourcePanel({
  sources,
  answer,
  onOpenSource,
}: {
  sources: Source[];
  answer: string;
  onOpenSource?: (source: Source) => void;
}) {
  const { t } = useTranslation();
  // Đối chiếu nhãn [Nguồn N] trong câu trả lời và chỉ hiển thị các nguồn thực sự được AI trích dẫn.
  const citationNumbers = useMemo(() => new Set(
    Array.from(
      answer.normalize('NFC').matchAll(citationPattern),
      match => Number(match[1]),
    ),
  ), [answer]);

  const citedSources = useMemo(
    () => sources.filter(source => source.number != null && citationNumbers.has(source.number)),
    [sources, citationNumbers],
  );

  if (!citedSources.length) return null;

  return (
    <details className="sources source-panel">
      <summary>
        <Icon name="book" size={16} />
        {t('chat.sources.heading', { count: citedSources.length })}
        <Icon name="chevron" size={16} />
      </summary>
      {citedSources.map(source => (
        <blockquote
          key={source.id}
          className={onOpenSource ? 'source-item-clickable' : undefined}
          role={onOpenSource ? 'button' : undefined}
          tabIndex={onOpenSource ? 0 : undefined}
          onClick={() => onOpenSource?.(source)}
          onKeyDown={event => {
            if (!onOpenSource) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onOpenSource(source);
            }
          }}
        >
          <div className="source-card-head">
            {source.number != null && (
              <small className="source-reference">
                {t('chat.sources.reference', { number: source.number })} · {citationNumbers.has(source.number) ? t('chat.sources.cited') : t('chat.sources.found')}
              </small>
            )}
            {onOpenSource && (
              <span className="source-open-hint">{t('chat.sources.viewInDocument')}</span>
            )}
          </div>
          <strong>{source.filename}</strong>
          {source.page != null && <span className="source-page">{t('chat.sources.page', { page: source.page })}</span>}
          {source.blockNumber != null && <span className="source-page">{t('chat.sources.block', { block: source.blockNumber })}</span>}
          <p>{source.excerpt}</p>
        </blockquote>
      ))}
    </details>
  );
}
