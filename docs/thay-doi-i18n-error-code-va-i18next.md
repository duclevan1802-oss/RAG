# Chuyển đổi Đa ngôn ngữ (i18n): Backend Error Code (`ApiError`) + Frontend `i18next`

Tài liệu này mô tả chi tiết quá trình gỡ bỏ `fastapi-babel` ở backend và chuyển sang kiến trúc chuẩn **Backend trả mã lỗi ổn định (`code` + `params`) — Frontend dịch toàn bộ UI & thông báo lỗi bằng `i18next`**.

---

## 1. Vì sao chuyển sang Hướng 2?

- **Trước đây (Backend dùng `fastapi-babel` + `sync_translations.py`)**:
  - Chỉ dịch được các `HTTPException` có chuỗi tĩnh viết trực tiếp trong lệnh `raise`.
  - Bỏ sót lỗi `422` Pydantic, lỗi trong luồng streaming NDJSON (`chat.py`), lỗi biến `unauthorized = HTTPException(...)` và các câu động như f-string.
  - Giao diện React vẫn hoàn toàn viết cứng tiếng Việt, nên người dùng không thực sự chuyển đổi được ngôn ngữ toàn ứng dụng.
- **Hiện tại (Backend `ApiError` + Frontend `i18next`)**:
  - **Backend** không phụ thuộc ngôn ngữ hiển thị, chỉ trả về **mã lỗi bất biến (`code`)**, tham số động (`params` nếu có), và câu `detail` mặc định để dễ debug trên Swagger.
  - **Frontend** quản lý tập trung toàn bộ giao diện (VI / EN) lẫn bản dịch mã lỗi API tại `frontend/src/i18n/locales/`, có nút đổi ngôn ngữ tức thì trên cả màn hình Đăng nhập và Sidebar.

---

## 2. Luồng vận hành chi tiết (End-to-End Flow)

```mermaid
flowchart TD
    UI["Người dùng thao tác trên React UI (VI / EN)"] --> API_CALL["frontend/src/services/api.ts"]
    API_CALL -->|"HTTP Request + Bearer Token"| FASTAPI["FastAPI Router (auth / documents / conversations / chat)"]

    subgraph BACKEND["Backend (Không phụ thuộc ngôn ngữ)"]
        FASTAPI -->|"Lỗi HTTP nghiệp vụ"| API_ERR["raise ApiError(status_code, code, detail, params)"]
        API_ERR --> HANDLER["handle_api_error() trong app/core/errors.py"]
        HANDLER -->|"JSON: { code, detail, params? }"| RESP_ERR["HTTP Error Response"]

        FASTAPI -->|"Lỗi 422 /register, /login"| VAL_HANDLER["handle_validation_error()"]
        VAL_HANDLER -->|"JSON: { code: 'VALIDATION_ERROR', detail: [...] }"| RESP_ERR

        FASTAPI -->|"Lỗi trong luồng chat NDJSON"| STREAM_ERR["RagStreamEvent(type='error', error_code, content)"]
    end

    subgraph FRONTEND["Frontend (i18next + react-i18next)"]
        RESP_ERR --> READ_ERR["readErrorMessage() / resolveErrorMessage() trong api.ts"]
        STREAM_ERR --> APP_ERR["translateApiError(event.error_code, ...) trong App.tsx"]
        READ_ERR --> I18N["i18n.t('errors.' + code, params)"]
        APP_ERR --> I18N
        I18N --> DICT["locales/vi.json hoặc locales/en.json"]
        DICT --> DISPLAY["Hiển thị thông báo đúng ngôn ngữ đang chọn"]
    end
```

### Diễn giải từng bước của luồng

