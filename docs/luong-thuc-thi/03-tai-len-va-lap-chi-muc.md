# Tải lên và lập chỉ mục

[Về sơ đồ tổng quan](README.md) · [Kho tài liệu](02-kho-tai-lieu.md)

## Từ file gốc đến dữ liệu dùng được cho RAG

```mermaid
sequenceDiagram
    actor U as Người dùng
    participant UI as React
    participant API as FastAPI
    participant G as GridFS trên Atlas
    participant W as ingestion.py
    participant C as ChromaDB
    participant A as MongoDB Atlas
    U->>UI: Chọn PDF hoặc DOCX trong một bộ
    UI->>API: POST /api/documents với file và knowledge_base_id
    API->>API: Kiểm tra ID, phần mở rộng, dữ liệu trống và kích thước
    API->>G: Kiểm tra bộ, lưu file gốc với status uploaded
    G-->>API: ID file
    API->>W: process_uploaded_document
    W->>A: Lấy trạng thái hiện tại và chuyển file mới sang processing
    W->>W: Trích xuất chữ, chia đoạn, tạo embedding
    W->>C: Ghi vector theo phiên bản mới và kiểm tra số lượng
    W->>A: Công bố phiên bản mới trong một transaction
    Note over W,A: Đặt ready, cập nhật active_index_version và thay nội dung document_chunks
    W->>C: Dọn chỉ mục cũ sau khi công bố thành công
    W-->>API: DocumentResponse với status ready
    API-->>UI: HTTP 201 và thông tin file
    UI->>UI: Cập nhật danh sách đã tải của bộ
```

Các file được gửi lần lượt, mỗi file một request. Backend nhận tối đa 20 MB mỗi file và chờ xử lý lập chỉ mục xong trước khi trả kết quả. `ingestion.py` được route gọi trực tiếp trong request. Khóa `document_operation()` điều phối lập chỉ mục và xóa cùng một ID trong phạm vi một tiến trình backend.

## Xử lý nội dung và nhánh lỗi

```mermaid
flowchart TB
    INPUT["File gốc đã lưu trong GridFS"] --> EXT{"Phần mở rộng"}
    EXT -->|"PDF"| PDF["PyMuPDF đọc chữ theo từng trang"]
    EXT -->|"DOCX"| DOCX["python-docx đọc đoạn văn và bảng theo thứ tự"]
    EXT -->|"Ảnh"| ERR["Báo cần OCR"]
    PDF --> CHUNK["Chia đoạn theo trang hoặc khối"]
    DOCX --> CHUNK
    PDF -.->|"Lỗi đọc file"| ERR
    DOCX -.->|"Lỗi đọc file"| ERR
    CHUNK -->|"Có đoạn chữ"| EMB["Sentence Transformers tạo embedding chuẩn hóa"]
    CHUNK -->|"Không có đoạn chữ"| ERR
    EMB --> UPSERT["Upsert văn bản, vector và metadata theo từng lô"]
    EMB -.->|"Lỗi tạo embedding"| ERR
    UPSERT --> COUNT{"Chroma đọc lại đủ số vector?"}
    UPSERT -.->|"Lỗi ghi vector"| ERR
    COUNT -->|"Có"| PUB["Transaction kích hoạt chỉ mục mới trên Atlas"]
    COUNT -->|"Không"| ERR
    PUB -->|"Thành công"| READY["File ready, dọn vector phiên bản cũ"]
    PUB -->|"Lỗi"| CHECK["Đọc lại metadata để xác định phiên bản đã có hiệu lực"]
    CHECK -->|"Phiên bản mới đang dùng"| READY
    CHECK -->|"Trạng thái commit chưa chắc chắn"| REPORT["Báo lỗi và giữ vector để tránh xóa nhầm"]
    CHECK -->|"Xác định phiên bản mới chưa được công bố"| ERR
    PUB -->|"Xung đột trạng thái"| BUSY["Dọn vector mới và báo xung đột"]
    ERR --> CLEAN["Dọn vector lần xử lý này nếu đã bắt đầu ghi"]
    CLEAN --> OLD{"Đã có chỉ mục ready trước đó?"}
    OLD -->|"Có"| KEEP["Giữ ready và lưu thông báo lỗi lập chỉ mục lại"]
    OLD -->|"Không"| FAILED["Ghi failed và thông báo lỗi"]
```

- Mỗi đoạn dài tối đa 800 ký tự, với 100 ký tự chồng lấn theo cấu hình mặc định. PDF lưu số trang, DOCX lưu số khối. Đoạn chỉ có khoảng trắng được bỏ qua.
- Model embedding mặc định là `AITeamVN/Vietnamese_Embedding`. Cùng model tạo vector cho tài liệu và câu hỏi.
- Route chấp nhận PNG, JPG và JPEG để lưu file gốc. Pipeline hiện có parser PDF và DOCX. Ảnh và PDF scan không có lớp chữ đi vào nhánh cần OCR.
- Khi nạp file mới thất bại ở bước xử lý nội dung và trạng thái đã được ghi thành công, API vẫn có thể trả `201` cùng `status: failed`. File gốc đã được lưu từ trước và vẫn có thể mở lại.
- `POST /api/documents/{file_id}/reindex` đọc lại file gốc rồi chạy cùng pipeline. File đang `ready` tiếp tục phục vụ từ chỉ mục cũ cho tới khi phiên bản mới có hiệu lực.

Nguồn mã gồm [ingestion.py](../../backend/app/workers/ingestion.py), [chunking.py](../../backend/app/services/chunking.py), [embeddings.py](../../backend/app/services/embeddings.py), [vector_store.py](../../backend/app/services/vector_store.py), [document_chunks.py](../../backend/app/repositories/document_chunks.py), [parser PDF](../../backend/app/services/parsers/pdf.py), [parser DOCX](../../backend/app/services/parsers/docx.py) và [constants.json](../../shared/constants.json).
