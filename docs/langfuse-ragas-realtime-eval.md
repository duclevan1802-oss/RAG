# Báo cáo kỹ thuật: Hệ thống Langfuse + RAGAS Realtime Eval (`gemini-3.8-flash`)

> Cập nhật: 2026-12-16 · Dự án: **VIT AI** (`c:\VIT AI`) · Môi trường: `Python 3.14.10` (`uv`)

Tài liệu này báo cáo đầy đủ **công nghệ đã dùng**, **cách cài đặt & biên dịch (compile)**, **luồng hoạt động realtime**, và **giải thích chi tiết từng file / đoạn code** vừa triển khai (sau khi đã dọn sạch toàn bộ phần Eval tự viết cũ).

---

## 1. Công nghệ sử dụng (Tech Stack & Phiên bản thực tế)

| Thành phần | Công nghệ / Thư viện | Phiên bản cài thực tế | Vai trò trong hệ thống |
| --- | --- | --- | --- |
| **Observability & Dashboard** | `langfuse` (SDK v5, nền OpenTelemetry) | `5.3.0` | Ghi lại **Realtime Trace** cho từng lượt chat (câu hỏi, đoạn chunk + `distance`, prompt, câu trả lời, số token, độ trễ), lưu & hiển thị biểu đồ điểm đánh giá |
| **RAG Evaluation Framework** | `ragas` (API mới `ragas.metrics.collections`) | `0.4.4` | Tính 3 chỉ số chuẩn công nghiệp không cần đáp án mẫu (*Reference-Free*): `Faithfulness`, `AnswerRelevancy`, `ContextPrecisionWithoutReference` |
| **Model chấm điểm (Judge)** | `google-genai` + `langchain-google-genai` (`gemini-3.8-flash`) | `3.10.0` / `4.6.0` | Model dùng **riêng cho RAGAS**, tách hoàn toàn hạn mức TPM với Groq và tránh thiên vị tự chấm chính mình (*Self-Bias*) |
| **Structured Output cho RAGAS** | `instructor` + `jsonref` (qua `ragas.llms.llm_factory`) | `1.18.0` / `1.1.0` | Ép Gemini trả JSON đúng cấu trúc Pydantic cho từng metric RAGAS (`jsonref` bắt buộc cho Gemini structured output) |
| **Lưu & đẩy điểm lên Admin** | MongoDB (`ragas_eval_logs`) + SSE (`text/event-stream`) | `PyMongo` / `FastAPI` | Lưu lịch sử điểm RAGAS, tính KPI/cảnh báo và đẩy realtime lên tab **RAGAS Realtime** trong `AdminPage` mà không cần F5 |
| **Embedding cho RAGAS** | `sentence-transformers` (`AITeamVN/Vietnamese_Embedding`) | `6.3.0` | Tái sử dụng trực tiếp model embedding tiếng Việt của VIT AI qua adapter `BaseRagasEmbedding` → **không cần OpenAI API Key** |
| **Model trả lời Chat** | `langchain-groq` (`openai/gpt-oss-20b`) | `1.2.1` | Sinh câu trả lời streaming cho người dùng, gắn `CallbackHandler` của Langfuse |
| **Hàng đợi chạy nền** | Python `asyncio.Queue` + FastAPI `lifespan` | Built-in (`Python 3.14`) | Chạy RAGAS bất đồng bộ phía sau (non-blocking), không làm chậm dù chỉ 1ms lúc user đang chat |

---

## 2. Cách cài đặt, biên dịch (Compile) & Kiểm thử

### 2.1. Cài đặt thư viện trên `Python 3.14.10` bằng `uv`
```powershell
cd "c:\VIT AI\backend"
uv pip install --python .\.venv\Scripts\python.exe --only-binary :all: langfuse ragas google-genai jsonref langchain-google-genai
```

