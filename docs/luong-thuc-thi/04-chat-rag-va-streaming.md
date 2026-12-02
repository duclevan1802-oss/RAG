# Chat RAG và streaming

[Về sơ đồ tổng quan](README.md) · [Lịch sử hội thoại](05-lich-su-hoi-thoai.md)

## Từ lúc bấm Gửi đến lúc có câu trả lời

```mermaid
sequenceDiagram
    actor U as Người dùng
    participant UI as React
    participant API as FastAPI
    participant M as MongoDB Atlas
    participant C as ChromaDB
    participant G as Groq
    U->>UI: Nhập câu hỏi và chọn phạm vi nguồn
    alt Bản nháp id null
        UI->>API: POST /api/conversations với nội dung câu đầu
        API->>M: Ghi hội thoại và câu hỏi trong một transaction
        API-->>UI: ID hội thoại và ID câu hỏi
    else Hội thoại đã lưu
        UI->>API: POST messages với role user
        API->>M: Ghi câu hỏi
        API-->>UI: ID câu hỏi
    end
    UI->>UI: Hiện câu hỏi và tạo ô trả lời tạm
    UI->>API: POST /api/chat/rag/stream với câu hỏi và các ID
    API->>M: Xác thực phạm vi và lấy lịch sử cho model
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
        API-->>UI: Sự kiện done
        UI->>API: POST messages với role assistant
        API->>M: Lưu câu trả lời, nguồn và thinking
        API-->>UI: ID tin nhắn AI đã lưu
    else Người dùng dừng
        UI->>API: Hủy fetch qua AbortController
        UI->>UI: Hiện phần đã nhận và đánh dấu Đã dừng tạo
    else Luồng gặp lỗi
        API-->>UI: Sự kiện lỗi hoặc kết nối kết thúc sớm
        UI->>API: Gửi tin nhắn trạng thái failed khi có thể
    end
```

Frontend đọc từng dòng NDJSON từ cùng một phản hồi HTTP. `TextDecoder` giữ trạng thái UTF-8 giữa các lần đọc. `requestAnimationFrame` gom cập nhật giao diện. Ô trả lời tạm có `id = null` và được gắn với ID câu hỏi trong state cho tới khi API lưu tin trả ID chính thức.

Nút **Dừng** hủy request đọc stream. Nhánh này thoát trước bước lưu tin nhắn AI, vì vậy phần đã hiện chỉ còn trong phiên đang mở. Khi stream hoàn tất, việc câu trả lời xuất hiện và việc nó được lưu thành công là hai bước. Refresh trước khi request lưu hoàn tất có thể khiến lịch sử chỉ còn câu hỏi.

Nguồn mã gồm [App.tsx](../../frontend/src/App.tsx), [ChatPage.tsx](../../frontend/src/pages/ChatPage.tsx), [ChatComposer.tsx](../../frontend/src/components/chat/ChatComposer.tsx), [api.ts](../../frontend/src/services/api.ts), [route chat](../../backend/app/api/routes/chat.py) và [groq_chat.py](../../backend/app/services/groq_chat.py).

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
| `POST /api/chat/rag/stream` | Luồng giao diện đang dùng. Đọc lịch sử, chọn nhánh trả lời, rồi gửi nguồn, trạng thái, nội dung, kết thúc hoặc lỗi theo từng dòng. |

Cả hai route RAG nhận `question`, `knowledge_base_id` tùy chọn, `conversation_id` và `current_message_id`. Route streaming dùng hai ID để kiểm tra câu hỏi đã lưu và lấy lịch sử. Việc ghi tin nhắn vào lịch sử đi qua các endpoint `/api/conversations`. [Schema chat](../../backend/app/schemas/chat.py) · [Route chat](../../backend/app/api/routes/chat.py).
