# Dữ liệu và vận hành

[Về sơ đồ tổng quan](README.md)

## Quan hệ giữa file, đoạn văn bản và tin nhắn

```mermaid
flowchart LR
    KB[("knowledge_bases")] -->|"ID bộ trong metadata.knowledge_base_id"| FILE[("fs.files")]
    FILE -->|"ID file trong files_id"| BIN[("fs.chunks")]
    FILE -->|"ID file trong document_id"| TEXT[("document_chunks")]
    KB -->|"ID bộ trong knowledge_base_id"| TEXT
    FILE -->|"ID file và active_index_version"| VECTOR[("ChromaDB")]
    CONV[("conversations")] -->|"ID hội thoại trong conversation_id"| MSG[("messages")]
```

| Nơi lưu | Dữ liệu |
|---|---|
| Atlas `knowledge_bases` | Tên và mô tả bộ tài liệu. |
| Atlas `fs.files` | Metadata GridFS gồm tên, số byte, ID bộ, trạng thái và phiên bản chỉ mục đang dùng. |
| Atlas `fs.chunks` | Các khối byte của file gốc do GridFS quản lý. |
| Atlas `document_chunks` | Đoạn văn bản đã tách và vị trí trang hoặc khối, dùng cho API xem các đoạn. |
| Atlas `conversations` và `messages` | Tiêu đề, thời gian cập nhật và nội dung tin nhắn. Tin AI có thể kèm nguồn và thông tin suy nghĩ. |
| ChromaDB trong `storage/chroma/` theo mặc định | Vector, văn bản của đoạn và metadata phục vụ truy xuất theo độ tương đồng. |

MongoDB lưu ID và tham chiếu mới dưới dạng BSON `ObjectId`. API dùng chuỗi trong JSON. Chroma lưu ID tài liệu và bộ dưới dạng chuỗi trong metadata, cùng khóa đoạn của hệ thống chỉ mục. Beanie dùng `GridFSFile` và `KnowledgeBaseRecord` cho API đọc danh sách và chi tiết file. Repository hội thoại, kho tài liệu và các thao tác GridFS còn dùng PyMongo.

Nguồn mã gồm [gridfs_file.py](../../backend/app/services/gridfs_file.py), [schema bộ tài liệu](../../backend/app/schemas/knowledge_base.py), [storage.py](../../backend/app/services/storage.py), [chroma.py](../../backend/app/db/chroma.py), [vector_store.py](../../backend/app/services/vector_store.py) và [repository hội thoại](../../backend/app/repositories/conversations.py).

## Script đổi ID cũ sang ObjectId

```mermaid
flowchart TB
    START["Chạy python -m scripts.migrate_object_ids từ backend"] --> SCAN["Quét ID chuỗi và tham chiếu trong sáu collection Atlas"]
    SCAN --> CHECK["Kiểm tra chuỗi hex, xung đột ID và tham chiếu thiếu"]
    CHECK --> ISSUES{"Có vấn đề?"}
    ISSUES -->|"Có"| REPORT["In kết quả kiểm tra và dừng trước khi ghi"]
    ISSUES -->|"Không"| APPLY{"Có --apply và có bản ghi cần chuyển?"}
    APPLY -->|"Không"| PREVIEW["In số bản ghi trong kế hoạch"]
    APPLY -->|"Có"| TRANSACTION["Mở transaction và rà lại dữ liệu"]
    TRANSACTION --> RECHECK{"Kế hoạch vẫn hợp lệ?"}
    RECHECK -->|"Không"| REPORT
    RECHECK -->|"Có"| WRITE["Ghi theo lô, thay bản ghi khi cần đổi khóa _id"]
    WRITE -->|"Thành công"| DONE["In số bản ghi đã chuyển"]
    WRITE -->|"Lỗi"| ERR["Transaction thất bại, script báo chưa hoàn tất"]
```

Mặc định lệnh chỉ xem trước. `--apply` là chế độ ghi của script và được dùng khi chủ động chạy migration. Sáu collection gồm `knowledge_bases`, `conversations`, `messages`, `fs.files`, `fs.chunks` và `document_chunks`. Script kiểm tra cả trường hợp đổi chữ hoa của ID có thể làm lệch khóa Chroma. Dữ liệu vector trong Chroma và nội dung nguồn trích dẫn có định dạng riêng, nằm ngoài phạm vi script.

Nguồn mã gồm [migrate_object_ids.py](../../backend/scripts/migrate_object_ids.py) và [mongodb.py](../../backend/app/db/mongodb.py).
