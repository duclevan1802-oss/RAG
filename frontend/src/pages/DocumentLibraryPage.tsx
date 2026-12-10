// Hiển thị trạng thái tải, vùng tải file và danh sách tài liệu trong thư viện cá nhân.

import { useTranslation } from 'react-i18next';
import type { DocumentListState } from '../types/document';
import UploadZone from '../components/documents/UploadZone';
import DocumentList from '../components/documents/DocumentList';
import Icon from '../components/Icon';

interface Props {
  documentList?: DocumentListState;
  uploading: boolean;
  onRetry: () => void;
  onAdd: (files: File[]) => void;
  onDelete: (id: string) => void;
}

export default function DocumentLibraryPage({
  documentList, uploading, onRetry, onAdd, onDelete,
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
