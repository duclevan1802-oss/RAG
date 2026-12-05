# Khởi động riêng backend bằng uv và bật nạp lại khi sửa mã Python.

uv run python -m uvicorn app.main:app --reload --reload-include "*.mo"
