// Hiển thị trạng thái tải, vùng tải file và danh sách tài liệu trong thư viện cá nhân.

import { useTranslation } from 'react-i18next';
import type { DocumentListState } from '../types/document';
import type { DocumentUploadStage } from '../services/api';
import UploadZone from '../components/documents/UploadZone';
import DocumentList from '../components/documents/DocumentList';
import Icon from '../components/Icon';

export interface UploadProgressState {
  filename: string;
  fileIndex: number;
  totalFiles: number;
  stage: DocumentUploadStage;
  percent: number;
  completed?: number;
  total?: number;
}

interface Props {
  documentList?: DocumentListState;
  uploading: boolean;
  uploadProgress: UploadProgressState | null;
  onRetry: () => void;
  onAdd: (files: File[]) => void;
  onCancelUpload?: () => void;
  onDelete: (id: string) => void;
}

export default function DocumentLibraryPage({
  documentList, uploading, uploadProgress, onRetry, onAdd, onCancelUpload, onDelete,
}: Props) {
  const { t } = useTranslation();

  return (
    <section className="documents-page">
      <header className="topbar">
        <div className="topbar-title">
          <span className="page-icon"><Icon name="folder" size={19} /></span>
          <h1>{t('documents.title')}</h1>
        </div>
      </header>

      <div className="page-content">
        <div className="collection-intro">
          <span className="folder-icon"><Icon name="folder" size={28} /></span>
          <div className="page-intro">
            <h2>{t('documents.libraryHeading')}</h2>
            <p>{t('documents.librarySubtitle')}</p>
          </div>
        </div>
        {documentList?.status === 'loaded' ? (
          <>
            <UploadZone onSelect={onAdd} uploading={uploading} />
            {uploading && (
              <div className="upload-progress-box" role="status" aria-live="polite" style={{ marginBottom: '1rem' }}>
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
                  <div className="upload-progress-actions">
                    <span className="upload-progress-percent">{uploadProgress?.percent ?? 0}%</span>
                    {onCancelUpload && (
                      <button
                        type="button"
                        className="upload-cancel-btn"
                        onClick={onCancelUpload}
                      >
                        <Icon name="close" size={13} />
                        {t('documents.cancelUpload')}
                      </button>
                    )}
                  </div>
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
            <div className="list-heading">
              <h2>{t('documents.uploadedHeading')}</h2>
              <span>{t('documents.count', { count: documentList.files.length })}</span>
            </div>
            <DocumentList documents={documentList.files} onDelete={onDelete} />
          </>
        ) : documentList?.status === 'error' ? (
          <div className="chat-load-state">
            <p role="alert">{t('documents.loadFailed')}</p>
            <button type="button" className="secondary" onClick={onRetry}>{t('common.retry')}</button>
          </div>
        ) : (
          <div className="chat-load-state" role="status">
            <span className="status-spinner" />
            <p>{t('documents.loadingList')}</p>
          </div>
        )}
      </div>
    </section>
  );
}
