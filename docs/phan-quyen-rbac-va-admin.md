# Tài liệu Phân quyền RBAC & Quản trị Hệ thống (Admin) — VIT AI

Tài liệu này giải thích chi tiết từng đoạn code mới được thêm khi triển khai hệ thống phân quyền **RBAC (Role-Based Access Control)** cho VIT AI theo phong cách đọc hiểu kỹ thuật.

---

## 1. Tổng quan luồng phân quyền

```mermaid
flowchart TD
    REQ["HTTP Request (kèm HttpOnly Cookie access_token)"] --> DEP_USER["get_current_user() trong dependencies.py"]
    DEP_USER -->|"Thiếu/sai JWT hoặc is_active=False"| E401["401 AUTH_UNAUTHORIZED"]
    DEP_USER -->|"Hợp lệ -> UserResponse"| BRANCH{"Loại Route?"}

    BRANCH -->|"Route dữ liệu cá nhân (/documents, /conversations, /chat)"| OWNER["CurrentOwnerId -> ObjectId(user.id)"]
    OWNER --> DATA_ISO["Lọc owner_id ở MongoDB + ChromaDB"]

    BRANCH -->|"Route Quản trị (/api/admin/*)"| ROLE["require_roles('admin')"]
    ROLE -->|"user.role != 'admin'"| E403["403 AUTH_FORBIDDEN"]
    ROLE -->|"user.role == 'admin'"| ADMIN_API["Admin Routes (stats, users, lock/unlock, đổi role)"]
    ADMIN_API -->|"Tự khóa / tự hạ quyền"| E400["400 ADMIN_SELF_ACTION_FORBIDDEN"]
    ADMIN_API -->|"Khóa user khác"| REVOKE["update_user_active(False) -> revoke_all_user_sessions()"]
```

---

## 2. Tầng Dependency dùng chung — `backend/app/api/dependencies.py`

### 2.1. `get_current_user` và `get_current_owner_id`

```python
def get_current_user(
    access_token: str | None = Cookie(default=None),
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> UserResponse:
    unauthorized = ApiError(
        status_code=401,
        code="AUTH_UNAUTHORIZED",
        detail="Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.",
        headers={"WWW-Authenticate": "Bearer"},
    )

    token = access_token or (credentials.credentials if credentials else None)
    if not token:
        raise unauthorized

    try:
        user_id = read_access_token(token)
    except InvalidTokenError:
        raise unauthorized

    try:
        user = find_user_by_id(user_id)
    except PyMongoError:
        raise ApiError(
            status_code=503,
            code="DB_MONGODB_UNAVAILABLE",
            detail="Không thể kết nối cơ sở dữ liệu. Vui lòng thử lại.",
        )

    if user is None or not user.get("is_active", False):
        raise unauthorized

    return UserResponse(id=str(user["_id"]), **user)


def get_current_owner_id(user: UserResponse = Depends(get_current_user)) -> ObjectId:
    return ObjectId(user.id)
```

**Giải thích:**
- **Mục đích**: Đóng vai trò "cổng xác thực" duy nhất cho toàn bộ backend.
- **Đầu vào**: Ưu tiên đọc cookie `access_token` (`HttpOnly`); nếu không có thì fallback sang header `Authorization: Bearer ...` (tiện khi test bằng Swagger/curl).
- **Luồng thực thi**:
  1. Giải mã JWT bằng `read_access_token(token)` để lấy `user_id` (`sub`).
  2. Truy vấn ngược vào MongoDB bằng `find_user_by_id(user_id)` (bỏ trường `hashed_password`).
  3. Kiểm tra `user` còn tồn tại và `is_active == True`.
