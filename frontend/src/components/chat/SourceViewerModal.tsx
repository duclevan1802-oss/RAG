// Hộp thoại nhúng trực tiếp tài liệu gốc (PDF hoặc DOCX) đã bôi vàng đúng chunk ngay trong giao diện.

import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Source } from '../../types/chat';
import { ensureSession, getDocumentFileUrl } from '../../services/api';
import Icon from '../Icon';

interface Props {
  source: Source | null;
  onClose: () => void;
}

export default function SourceViewerModal({ source, onClose }: Props) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  // frameSrc chỉ được gán sau khi ensureSession() xác nhận phiên còn hiệu lực.
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (source) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [source]);

  useEffect(() => {
    setFrameSrc(null);
    setFrameLoaded(false);
    setError('');
    if (!source) return;

    let cancelled = false;
    const embedUrl = getDocumentFileUrl(source.documentId, source.page, source.chunkNumber, { embed: true });

    // Làm mới access_token (nếu đã hết hạn) trước khi iframe tự tải file bằng cookie.
    ensureSession()
      .then(() => {
        if (!cancelled) setFrameSrc(embedUrl);
      })
      .catch(err => {
        if (!cancelled) setError(err instanceof Error ? err.message : t('chat.sources.viewerLoadFailed'));
      });

    return () => {
      cancelled = true;
    };
  }, [source, t]);

  if (!source) return null;

  const openTabUrl = getDocumentFileUrl(source.documentId, source.page, source.chunkNumber);

  async function openInNewTab(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    // Mở tab trống ngay trong sự kiện click để không bị trình duyệt chặn popup,
    // rồi mới chuyển hướng sau khi phiên đã được làm mới.
    const tab = window.open('', '_blank');
    if (!tab) return;
    tab.opener = null;
    try {
      await ensureSession();
      tab.location.href = openTabUrl;
    } catch (err) {
      tab.close();
      setError(err instanceof Error ? err.message : t('chat.sources.viewerLoadFailed'));
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="modal source-viewer-modal"
      aria-labelledby="source-viewer-title"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="source-viewer-header">
        <div className="source-viewer-meta">
          <div className="source-viewer-badges">
            {source.number != null && (
              <span className="source-viewer-badge">{t('chat.sources.reference', { number: source.number })}</span>
            )}
            {source.page != null && (
              <span className="source-page">{t('chat.sources.page', { page: source.page })}</span>
            )}
          </div>
          <h2 id="source-viewer-title" title={source.filename}>{source.filename}</h2>
        </div>
        <div className="source-viewer-actions">
          <a
            className="secondary source-viewer-open-file"
            href={openTabUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={openInNewTab}
          >
            <Icon name="file" size={16} />
            <span>{t('chat.sources.openOriginal')}</span>
          </a>
          <button
            type="button"
            className="icon-button"
            aria-label={t('sidebar.profile.close')}
            onClick={onClose}
          >
            <Icon name="close" size={20} />
          </button>
        </div>
      </div>

      <div className="source-viewer-frame-wrap">
        {error ? (
          <div className="source-viewer-loading" role="alert">
            <p className="error">{error}</p>
          </div>
        ) : !frameLoaded && (
          <div className="source-viewer-loading" role="status">
            <span className="status-spinner" />
            <p>{t('chat.sources.viewerLoading')}</p>
          </div>
        )}
        {frameSrc && !error && (
          <iframe
            key={frameSrc}
            className="source-viewer-frame"
            src={frameSrc}
            title={source.filename}
            onLoad={() => setFrameLoaded(true)}
          />
        )}
      </div>
    </dialog>
  );
}
