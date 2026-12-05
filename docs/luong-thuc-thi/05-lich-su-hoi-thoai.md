# Lịch sử hội thoại

[Về sơ đồ tổng quan](README.md) · [Chat RAG và streaming](04-chat-rag-va-streaming.md)

## Tạo, tải và xóa hội thoại

```mermaid
flowchart TB
    HOME["App mở trang chat"] --> DRAFT["Tạo bản nháp với id null trong React"]
    HOME --> TITLES["Lấy danh sách tiêu đề đã lưu từ backend"]
    DRAFT -->|"Gửi tin đầu tiên"| SAVE["Backend cấp hai ObjectId và ghi cả hai bản ghi trong một transaction"]
    SAVE --> UPDATE["App cập nhật ID và tiêu đề cho bản nháp"]
    TITLES -->|"Người dùng mở hội thoại"| CACHE{"Đã tải tin nhắn trong phiên?"}
    CACHE -->|"Chưa"| LATEST["GET messages/page để lấy trang mới nhất"]
    CACHE -->|"Rồi"| VIEW["Hiển thị tin nhắn trong state"]
    LATEST --> VIEW
    VIEW -->|"Tải tin cũ hơn"| OLDER["GET messages/page với before_id"]
    OLDER --> PREPEND["Chèn trang cũ vào đầu và giữ vị trí cuộn"]
    PREPEND --> VIEW
    VIEW -->|"Xóa hội thoại đã lưu"| DEL["Transaction xóa hội thoại và các tin nhắn"]
    DEL --> SELECT["App chọn hội thoại còn lại hoặc tạo bản nháp"]
```

- Tiêu đề mặc định của hội thoại đã lưu được lấy từ tối đa 44 ký tự đầu của câu hỏi đầu tiên. Khi chỉ mở bản nháp, dữ liệu nằm trong React.
- API dùng `created_at` và `_id` để xác định thứ tự. Với phân trang theo `before_id`, backend đọc thêm một bản ghi để biết có trang cũ hơn, rồi trả các tin trong trang theo thứ tự cũ đến mới.
- Hội thoại đã lưu được xóa cùng các tin nhắn trong một transaction. Xóa bản nháp chỉ thay đổi state phía frontend.

## Hai cách dùng lịch sử

| Mục đích | Dữ liệu được chọn |
|---|---|
| Hiển thị khi mở hội thoại | Mặc định 50 tin mới nhất trong trang đầu. Các trang cũ dùng `next_before_id`. |
| Cung cấp ngữ cảnh cho chat streaming | Tối đa 10 tin đứng trước câu hỏi vừa lưu, có vai trò `user` hoặc `assistant`, trạng thái `completed` và nội dung khác chuỗi rỗng. |

API phân trang và truy vấn ngữ cảnh có thể đọc các liên kết `conversation_id` kiểu chuỗi cũ hoặc `ObjectId`. Tin nhắn lưu mới dùng `ObjectId` trong MongoDB và API biểu diễn ID bằng chuỗi. Khi gửi chat, route streaming gọi trực tiếp repository để lưu câu hỏi và câu trả lời. [Luồng gửi chat bằng một request](04-chat-rag-va-streaming.md)

## Bản đồ API

| API | Kết quả |
|---|---|
| `POST /api/conversations` | Tạo hội thoại và tin đầu tiên, trả cả hai bản ghi. |
| `GET /api/conversations` | Liệt kê hội thoại theo `updated_at`, mới nhất trước. Mặc định 20 mục. |
| `POST /api/conversations/{conversation_id}/messages` | Thêm tin nhắn và cập nhật thời gian sửa của hội thoại. |
| `GET /api/conversations/{conversation_id}/messages` | Danh sách tin nhắn phân trang theo `skip` và `limit`. |
| `GET /api/conversations/{conversation_id}/messages/page` | Phân trang theo `before_id`. Giao diện sử dụng endpoint này. |
| `DELETE /api/conversations/{conversation_id}` | Xóa hội thoại và tin nhắn liên quan. |

Nguồn mã gồm [route hội thoại](../../backend/app/api/routes/conversations.py), [repository hội thoại](../../backend/app/repositories/conversations.py), [schema hội thoại](../../backend/app/schemas/conversation.py), [App.tsx](../../frontend/src/App.tsx), [ChatPage.tsx](../../frontend/src/pages/ChatPage.tsx) và [api.ts](../../frontend/src/services/api.ts).