- **Vì sao đọc lại DB thay vì tin claim trong JWT?**: Nếu Admin vừa khóa tài khoản hoặc hạ quyền `admin → user`, thay đổi có hiệu lực **ngay lập tức** ở request tiếp theo, không phải đợi 15 phút hết hạn JWT.
- **Trường hợp lỗi**: Token thiếu/sai/hết hạn hoặc tài khoản bị khóa → `401 AUTH_UNAUTHORIZED`; MongoDB lỗi → `503 DB_MONGODB_UNAVAILABLE`.

---

### 2.2. `require_roles` và các Type Alias (`CurrentUser`, `CurrentOwnerId`, `CurrentAdmin`)

```python
def require_roles(*allowed_roles: str):
    allowed = frozenset(allowed_roles)

    def verify_role(user: UserResponse = Depends(get_current_user)) -> UserResponse:
        if user.role not in allowed:
            raise ApiError(
                status_code=403,
                code="AUTH_FORBIDDEN",
                detail="Bạn không có quyền thực hiện thao tác này.",
            )
        return user

    return verify_role


CurrentUser = Annotated[UserResponse, Depends(get_current_user)]
CurrentOwnerId = Annotated[ObjectId, Depends(get_current_owner_id)]
CurrentAdmin = Annotated[UserResponse, Depends(require_roles("admin"))]
```

**Giải thích:**
- **Mục đích**: Là một **Dependency Factory** (hàm sinh ra một dependency khác theo danh sách vai trò truyền vào).
- **Tham số**: `*allowed_roles` — ví dụ `require_roles("admin")` hoặc sau này mở rộng `require_roles("admin", "moderator")`.
- **Giá trị trả về**: Trả về hàm `verify_role`. Khi FastAPI chạy `verify_role`, nó tự chạy `get_current_user` trước (chặn `401`), rồi mới kiểm tra `user.role in allowed` (chặn `403`).
- **Phân biệt `401` vs `403`**:
  - `401 Unauthorized`: Chưa đăng nhập hoặc token không hợp lệ.
  - `403 Forbidden`: Đã đăng nhập hợp lệ, nhưng vai trò không đủ quyền.

---

## 3. Tầng Repository quản trị — `backend/app/repositories/user.py`

### 3.1. `revoke_all_user_sessions` và `update_user_active`

```python
def revoke_all_user_sessions(user_id: ObjectId) -> int:
    sessions = client[settings.mongodb_database]["refresh_sessions"]
    result = sessions.delete_many({"user_id": user_id})
    return result.deleted_count


def update_user_active(user_id: str, is_active: bool) -> dict | None:
    if not ObjectId.is_valid(user_id):
        return None

    object_id = ObjectId(user_id)
    now = datetime.now(timezone.utc)
    updated = get_user_collection().find_one_and_update(
        {"_id": object_id},
        {"$set": {"is_active": is_active, "updated_at": now}},
        projection={"hashed_password": 0},
        return_document=ReturnDocument.AFTER,
    )
    if updated is not None and not is_active:
        revoke_all_user_sessions(object_id)
    return updated
```

**Giải thích:**
- **Mục đích**: Khóa hoặc mở khóa tài khoản người dùng; khi khóa (`is_active=False`) sẽ xóa toàn bộ `refresh_sessions` của người dùng đó trên mọi thiết bị.
- **Tham số & Trả về**: Nhận `user_id` (`str`) và `is_active` (`bool`), trả về bản ghi user sau khi cập nhật (`ReturnDocument.AFTER`, đã loại bỏ `hashed_password`) hoặc `None` nếu không tìm thấy.
- **Lý do bảo mật**: Tận dụng index `user_id` trên `refresh_sessions` để đá tài khoản bị khóa ra khỏi mọi trình duyệt ngay lập tức.

---

### 3.2. `list_users` (Tìm kiếm an toàn chống Regex Injection)

