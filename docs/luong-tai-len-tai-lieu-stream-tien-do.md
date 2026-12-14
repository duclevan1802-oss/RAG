# Luồng tải lên tài liệu & hiển thị tiến độ theo thời gian thực (NDJSON Stream)

Tài liệu này giải thích chi tiết luồng thực thi từ **Frontend → Backend → Embedding/ChromaDB/MongoDB → Frontend** và phân tích từng đoạn code đã dùng cho tính năng:
- Tải tài liệu trực tiếp từ nút đính kèm `📎` trong khung Chat hoặc trang **Kho tài liệu (`Documents`)**.
- Hiển thị `%` hoàn thành thật theo từng bước xử lý: **Lưu file → Chia đoạn (Chunking) → Tạo vector (Embedding theo batch) → Lưu chỉ mục → Hoàn tất**.

---

## 1. Sơ đồ luồng thực thi tổng quan

```mermaid
sequenceDiagram
    participant U as Người dùng (Chat / Documents)
    participant C as ChatComposer / UploadZone
    participant A as App.tsx (handleUpload)
    participant API as frontend/src/services/api.ts
    participant R as FastAPI (/api/documents/stream)
    participant I as workers/ingestion.py
    participant E as services/embeddings.py

    U->>C: Chọn tệp PDF / DOCX
    C->>C: Kiểm tra đuôi tệp & dung lượng (shared/constants.json)
    C->>A: Gọi onUploadFiles(validFiles) -> handleUpload(files)
    A->>API: uploadDocumentStream(file, onProgress)
    API->>R: POST /api/documents/stream (multipart/form-data + cookie)
    R->>R: Kiểm tra đuôi tệp, không rỗng, <= MAX_FILE_SIZE
    R-->>API: Event {"type":"progress","stage":"uploading","percent":10}
    R->>R: Lưu file gốc lên GridFS (upload_to_atlas)
    R->>I: process_uploaded_document(..., on_progress)
    I-->>R: stage="chunking", percent=15 -> 25, total=N
    R-->>API: NDJSON line -> onProgress -> cập nhật thanh %
    I->>E: create_embeddings(texts, on_progress)
    loop Mỗi batch 8 đoạn (BATCH_SIZE)
        E->>E: model.encode(batch)
        E-->>I: on_progress(completed, total)
        I-->>R: stage="embedding", percent=25..85, completed, total
        R-->>API: NDJSON line -> onProgress -> cập nhật thanh %
    end
    I-->>R: stage="indexing", percent=90
    I->>I: Lưu ChromaDB + MongoDB document_chunks + publish
    I-->>R: stage="ready", percent=100
    R-->>API: Event {"type":"done","document":{...}}
    API-->>A: Trả DocumentResponse đã hoàn tất
    A->>A: Thêm file vào đầu documentList, tắt thanh tiến độ
```

---

## 2. Giải thích chi tiết từng file & đoạn code ở Backend

### 2.1. Báo tiến độ theo từng batch ở `backend/app/services/embeddings.py`

```python
def create_embeddings(
    texts: list[str],
    on_progress: Callable[[int, int], None] | None = None,
) -> list[list[float]]:
    if not texts:
        return []

    model = get_embedding_model()
    total = len(texts)

    if on_progress is None:
        vectors = model.encode(
            texts,
            batch_size=BATCH_SIZE,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        return vectors.tolist()

    all_vectors: list[list[float]] = []
    for start in range(0, total, BATCH_SIZE):
        batch = texts[start:start + BATCH_SIZE]
        vectors = model.encode(
            batch,
            batch_size=BATCH_SIZE,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        all_vectors.extend(vectors.tolist())
        on_progress(min(start + len(batch), total), total)

    return all_vectors
```

**Giải thích luồng chạy:**
- `on_progress` là một hàm callback tùy chọn (mặc định `None`).
- **Nếu `on_progress is None`** (ví dụ khi tìm kiếm câu hỏi RAG hay gọi API cũ `POST /api/documents`): chạy nguyên `model.encode(texts, ...)` như cũ, không ảnh hưởng các luồng khác.
- **Nếu có `on_progress`**: vòng lặp `for start in range(0, total, BATCH_SIZE)` chia danh sách đoạn văn bản thành từng lô `8` đoạn (`BATCH_SIZE = 8`).
  - Mỗi lần `model.encode(batch, ...)` xong 1 lô, nối kết quả vào `all_vectors` rồi gọi `on_progress(completed, total)` (ví dụ `8/40`, `16/40`, `24/40`...).
  - Nhờ vậy backend có tiến độ thật sau mỗi batch thay vì phải đợi toàn bộ tài liệu chạy xong.

