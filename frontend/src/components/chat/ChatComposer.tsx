// Xử lý ô nhập, phím gửi, kiểm tra câu hỏi và nút dừng tạo khi đang stream.

import { useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { Attachment } from '../../types/chat';
import AttachmentList from './AttachmentList';
import Icon from '../Icon';
import constants from '../../../../shared/constants.json';

interface Props {
  value: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
  onSend: (content: string, attachments: Attachment[]) => void;
  onUploadFiles?: (files: File[]) => void;
  uploading?: boolean;
  canStop: boolean;
  onStop: () => void;
  sourceControl?: ReactNode;
}

const maxSizeMb = constants.max_file_size_bytes / 1024 / 1024;

export default function ChatComposer({
  value, inputRef, onChange, onSend, onUploadFiles, uploading, canStop, onStop, sourceControl,
}: Props) {
  const { t, i18n } = useTranslation();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  function send() {
    if (canStop) return;
    if (attachments.length) {
      setError(t('chat.composer.attachUnsupported'));
      return;
    }
    const question = value.trim();
    if (!question) return;
    // Đếm ký tự Unicode theo cùng cách với giới hạn câu hỏi của backend.
    if (Array.from(question).length > constants.question_max_length) {
      const limit = constants.question_max_length.toLocaleString(i18n.language === 'en' ? 'en-US' : 'vi-VN');
      setError(t('chat.composer.questionTooLong', { limit }));
      return;
    }

    setError('');
    onSend(question, attachments);
  }

  function selectFiles(files: File[]) {
    if (uploading || !files.length) return;
    const validFiles = files.filter(file =>
      constants.allowed_extensions.some(extension => file.name.toLowerCase().endsWith(extension)) &&
      file.size <= constants.max_file_size_bytes,
    );
    setError(validFiles.length < files.length
      ? t('chat.composer.invalidFiles', { maxMb: maxSizeMb })
      : '');
    if (validFiles.length && onUploadFiles) {
      onUploadFiles(validFiles);
    }
  }

  return (
    <div className="composer-wrap">
      <form className="composer" onSubmit={event => event.preventDefault()}>
        <AttachmentList attachments={attachments} onRemove={id => {
          setAttachments(old => old.filter(attachment => attachment.id !== id));
          setError('');
        }} />
        <div className="composer-row">
          <button
            type="button"
            className="attach-button"
            disabled={uploading || !onUploadFiles}
            aria-label={t('chat.composer.attachAria')}
            title={t('chat.composer.attachTitle')}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="clip" size={19} />
          </button>
          <textarea
            ref={inputRef}
            aria-label={t('chat.composer.send')}
            placeholder={t('chat.composer.placeholder')}
            rows={1}
            value={value}
            onChange={event => onChange(event.target.value)}
            onKeyDown={event => {
              // Shift + Enter xuống dòng. Enter trong lúc bộ gõ còn ghép chữ sẽ không gửi câu hỏi.
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              send();
            }}
          />
          {sourceControl}
          {canStop ? (
            <button key="stop" className="send-button stop-button" type="button" onClick={onStop} aria-label={t('chat.composer.stop')} title={t('chat.composer.stop')}>
              <Icon name="stop" size={20} />
            </button>
          ) : (
            <button key="send" className="send-button" type="button" onClick={send} disabled={!value.trim() && !attachments.length} aria-label={t('chat.composer.send')} title={t('chat.composer.send')}>
              <Icon name="arrow" size={20} />
            </button>
          )}
        </div>
        <input
          ref={fileInput}
          type="file"
          hidden
          multiple
          accept={constants.allowed_extensions.join(',')}
          onChange={event => {
            selectFiles(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
      </form>
      {error && <p className="error composer-error" role="alert">{error}</p>}
      <p className="composer-hint"><kbd>Enter</kbd> {t('chat.composer.hintSend')} <span aria-hidden="true">·</span> <kbd>Shift + Enter</kbd> {t('chat.composer.hintNewline')}</p>
    </div>
  );
}