**Vì sao phải dùng cờ `--only-binary :all:`?**
- Khi chạy `uv pip install` thường, `ragas==0.4.4` kéo theo `scikit-network==0.33.5` (chưa có file `.whl` dựng sẵn cho Windows Python 3.14 nên cố biên dịch mã Cython và báo lỗi thiếu *Microsoft C++ Build Tools*).
- Thêm `--only-binary :all:` giúp `uv` tự chọn bản wheel dựng sẵn (`scikit-network==0.12.1` cùng 43 gói còn lại) và cài xong trọn bộ trong ~1.5 giây, không cần cài Visual Studio Build Tools.
- Cả 3 gói chính đã được ghi vào [backend/requirements.txt](file:///c:/VIT%20AI/backend/requirements.txt).

### 2.2. Các bước biên dịch (Compile) & Kiểm thử đã chạy

| Bước | Lệnh đã chạy | Mục đích & Kết quả thực tế |
| --- | --- | --- |
| **1. Biên dịch catalog Babel** | `.\.venv\Scripts\pybabel.exe compile -d app\translations` | Biên dịch lại `messages.po` → `messages.mo` (VI & EN) sau khi xóa 4 mã lỗi `EVAL_*` cũ. **Kết quả:** Thành công cả `vi` và `en`. |
| **2. Biên dịch kiểm tra cú pháp Backend** | `.\.venv\Scripts\python.exe -m compileall -q app` | Biên dịch toàn bộ file `.py` trong `backend/app/` sang bytecode `.pyc` để đảm bảo 0 lỗi cú pháp. **Kết quả:** Exit code `0`. |
| **3. Kiểm thử tích hợp Python** | Chạy với `-W error::UserWarning` (ép mọi warning thành lỗi) | Kiểm tra: (a) OpenAPI sạch 23 endpoint, đã gỡ `/api/admin/evals*`; (b) chế độ no-op an toàn khi chưa điền key; (c) `check_realtime_citations`; (d) khởi tạo `RAGAS 0.4 + google-genai (gemini-3.8-flash)`; (e) worker nền xử lý job và đẩy đủ 3 điểm RAGAS sang `record_trace_score`. **Kết quả:** `LANGFUSE_RAGAS_REALTIME_OK, paths: 23`. |
| **4. Biên dịch & đóng gói Frontend** | `cd frontend; npm run build` (`tsc --noEmit && vite build`) | Kiểm tra TypeScript toàn bộ frontend và build bundle production sau khi xóa tab Eval cũ. **Kết quả:** Thành công (`328 modules`, 0 lỗi). |

---

## 3. Luồng hoạt động Realtime (End-to-End Flow)

```mermaid
sequenceDiagram
    participant U as Người dùng
    participant CHAT as FastAPI (chat.py)
    participant RET as ChromaDB / MongoDB
    participant GROQ as Groq (gpt-oss-20b)
    participant LF as Langfuse Dashboard
    participant W as RAGAS Worker + SSE Pub/Sub
    participant GEM as Gemini (3.8 -> 3.6 -> 3.5 Fallback)
    participant ADM as AdminPage (RagasLivePanel)

    U->>CHAT: POST /api/chat/rag/stream (câu hỏi)
    CHAT->>LF: 1. Mở Root Span "vit-ai-rag-chat" (trace_id, user_id, session_id)
    CHAT->>RET: 2. search_document_chunks(query, owner_id, 3)
    RET-->>CHAT: Trả về top-k chunks + distance
    CHAT->>LF: 3. Ghi Retriever Span "rag-retrieval" (query, chunks, distance)
    CHAT->>GROQ: 4. stream_groq(..., callbacks=[CallbackHandler(trace_id)])
    GROQ-->>U: Stream câu trả lời từng token
    GROQ-->>LF: Tự động ghi Generation (prompt, output, token, latency)
    CHAT-->>U: 5. Lưu MongoDB + gửi sự kiện "done" NGAY (0ms chờ chấm)

    CHAT->>LF: 6. Gắn 2 điểm 0-token tức thì: citation_pass & retrieval_avg_distance
    CHAT->>RET: 7a. Lưu bản ghi ban đầu vào ragas_eval_logs (status="pending")
    CHAT->>ADM: 7b. Bắn SSE lần 1 (broadcast_ragas_event) -> hiện ngay dòng "Đang chấm..."
    CHAT->>W: 7c. enqueue_ragas_eval(message_id, trace_id, question, contexts, answer)
    W->>GEM: 8. Chấm 3 metric RAGAS (tự fallback 3.6/3.5-flash nếu gặp 503/429)
    GEM-->>W: Điểm số 0.0..1.0 + used_model
    W->>LF: 9a. create_score(trace_id) gắn 3 điểm RAGAS lên đúng Trace
    W->>RET: 9b. Cập nhật ragas_eval_logs (status="completed", 3 điểm, used_model)
    W->>ADM: 9c. Bắn SSE lần 2 -> tự cập nhật KPI, biểu đồ SVG & bảng điểm
```

---

## 4. Giải thích chi tiết từng file & đoạn code đã viết

### 4.1. Cấu hình môi trường — [config.py](file:///c:/VIT%20AI/backend/app/core/config.py) & [.env.example](file:///c:/VIT%20AI/backend/.env.example)

Thêm 7 biến cấu hình vào `Settings` (Pydantic Settings):

```python
langfuse_public_key: str | None = None
langfuse_secret_key: SecretStr | None = None
langfuse_base_url: str = "https://cloud.langfuse.com"
gemini_api_key: SecretStr | None = None
ragas_model: str = "gemini-3.8-flash"
ragas_realtime_enabled: bool = True
ragas_realtime_sample_rate: float = 1.0
```

- **Ý nghĩa:** Các khóa bí mật (`langfuse_secret_key`, `gemini_api_key`) dùng kiểu `SecretStr` để không bị lộ ra log nếu in đối tượng `settings`. `ragas_realtime_sample_rate` (`0.0` đến `1.0`) cho phép giảm tỷ lệ chấm xuống `0.1–0.2` khi sau này đông người dùng.

---

### 4.2. Tầng Langfuse Observability — [observability.py](file:///c:/VIT%20AI/backend/app/core/observability.py)

Toàn bộ giao tiếp với Langfuse SDK v5 được gom vào 1 module duy nhất với nguyên tắc **Graceful Degradation** (chưa điền key hoặc mạng Langfuse lỗi thì tự bỏ qua êm ru, **không bao giờ làm hỏng chat**):

| Hàm | Đầu vào → Đầu ra | Giải thích cách hoạt động |
| --- | --- | --- |
| `is_langfuse_enabled()` | `() -> bool` | Trả `True` chỉ khi cả `LANGFUSE_PUBLIC_KEY` và `LANGFUSE_SECRET_KEY` đều có giá trị. |
| `get_langfuse_client()` | `() -> Langfuse \| None` | Dùng `@lru_cache(maxsize=1)` tạo duy nhất 1 `Langfuse` client cho toàn app. |
| `create_trace_id()` | `() -> str \| None` | Sinh `trace_id` duy nhất cho 1 lượt chat để mọi span (Retrieval, Groq) và điểm số (Citation, RAGAS) đều gắn đúng vào cùng 1 Trace. |
| `build_langchain_callback(trace_id)` | `str \| None -> CallbackHandler \| None` | Tạo `langfuse.langchain.CallbackHandler(public_key=..., trace_context={"trace_id": trace_id})` để `langchain-groq` tự gửi thông tin LLM generation. |
| `trace_rag_chat(...)` | Context manager `yield span` | Mở root span `vit-ai-rag-chat` (`as_type="chain"`) và dùng `propagate_attributes(user_id=..., session_id=..., tags=...)` để lọc Trace theo từng user / từng hội thoại trên Dashboard. |
| `record_retrieval_span(...)` | `trace_id, search_query, chunks, skipped_casual` | Ghi span con `rag-retrieval` (`as_type="retriever"`) lưu câu truy vấn và danh sách đoạn chunk + `distance`. |
| `record_trace_score(...)` | `trace_id, name, value, data_type, comment` | Gọi `client.create_score(...)` đẩy điểm số (`NUMERIC` hoặc `BOOLEAN`) lên đúng `trace_id` trên Langfuse. |
| `get_trace_url(trace_id)` | `str \| None -> str \| None` | Sinh URL mở thẳng trace trên Langfuse Cloud cho nút `Langfuse ↗` ở trang Admin. |
| `flush_langfuse()` | `() -> None` | Đẩy hết các trace còn trong bộ đệm RAM lên server Langfuse trước khi tắt backend. |

---

### 4.3. Bộ chấm RAGAS Realtime — [ragas_realtime.py](file:///c:/VIT%20AI/backend/app/services/ragas_realtime.py)

Chịu trách nhiệm 2 việc: kiểm tra trích dẫn tức thì (0 token) và chấm 3 metric chuẩn của RAGAS bằng `gemini-3.8-flash`.

1. **`check_realtime_citations(answer, max_source_num)`**:
   - Dùng 2 Regex kiểm tra trong < 0.1ms (miễn phí):
     - Có gộp nhiều nguồn trong cùng 1 ngoặc như `[Nguồn 1, 2]` không?
     - Có ghi số nguồn vượt quá số đoạn đã truy xuất (`N > max_source_num`) không?
   - Trả về `(True, None)` nếu hợp lệ, hoặc `(False, "lý do lỗi")` để gắn vào trường `comment` của score `citation_pass` trên Langfuse.

2. **`VietnameseRagasEmbeddings(BaseRagasEmbedding)`**:
   ```python
   class VietnameseRagasEmbeddings(BaseRagasEmbedding):
       def embed_text(self, text: str, **kwargs):
           return create_embeddings([text])[0]

       async def aembed_text(self, text: str, **kwargs):
           vectors = await run_in_threadpool(create_embeddings, [text])
           return vectors[0]
   ```
   - **Ý nghĩa:** Mặc định RAGAS đòi `OPENAI_API_KEY` để tính `AnswerRelevancy`. Lớp adapter này bọc chính `AITeamVN/Vietnamese_Embedding` của VIT AI (chạy qua `run_in_threadpool` để không chặn Event Loop) → **100% không cần OpenAI Key** và tính tương đồng tiếng Việt chính xác hơn.

3. **`_get_ragas_metrics()`**:
   ```python
   client = genai.Client(api_key=settings.gemini_api_key.get_secret_value().strip())
   evaluator_llm = llm_factory(
       model=settings.ragas_model,  # "gemini-3.8-flash"
       provider="google",
       client=client,
       temperature=0.0,
   )
   ```
   - Dùng API mới của `ragas==0.4.4` (`llm_factory` + `ragas.metrics.collections`) để khởi tạo 3 metric **Reference-Free**:
     - `Faithfulness`: tách câu trả lời thành từng mệnh đề nhỏ rồi đối chiếu với `retrieved_contexts` để bắt ảo giác.
     - `AnswerRelevancy`: sinh ngược câu hỏi từ câu trả lời rồi đo độ giống vector với câu hỏi gốc bằng `VietnameseRagasEmbeddings`.
     - `ContextPrecisionWithoutReference`: chấm độ sạch/nhiễu của các đoạn trong `retrieved_contexts`.

4. **`_run_metric_with_fallback(...)` & `score_rag_turn_with_ragas(...)` (Auto-Fallback Model)**:
   - Chuỗi model ưu tiên: `RAGAS_MODEL` (`gemini-3.8-flash`) → `gemini-3.6-flash` → `gemini-3.5-flash` → `gemini-3.5-flash-lite`.
   - Nếu model đang dùng gặp lỗi tạm thời phía Google (`503 UNAVAILABLE`, `429 RESOURCE_EXHAUSTED`, `404 NOT_FOUND`), hệ thống tự động chuyển ngay sang model kế tiếp và giữ model đang hoạt động tốt cho các metric còn lại của lượt đó.
   - Trả về `(scores, used_model)` (kẹp trong `[0.0, 1.0]`, làm tròn 4 chữ số thập phân) để lưu đúng tên model đã chấm thực tế lên MongoDB và Langfuse. Nếu cả 3 metric đều thất bại thì ném `RuntimeError` kèm nguyên nhân cụ thể để hiển thị trên trang Admin.

---

### 4.4. Background Worker & SSE Pub/Sub — [ragas_eval.py](file:///c:/VIT%20AI/backend/app/workers/ragas_eval.py)

- **`_queue = asyncio.Queue(maxsize=50)`**: hàng đợi giới hạn 50 job để bảo vệ RAM khi có đột biến lưu lượng.
- **SSE Pub/Sub (`_subscribers`)**:
  - `subscribe_ragas_events()` / `unsubscribe_ragas_events(sub)`: quản lý danh sách kết nối SSE từ trang Admin.
  - `broadcast_ragas_event(item)`: phát bản ghi `RagasEvalLogItem` (dạng JSON) tới mọi tab Admin đang mở ngay khi có lượt chat mới (`pending`) hoặc vừa chấm xong (`completed`/`failed`).
- **`start_ragas_worker()` / `stop_ragas_worker()`**: gọi trong `lifespan` của [main.py](file:///c:/VIT%20AI/backend/app/main.py#L43-L49). Khi tắt/reload server, `stop_ragas_worker()` gửi tín hiệu `None` tới mọi subscriber SSE để đóng kết nối ngay lập tức (tránh làm `uvicorn --reload` bị treo `Waiting for connections to close`).
- **`enqueue_ragas_eval(message_id, trace_id, question, contexts, answer)`**: đẩy job non-blocking (`put_nowait`, < 0.1ms) vào hàng đợi nền. Vẫn hoạt động chấm và lưu MongoDB/Admin kể cả khi chưa bật Langfuse.
- **`_worker_loop`**: lấy từng `RagasEvalJob`, gọi `score_rag_turn_with_ragas(...)`, đẩy 3 điểm lên Langfuse (nếu bật), cập nhật MongoDB `ragas_eval_logs` qua `update_ragas_eval_result(...)`, rồi gọi `broadcast_ragas_event(...)` để cập nhật Admin realtime.

---

### 4.5. Lưu MongoDB, Admin API & Giao diện `RagasLivePanel`

- **Schema & Repository**: [schemas/ragas_eval.py](file:///c:/VIT%20AI/backend/app/schemas/ragas_eval.py) & [repositories/ragas_eval_logs.py](file:///c:/VIT%20AI/backend/app/repositories/ragas_eval_logs.py) lưu lịch sử chấm vào collection `ragas_eval_logs` (index theo `message_id` và `created_at`) và tính KPI tổng hợp + đếm cảnh báo (`alert_count` khi điểm `< 60%`, lỗi trích dẫn hoặc lỗi chấm).
- **Admin Endpoints** ([admin.py](file:///c:/VIT%20AI/backend/app/api/routes/admin.py#L137-L190), bảo vệ bởi `require_roles("admin")`):
  - `GET /api/admin/ragas-evals?limit=30`: trả cấu hình, KPI tổng hợp và danh sách lịch sử chấm.
  - `GET /api/admin/ragas-evals/stream`: luồng SSE `text/event-stream` (kèm keepalive 20 giây và tự ngắt khi nhận `None` lúc server shutdown).
- **Frontend UI**: tab **RAGAS Realtime** trong [AdminPage.tsx](file:///c:/VIT%20AI/frontend/src/pages/AdminPage.tsx) & [RagasLivePanel.tsx](file:///c:/VIT%20AI/frontend/src/components/admin/RagasLivePanel.tsx) hiển thị trạng thái kết nối SSE, 6 thẻ KPI, biểu đồ xu hướng SVG (Faithfulness, Answer Relevancy, Context Precision), bảng lịch sử mở rộng được chi tiết câu hỏi/trả lời/nguồn/lỗi, cảnh báo đỏ `< 60%` và nút `Langfuse ↗`.

---

### 4.6. Gắn vào luồng Chat — [groq_chat.py](file:///c:/VIT%20AI/backend/app/services/groq_chat.py) & [chat.py](file:///c:/VIT%20AI/backend/app/api/routes/chat.py)

- Trong **`groq_chat.py`**: mở rộng `stream_groq(...)` nhận thêm tham số tùy chọn `callbacks` và `metadata`, truyền vào `get_groq_model().astream(messages, config=...)`.
- Trong **`chat.py`** (`stream_chat_answer`):
  1. Tạo `trace_id = create_trace_id()` và bọc toàn bộ luồng bằng `with trace_rag_chat(...) as root_span:`.
  2. Sau khi `search_document_chunks` xong → gọi `record_retrieval_span(...)`.
  3. Truyền `callbacks=[build_langchain_callback(trace_id)]` và `metadata` (`langfuse_user_id`, `langfuse_session_id`, `langfuse_tags`) vào `stream_groq(...)`.
  4. Khi sinh xong câu trả lời → cập nhật `root_span.update(output=...)`.
  5. Sau khi lưu MongoDB và `yield RagStreamEvent(type="done", ...)` cho user → gọi `check_realtime_citations`, ghi 2 điểm tức thì (`citation_pass`, `retrieval_avg_distance`) và đẩy job vào `enqueue_ragas_eval(...)`.

---

## 5. Phần Eval cũ đã được dọn sạch

- **Đã xóa file:** `backend/evals/`, `backend/app/schemas/eval.py`, `backend/app/services/rag_eval.py`, `frontend/src/components/admin/RagEvalPanel.tsx`, `docs/rag-eval-huong-dan-va-luong-hoat-dong.md`.
- **Đã dọn sạch trong code:** gỡ `/api/admin/evals*` khỏi `admin.py`, gỡ `list_recent_qa_pairs_for_eval` khỏi `conversations.py`, gỡ 4 mã `EVAL_*` khỏi `messages.po/.mo`, gỡ tab Eval + CSS + i18n khỏi `AdminPage.tsx`, `api.ts`, `vi.json`, `en.json`, `styles.css`.

---

## 6. Cách kích hoạt và kiểm tra thực tế

1. Mở [cloud.langfuse.com](https://cloud.langfuse.com) (Free tier) → tạo Project → sao chép `Public Key` (`pk-lf-...`) và `Secret Key` (`sk-lf-...`).
2. Lấy `GEMINI_API_KEY` tại Google AI Studio.
3. Dán vào `backend/.env`:
   ```env
   LANGFUSE_PUBLIC_KEY=pk-lf-...
   LANGFUSE_SECRET_KEY=sk-lf-...
   LANGFUSE_BASE_URL=https://cloud.langfuse.com

   GEMINI_API_KEY=AIza...
   RAGAS_MODEL=gemini-3.8-flash
   RAGAS_REALTIME_ENABLED=true
   RAGAS_REALTIME_SAMPLE_RATE=1.0
   ```
4. Khởi động lại backend (`.\start.ps1`), hỏi 1 câu có dùng tài liệu trên VIT AI, rồi mở **Langfuse → Tracing** để xem Trace realtime kèm đủ 5 điểm (`citation_pass`, `retrieval_avg_distance`, `ragas_faithfulness`, `ragas_answer_relevancy`, `ragas_context_precision`).
