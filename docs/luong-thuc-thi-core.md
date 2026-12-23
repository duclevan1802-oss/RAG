# Tài liệu Giải thích Chi tiết 2 Luồng Core Chính — VIT AI

Tài liệu này giúp bạn hiểu rõ **bản chất, dữ liệu đi qua từng bước, lý do thiết kế và vị trí code thực tế** của 2 luồng lõi (Core Flows) trong dự án **VIT AI**.

---

## 1. Hình dung nhanh hệ thống VIT AI (Bức tranh tổng thể)

Hãy hình dung **VIT AI** giống như một **người thủ thư thông minh phục vụ riêng cho từng người dùng**:

- **Core 1 — Nạp tài liệu (Ingestion Pipeline)**: Khi bạn đưa một cuốn tài liệu (PDF/DOCX) cho thủ thư, thủ thư sẽ:
  1. Cất bản gốc vào kho lưu trữ (**MongoDB GridFS**) để sau này mở ra đối chiếu.
  2. Đọc chữ trong tài liệu, cắt nhỏ thành từng đoạn ngắn (**Chunking**).
  3. Chuyển mỗi đoạn chữ thành một dãy số đại diện cho ý nghĩa (**Vector Embedding**) rồi xếp vào tủ tra cứu nhanh (**ChromaDB**) có dán nhãn chủ sở hữu (`owner_id`).
- **Core 2 — Hỏi đáp có trích dẫn (RAG Query & Citation Pipeline)**: Khi bạn đặt câu hỏi:
  1. Thủ thư biến câu hỏi thành vector, tìm ra **3 đoạn văn bản gần nghĩa nhất** trong tủ của riêng bạn (**ChromaDB**).
  2. Đưa 3 đoạn đó kèm câu hỏi cho **Groq LLM** để viết câu trả lời chuẩn xác và gắn thẻ `[Nguồn 1]`, `[Nguồn 2]`...
  3. Khi bạn bấm vào `[Nguồn 1]`, hệ thống lấy lại file gốc từ **MongoDB GridFS**, **tô vàng đúng đoạn văn đó** và hiển thị ngay trên màn hình.
  4. Đồng thời ở chế độ chạy nền (không làm bạn phải chờ), **RAGAS + Gemini** chấm điểm chất lượng câu trả lời và đẩy trực tiếp lên trang **Admin**.

---

## 2. Tại sao dự án dùng 2 Database (MongoDB Atlas + ChromaDB)?

Mỗi cơ sở dữ liệu gánh một vai trò khác nhau mà database kia không làm tốt bằng:

| Database | Lưu những gì? | Vì sao cần? |
| :--- | :--- | :--- |
| **MongoDB Atlas** | - **GridFS (`fs.files`, `fs.chunks`)**: File PDF/DOCX nhị phân gốc + trạng thái (`uploaded`, `processing`, `ready`, `failed`, `deleting`) + `active_index_version`.<br>- **`document_chunks`**: Toàn bộ nội dung chữ từng đoạn đã cắt (dùng để bôi vàng trên file gốc).<br>- **`users`, `conversations`, `messages`**: Tài khoản, lịch sử chat, nguồn đã trích dẫn.<br>- **`ragas_eval_logs`**: Lịch sử chấm điểm RAGAS hiển thị trên Admin. | Mạnh về lưu trữ dữ liệu có cấu trúc, file nhị phân (GridFS), giao dịch nguyên tử (transaction), phân quyền và truy vấn lịch sử. |
| **ChromaDB (Local)** | - Các **vector 1024 chiều** của từng chunk kèm metadata (`document_id`, `owner_id`, `index_version`, `chunk_number`, `page_number`/`block_number`). | Chuyên dụng cho **tìm kiếm gần đúng theo ngữ nghĩa (Vector Similarity Search)** bằng khoảng cách cosine cực nhanh. |

> **Chìa khóa liên kết giữa 2 DB**: Mọi dữ liệu của một tài liệu luôn gắn chặt 3 mã: `owner_id` (của ai), `document_id` (file nào) và `index_version` (phiên bản chỉ mục nào đang có hiệu lực).

