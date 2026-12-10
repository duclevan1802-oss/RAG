// Đổi mã trạng thái tài liệu từ API thành nhãn theo ngôn ngữ hiện tại.

import { useTranslation } from 'react-i18next';
import type { DocumentStatus as Status } from '../../types/document';

export default function DocumentStatus({ status }: { status: Status }) {
  const { t } = useTranslation();
  return <span className={`status ${status}`}><i aria-hidden="true" />{t(`documents.status.${status}`)}</span>;
}