#### Luồng A: Chuyển đổi ngôn ngữ giao diện (VI ↔ EN)
1. Khi ứng dụng khởi chạy, [frontend/src/main.tsx](file:///c:/VIT%20AI/frontend/src/main.tsx) import `./i18n` trước khi render `<App />`.
2. [frontend/src/i18n/index.ts](file:///c:/VIT%20AI/frontend/src/i18n/index.ts) đọc lựa chọn đã lưu trong `localStorage` (`vit-ai-language`, mặc định `'vi'`), nạp 2 bộ từ điển `vi.json` và `en.json`, đồng thời cập nhật `<html lang="...">`.
3. Khi người dùng bấm nút **VI / EN** trên `Sidebar` hoặc `LoginPage`, hàm `setAppLanguage(lang)` gọi `i18n.changeLanguage(lang)`, lưu `localStorage`, và mọi component dùng `useTranslation()` tự động re-render theo ngôn ngữ mới mà **không cần tải lại trang**.

#### Luồng B: Xử lý lỗi HTTP thông thường (ví dụ: Upload file quá 20 MB)
1. Tại [backend/app/api/routes/documents.py](file:///c:/VIT%20AI/backend/app/api/routes/documents.py), route `upload_document` kiểm tra kích thước file và ném:
   ```python
   raise ApiError(
       413,
       "DOC_FILE_TOO_LARGE",
       f"File vượt quá {max_mb} MB.",
       params={"max_mb": max_mb},
   )
   ```
2. Global handler `handle_api_error` trong [backend/app/core/errors.py](file:///c:/VIT%20AI/backend/app/core/errors.py) bắt `ApiError` và trả về HTTP `413` với body:
   ```json
   {
     "code": "DOC_FILE_TOO_LARGE",
     "detail": "File vượt quá 20 MB.",
     "params": { "max_mb": 20 }
   }
   ```
3. Ở frontend, `uploadDocument` trong [frontend/src/services/api.ts](file:///c:/VIT%20AI/frontend/src/services/api.ts) gọi `readErrorMessage(response, fallback)`:
   - Tìm key `errors.DOC_FILE_TOO_LARGE` trong `i18n`.
   - Nếu đang ở **VI** → `"File vượt quá 20 MB."`.
   - Nếu đang ở **EN** → `"File exceeds the 20 MB limit."`.
   - Nếu sau này backend thêm mã lỗi mới chưa kịp khai báo ở frontend → tự động fallback sang `body.detail` (hoặc thông báo mặc định), không bao giờ hiển thị key thô ra màn hình.

#### Luồng C: Xử lý lỗi trong luồng Chat Streaming (NDJSON)
1. Trong [backend/app/api/routes/chat.py](file:///c:/VIT%20AI/backend/app/api/routes/chat.py), khi gặp lỗi Groq (ví dụ `RateLimitError` hoặc `APITimeoutError`), backend phát dòng sự kiện NDJSON:
   ```json
   {"type": "error", "error_code": "CHAT_RATE_LIMITED", "content": "Groq đã chạm hạn mức. Hãy thử lại sau.", "assistant_message_id": "..."}
   ```
2. Ở [frontend/src/App.tsx](file:///c:/VIT%20AI/frontend/src/App.tsx), nhánh `case 'error':` gọi `translateApiError(event.error_code, undefined, event.content)` để dịch đúng theo ngôn ngữ hiện tại rồi hiển thị vào ô trả lời.

---

## 3. Danh sách tệp đã thay đổi

### A. Backend
- **Thêm mới**:
  - `backend/app/core/errors.py`: Định nghĩa `ApiError` và hàm `register_error_handlers(app)` xử lý tập trung `ApiError` và `RequestValidationError`.
- **Chỉnh sửa**:
  - `backend/app/main.py`: Thay `setup_i18n(app)` bằng `register_error_handlers(app)`, chuyển `/health/mongodb` sang `ApiError` và sửa lỗi chính tả `"MôngDB"` → `"MongoDB"`.
  - `backend/app/api/routes/auth.py`: Chuyển toàn bộ lỗi sang `ApiError` (`AUTH_*`, `DB_MONGODB_UNAVAILABLE`).
  - `backend/app/api/routes/documents.py`: Chuyển toàn bộ lỗi sang `ApiError` (`DOC_*`, kèm `params={"max_mb": max_mb}`).
  - `backend/app/api/routes/conversations.py`: Chuyển lỗi sang `ApiError` (`CONV_INVALID_REQUEST`, `CONV_NOT_FOUND`, `DB_MONGODB_UNAVAILABLE`).
  - `backend/app/schemas/chat.py` & `backend/app/api/routes/chat.py`: Bổ sung `error_code` vào `RagStreamEvent` và chuyển lỗi HTTP/stream sang mã lỗi `CONV_*`, `DB_*`, `CHAT_*`.
  - `backend/requirements.txt`: Gỡ `fastapi-babel`.
  - `backend/ser.ps1`: Bỏ `--reload-include "*.mo"`.
- **Đã xóa**:
  - `backend/app/core/i18n.py`
  - `backend/app/core/sync_translations.py`
  - `backend/app/core/watch_translations.py`
  - `backend/locales/` (`messages.po`, `messages.mo`)

### B. Frontend
- **Dependency mới** (`frontend/package.json`): `i18next`, `react-i18next`.
- **Thêm mới**:
  - `frontend/src/i18n/index.ts`: Khởi tạo `i18next`, lưu ngôn ngữ `vit-ai-language`, hàm `setAppLanguage()` và `translateApiError()`.
  - `frontend/src/i18n/locales/vi.json`: Từ điển tiếng Việt (UI + toàn bộ mã lỗi `errors.*`).
  - `frontend/src/i18n/locales/en.json`: Từ điển tiếng Anh (UI + toàn bộ mã lỗi `errors.*`).
- **Chỉnh sửa**:
  - `frontend/src/main.tsx`: Import `./i18n` lúc khởi động.
  - `frontend/src/types/chat.ts`: Thêm `error_code?: string` cho event `error`.
  - `frontend/src/services/api.ts`: Dùng `readErrorMessage()` / `resolveErrorMessage()` để dịch mã lỗi API theo `code` + `params`.
  - `frontend/src/App.tsx`: Gắn `useTranslation()` cho trạng thái phiên, thông báo lỗi, hội thoại và stream error.
  - `frontend/src/pages/LoginPage.tsx`: Đa ngôn ngữ hóa toàn bộ form đăng nhập/đăng ký, lỗi validate từng trường và thêm nút chuyển **VI / EN**.
  - `frontend/src/components/layout/Sidebar.tsx`: Đa ngôn ngữ hóa thanh điều hướng, trạng thái API và thêm nút chuyển **VI / EN** cạnh nút đổi theme.
  - `frontend/src/pages/ChatPage.tsx`, `frontend/src/pages/DocumentLibraryPage.tsx`, `frontend/src/components/chat/ChatComposer.tsx`, `frontend/src/components/chat/MessageBubble.tsx`, `frontend/src/components/chat/SourcePanel.tsx`, `frontend/src/components/documents/DocumentList.tsx`, `frontend/src/components/documents/DocumentStatus.tsx`, `frontend/src/components/documents/UploadZone.tsx`: Chuyển chuỗi hiển thị sang `t(...)`.

---

## 4. Cách mở rộng về sau

1. **Khi thêm một lỗi mới ở Backend**:
   - Ném `raise ApiError(status_code, "TEN_MA_LOI", "Câu tiếng Việt mặc định", params={...})`.
   - Thêm key `"TEN_MA_LOI"` vào mục `"errors"` trong `frontend/src/i18n/locales/vi.json` và `en.json`.
2. **Khi thêm ngôn ngữ thứ 3 (ví dụ tiếng Nhật `ja`)**:
   - Chỉ cần tạo `frontend/src/i18n/locales/ja.json` và đăng ký vào `resources` trong `frontend/src/i18n/index.ts` — **không cần sửa bất kỳ dòng code nào ở Backend**.
