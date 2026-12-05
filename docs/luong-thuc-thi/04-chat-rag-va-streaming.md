# Chat RAG và streaming

[Về sơ đồ tổng quan](README.md) · [Lịch sử hội thoại](05-lich-su-hoi-thoai.md)

Một lần bấm **Gửi** gọi một request `POST /api/chat/rag/stream`. Request này lưu câu hỏi, trả nội dung theo từng phần và lưu câu trả lời. Trước đây React phải gửi thêm hai request ghi dữ liệu cho mỗi lượt chat, một trước và một sau khi nhận stream.

## Từ lúc bấm Gửi đến lúc có câu trả lời

```mermaid
sequenceDiagram
    actor U as Người dùng
    participant UI as React
    participant API as FastAPI
    participant M as MongoDB Atlas
    participant C as ChromaDB
    participant G as Groq
    U->>UI: Bấm Gửi
    UI->>API: POST /api/chat/rag/stream với question và conversation_id
    API->>M: Kiểm tra bộ tài liệu nếu đã chọn
    alt Hội thoại mới
        API->>M: Ghi hội thoại và câu hỏi trong cùng transaction
    else Hội thoại đã có ID
        API->>M: Ghi câu hỏi vào hội thoại
    end
    API-->>UI: started với ID hội thoại và ID câu hỏi
    UI->>UI: Hiện câu hỏi và tạo ô trả lời tạm
    API->>M: Đọc tin nhắn đứng trước ID câu hỏi
    opt Câu hỏi được đưa qua RAG
        API->>C: Tìm các đoạn bằng vector câu hỏi
        API->>M: Đối chiếu file ready và phiên bản chỉ mục
    end
    API-->>UI: Sự kiện sources
    API->>G: Gửi hướng dẫn, lịch sử và prompt
    loop Trong lúc model sinh nội dung
        G-->>API: Đoạn nội dung hoặc trường reasoning_content
        API-->>UI: Sự kiện progress, thinking hoặc token nếu có
        UI->>UI: Ghép nội dung và cập nhật ô trả lời
    end
    alt Luồng hoàn tất
        API->>M: Ghi câu trả lời, nguồn và thinking
        API-->>UI: done với ID câu trả lời đã lưu
    else Người dùng dừng
        UI->>API: Hủy fetch qua AbortController
        UI->>UI: Hiện phần đã nhận và đánh dấu Đã dừng tạo
    else Groq gặp lỗi
        API->>M: Lưu phần đã nhận với trạng thái failed
        API-->>UI: error kèm ID nếu lưu thành công
    end
```

## Request và các dòng phản hồi

Câu hỏi đầu tiên gửi `conversation_id: null`. Các lượt tiếp theo dùng lại chuỗi ID đã nhận ở sự kiện `started`. `knowledge_base_id: null` cho phép tìm trong tất cả bộ tài liệu.

```json
{
  "question": "RAG là gì?",
  "knowledge_base_id": null,
  "conversation_id": null
}
```

Backend lấy ID của câu hỏi sau khi commit. ID đó từng có tên `current_message_id` trong payload của luồng chat và hiện được truyền nội bộ sang repository. Ví dụ sau mô tả các dòng NDJSON tiêu biểu trong một lần nhận phản hồi.

```jsonl
{"type":"started","conversation_id":"6757e8a9528cf178493156c1","user_message_id":"6757e8a9528cf178493156c2","title":"RAG là gì?"}
{"type":"sources","sources":[]}
{"type":"token","content":"RAG là kỹ thuật kết hợp tìm kiếm tài liệu với mô hình ngôn ngữ."}
{"type":"done","done_reason":"stop","assistant_message_id":"6757e8a9528cf178493156c3"}
```

| Sự kiện | Ý nghĩa |
|---|---|
| `started` | Câu hỏi đã được lưu. `title` có mặt khi backend vừa tạo hội thoại. |
| `sources` | Các đoạn tài liệu dùng cho lượt trả lời. |
| `progress`, `thinking`, `token` | Trạng thái và các phần dữ liệu tăng dần. |
| `done` | Tin nhắn AI đã được lưu với trạng thái `completed`. `assistant_message_id` xác định bản ghi đó. |
| `error` | Luồng kết thúc vì lỗi. `assistant_message_id` có mặt nếu backend đã ghi được một tin nhắn với trạng thái `failed`. |

