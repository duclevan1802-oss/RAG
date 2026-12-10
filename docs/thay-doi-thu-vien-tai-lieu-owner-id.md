# Chuyển sang Thư viện Tài liệu Cá nhân & Cách ly Dữ liệu theo `owner_id`

Tài liệu này tổng hợp toàn bộ thay đổi kiến trúc, Database, ChromaDB, API và Frontend khi quy gọn hệ thống từ nhiều **Bộ tài liệu (`knowledge_bases`)** về **1 Thư viện tài liệu duy nhất cho mỗi người dùng**, đồng thời bắt buộc cô lập dữ liệu theo `owner_id`.

---

## 1. Mục tiêu thay đổi

1. **Đơn giản hóa mô hình dữ liệu**: Loại bỏ tầng trung gian `knowledge_bases`. Mỗi tài khoản đăng nhập sở hữu mặc nhiên **1 thư viện tài liệu cá nhân**, định danh trực tiếp bằng `owner_id` lấy từ JWT (`CurrentOwnerId`).
2. **Chống IDOR & rò rỉ dữ liệu RAG chéo giữa các tài khoản**:
   - Trước đây, chỉ `conversations` và `chat` kiểm tra `owner_id`; các API `documents` và truy xuất vector trong `ChromaDB` chưa lọc theo chủ sở hữu.
   - Sau thay đổi, mọi thao tác trên tài liệu (`upload`, `list`, `download`, `rename`, `delete`, `text`, `reindex`, `chunks`) và truy vấn RAG đều bắt buộc xác thực và lọc theo `owner_id`.

---

## 2. So sánh Trước và Sau

| Thành phần | Trước đây | Hiện tại |
|---|---|---|
| **Phân nhóm tài liệu** | Phải tạo `knowledge_bases` trước rồi mới upload file theo `knowledge_base_id` | Không còn `knowledge_bases`; mở **Kho tài liệu** là vào thẳng thư viện của user |
| **MongoDB `fs.files`** | `metadata.knowledge_base_id` (ObjectId), không có `owner_id` | `metadata.owner_id` (ObjectId) |
| **MongoDB `document_chunks`** | Lưu `knowledge_base_id` | Lưu `owner_id` (ObjectId) |
| **ChromaDB metadata** | Lưu `knowledge_base_id`; `retrieval.py` đặt `where=None` khi không chọn bộ | Lưu `"owner_id": str(owner_id)`; `retrieval.py` **luôn** lọc `where={"owner_id": str(owner_id)}` |
| **API `/api/knowledge-bases`** | Có 5 endpoints CRUD | Đã gỡ bỏ hoàn toàn (trả `404`) |
| **API `/api/documents`** | Public, không cần token; `POST`/`GET` bắt buộc `knowledge_base_id` | Bắt buộc Bearer Token (`CurrentOwnerId`); bỏ `knowledge_base_id` |
| **API `/api/chat/rag/stream`** | Nhận `knowledge_base_id` tùy chọn | Bỏ `knowledge_base_id` (`extra="forbid"`); luôn truy xuất trong thư viện của `owner_id` |
| **Frontend UI** | 2 trang (`KnowledgeBasePage` → `KnowledgeBaseDetailPage`) + dropdown chọn nguồn ở `ChatPage` | 1 trang `DocumentLibraryPage` duy nhất; bỏ dropdown chọn bộ ở `ChatPage`; gọi API qua `fetchConversationApi` |

---

## 3. Luồng thực thi sau khi cập nhật