```python
def list_users(
    skip: int = 0,
    limit: int = 20,
    search: str | None = None,
) -> tuple[list[dict], int]:
    collection = get_user_collection()
    query: dict = {}
    if search and search.strip():
        escaped = re.escape(search.strip())
        query = {
            "$or": [
                {"email": {"$regex": escaped, "$options": "i"}},
                {"full_name": {"$regex": escaped, "$options": "i"}},
            ]
        }

    total = collection.count_documents(query)
    items = list(
        collection.find(query, {"hashed_password": 0})
        .sort("created_at", -1)
        .skip(skip)
        .limit(limit)
    )
    return items, total
```

**Giải thích:**
- **Mục đích**: Liệt kê danh sách tài khoản có phân trang (`skip`, `limit`) và lọc theo từ khóa `email` hoặc `full_name` (không phân biệt hoa/thường nhờ `$options: "i"`).
- **Lý do dùng `re.escape()`**: Nếu không escape, chuỗi tìm kiếm chứa ký tự regex đặc biệt như `.*`, `(a+)+$` có thể gây lỗi truy vấn hoặc tấn công làm chậm MongoDB (**ReDoS / NoSQL Regex Injection**).

---

### 3.3. `update_user_role` và `get_system_stats`

```python
def update_user_role(user_id: str, role: Literal["user", "admin"]) -> dict | None:
    if not ObjectId.is_valid(user_id):
        return None

    object_id = ObjectId(user_id)
    now = datetime.now(timezone.utc)
    return get_user_collection().find_one_and_update(
        {"_id": object_id},
        {"$set": {"role": role, "updated_at": now}},
        projection={"hashed_password": 0},
        return_document=ReturnDocument.AFTER,
    )


def get_system_stats() -> dict[str, int]:
    db = client[settings.mongodb_database]
    users = db["users"]
    return {
        "total_users": users.count_documents({}),
        "active_users": users.count_documents({"is_active": True}),
        "admin_users": users.count_documents({"role": "admin"}),
        "total_documents": db["fs.files"].count_documents({}),
        "total_conversations": db["conversations"].count_documents({}),
    }
```

**Giải thích:**
- `update_user_role`: Đổi vai trò giữa `"user"` và `"admin"` và cập nhật `updated_at`.
- `get_system_stats`: Đếm tổng quan các chỉ số hệ thống (không đọc nội dung tin nhắn hay tệp riêng của người dùng, giữ nguyên tắc **Least Privilege**).

---

## 4. Tầng Schema & Admin Router — `schemas/admin.py` và `routes/admin.py`

### 4.1. Bảo vệ ở cấp Router (`backend/app/api/routes/admin.py`)

```python
router = APIRouter(
    prefix="/api/admin",
    tags=["admin"],
    dependencies=[Depends(require_roles("admin"))],
)
```

**Giải thích:**
- Gắn `dependencies=[Depends(require_roles("admin"))]` trực tiếp vào `APIRouter` giúp **tất cả** endpoint trong file `admin.py` tự động được bảo vệ bằng quyền `admin`. Sau này dù bạn thêm route mới vào file này cũng không bao giờ quên gắn kiểm tra quyền.

### 4.2. Chống tự khóa và tự hạ quyền (`set_user_status`, `set_user_role`)

```python
@router.patch("/users/{user_id}/status", response_model=UserResponse)
def set_user_status(
    user_id: str,
    body: UpdateUserStatusRequest,
    admin: CurrentAdmin,
) -> UserResponse:
    if not ObjectId.is_valid(user_id):
        raise ApiError(400, "ADMIN_INVALID_USER_ID", "ID người dùng không hợp lệ.")

    if user_id == admin.id and not body.is_active:
        raise ApiError(
            400,
            "ADMIN_SELF_ACTION_FORBIDDEN",
            "Không thể tự khóa tài khoản quản trị của chính bạn.",
        )
    ...
```