## Giải thích theo file

### Backend

1. **Schema.** `RagStreamRequest` dùng lại bộ kiểm tra câu hỏi từ `ChatRequest`. Nó nhận ID hội thoại cũ hoặc `null` và giới hạn các trường hợp lệ bằng `extra="forbid"`. `RagStreamEvent` khai báo thêm các ID để backend đưa chúng vào đúng sự kiện. Groq tạo những sự kiện nội bộ như `token` và một `done` chứa lý do dừng. Route tạo sự kiện cuối gửi qua HTTP sau khi ghi MongoDB. [schemas/chat.py](../../backend/app/schemas/chat.py) · [groq_chat.py](../../backend/app/services/groq_chat.py)
2. **Lưu trước khi mở stream.** `chat_with_documents_stream()` kiểm tra bộ tài liệu nếu người dùng chọn một bộ. Với hội thoại mới, `create_conversation()` ghi bản ghi trong `conversations` và tin nhắn đầu trong `messages` cùng một transaction. Với hội thoại có sẵn, `add_message()` ghi tin nhắn và cập nhật hội thoại hiện tại. Hai hàm MongoDB chạy qua `run_in_threadpool()` để việc ghi đồng bộ không chặn vòng lặp sự kiện FastAPI. [routes/chat.py](../../backend/app/api/routes/chat.py) · [repositories/conversations.py](../../backend/app/repositories/conversations.py)
3. **Lấy ngữ cảnh theo câu hỏi vừa lưu.** `list_recent_messages_for_llm()` dùng ID câu hỏi làm mốc. `messages_before()` so sánh `created_at` và dùng `_id` để phân thứ tự khi trùng thời điểm. Kết quả là tối đa 10 tin đã hoàn tất trước câu hỏi đó. Hàm dùng chung cách lọc liên kết hội thoại kiểu `ObjectId` và kiểu chuỗi của dữ liệu cũ. [repositories/conversations.py](../../backend/app/repositories/conversations.py)
4. **Tích lũy nội dung và lưu kết quả.** `stream_chat_answer()` chuyển từng token cho React ngay khi nhận, đồng thời giữ các đoạn của câu trả lời để ghép lại lúc ghi MongoDB. Nếu Groq dừng do đạt giới hạn độ dài, backend stream dòng thông báo và lưu nó cùng câu trả lời. Sau khi commit, route đưa ID tin nhắn vào `done` hoặc `error` tùy kết quả Groq. [routes/chat.py](../../backend/app/api/routes/chat.py)
5. **ID và tính nhất quán.** Khi thêm tin nhắn, repository cấp `ObjectId` trước khi chạy transaction để cùng một lần thử lại transaction vẫn dùng cùng ID. Việc cập nhật `updated_at` và thêm tin nhắn dùng chung transaction. Điều này giúp MongoDB phát hiện xung đột nếu một request khác đang xóa cùng hội thoại. Mỗi bản ghi có một `_id` kiểu BSON `ObjectId`. Trường `conversation_id` trong `messages` là tham chiếu đến `_id` của hội thoại. Backend trả chúng dưới dạng chuỗi để biểu diễn trong JSON. [repositories/conversations.py](../../backend/app/repositories/conversations.py)

### Frontend