```mermaid
flowchart TD
    U["Người dùng đã đăng nhập (JWT Bearer)"] --> API["FastAPI Router"]
    API --> AUTH["CurrentOwnerId -> owner_id (ObjectId)"]

    subgraph DOC_FLOW["1. Luồng Quản lý & Lập chỉ mục Tài liệu"]
        AUTH --> UPLOAD["POST /api/documents (file)"]
        UPLOAD --> GRIDFS["GridFS fs.files (metadata.owner_id = owner_id)"]
        GRIDFS --> INGEST["Ingestion: Parse -> Chunk -> Embed"]
        INGEST --> CHROMA_SAVE["ChromaDB upsert (metadata.owner_id = str(owner_id))"]
        CHROMA_SAVE --> CHUNK_TX["MongoDB Transaction: document_chunks (owner_id) + status=ready"]
    end

    subgraph CHAT_FLOW["2. Luồng Chat RAG & Cách ly Dữ liệu"]
        AUTH --> CHAT["POST /api/chat/rag/stream"]
        CHAT --> CONV["conversations / messages (lọc owner_id)"]
        CHAT --> RETRIEVE["search_document_chunks(question, owner_id)"]
        RETRIEVE --> CHROMA_Q["ChromaDB query where owner_id = str(owner_id)"]
        CHROMA_Q --> MONGO_VERIFY["MongoDB fs.files (status=ready AND metadata.owner_id=owner_id)"]
        MONGO_VERIFY --> GROQ["Groq ChatGroq Stream NDJSON"]
    end
```

---

## 4. Chi tiết thay đổi theo từng tệp

### A. Backend

#### 1. Tầng API Routes & App Entrypoint
- **`backend/app/main.py`**:
  - Bỏ đăng ký `knowledge_bases_router`.
  - Bỏ `KnowledgeBaseRecord` khỏi `init_beanie(document_models=[GridFSFile], ...)`.
- **`backend/app/api/routes/documents.py`**:
  - Bổ sung dependency `owner_id: CurrentOwnerId` cho toàn bộ 9 endpoints: `upload_document`, `list_documents`, `get_document_file`, `get_document`, `rename_document`, `delete_document`, `get_document_text`, `reindex_document_api`, `get_document_chunks_api`.
  - `POST /api/documents`: bỏ `knowledge_base_id = Form(...)`, chỉ nhận `file`.
  - `GET /api/documents`: bỏ query parameter `knowledge_base_id`, trả về tất cả tài liệu của user hiện tại.
- **`backend/app/api/routes/chat.py`**:
  - Bỏ kiểm tra `knowledge_base_id` trong `chat_with_documents_stream`.
  - `stream_chat_answer` truyền `owner_id` trực tiếp vào `search_document_chunks(search_query, owner_id, 3)`.
- **Các tệp Backend đã xóa**:
  - `backend/app/api/routes/knowledge_bases.py`
  - `backend/app/repositories/knowledge_bases.py`
  - `backend/app/schemas/knowledge_base.py`

#### 2. Tầng Schemas & Models
- **`backend/app/schemas/chat.py`**:
  - Xóa trường `knowledge_base_id` khỏi `RagStreamRequest` (do có `extra="forbid"`, client gửi trường này sẽ bị từ chối `422`).
- **`backend/app/schemas/document.py`**:
  - `DocumentResponse`: bỏ `knowledge_base_id` và `knowledge_base_name`; thêm `owner_id: str | None = Field(default=None, exclude=True)` để phục vụ kiểm tra nội bộ ở worker/repository mà không lộ ra JSON response.
  - `StoredDocumentChunk`: bỏ `knowledge_base_id`.
- **`backend/app/services/gridfs_file.py`**:
  - `GridFSFileMetadata`: thay `knowledge_base_id` bằng `owner_id: PydanticObjectId | None = None`.

#### 3. Tầng Repositories & Storage
- **`backend/app/repositories/documents.py`**:
  - `find_file_record(database, file_id, owner_id)` và `mark_file_deleting(database, file_id, owner_id)` luôn lọc kèm `"metadata.owner_id": owner_id`.
  - `get_atlas_file_info(file_id, owner_id)` chỉ trả về file nếu khớp `owner_id` (ngược lại ném `NoFile` → `404`).
  - `document_index_state_filter(document)` kiểm tra thêm `metadata.owner_id` khi `document.owner_id` tồn tại.
  - `list_atlas_files(owner_id)` (Beanie async) truy vấn `GridFSFile.metadata.owner_id == owner_id` và sắp xếp `-_id` (mới nhất lên đầu).
  - `get_atlas_file_info_with_beanie(file_id, owner_id)` tìm bằng cả `_id` và `metadata.owner_id`.
