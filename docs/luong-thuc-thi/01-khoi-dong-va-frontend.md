# Khởi động và frontend

[Về sơ đồ tổng quan](README.md)

## Chạy ứng dụng

```mermaid
flowchart TB
    START["Chạy start.ps1"] --> CHECK["Kiểm tra Python trong .venv, Vite và Node"]
    CHECK -->|"Thiếu thành phần"| STOP["Báo lỗi và dừng script"]
    CHECK -->|"Đủ thành phần"| BEPORT{"Cổng 8000 đang có tiến trình?"}
    BEPORT -->|"Không"| UVI["Khởi động Uvicorn app.main:app"]
    BEPORT -->|"Có"| HEALTH["Gọi GET /health"]
    HEALTH -->|"status ok"| FEPORT{"Cổng 5173 đang có tiến trình?"}
    HEALTH -->|"Lỗi hoặc khác ok"| STOP
    UVI --> FEPORT
    FEPORT -->|"Không"| VITE["Khởi động Vite trên cổng 5173"]
    FEPORT -->|"Có"| USE["Dùng listener có sẵn và hiện cảnh báo"]
    VITE --> LOG["Theo dõi log của tiến trình do script mở"]
    USE --> LOG
    LOG -->|"Ctrl+C hoặc thoát"| CLEAN["Dừng các tiến trình do script khởi động"]
    UVI -.-> INIT["FastAPI nạp settings, đăng ký router và cấu hình CORS"]
    INIT --> BEANIE["Lifespan tạo AsyncMongoClient và đăng ký hai model Beanie"]
    BEANIE --> SERVE["Phục vụ request nếu khởi tạo thành công"]
    SERVE -->|"FastAPI dừng"| CLOSE["Đóng AsyncMongoClient"]
```

Script riêng `backend/ser.ps1` gọi Uvicorn qua `uv run` với chế độ tự nạp lại. Cấu hình backend đọc `backend/.env` theo đường dẫn của dự án. Frontend dùng `VITE_API_BASE_URL` và mặc định gọi `http://localhost:8000`. Groq được gọi từ backend khi xử lý chat.

| Kiểm tra | Phản ánh |
|---|---|
| `GET /health` | FastAPI phản hồi với `status = ok`. Đây là đường dẫn launcher và frontend dùng để kiểm tra API. |
| `GET /health/mongodb` | Backend chạy lệnh `ping` tới MongoDB bằng client đồng bộ. |
| `POST /api/chat` | Mô hình Groq tạo được phản hồi cho câu hỏi đã gửi. |

Nguồn mã gồm [start.ps1](../../start.ps1), [ser.ps1](../../backend/ser.ps1), [main.py](../../backend/app/main.py), [config.py](../../backend/app/core/config.py) và [mongodb.py](../../backend/app/db/mongodb.py).

## Khi mở trang web

```mermaid
flowchart TB
    PAGE["Trình duyệt mở Vite"] --> ROOT["index.html đến main.tsx, gắn App trong StrictMode"]
    ROOT --> INIT["App tạo bản nháp và lấy dữ liệu tổng quan"]
    INIT -->|"Song song"| H["GET /health"]
    INIT -->|"Song song"| B["GET /api/knowledge-bases"]
    INIT -->|"Song song"| C["GET /api/conversations"]
    H --> STATUS["Cập nhật trạng thái kết nối"]
    B --> BASES["Hiện kho và tùy chọn nguồn trong chat"]
    C --> SIDEBAR["Hiện tiêu đề hội thoại"]
    SIDEBAR -->|"Chọn hội thoại"| M["Tải trang tin nhắn theo ID nếu chưa có"]
    BASES -->|"Mở một bộ"| D["Tải danh sách file theo ID nếu chưa có"]
```

`App.tsx` giữ trang hiện tại trong `page`, hội thoại đang mở trong `activeId` và bộ tài liệu trong `selectedBase`. Danh sách file và các trang tin nhắn đã tải được giữ trong state của phiên hiện tại. Promise của ba request khởi động được dùng lại khi effect chạy lại trong React StrictMode ở chế độ phát triển.

Nguồn mã gồm [index.html](../../frontend/index.html), [main.tsx](../../frontend/src/main.tsx), [App.tsx](../../frontend/src/App.tsx), [api.ts](../../frontend/src/services/api.ts) và [vite.config.ts](../../frontend/vite.config.ts).
