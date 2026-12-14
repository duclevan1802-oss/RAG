// Hiển thị các đoạn RAG tìm được và đánh dấu đoạn AI đã dẫn trong câu trả lời.

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Source } from '../../types/chat';
import Icon from '../Icon';

const citationPattern = /\[\s*(?:ngu[ồo]n|source)\s+(\d+)\b[^\[\]\r\n]*\]/giu;

export default function SourcePanel({ sources, answer }: { sources: Source[]; answer: string }) {
  const { t } = useTranslation();
  // Đối chiếu nhãn [Nguồn N] trong câu trả lời với các đoạn thực tế hệ thống đã tìm thấy.
  const citationNumbers = useMemo(() => new Set(
    Array.from(
      answer.normalize('NFC').matchAll(citationPattern),
      match => Number(match[1]),
    ),
  ), [answer]);

  if (!sources.length) return null;

  return (
    <details className="sources source-panel">
      <summary>
        <Icon name="book" size={16} />
        {t('chat.sources.heading', { count: sources.length })}
        <Icon name="chevron" size={16} />
      </summary>
      {sources.map(source => (
        <blockquote key={source.id}>
          {source.number != null && (
            <small className="source-reference">
              {t('chat.sources.reference', { number: source.number })} · {citationNumbers.has(source.number) ? t('chat.sources.cited') : t('chat.sources.found')}
            </small>
          )}
          <strong>{source.filename}</strong>
          {source.page != null && <span className="source-page">{t('chat.sources.page', { page: source.page })}</span>}
          <p>{source.excerpt}</p>
        </blockquote>
      ))}
    </details>
  );
}