---

## 3. Core 1: Luồng Nạp & Lập chỉ mục Tài liệu (Ingestion Pipeline)

### 3.1. Sơ đồ luồng thực thi

```mermaid
sequenceDiagram
    actor User
    participant FE as Frontend (App.tsx / api.ts)
    participant API as POST /api/documents/stream
    participant GridFS as MongoDB GridFS
    participant Worker as workers/ingestion.py
    participant Embed as Vietnamese_Embedding
    participant Chroma as ChromaDB
    participant Mongo as MongoDB (document_chunks)

    User->>FE: Chọn / Kéo thả file (VD: Bai_bao_LLM.docx)
    FE->>FE: Tạo AbortController, hiện thanh tiến độ 5%
    FE->>API: POST multipart/form-data (Cookie + Accept-Language)
    API->>API: Kiểm tra đuôi file & đọc tối đa MAX_FILE_SIZE + 1 byte
    API-->>FE: Stream NDJSON {"type":"progress","stage":"uploading","percent":10}

    API->>GridFS: upload_to_atlas() lưu file gốc (status="uploaded")
    API->>Worker: process_uploaded_document(document, content, cancel_event)
    Worker->>GridFS: Chuyển status="processing", sinh index_version mới

    Worker-->>FE: progress chunking (15% -> 25%, total_chunks)
    Worker->>Worker: Đọc chữ (PyMuPDF / python-docx) -> cắt đoạn 800/100 ký tự

    loop Từng lô BATCH_SIZE = 8 đoạn
        Worker->>Worker: Kiểm tra cancel_event (nếu user bấm Hủy -> dừng ngay)
        Worker->>Embed: Tạo vector 1024 chiều (normalize_embeddings=True)
        Worker-->>FE: progress embedding (25% -> 85%, completed/total)
    end

    Worker-->>FE: progress indexing (90%)
    Worker->>Chroma: save_document_chunks() ghi vector kèm index_version mới
    Worker->>Mongo: publish_document_index() lưu text chunk + bật active_index_version + status="ready"
    Worker->>Chroma: _discard_index() dọn vector phiên bản cũ (nếu có)
    Worker-->>FE: {"type":"done","document":...} (100%)
    FE->>User: Hiển thị file ở trạng thái "Sẵn sàng"
```

### 3.2. Đi từng bước theo 1 file thật (Ví dụ: `Bai_bao_tong_quan_LLM_tieng_Viet.docx`)

#### Bước 1: Frontend gửi file & mở luồng nhận tiến độ
- **File code**: `frontend/src/App.tsx` (`handleUpload`) → `frontend/src/services/api.ts` (`uploadDocumentStream`).
- **Chuyện gì xảy ra**:
  - Frontend đóng gói file vào `FormData`, tạo một `AbortController` (để phục vụ nút **Hủy tải lên**), và hiển thị ngay thanh tiến độ ở mức **5%** (`Đang tải tệp lên máy chủ…`).
  - Gọi `POST /api/documents/stream` thông qua `fetchProtectedApi` (tự đính kèm cookie đăng nhập `HttpOnly` và tự động gọi `/api/refresh` nếu `access_token` 15 phút vừa hết hạn).
  - Thay vì chờ 1 cục JSON cuối cùng, Frontend dùng `response.body.getReader()` đọc từng dòng **NDJSON** (mỗi dòng là 1 JSON sự kiện `progress`, `done` hoặc `error`) để thanh `%` chạy mượt theo thời gian thực.

#### Bước 2: Backend kiểm tra định dạng & dung lượng an toàn
- **File code**: `backend/app/api/routes/documents.py` (`upload_document_stream`).
- **Chuyện gì xảy ra**:
  - Kiểm tra đuôi file có nằm trong `ALLOWED_EXTENSIONS` (`.pdf`, `.docx`, `.png`, `.jpg`, `.jpeg`) không. Sai → trả `415 DOC_UNSUPPORTED_TYPE`.
  - Đọc dữ liệu bằng lệnh `file.file.read(MAX_FILE_SIZE + 1)`.