1. **Gửi và đọc một request.** `streamRagQuestion()` gửi câu hỏi và ID hội thoại. `TextDecoder` giữ trạng thái UTF-8 khi ký tự tiếng Việt bị chia giữa hai phần dữ liệu. Trình phân tích chỉ chuyển sự kiện cho `App.tsx` sau khi có một dòng JSON hoàn chỉnh. `done` và `error` đều đánh dấu luồng đã có kết quả cuối. Nếu kết nối đóng trước một trong hai sự kiện này, frontend báo luồng bị ngắt. [services/api.ts](../../frontend/src/services/api.ts) · [types/chat.ts](../../frontend/src/types/chat.ts)
2. **Cập nhật hội thoại tại `started`.** `send()` ghi nhớ ID và nội dung nháp lúc bấm **Gửi**. Khi nhận `started`, nó gắn ID MongoDB vào hội thoại và câu hỏi, rồi tạo ô trả lời có `id: null`. Ô trả lời liên kết với ID câu hỏi qua `replyToMessageId` trong state. Nếu người dùng đã gõ câu tiếp theo trong lúc chờ backend, đoạn nháp mới được giữ lại. [App.tsx](../../frontend/src/App.tsx)
3. **Cập nhật ô trả lời rồi nhận ID thật.** `requestAnimationFrame` gom các sự kiện liên tiếp để giao diện cập nhật tối đa một lần mỗi khung hình. `renderAssistant()` chọn ô bằng ID hội thoại và ID câu hỏi của lượt gửi. Khi có ID AI trong sự kiện cuối, hàm gắn ID đó vào đúng ô trả lời. [App.tsx](../../frontend/src/App.tsx) · [MessageList.tsx](../../frontend/src/components/chat/MessageList.tsx)

## Dừng tạo và lỗi

| Tình huống | Kết quả |
|---|---|
| ID bộ tài liệu sai hoặc câu hỏi không lưu được | API trả lỗi HTTP trước khi mở stream. Frontend giữ nội dung đang gõ. |
| Groq lỗi khi đã mở stream | Backend ghi tin AI trạng thái `failed` nếu MongoDB còn truy cập được. Tin lỗi vẫn có trong lịch sử nhưng bị loại khi chọn ngữ cảnh cho câu hỏi tiếp theo. |
| Lưu tin AI thất bại | Backend gửi `error` mà không có ID tin AI. Phần đã nhận vẫn hiện trong phiên, và câu hỏi đã lưu vẫn còn. |
| Người dùng dừng trước khi backend lưu câu trả lời | `AbortController` hủy kết nối. Backend đóng luồng Groq và bỏ qua ghi tin AI nếu đã nhận tín hiệu ngắt. Phần đã hiển thị còn trong phiên và câu hỏi đã commit vẫn ở trong lịch sử. |
| Kết nối mất khi thao tác ghi đã bắt đầu | MongoDB vẫn có thể commit. Mở lại lịch sử để kiểm tra bản ghi trước khi gửi lại. |

Các nút mở, tải thêm lịch sử và xóa hội thoại vẫn gửi request riêng cho thao tác tương ứng. Mỗi lượt gửi chat dùng một POST cho cả ba bước lưu và trả lời.

## Backend chọn nguồn và tạo prompt

```mermaid
flowchart TB
    Q["Request chat streaming"] --> V["Kiểm tra ID bộ nếu có và lấy lịch sử cùng hội thoại"]
    V --> C{"Câu chào hoặc lời cảm ơn trong danh sách?"}
    C -->|"Có"| PLAIN["Tạo prompt trả lời bằng kiến thức chung"]
    C -->|"Không"| REWRITE["Chuẩn bị câu truy xuất từ câu hỏi và chủ đề trước nếu phù hợp"]
    REWRITE --> INDEX{"Chroma có dữ liệu?"}
    INDEX -->|"Không"| PLAIN
    INDEX -->|"Có"| EMB["Tạo embedding câu truy xuất"]
    EMB --> SEARCH["Tìm ứng viên theo cosine, giới hạn theo ID bộ nếu có"]
    SEARCH --> FILTER["Lọc độ dài, khoảng cách, file ready và phiên bản đang dùng"]
    FILTER --> CHUNKS{"Còn đoạn phù hợp?"}
    CHUNKS -->|"Không"| PLAIN
    CHUNKS -->|"Có"| RAG["Tạo prompt với tối đa 3 đoạn đánh số nguồn"]
    PLAIN --> MODEL["ChatGroq nhận hướng dẫn chung, lịch sử và prompt"]
    RAG --> MODEL
    MODEL --> NDJSON["Chuyển phản hồi model thành sự kiện NDJSON"]
```

