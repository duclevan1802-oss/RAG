import subprocess
import sys

from watchfiles import PythonFilter, watch
from app.core.config import BACKEND_DIR

def sync_translations() -> None:
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "app.core.sync_translations",
            "--apply",
            "--skip-unchanged",
        ],
        cwd=BACKEND_DIR,
        check=False,
    )

    if result.returncode != 0:
        print("Đồng bộ thất bại. Watcher sẽ thử lại khi bạn lưu file Python.")


def main() -> None:
    sync_translations()
    print("Đang theo dõi các file Python trong backend/app. Nhấn Ctrl+C để dừng.")

    try:
        for _ in watch(
            BACKEND_DIR / "app",
            watch_filter=PythonFilter(),
            debounce=1200,
            step=250,
        ):
            sync_translations()
    except KeyboardInterrupt:
        print("Đã dừng theo dõi bản dịch.")


if __name__ == "__main__":
    main()