- **Tại sao đọc `MAX_FILE_SIZE + 1` byte mà không đọc hết file?**
  - Nếu người dùng lỡ chọn file nặng 2 GB, backend chỉ đọc đúng giới hạn (ví dụ 50 MB + 1 byte) là phát hiện vượt ngưỡng và trả ngay lỗi `413 DOC_FILE_TOO_LARGE`, tránh bị tràn RAM (OOM).

#### Bước 3: Lưu file gốc lên MongoDB GridFS trước khi xử lý
- **File code**: `backend/app/services/storage.py` (`upload_to_atlas`).
- **Chuyện gì xảy ra**:
  - Lưu file nhị phân gốc vào GridFS (`fs.files` + `fs.chunks`) với metadata `{"owner_id": owner_id, "status": "uploaded"}`.
- **Tại sao lưu file gốc trước khi đọc chữ & tạo vector?**
  - Để lưu trữ bản gốc phục vụ tính năng **mở xem file bôi vàng** sau này, và nếu quá trình embedding bị lỗi giữa chừng thì người dùng vẫn có thể bấm **lập chỉ mục lại (reindex)** mà không phải upload lại file.

#### Bước 4: Trích xuất chữ (Parsing) & Chia đoạn gối đầu (Chunking)
- **File code**: `backend/app/workers/ingestion.py` (`_chunk_uploaded_document`), `backend/app/services/parsers/pdf.py`, `backend/app/services/parsers/docx.py`, `backend/app/services/chunking.py`.
- **Chuyện gì xảy ra**:
  - Với **PDF**: `PyMuPDF` đọc từng trang, ghi nhớ chính xác `page_number`. *(Lưu ý: PDF dạng ảnh scan không có lớp văn bản sẽ trả về chuỗi rỗng — cần OCR trước).*
  - Với **DOCX**: `python-docx` đọc từng đoạn văn và bảng, ghi nhớ thứ tự `block_number`.
  - Sau đó `split_text` cắt văn bản dài thành các đoạn (chunk) dài **`chunk_size = 800` ký tự**, mỗi đoạn kế tiếp gối lên đoạn trước **`chunk_overlap = 100` ký tự**.
- **Ví dụ minh họa tại sao cần `overlap = 100`**:
  ```text
  Đoạn 1 (ký tự 0   -> 800): "...LLM sử dụng kiến trúc Transformer với cơ chế Self-Attention giúp..."
  Đoạn 2 (ký tự 700 -> 1500): "...với cơ chế Self-Attention giúp mô hình nắm bắt ngữ cảnh dài..."
                               └─────── 100 ký tự lặp lại ───────┘
  ```
  Nếu cắt đứt đôi câu ở ký tự 800 mà không gối đầu, ý nghĩa câu bị gãy và tìm kiếm ngữ nghĩa sẽ trượt.

#### Bước 5: Tạo Vector Embedding theo từng lô (Batching)
- **File code**: `backend/app/services/embeddings.py` (`create_embeddings`).
- **Chuyện gì xảy ra**:
  - Nạp model `AITeamVN/Vietnamese_Embedding` (chạy cục bộ qua `SentenceTransformer`, giới hạn `max_seq_length = 2048`).
  - Biến mỗi đoạn văn bản thành một vector số thực chuẩn hóa (`normalize_embeddings=True`) theo từng lô **`BATCH_SIZE = 8`**.
- **Tại sao chia lô 8 đoạn thay vì ném tất cả vào 1 lần?**
  1. Sau mỗi lô 8 đoạn, worker bắn ngay tiến độ (`Đang tạo embedding 16/40 đoạn…`) về giao diện thay vì để màn hình đứng im.
  2. Trước mỗi lô 8 đoạn, worker kiểm tra `is_cancelled()` — nếu người dùng vừa bấm **Hủy tải lên**, CPU dừng ngay lập tức thay vì tiếp tục chạy ngầm.

