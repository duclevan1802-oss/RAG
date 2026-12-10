// Nhận file từ hộp chọn hoặc thao tác kéo thả trong kho tài liệu.

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../Icon';
import constants from '../../../../shared/constants.json';

const maxSizeMb = constants.max_file_size_bytes / 1024 / 1024;

export default function UploadZone({
  onSelect, uploading,
}: { onSelect: (files: File[]) => void; uploading: boolean }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);

  function select(files: File[]) {
    if (uploading) return;

    const valid = files.filter(file =>
      constants.allowed_extensions.some(extension => file.name.toLowerCase().endsWith(extension)) &&
      file.size <= constants.max_file_size_bytes,
    );
    setError(valid.length < files.length
      ? t('documents.upload.invalidFiles', { maxMb: maxSizeMb })
      : '');
    if (valid.length) onSelect(valid);
  }

  return (
    <div className="upload-area">
      <div
        className={'upload-zone' + (dragging ? ' dragging' : '')}
        onDragOver={event => {
          event.preventDefault();
          if (!uploading) setDragging(true);
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          select(Array.from(event.dataTransfer.files));
        }}
      >
        <span className="upload-icon"><Icon name="upload" size={24} /></span>
        <div className="upload-copy">
          <h2>{t('documents.upload.heading')}</h2>
          <p>{t('documents.upload.dropHint', { maxMb: maxSizeMb })}</p>
          <small>{t('documents.upload.ocrHint')}</small>
        </div>
        <button className="secondary" type="button" disabled={uploading} onClick={() => input.current?.click()}>
          <Icon name={uploading ? 'history' : 'plus'} size={18} />
          {uploading ? t('documents.upload.uploading') : t('documents.upload.chooseFiles')}
        </button>
        <input
          ref={input}
          type="file"
          hidden
          multiple
          accept={constants.allowed_extensions.join(',')}
          onChange={event => {
            select(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
