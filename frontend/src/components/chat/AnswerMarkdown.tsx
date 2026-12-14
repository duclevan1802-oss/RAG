// Hiển thị Markdown của câu trả lời AI, gồm bảng, liên kết, trích dẫn số có hover và khối mã.

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Source } from '../../types/chat';
import Icon from '../Icon';

const plugins = [remarkGfm];
// Chặn ảnh từ nội dung model để trình duyệt không tự tải tài nguyên nhúng bên ngoài.
const disallowedElements = ['img'];
const citationPattern = /\[\s*(?:ngu[ồo]n|source)\s+(\d+)\b[^\[\]\r\n]*\]/giu;
const codeSegmentPattern = /(```[\s\S]*?```|`[^`\n]+`)/g;

function transformCitations(markdown: string): string {
  return markdown
    .normalize('NFC')
    .split(codeSegmentPattern)
    .map((segment, index) => {
      // Giữ nguyên các đoạn mã (chỉ số lẻ là kết quả khớp codeSegmentPattern).
      if (index % 2 === 1) return segment;
      return segment.replace(citationPattern, (_match, num: string) => `[${num}](#citation-${num})`);
    })
    .join('');
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const preRef = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  async function copyCode() {
    const text = preRef.current?.textContent ?? '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Giữ nguyên trạng thái nếu trình duyệt chặn clipboard.
    }
  }

  return (
    <div className="code-block">
      <button
        type="button"
        className="code-copy"
        aria-label={copied ? 'Đã sao chép mã' : 'Sao chép khối mã'}
        onClick={copyCode}
      >
        <Icon name={copied ? 'check' : 'copy'} size={14} />
        <span>{copied ? 'Đã sao chép' : 'Sao chép'}</span>
      </button>
      <pre ref={preRef} tabIndex={0} aria-label="Khối mã">{children}</pre>
    </div>
  );
}

interface Props {
  content: string;
  streaming?: boolean;
  sources?: Source[];
  onOpenSource?: (source: Source) => void;
}

export default function AnswerMarkdown({ content, streaming, sources = [], onOpenSource }: Props) {
  const { t } = useTranslation();

  const sourcesByNumber = useMemo(() => {
    const map = new Map<number, Source>();
    sources.forEach((source, index) => {
      map.set(source.number ?? index + 1, source);
    });
    return map;
  }, [sources]);

  const processedContent = useMemo(
    () => (sources.length > 0 ? transformCitations(content) : content),
    [content, sources.length],
  );

  const components = useMemo<Components>(() => ({
    a({ href, children }) {
      if (href && href.startsWith('#citation-')) {
        const num = Number(href.slice('#citation-'.length));
        const source = sourcesByNumber.get(num);
        if (!source) {
          return <span className="citation-chip is-static">{num}</span>;
        }
        const label = t('chat.sources.reference', { number: num });
        const prefix = label.replace(String(num), '').trim();

        return (
          <button
            type="button"
            className="citation-chip"
            aria-label={`${label}: ${source.filename}`}
            onClick={() => onOpenSource?.(source)}
          >
            <span className="citation-chip-label" aria-hidden="true">{prefix}&nbsp;</span>
            <span className="citation-chip-num">{num}</span>
          </button>
        );
      }

      if (!href || !/^https?:\/\//i.test(href)) return <>{children}</>;
      return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
    },
    pre({ children }) {
      return <CodeBlock>{children}</CodeBlock>;
    },
    table({ children }) {
      return (
        <div className="markdown-table" role="region" aria-label="Bảng trong câu trả lời" tabIndex={0}>
          <table>{children}</table>
        </div>
      );
    },
  }), [onOpenSource, sourcesByNumber, t]);

  return (
    <div className={`message-text answer-markdown${streaming ? ' is-streaming' : ''}`}>
      <Markdown skipHtml disallowedElements={disallowedElements} remarkPlugins={plugins} components={components}>
        {processedContent}
      </Markdown>
    </div>
  );
}