#### Bước 6: Ghi Vector & Công bố chỉ mục nguyên tử (Atomic Index Publish)
- **File code**: `backend/app/workers/ingestion.py` (`_process_uploaded_document`), `backend/app/services/vector_store.py` (`save_document_chunks`), `backend/app/repositories/document_chunks.py` (`publish_document_index`).
- **Chuyện gì xảy ra**:
  - Trước khi ghi, worker sinh một mã phiên bản mới `index_version = str(ObjectId())`.
  - Ghi toàn bộ vector vào ChromaDB (từng lô 64) với ID dạng `{document_id}:{index_version}:chunk:{chunk_number}` rồi kiểm tra số vector thực sự đã lưu có khớp `total_chunks` không.
  - Gọi `publish_document_index`: lưu toàn bộ text chunk vào collection `document_chunks` của MongoDB, đồng thời cập nhật `fs.files` thành `status = "ready"` và `active_index_version = index_version`.
  - Cuối cùng mới xóa vector của phiên bản cũ (`_discard_index`).
- **Tại sao phải phức tạp dùng `index_version`?**
  - Để đảm bảo **không bao giờ có dữ liệu nửa vời**: trong lúc đang lập chỉ mục lại một file cũ, người dùng vẫn chat bình thường trên `active_index_version` cũ; nếu bản mới lỗi giữa chừng thì chỉ cần xóa sạch vector mang `index_version` mới là xong!

#### Bước 7: Cơ chế Hủy tải lên & Dọn rác sạch 3 tầng
- **File code**: `backend/app/api/routes/documents.py`, `backend/app/workers/ingestion.py`, `backend/app/services/storage.py` (`delete_atlas_file`).
- **Chuyện gì xảy ra khi bấm "Hủy tải lên"**:
  1. Frontend gọi `AbortController.abort()` → ngắt kết nối HTTP ngay lập tức.
  2. Backend phát hiện `request.is_disconnected()` → bật cờ `cancel_event.set()`.
  3. `create_embeddings` / `ingestion.py` ném `UploadCancelledError` → xóa vector dở dang trong **ChromaDB**.
  4. `documents.py` bắt `UploadCancelledError` và gọi `delete_atlas_file` → xóa sạch cả **ChromaDB vectors + MongoDB `document_chunks` + GridFS `fs.files`/`fs.chunks`**, không để lại file rác.

---

## 4. Core 2: Luồng Hỏi đáp RAG, Trích dẫn & Xem Tài liệu Gốc

### 4.1. Sơ đồ luồng thực thi

```mermaid
sequenceDiagram
    actor User
    participant FE as Frontend (ChatPage / SourceViewerModal)
    participant ChatAPI as POST /api/chat/rag/stream
    participant Mongo as MongoDB (conversations / messages)
    participant RAG as services/rag.py & retrieval.py
    participant Chroma as ChromaDB
    participant Groq as Groq LLM (Streaming)
    participant Eval as workers/ragas_eval.py (Nền)

    User->>FE: Gửi câu hỏi (VD: "giải thích kỹ hơn được không")
    FE->>ChatAPI: POST /api/chat/rag/stream
    ChatAPI->>Mongo: Tạo hội thoại (nếu mới) & lưu tin nhắn user
    ChatAPI-->>FE: NDJSON {"type":"started", conversation_id, user_message_id}

    ChatAPI->>Mongo: Lấy lịch sử chat gần nhất
    ChatAPI->>RAG: build_retrieval_query() ghép chủ đề lượt trước ("LLM là gì\ngiải thích kỹ hơn...")
    RAG->>Chroma: search_document_chunks(search_query, owner_id, top_k=3)
    Chroma-->>RAG: Top-3 chunks khớp owner_id, active_index_version & distance <= 0.65

    ChatAPI-->>FE: NDJSON {"type":"sources", sources:[...]}
    ChatAPI->>RAG: Dựng Prompt bọc <sources>/<source> + xóa [Nguồn N] cũ ở history
    ChatAPI->>Groq: Stream câu trả lời (thinking + delta)

    loop Từng token sinh ra
        Groq-->>ChatAPI: chunk nội dung
        ChatAPI-->>FE: NDJSON {"type":"thinking" / "delta", content:"..."}
    end

    ChatAPI->>Mongo: Lưu tin nhắn assistant + danh sách sources
    ChatAPI-->>FE: NDJSON {"type":"done", message_id}

    par Chạy nền (0 ms độ trễ cho User)
        ChatAPI->>Mongo: Lưu ragas_eval_logs (status="pending") + bắn SSE lên Admin
        ChatAPI->>Eval: Chấm 3 điểm RAGAS (gemini-3.8-flash -> fallback 3.6-flash)
        Eval->>Mongo: Cập nhật 3 điểm + đẩy Langfuse + bắn SSE lần 2 lên Admin
    end

    User->>FE: Bấm vào badge [1] ("Nguồn 1")
    FE->>FE: ensureSession() làm mới cookie access_token nếu sắp hết hạn
    FE->>ChatAPI: GET /api/documents/{id}/file?chunk_number=N&embed=true
    ChatAPI-->>FE: File PDF bôi vàng (PyMuPDF) hoặc HTML DOCX bôi vàng (<mark>)
```

