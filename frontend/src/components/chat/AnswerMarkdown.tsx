// Hiển thị Markdown của câu trả lời AI, gồm bảng, liên kết và khối mã có nút sao chép.

import { useRef, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import Icon from '../Icon';

const plugins = [remarkGfm];
// Chặn ảnh từ nội dung model để trình duyệt không tự tải tài nguyên nhúng bên ngoài.
const disallowedElements = ['img'];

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

// Gắn kiểu liên kết an toàn và cho phép cuộn riêng bảng hoặc khối mã dài.
const components: Components = {
  a({ href, children }) {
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
};

export default function AnswerMarkdown({ content, streaming }: { content: string; streaming?: boolean }) {
  return (
    <div className={`message-text answer-markdown${streaming ? ' is-streaming' : ''}`}>
      <Markdown skipHtml disallowedElements={disallowedElements} remarkPlugins={plugins} components={components}>
        {content}
      </Markdown>
    </div>
  );
}