- **`backend/app/repositories/document_chunks.py`**:
  - `publish_document_index`: kiểm tra `document.owner_id` hợp lệ, ghi `"owner_id": ObjectId(document.owner_id)` vào từng chunk và chỉ xóa chunk cũ khớp cả `document_id` và `owner_id`.
  - `list_document_chunks(file_id, owner_id)` và `delete_mongo_document_chunks(file_id, owner_id)` đều lọc kèm `owner_id`.
- **`backend/app/services/storage.py`**:
  - `upload_to_atlas(filename, content, owner_id)` lưu `"owner_id": owner_id` vào `metadata` của GridFS.
  - `read_from_atlas(file_id, owner_id)` kiểm tra `find_file_record(..., owner_id)` **trước khi** mở `GridFSBucket.open_download_stream` (vì GridFS download stream chỉ nhận `_id`, không tự lọc `metadata`).
  - `rename_atlas_file` và `_delete_atlas_file` đều kiểm tra `find_file_record(..., owner_id)`; nếu không khớp chủ sở hữu thì ném `NoFile` ngay, tránh xóa nhầm vector/chunks của tài khoản khác.

#### 4. Tầng Vector Store, Ingestion & Retrieval
- **`backend/app/services/vector_store.py`**:
  - `save_document_chunks(document, embeddings, owner_id, index_version)` ghi `"owner_id": owner_id` vào metadata của mỗi vector trong ChromaDB.
  - `_index_filter`, `delete_document_index`, `delete_document_chunks` hỗ trợ lọc kèm `owner_id`.
- **`backend/app/workers/ingestion.py`**:
  - Xác thực `document.owner_id` trước khi xử lý; truyền `owner_id` xuống `save_document_chunks`, `_discard_index`, `get_atlas_file_info` và `reindex_document`.
- **`backend/app/services/retrieval.py`**:
  - `search_document_chunks(question, owner_id, top_k=5)`:
    1. Bắt buộc `owner_id` là `ObjectId` hợp lệ (sai → `ValueError`).
    2. Luôn truyền `where={"owner_id": str(owner_object_id)}` khi gọi `collection.query(...)` (không bao giờ để `where=None`).
    3. Kiểm tra lại `metadata.get("owner_id") == owner_id_str` khi duyệt kết quả Chroma.
    4. Đối chiếu trong MongoDB qua `_load_ready_files(document_ids, owner_object_id)` với điều kiện `"metadata.status": "ready"` và `"metadata.owner_id": owner_id`.

---

### B. Frontend

- **`frontend/src/types/document.ts`**: Bỏ interface `KnowledgeBase` và trường `knowledgeBaseId` khỏi `Document`.
- **`frontend/src/mocks/data.ts`**: Xóa dữ liệu mẫu `knowledgeBases`.
- **`frontend/src/services/api.ts`**:
  - Xóa `getKnowledgeBases`, `createKnowledgeBase`, và hàm chết `sendRagQuestion`.
  - Cập nhật `getDocuments(accessToken)`, `uploadDocument(accessToken, file)`, `deleteDocument(accessToken, fileId)` để gọi qua `fetchConversationApi` (tự đính kèm `Authorization: Bearer` và tự động làm mới token khi gặp `401`).
  - Cập nhật `streamRagQuestion` bỏ tham số `knowledgeBaseId`.