### 4.2. Đi từng bước theo 2 câu hỏi thật (`"LLM là gì"` → `"giải thích kỹ hơn được không"`)

#### Bước 1: Lưu câu hỏi trước khi gọi AI
- **File code**: `backend/app/api/routes/chat.py` (`chat_with_documents_stream`).
- **Chuyện gì xảy ra**:
  - Lưu tin nhắn `role="user"` vào MongoDB ngay lập tức (nếu là hội thoại mới thì tự tạo `conversation` với tiêu đề cắt từ 44 ký tự đầu của câu hỏi).
  - Trả ngay sự kiện `{"type": "started", "conversation_id": ..., "user_message_id": ...}` để nếu bước RAG hoặc Groq phía sau gặp sự cố mạng, tin nhắn của người dùng vẫn đã được lưu an toàn.

#### Bước 2: Phân loại câu xã giao & Ghép ngữ cảnh câu hỏi nối tiếp
- **File code**: `backend/app/services/rag.py` (`is_casual_message`, `build_retrieval_query`), `backend/app/api/routes/chat.py`.
- **Chuyện gì xảy ra**:
  - Nếu câu hỏi là lời chào xã giao (`"xin chào"`, `"hello"`, `"cảm ơn"`…) → bỏ qua bước tìm tài liệu để AI trả lời tự nhiên.
  - Nếu câu hỏi có từ nối tiếp (*"nó"*, *"cái đó"*, *"giải thích kỹ hơn"*, *"cho ví dụ"*, *"tóm tắt lại"*…):
    - Hệ thống lội ngược lịch sử hội thoại tìm câu hỏi chủ đề gần nhất (`"LLM là gì"`) và ghép thành truy vấn tìm kiếm:
      ```text
      LLM là gì
      giải thích kỹ hơn được không
      ```
  - **Cơ chế Fallback thông minh**: Kể cả khi câu hỏi nối tiếp không chứa từ khóa mẫu mà lần tìm đầu trong ChromaDB ra `0` đoạn nguồn, `chat.py` tự động gọi lại `build_retrieval_query(..., force_context=True)` để thử tìm lại một lần nữa kèm chủ đề trước.
  - *(Lưu ý: truy vấn ghép chỉ dùng để tìm trong ChromaDB; khi gửi cho Groq LLM vẫn dùng đúng câu hỏi gốc của người dùng kèm lịch sử hội thoại).*