---

### 2.2. Phát các mốc tiến độ trong pipeline ở `backend/app/workers/ingestion.py`

```python
def _process_uploaded_document(
    document: DocumentResponse,
    content: bytes,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> DocumentResponse:
    def report(payload: dict[str, Any]) -> None:
        if on_progress is not None:
            on_progress(payload)
    ...
    try:
        report({"stage": "chunking", "percent": 15})
        chunked = _chunk_uploaded_document(document, content)
        total_chunks = len(chunked.chunks)
        report({"stage": "chunking", "percent": 25, "total": total_chunks})

        def handle_embedding_progress(completed: int, total: int) -> None:
            percent = 25 + int(60 * completed / max(total, 1))
            report({
                "stage": "embedding",
                "percent": min(percent, 85),
                "completed": completed,
                "total": total,
            })

        embeddings = create_embeddings(
            [chunk.text for chunk in chunked.chunks],
            on_progress=handle_embedding_progress if on_progress is not None else None,
        )
        storing_vectors = True
        report({"stage": "indexing", "percent": 90, "total": total_chunks})
        count = save_document_chunks(...)
        ...
        ready = publish_document_index(document, chunked, index_version)
        report({"stage": "ready", "percent": 100, "total": total_chunks})
```

**Giải thích cách tính `%` và vai trò từng mốc:**
1. **`15%` (`chunking`)**: Bắt đầu đọc file PDF/DOCX và cắt đoạn.
2. **`25%` (`chunking` + `total`)**: Đã cắt xong `total_chunks` đoạn, chuẩn bị tạo embedding.
3. **`25% → 85%` (`embedding`)**: Dành biên độ `60%` cho phần nặng nhất là embedding. Công thức `25 + int(60 * completed / max(total, 1))` quy đổi số đoạn đã embed thành phần trăm thực tế, đồng thời gửi kèm `completed` và `total` để UI hiện `(24/40 đoạn)`.
4. **`90%` (`indexing`)**: Bắt đầu ghi vector vào ChromaDB và lưu metadata/chunks vào MongoDB.
5. **`100%` (`ready`)**: Đã công bố chỉ mục mới thành công.

---

### 2.3. Endpoint stream NDJSON ở `backend/app/api/routes/documents.py`

```python
@router.post("/stream")
async def upload_document_stream(
    owner_id: CurrentOwnerId,
    file: UploadFile = File(...),
) -> StreamingResponse:
    # 1. Kiểm tra file trước khi mở stream (lỗi 415/400/413 trả JSON ngay)
    ...
    async def generate() -> AsyncIterator[str]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

        def push(event: dict[str, Any] | None) -> None:
            loop.call_soon_threadsafe(queue.put_nowait, event)

        def run_pipeline() -> None:
            try:
                push({"type": "progress", "stage": "uploading", "percent": 10})
                document = upload_to_atlas(filename, content, owner_id)
                processed = process_uploaded_document(
                    document=document,
                    content=content,
                    on_progress=lambda payload: push({"type": "progress", **payload}),
                )
                push({"type": "done", "document": processed.model_dump(mode="json")})
            except ...:
                push({"type": "error", "code": "...", "detail": "..."})
            finally:
                push(None)

        worker = asyncio.create_task(asyncio.to_thread(run_pipeline))
        try:
            while True:
                event = await queue.get()
                if event is None:
                    break
                yield json.dumps(event, ensure_ascii=False) + "\n"
        finally:
            await worker

    return StreamingResponse(
        generate(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
```

**Vì sao phải dùng `asyncio.Queue` + `asyncio.to_thread` + `call_soon_threadsafe`?**
- Các hàm `upload_to_atlas`, `extract_pdf_text`, `model.encode` là **code đồng bộ (blocking CPU/IO)**. Nếu chạy trực tiếp trên event loop của FastAPI, server sẽ bị treo toàn bộ các request khác và không gửi từng dòng stream ra trình duyệt kịp thời.
- `asyncio.to_thread(run_pipeline)` đẩy toàn bộ pipeline nặng sang **worker thread** riêng.
- Mỗi khi có tiến độ mới trong worker thread, `push(...)` gọi `loop.call_soon_threadsafe(queue.put_nowait, event)` để đẩy sự kiện an toàn giữa các luồng vào `asyncio.Queue`.
- Hàm `generate()` ở event loop chính chỉ việc `await queue.get()` và `yield` ngay từng dòng JSON kết thúc bằng `\n` (định dạng **NDJSON**). Khi `run_pipeline` xong (hoặc gặp lỗi), `finally` đẩy `None` để kết thúc vòng lặp và đóng stream.

