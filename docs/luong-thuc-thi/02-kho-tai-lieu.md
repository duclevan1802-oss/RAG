# Kho tài liệu

[Về sơ đồ tổng quan](README.md) · [Luồng tải lên và lập chỉ mục](03-tai-len-va-lap-chi-muc.md)

## Tạo bộ, mở bộ và xem file

```mermaid
flowchart TB
    U["Người dùng mở Kho tài liệu"] --> K["KnowledgeBasePage hiển thị các bộ"]
    K -->|"Tạo bộ mới"| CREATE["POST /api/knowledge-bases"]
    CREATE --> REPO["Repository lưu name và description vào Atlas"]
    REPO -->|"Trả ID bộ"| UPDATE["App thêm bộ mới vào state"]
    K -->|"Mở một bộ"| CACHE{"Đã tải danh sách file của bộ?"}
    CACHE -->|"Có"| SHOW["KnowledgeBaseDetailPage hiển thị file"]
    CACHE -->|"Chưa"| LIST["GET /api/documents với knowledge_base_id"]
    LIST --> EXIST{"KnowledgeBaseRecord.get tìm thấy bộ?"}
    EXIST -->|"Không"| ERR["API trả 404"]
    EXIST -->|"Có"| FIND["GridFSFile.find lọc metadata theo ObjectId của bộ"]
    FIND -->|"Danh sách DocumentResponse"| SHOW
    SHOW -->|"Mở link file"| OPEN["GET /api/documents/{file_id}/file"]
    OPEN --> BYTES["GridFSBucket đọc file gốc từ Atlas"]
    BYTES --> BROWSER["Trình duyệt mở nội dung hoặc tải xuống"]
```

API danh sách bộ trả `document_count` bằng cách gom số file theo ID bộ từ `fs.files`. Sau khi frontend đã tải danh sách file của một bộ, giao diện dùng độ dài danh sách đang giữ để hiển thị số lượng. `GET /api/documents/{file_id}` là API đọc **metadata chi tiết**. Nó dùng `GridFSFile.get()` và `KnowledgeBaseRecord.get()`, sau đó tạo `DocumentResponse` từ thuộc tính model. Đường dẫn mở file trên giao diện gọi `/file` để nhận dữ liệu nhị phân.

## Xóa file và xóa bộ

```mermaid
sequenceDiagram
    actor U as Người dùng
    participant UI as React
    participant API as FastAPI
    participant A as MongoDB Atlas
    participant C as ChromaDB
    U->>UI: Xác nhận xóa file
    UI->>API: DELETE /api/documents/{file_id}
    API->>API: Giữ khóa theo ID file trong tiến trình
    API->>A: Đánh dấu trạng thái deleting
    API->>C: Xóa mọi vector của file
    API->>A: Xóa đoạn văn bản trong document_chunks
    API->>A: Gọi GridFSBucket.delete để xóa file gốc
    API-->>UI: Trả kết quả xóa
    UI->>UI: Bỏ file khỏi danh sách trong state
```

RAG chỉ đọc file có trạng thái `ready`, vì vậy file ở `deleting` bị loại khỏi nguồn ngay khi cờ được ghi. Nếu thao tác dọn dừng giữa chừng, gọi xóa lại theo ID để thực hiện các bước dọn còn lại. API xóa bộ kiểm tra `fs.files` theo ID bộ. Bộ còn file thì trả `409`.

## Bản đồ API

| API | Dữ liệu hoặc thao tác |
|---|---|
| `GET /api/knowledge-bases` | Liệt kê bộ theo `skip` và `limit`, mặc định lấy 20 bộ. |
| `POST /api/knowledge-bases` | Lưu tên và mô tả của bộ mới. |
| `GET /api/knowledge-bases/{knowledge_base_id}` | Đọc chi tiết bộ bằng ID. |
| `PUT /api/knowledge-bases/{knowledge_base_id}` | Cập nhật tên và mô tả bằng ID. |
| `DELETE /api/knowledge-bases/{knowledge_base_id}` | Xóa bộ đã dọn hết file. |
| `GET /api/documents?knowledge_base_id=...` | Dùng Beanie để kiểm tra bộ và đọc danh sách file. |
| `POST /api/documents` | Tải file lên, lưu gốc và lập chỉ mục trong request. |
| `GET /api/documents/{file_id}` | Dùng Beanie để đọc chi tiết file cùng tên bộ nếu tìm được. |
| `GET /api/documents/{file_id}/file` | Đọc file gốc qua GridFS. Mặc định mở trực tiếp, `download=true` để tải xuống. |
| `GET /api/documents/{file_id}/text` | Đọc file gốc và trích xuất lại các trang PDF hoặc khối DOCX trong lần gọi. |
| `GET /api/documents/{file_id}/chunks` | Đọc các đoạn đã lưu trong `document_chunks`, theo thứ tự đoạn. |
| `PATCH /api/documents/{file_id}` | Đổi tên file qua GridFS và giữ phần mở rộng. |
| `POST /api/documents/{file_id}/reindex` | Đọc file gốc và xây lại chỉ mục. |
| `DELETE /api/documents/{file_id}` | Dọn vector, đoạn văn bản và file gốc theo ID file. |

Nguồn mã gồm [route bộ tài liệu](../../backend/app/api/routes/knowledge_bases.py), [route tài liệu](../../backend/app/api/routes/documents.py), [repository bộ tài liệu](../../backend/app/repositories/knowledge_bases.py), [repository tài liệu](../../backend/app/repositories/documents.py), [storage.py](../../backend/app/services/storage.py), [KnowledgeBasePage.tsx](../../frontend/src/pages/KnowledgeBasePage.tsx) và [KnowledgeBaseDetailPage.tsx](../../frontend/src/pages/KnowledgeBaseDetailPage.tsx).