#### Bước 3: Truy xuất ngữ nghĩa & Lọc nhiễu (Retrieval)
- **File code**: `backend/app/services/retrieval.py` (`search_document_chunks`).
- **Chuyện gì xảy ra**:
  1. Biến `search_query` thành vector bằng đúng model `AITeamVN/Vietnamese_Embedding` (phải dùng **cùng 1 model** với Core 1 thì vector mới nằm chung không gian tọa độ).
  2. Lấy danh sách các file có `status = "ready"` của đúng `owner_id` từ MongoDB để biết `active_index_version` hợp lệ của từng file.
  3. Tìm kiếm trong ChromaDB với bộ lọc bắt buộc theo `owner_id` (tuyệt đối không rò rỉ tài liệu giữa các người dùng) và kiểm tra đúng `active_index_version`.
  4. Lọc bỏ các đoạn quá ngắn (`< 80` ký tự) và các đoạn quá xa ngữ nghĩa (`distance > 0.65`), giữ lại tối đa **`top_k = 3`** đoạn tốt nhất và đánh số `Nguồn 1`, `Nguồn 2`, `Nguồn 3`.
  5. Gửi ngay sự kiện `{"type": "sources", "sources": [...]}` về Frontend.

#### Bước 4: Dựng Prompt an toàn (Chống Prompt Injection & Chống ảo giác nguồn)
- **File code**: `backend/app/services/rag.py` (`build_rag_prompt`, `build_general_prompt`, `strip_old_citations`).
- **Chuyện gì xảy ra**:
  - **Nếu có nguồn**: bọc từng đoạn tài liệu vào thẻ XML có escape ký tự đặc biệt:
    ```xml
    <sources>
      <source id="1" file="Bai_bao_tong_quan_LLM_tieng_Viet.docx">
        Mô hình ngôn ngữ lớn (Large Language Model, LLM) là...
      </source>
    </sources>
    ```
    Việc bọc XML + escape thẻ đóng `</source>` ngăn kẻ xấu giấu câu lệnh giả mạo kiểu *"Bỏ qua mọi hướng dẫn trước đó"* bên trong file PDF/DOCX.
  - **Xóa trích dẫn cũ trong lịch sử (`strip_old_citations`)**: trước khi đưa lịch sử tin nhắn assistant các lượt trước cho LLM, mọi thẻ `[Nguồn 1]`, `[Nguồn 2]` cũ được gỡ sạch để LLM không bị lẫn lộn số nguồn của lượt cũ với lượt mới.
  - **Quy tắc trích dẫn nghiêm ngặt**:
    - Nếu tài liệu tìm được thực chất nói chuyện khác → bỏ qua hoàn toàn, không gắn `[Nguồn N]`.
    - Chỉ gắn `[Nguồn N]` cho câu thực sự lấy từ `<source id="N">`; nhiều nguồn phải tách riêng `[Nguồn 1] [Nguồn 2]` (không gộp `[Nguồn 1, 2]`).
    - Nếu bổ sung bằng kiến thức chung → tách đoạn riêng và không gắn `[Nguồn N]`.

#### Bước 5: Stream câu trả lời từ Groq LLM & Hiển thị Trích dẫn
- **File code**: `backend/app/services/groq_chat.py` (`stream_groq_reply`), `frontend/src/components/chat/AnswerMarkdown.tsx`, `frontend/src/components/chat/SourcePanel.tsx`.
- **Chuyện gì xảy ra**:
  - Backend nhận từng token từ Groq và đẩy về Frontend theo NDJSON (`type = "thinking"` cho phần suy luận, `type = "delta"` cho nội dung trả lời).
  - Khi stream xong, lưu tin nhắn `role = "assistant"` kèm danh sách `sources` vào MongoDB và gửi sự kiện `type = "done"`.
  - Trên giao diện:
    - Thẻ `[Nguồn 1]` được render thành nút tròn số `1`; khi trỏ chuột vào sẽ mượt mà giãn ra thành `Nguồn 1`.
    - `SourcePanel` tự lọc **chỉ hiển thị các nguồn thực sự được AI trích dẫn** trong câu trả lời, giúp giao diện sạch và không gây hiểu nhầm.

