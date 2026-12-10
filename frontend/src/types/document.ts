// Các kiểu TypeScript cho tài liệu và trạng thái tải danh sách thư viện.

export type DocumentStatus =
  | 'uploaded'
  | 'queued'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'deleting';

export interface Document {
  id: string;
  filename: string;
  size: number;
  status: DocumentStatus;
  error?: string;
}

export type DocumentListState =
  | { status: 'loading' | 'error' }
  | { status: 'loaded'; files: Document[] };