**Giải thích:**
- **Mục đích**: Ngăn tình huống Admin vô tình tự khóa (`is_active=False`) hoặc tự hạ quyền (`role="user"`) chính mình làm hệ thống không còn tài khoản quản trị nào.
- **Schema đầu vào** ([backend/app/schemas/admin.py](file:///c:/VIT%20AI/backend/app/schemas/admin.py)): Cả `UpdateUserStatusRequest` và `UpdateUserRoleRequest` đều đặt `ConfigDict(extra="forbid")` để từ chối mọi trường lạ gửi kèm trong JSON.

---

## 5. CLI Script cấp quyền Admin đầu tiên — `backend/scripts/set_user_role.py`

```python
normalized_email = args.email.strip().lower()
now = datetime.now(timezone.utc)

with create_mongo_client() as client:
    users = client[settings.mongodb_database]["users"]
    result = users.update_one(
        {"email": normalized_email},
        {"$set": {"role": args.role, "updated_at": now}},
    )
```

**Giải thích:**
- **Mục đích**: Cấp quyền `admin` cho tài khoản đầu tiên từ terminal của người vận hành mà **không mở bất kỳ API công khai nào** để tự nâng quyền.
- **Cách chạy** (từ thư mục `backend/`):
  ```powershell
  .\.venv\Scripts\python.exe -m scripts.set_user_role --email tenban@example.com --role admin
  ```
- **Trả về mã thoát (exit code)**: `0` nếu thành công, `2` nếu không tìm thấy email, `1` nếu lỗi kết nối MongoDB.

---

## 6. Giao diện Quản trị Frontend (Role-aware UI)

- **`frontend/src/components/layout/Sidebar.tsx`**:
  ```tsx
  {user?.role === 'admin' && (
    <button
      type="button"
      className={'nav-item' + (page === 'admin' ? ' active' : '')}
      aria-current={page === 'admin' ? 'page' : undefined}
      onClick={() => onNavigate('admin')}
    >
      <Icon name="person" size={19} /> {t('sidebar.admin')}
    </button>
  )}
  ```
  - Chỉ hiển thị mục **Quản trị / Admin** cho tài khoản có `role === 'admin'`.
- **`frontend/src/pages/AdminPage.tsx`** & **`frontend/src/services/api.ts`**:
  - Gọi 4 API `/api/admin/stats`, `/api/admin/users`, `/api/admin/users/{id}/status`, `/api/admin/users/{id}/role` thông qua `fetchProtectedApi` (tự gửi `HttpOnly` cookie và tự refresh khi `401`).
  - Disable sẵn nút **Khóa** và **Hạ User** trên chính dòng của Admin hiện tại (`isSelf`) để khớp với luật chống tự khóa ở Backend.
- **`frontend/src/i18n/locales/vi.json` & `en.json`**:
  - Bổ sung mã lỗi `AUTH_FORBIDDEN`, `ADMIN_INVALID_USER_ID`, `ADMIN_SELF_ACTION_FORBIDDEN`, `ADMIN_USER_NOT_FOUND` và toàn bộ nhãn giao diện trang Admin cho cả tiếng Việt lẫn tiếng Anh.

---

## 7. Hướng dẫn tự kiểm thử nhanh trên máy

1. **Cấp quyền Admin cho tài khoản của bạn**:
   ```powershell
   cd backend
   .\.venv\Scripts\python.exe -m scripts.set_user_role --email EMAIL_CUA_BAN --role admin
   ```
2. **Tải lại trang web (`F5`)**: Mục **Quản trị** sẽ xuất hiện trên Sidebar.
3. **Thử nghiệm các kịch bản**:
   - Đăng nhập bằng tài khoản `user` thường → không thấy mục Quản trị; nếu gọi thẳng `GET http://127.0.0.1:8000/api/admin/users` sẽ nhận `403 AUTH_FORBIDDEN`.
   - Đăng nhập bằng tài khoản `admin` → xem thống kê, tìm kiếm user, khóa một tài khoản test → tài khoản bị khóa lập tức bị đăng xuất (`401`) ở request tiếp theo.