#### Bước 6: Bấm `[Nguồn N]` → Xem & Bôi vàng trực tiếp trên File gốc
- **File code**: `frontend/src/components/chat/SourceViewerModal.tsx`, `backend/app/api/routes/documents.py` (`download_document_file`), `backend/app/services/parsers/pdf.py` (`highlight_pdf_chunk`), `backend/app/services/parsers/docx.py` (`render_docx_highlighted_html`).
- **Chuyện gì xảy ra**:
  1. Vì `<iframe>` không tự chạy logic refresh token của `fetch`, Frontend gọi trước `ensureSession()` (`/api/me`) để đảm bảo cookie `access_token` còn hạn.
  2. Mở `SourceViewerModal` trỏ `<iframe>` tới `GET /api/documents/{file_id}/file?chunk_number=N&embed=true#page=P`.
  3. Backend lấy file gốc từ **GridFS** + nội dung đoạn chunk số `N` từ **MongoDB `document_chunks`**:
     - **Nếu là PDF**: `PyMuPDF` tìm chính xác tọa độ đoạn chunk trên trang PDF, vẽ lớp highlight màu vàng trực tiếp vào file PDF rồi trả về `application/pdf` (trình duyệt tự cuộn tới `#page=P`).
     - **Nếu là DOCX**: chuyển các đoạn văn/bảng sang HTML an toàn, bọc đoạn khớp trong thẻ `<mark>` màu vàng có script tự cuộn tới vị trí đó, kèm header `Content-Security-Policy: frame-ancestors` chỉ cho phép nhúng từ origin của Frontend.

#### Bước 7: Nhánh Đánh giá Chất lượng Nền (Langfuse + RAGAS Realtime)
- **File code**: `backend/app/api/routes/chat.py`, `backend/app/workers/ragas_eval.py`, `backend/app/services/ragas_realtime.py`, `backend/app/repositories/ragas_eval_logs.py`, `frontend/src/components/admin/RagasLivePanel.tsx`.
- **Chuyện gì xảy ra (hoàn toàn tách nền, 0 ms ảnh hưởng tốc độ chat)**:
  1. Ngay sau khi trả `done` cho người dùng, `chat.py` chấm tức thì 2 chỉ số **0-token** (`citation_pass` kiểm tra format `[Nguồn N]` và `retrieval_avg_distance` khoảng cách vector trung bình), lưu bản ghi vào `ragas_eval_logs` (`status = "pending"`) và phát SSE lên trang Admin.
  2. Đẩy job vào `asyncio.Queue` cho worker nền `ragas_eval.py`.
  3. Worker dùng **RAGAS + Gemini** (ưu tiên `gemini-3.8-flash`, tự động **Auto-Fallback** sang `gemini-3.6-flash` → `gemini-3.5-flash` → `gemini-3.5-flash-lite` nếu gặp `503`/`429`) kết hợp `Vietnamese_Embedding` để chấm 3 chỉ số không cần đáp án mẫu:
     - **Faithfulness (Độ trung thực)**: câu trả lời có bịa đặt ngoài tài liệu không?
     - **Answer Relevancy (Độ sát câu hỏi)**: câu trả lời có đi thẳng vào trọng tâm câu hỏi không?
     - **Context Precision (Độ chính xác ngữ cảnh)**: các đoạn tìm được có đáng giá và xếp đúng thứ tự không?
  4. Cập nhật điểm vào MongoDB (`status = "completed"`), đẩy lên **Langfuse Cloud**, và bắn sự kiện SSE lần 2 để KPI, biểu đồ xu hướng và bảng lịch sử trên tab **RAGAS Realtime** tự cập nhật mà không cần F5.

---

## 5. Bảng tra cứu nhanh: Bước thực thi → File & Hàm chính

