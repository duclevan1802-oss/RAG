"""CLI cấp hoặc hạ quyền vai trò (admin/user) theo email.

Chạy từ thư mục backend:
    python -m scripts.set_user_role --email admin@example.com --role admin
"""

import argparse
from datetime import datetime, timezone

from pymongo.errors import PyMongoError


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Cập nhật vai trò (user/admin) cho tài khoản VIT AI theo email."
    )
    parser.add_argument("--email", required=True, help="Email của tài khoản cần đổi vai trò.")
    parser.add_argument(
        "--role",
        required=True,
        choices=("user", "admin"),
        help="Vai trò đích (user hoặc admin).",
    )
    args = parser.parse_args()

    from app.core.config import settings
    from app.db.mongodb import create_mongo_client

    normalized_email = args.email.strip().lower()
    now = datetime.now(timezone.utc)

    try:
        with create_mongo_client() as client:
            users = client[settings.mongodb_database]["users"]
            result = users.update_one(
                {"email": normalized_email},
                {"$set": {"role": args.role, "updated_at": now}},
            )
    except PyMongoError as error:
        print(f"Không thể kết nối MongoDB ({type(error).__name__}).")
        return 1

    if result.matched_count == 0:
        print(f"Không tìm thấy tài khoản với email: {normalized_email}")
        return 2

    print(f"Đã cập nhật vai trò của {normalized_email} thành '{args.role}'.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