---

## 3. Giải thích chi tiết từng file & đoạn code ở Frontend

### 3.1. Đọc luồng NDJSON ở `frontend/src/services/api.ts`

```ts
export async function uploadDocumentStream(
  file: File,
  onProgress: (event: DocumentUploadProgressEvent) => void,
): Promise<Document> {
  const formData = new FormData();
  formData.append('file', file);

  const response = await fetchProtectedApi('/api/documents/stream', {
    method: 'POST',
    body: formData,
  });
  ...
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let uploaded: Document | null = null;

  function handleLine(line: string) {
    if (!line.trim()) return;
    const event = JSON.parse(line) as DocumentStreamEvent;
    if (event.type === 'progress') {
      onProgress({ ... });
    } else if (event.type === 'done') {
      uploaded = { ... };
    } else if (event.type === 'error') {
      throw new Error(resolveErrorMessage(...));
    }
  }
  ...
```

**Giải thích luồng chạy:**
1. Dùng `fetchProtectedApi` để tự đính kèm HttpOnly cookie và tự làm mới phiên nếu gặp `401`.
2. Nếu file sai định dạng/quá dung lượng (`415`/`400`/`413`), `!response.ok` bắt lỗi ngay và ném thông báo đã dịch theo mã lỗi.
3. Khi nhận luồng `200`, đọc từng mảnh byte qua `response.body.getReader()` và ghép chuỗi UTF-8 an toàn bằng `decoder.decode(value, { stream: true })`.
4. Cắt theo ký tự xuống dòng `\n`, giữ lại dòng cuối chưa hoàn chỉnh trong `buffer = lines.pop() ?? ''`.
5. Mỗi dòng JSON hoàn chỉnh được `handleLine` phân loại:
   - `progress` → gọi `onProgress(...)` để `App.tsx` cập nhật UI ngay lập tức.
   - `done` → lưu `Document` cuối cùng để trả về cho `handleUpload`.
   - `error` → ném lỗi kèm mã dịch i18n.

---

### 3.2. Cập nhật state và render thanh tiến độ ở `frontend/src/App.tsx`

- **State mới:** `uploadProgress` lưu `{ filename, fileIndex, totalFiles, stage, percent, completed, total }`.
- **Trong `handleUpload(files)`:**
  - Lặp qua từng file được chọn.
  - Gọi `uploadDocumentStream(file, progress => setUploadProgress(...))`. Mỗi lần backend gửi 1 event tiến độ, `setUploadProgress` kích hoạt re-render đúng thanh tiến độ trong `.workspace-notices`.
  - Khi nhận `uploadedFile` từ event `done`, chèn vào đầu `documentList` (nếu danh sách đã tải) và dọn `uploadProgress = null` trong `finally`.
- **Hiển thị UI:**
  - Dùng `role="progressbar"` với `aria-valuemin={0}`, `aria-valuemax={100}`, `aria-valuenow={percent}` để hỗ trợ trình đọc màn hình.
  - Thanh `.upload-progress-fill` co giãn mượt bằng `style={{ width: `${percent}%` }}` kết hợp `transition: width .22s ease` trong `styles.css`.
  - Nhãn giai đoạn được lấy tự động theo ngôn ngữ đang chọn (`vi.json` / `en.json`).

---

### 3.3. Bật nút đính kèm `📎` trong `frontend/src/components/chat/ChatComposer.tsx`

- `App.tsx` truyền `onUploadFiles={handleUpload}` và `uploading={uploading}` qua `ChatPage.tsx` xuống `ChatComposer.tsx`.
- Khi bấm nút `📎`, kích hoạt `<input type="file" hidden multiple accept={constants.allowed_extensions.join(',')} />`.
- Hàm `selectFiles` kiểm tra phần mở rộng và giới hạn dung lượng từ `shared/constants.json`:
  - File không hợp lệ → hiện lỗi ngay dưới ô nhập.
  - File hợp lệ → gọi `onUploadFiles(validFiles)` để chạy đúng luồng stream tiến độ nêu trên.
- Trong lúc `uploading === true`, nút `📎` tự động `disabled` để tránh gửi chồng nhiều lượt tải cùng lúc.
