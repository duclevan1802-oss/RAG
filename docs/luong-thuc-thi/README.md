# Luồng thực thi VIT AI

React hiển thị giao diện và gọi FastAPI. Backend lưu file gốc, thông tin tài liệu và hội thoại trên MongoDB Atlas, tìm đoạn văn bản bằng ChromaDB và gửi câu hỏi kèm ngữ cảnh sang Groq.

[![Diagram kiến trúc và luồng thực thi VIT AI](diagram/00-tong-quan.svg)](diagram/00-tong-quan.svg)

<details>
<summary>Mã nguồn Mermaid của sơ đồ tổng quan</summary>

```mermaid
flowchart LR
    U["Người dùng"] --> UI["React và Vite"]
    UI <-->|"HTTP"| API["FastAPI"]
    API --> DOC["Kho tài liệu và lập chỉ mục"]
    API --> CHAT["Chat và truy xuất RAG"]
    API --> HISTORY["Hội thoại và tin nhắn"]
    DOC --> ATLAS[("MongoDB Atlas")]
    DOC --> EMB["Sentence Transformers"]
    DOC --> CHROMA[("ChromaDB cục bộ")]
    CHAT --> ATLAS
    CHAT --> EMB
    CHAT --> CHROMA
    CHAT <--> GROQ["Groq qua LangChain ChatGroq"]
    HISTORY --> ATLAS

    classDef dataStore fill:#e6f4ef,stroke:#408775,color:#153f3a
    classDef modelService fill:#f2edfb,stroke:#735999,color:#382756
    class ATLAS,CHROMA dataStore
    class EMB,GROQ modelService
```

</details>

## Các sơ đồ chi tiết

| Chủ đề | Diagram SVG |
|---|---|
| [Khởi động và frontend](01-khoi-dong-va-frontend.md) | [Khởi động ứng dụng](diagram/01-khoi-dong.svg) · [Tải dữ liệu frontend](diagram/02-tai-frontend.svg) |
| [Kho tài liệu](02-kho-tai-lieu.md) | [Tạo và mở bộ tài liệu](diagram/03-mo-kho-tai-lieu.svg) · [Xóa file](diagram/04-xoa-file.svg) |
| [Tải lên và lập chỉ mục](03-tai-len-va-lap-chi-muc.md) | [Lưu và lập chỉ mục](diagram/05-tai-len-va-lap-chi-muc.svg) · [Xử lý nội dung và lỗi](diagram/06-xu-ly-noi-dung-va-loi.svg) |
| [Chat RAG và streaming](04-chat-rag-va-streaming.md) | [Luồng gửi chat hiện tại](04-chat-rag-va-streaming.md#từ-lúc-bấm-gửi-đến-lúc-có-câu-trả-lời) · [Truy xuất nguồn](diagram/08-truy-xuat-rag.svg) |
| [Lịch sử hội thoại](05-lich-su-hoi-thoai.md) | [Tạo, tải và xóa hội thoại](diagram/09-lich-su-hoi-thoai.svg) |
| [Dữ liệu và vận hành](06-du-lieu-va-van-hanh.md) | [Quan hệ dữ liệu](diagram/10-quan-he-du-lieu.svg) · [Chuyển ID cũ sang ObjectId](diagram/11-migration-objectid.svg) |

Mở các file SVG trong trình duyệt để xem và phóng to sơ đồ. Mỗi tài liệu chủ đề chứa mã Mermaid và đường dẫn đến mã nguồn của luồng tương ứng.

Nguồn mã chính gồm [App.tsx](../../frontend/src/App.tsx), [api.ts](../../frontend/src/services/api.ts), [main.py](../../backend/app/main.py) và [cấu hình dùng chung](../../shared/constants.json).