- **`frontend/src/pages/DocumentLibraryPage.tsx`** *(tệp mới)*: Thay thế `KnowledgeBasePage.tsx` và `KnowledgeBaseDetailPage.tsx` (2 tệp này đã xóa), hiển thị thẳng vùng tải tệp (`UploadZone`) và danh sách tài liệu (`DocumentList`) trong mục **Kho tài liệu**.
- **`frontend/src/components/chat/ChatComposer.tsx` & `frontend/src/pages/ChatPage.tsx`**: Cho phép `sourceControl` tùy chọn ở `ChatComposer`; bỏ hoàn toàn dropdown chọn bộ tài liệu ở `ChatPage`.
- **`frontend/src/App.tsx`**: Thay state `bases`/`selectedBase`/`documentLists`/`chatBaseId` bằng một `documentList` duy nhất cho thư viện cá nhân và tải danh sách khi người dùng mở mục **Kho tài liệu**.

---

## 5. Cơ chế bảo mật (Defense in Depth)

Hệ thống không chỉ tin vào một lớp kiểm tra mà khóa ở **cả 3 lớp**:

1. **API Layer**: `CurrentOwnerId` giải mã JWT `Access Token`, xác minh chữ ký `HS256`, hạn `exp` và kiểm tra tài khoản `is_active` trong MongoDB.
2. **Vector Layer (`ChromaDB`)**: Mỗi chunk đều mang `owner_id`; mọi truy vấn `collection.query` bắt buộc đi kèm `where={"owner_id": owner_id_str}`.
3. **Storage & Metadata Layer (`MongoDB` / `GridFS`)**: Ngay cả khi biết trước `file_id` hoặc giả sử Chroma trả về bản ghi lỗi, `_load_ready_files`, `read_from_atlas`, `rename_atlas_file`, `delete_atlas_file` và `list_document_chunks` đều kiểm tra `metadata.owner_id == owner_id` và trả `404` nếu không khớp (tránh làm lộ sự tồn tại tài liệu của user khác).

---

## 6. Lưu ý vận hành & Kiểm thử

1. **Dữ liệu cũ trong MongoDB và ChromaDB**:
   - Các tài liệu và vector đã tạo trước thay đổi này **không có trường `owner_id`**.
   - Vì hệ thống mới lọc chặt theo `owner_id`, dữ liệu cũ sẽ tự động bị ẩn khỏi mọi tài khoản mới (an toàn, không bị rò rỉ chéo). Nếu cần dọn sạch dữ liệu cũ trên môi trường dev, có thể xóa dữ liệu test cũ trong MongoDB (`fs.files`, `fs.chunks`, `document_chunks`, `knowledge_bases`) và thư mục `storage/chroma/`.
2. **Kết quả kiểm tra đã chạy sau khi sửa**:
   - Frontend: `npm run build` (`tsc --noEmit && vite build`) thành công (`299 modules`, `1.36s`).
   - Backend: `python -m compileall -q app` thành công; kiểm thử bằng `TestClient` và mock cho thấy các route `/api/documents*` và `/api/chat/rag/stream` trả `401` khi thiếu token, `/api/knowledge-bases` trả `404`, `search_document_chunks` và `vector_store` luôn lọc đúng `owner_id`.
3. **Kịch bản nên tự test thực tế với MongoDB Atlas & ChromaDB thật**:
   - Chạy `.\start.ps1`, đăng ký/đăng nhập **User A**, upload một file PDF vào **Kho tài liệu** và hỏi RAG xác nhận có trích dẫn nguồn.
   - Đăng xuất, đăng ký/đăng nhập **User B**:
     - Mở **Kho tài liệu** → danh sách phải trống (không thấy file của User A).
     - Hỏi câu hỏi về nội dung file của User A → AI không được truy xuất hay trích dẫn tài liệu của User A.
     - Thử dùng token của User B gọi `GET /api/documents/{file_id_cua_A}` hoặc `DELETE /api/documents/{file_id_cua_A}` → phải nhận `404`.