- Chọn **Tất cả bộ tài liệu** gửi `knowledge_base_id = null`. Chọn một bộ gửi ID của bộ để giới hạn phạm vi.
- Với một số câu nối tiếp chứa từ như “nó” hoặc “phần đó”, backend ghép thêm câu hỏi trước phù hợp khi tạo truy vấn embedding. Prompt trả lời vẫn dùng câu hỏi hiện tại.
- Mặc định hệ thống lọc các đoạn ngắn hơn 80 ký tự và đoạn có khoảng cách lớn hơn 0,65. Chroma giữ văn bản ứng viên, còn Atlas xác nhận file và chỉ mục đang hợp lệ.
- Khi ứng viên bị loại vì file hoặc phiên bản chỉ mục chưa hoạt động, luồng truy xuất có thể tăng số ứng viên hoặc đọc lại Chroma một lần nếu cần.
- Mô hình được cấu hình mặc định là `openai/gpt-oss-20b`. Groq nhận prompt có nội dung đoạn tài liệu tìm được và lịch sử đã chọn. Sự kiện `thinking` phụ thuộc vào trường `reasoning_content` có trong phản hồi của Groq.
- Giao diện hiện tên file, vị trí trang nếu có và nội dung đoạn. `SourcePanel` dùng nhãn `[Nguồn N]` xuất hiện trong câu trả lời để đánh dấu nguồn được trích dẫn.

Nguồn mã gồm [retrieval.py](../../backend/app/services/retrieval.py), [rag.py](../../backend/app/services/rag.py), [groq_chat.py](../../backend/app/services/groq_chat.py), [config.py](../../backend/app/core/config.py), [constants.json](../../shared/constants.json) và [SourcePanel.tsx](../../frontend/src/components/chat/SourcePanel.tsx).

## Ba endpoint chat

| Endpoint | Luồng xử lý |
|---|---|
| `POST /api/chat` | Gọi Groq với câu hỏi và trả một JSON hoàn chỉnh. |
| `POST /api/chat/rag` | Tìm nguồn bằng câu hỏi gốc, tạo prompt và trả một JSON. Bản triển khai hiện tại không lấy lịch sử từ hai ID trong schema request. |
| `POST /api/chat/rag/stream` | Nhận `RagStreamRequest`, lưu câu hỏi và câu trả lời, trả các ID cùng sự kiện NDJSON. |

`POST /api/chat/rag` vẫn dùng schema `RagChatRequest` riêng. Các route ghi cũ trong `/api/conversations` vẫn có thể dùng từ Swagger hoặc client cũ. [Schema chat](../../backend/app/schemas/chat.py) · [Route chat](../../backend/app/api/routes/chat.py)

## Kiểm tra trên máy

1. Khởi động backend và frontend. Mở **F12 → Network → Fetch/XHR**, xóa danh sách request đang hiển thị rồi bấm gửi trong một cuộc trò chuyện mới. Kiểm tra chỉ có một `POST /api/chat/rag/stream`.
2. Mở phản hồi của request. Tìm `started` với hai ID đầu, rồi tìm `done` với ID tin nhắn AI. Gửi câu thứ hai và đối chiếu `conversation_id` với ID của lượt trước.
3. Tải lại trang, mở hội thoại vừa gửi và kiểm tra nội dung, nguồn cùng hai vai trò `user` và `assistant`.
4. Gửi câu cần trả lời dài và bấm **Dừng tạo** khi stream còn đang chạy. Mở lại hội thoại để đối chiếu tin nhắn đã được lưu.

Có thể thử route trực tiếp từ PowerShell bằng lệnh sau. Lệnh này tạo một hội thoại mới nếu MongoDB đang kết nối.

```powershell
4234uestion":"Hello","knowledge_base_id":null,"conversation_id":null}' |
    curl.exe --no-buffer -H "Content-Type: application/json" --data-binary "@-" "http://127.0.0.1:8000/api/chat/rag/stream"
```