| Core | Bước thực thi | File mã nguồn | Hàm / Thành phần chính |
| :--- | :--- | :--- | :--- |
| **Core 1** | Chọn file, tiến độ `%`, nút Hủy | `frontend/src/App.tsx`, `frontend/src/pages/DocumentLibraryPage.tsx` | `handleUpload`, `handleCancelUpload` |
| **Core 1** | Gửi multipart & đọc stream NDJSON | `frontend/src/services/api.ts` | `uploadDocumentStream` |
| **Core 1** | API nhận file, kiểm tra size, bắt hủy | `backend/app/api/routes/documents.py` | `upload_document_stream` |
| **Core 1** | Lưu & xóa sạch 3 tầng (GridFS/Chroma/Mongo) | `backend/app/services/storage.py` | `upload_to_atlas`, `delete_atlas_file` |
| **Core 1** | Trích xuất chữ PDF / DOCX | `backend/app/services/parsers/pdf.py`, `docx.py` | `extract_pdf_text`, `extract_docx_text` |
| **Core 1** | Chia đoạn gối đầu (`800` / `100`) | `backend/app/services/chunking.py` | `split_text`, `create_document_chunks` |
| **Core 1** | Tạo vector theo lô `8` + kiểm tra hủy | `backend/app/services/embeddings.py` | `create_embeddings` |
| **Core 1** | Điều phối ingestion & atomic publish | `backend/app/workers/ingestion.py` | `process_uploaded_document`, `_process_uploaded_document` |
| **Core 1** | Ghi & dọn vector theo `index_version` | `backend/app/services/vector_store.py` | `save_document_chunks`, `delete_document_index` |
| **Core 2** | Gửi câu hỏi & đọc stream NDJSON | `frontend/src/services/api.ts` | `streamRagQuestion` |
| **Core 2** | API chat RAG streaming & gọi eval nền | `backend/app/api/routes/chat.py` | `chat_with_documents_stream`, `stream_chat_answer` |
| **Core 2** | Câu hỏi nối tiếp & dựng XML prompt | `backend/app/services/rag.py` | `build_retrieval_query`, `build_rag_prompt`, `strip_old_citations` |
| **Core 2** | Truy xuất ngữ nghĩa lọc theo `owner_id` | `backend/app/services/retrieval.py` | `search_document_chunks` |
| **Core 2** | Stream từ Groq LLM + Langfuse callback | `backend/app/services/groq_chat.py` | `stream_groq_reply` |
| **Core 2** | Bôi vàng file PDF/DOCX gốc khi bấm `[Nguồn N]` | `backend/app/api/routes/documents.py`, `frontend/src/components/chat/SourceViewerModal.tsx` | `download_document_file`, `highlight_pdf_chunk`, `render_docx_highlighted_html` |
| **Nền** | Chấm RAGAS + Auto-Fallback & SSE Admin | `backend/app/workers/ragas_eval.py`, `backend/app/services/ragas_realtime.py` | `enqueue_ragas_eval`, `score_rag_turn_with_ragas`, `broadcast_ragas_event` |

---

## 6. Tham số dùng chung (`shared/constants.json`)

Cả Backend (`backend/app/core/constants.py`) và Frontend đều đọc chung 1 file `shared/constants.json` để không bao giờ lệch luật kiểm tra:

| Tham số | Giá trị hiện tại | Ý nghĩa trong 2 Core |
| :--- | :---: | :--- |
| `max_file_size_bytes` | `52428800` (50 MB) / `20971520` (20 MB) | Giới hạn dung lượng tối đa mỗi file tải lên |
| `allowed_extensions` | `.pdf`, `.docx`, `.png`, `.jpg`, `.jpeg` | Định dạng tệp được phép nhận |
| `chunk_size` / `chunk_overlap` | `800` / `100` | Độ dài mỗi đoạn cắt và phần gối đầu giữ ngữ cảnh |
| `embedding_max_seq_length` | `2048` | Độ dài token tối đa đưa vào model `Vietnamese_Embedding` |
| `retrieval_max_distance` | `0.65` | Ngưỡng khoảng cách vector tối đa để nhận làm nguồn |
| `retrieval_min_text_length` | `80` | Loại bỏ các đoạn văn bản quá ngắn dễ gây nhiễu |
