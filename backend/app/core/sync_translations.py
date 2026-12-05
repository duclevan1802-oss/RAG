import argparse
import ast
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from babel.messages.catalog import Catalog
from babel.messages.mofile import write_mo
from babel.messages.pofile import read_po, write_po
from app.core.config import BACKEND_DIR
from app.core.constants import BATCH_SIZE
from app.services.groq_chat import get_groq_model

PO_PATH = BACKEND_DIR / "locales" / "en" / "LC_MESSAGES" / "messages.po"



def collect_messages() -> tuple[set[str], list[str]]:
    messages: set[str] = set()
    dynamic: list[str] = []

    for path in sorted((BACKEND_DIR / "app").rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8-sig"), filename=str(path))

        for node in ast.walk(tree):
            if not isinstance(node, ast.Raise) or not isinstance(node.exc, ast.Call):
                continue

            call = node.exc
            if not isinstance(call.func, ast.Name) or call.func.id != "HTTPException":
                continue

            detail = next((kw.value for kw in call.keywords if kw.arg == "detail"), None)
            if detail is None and len(call.args) > 1:
                detail = call.args[1]

            if isinstance(detail, ast.Constant) and isinstance(detail.value, str):
                if detail.value.strip():
                    messages.add(detail.value)
            elif detail is not None:
                relative_path = path.relative_to(BACKEND_DIR).as_posix()
                dynamic.append(f"{relative_path}:{node.lineno}")

    return messages, dynamic


def translate_batch(messages: list[str]) -> dict[str, str]:

    source = {str(number): text for number, text in enumerate(messages, start=1)}
    model = get_groq_model().bind(response_format={"type": "json_object"})
    response = model.invoke([
        (
            "system",
            "Translate these API messages into concise English. Return a JSON object "
            "with exactly the input keys. Translate only the string values and "
            "preserve placeholders and technical names.",
        ),
        ("human", json.dumps(source, ensure_ascii=False)),
    ])

    if not isinstance(response.content, str):
        raise ValueError("Groq không trả JSON dạng chuỗi.")

    result = json.loads(response.content)
    if not isinstance(result, dict) or result.keys() != source.keys() or any(
        not isinstance(text, str) or not text.strip() for text in result.values()
    ):
        raise ValueError("Groq trả thiếu bản dịch hoặc sai định dạng.")

    return {original: result[key].strip() for key, original in source.items()}


def save_catalog(catalog: Catalog) -> None:
    PO_PATH.parent.mkdir(parents=True, exist_ok=True)

    with TemporaryDirectory(dir=PO_PATH.parent) as directory:
        po_temp = Path(directory) / "messages.po"
        mo_temp = Path(directory) / "messages.mo"

        with po_temp.open("wb") as output:
            write_po(output, catalog, sort_output=True)
        with mo_temp.open("wb") as output:
            write_mo(output, catalog)

        po_temp.replace(PO_PATH)
        mo_temp.replace(PO_PATH.with_suffix(".mo"))

#.\.venv\Scripts\python.exe -m app.core.sync_translations |--apply
def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--skip-unchanged", action="store_true")
    args = parser.parse_args()
    
    catalog = Catalog(locale="en", fuzzy=False)
    if PO_PATH.is_file():
        with PO_PATH.open("rb") as source:
            catalog = read_po(source, locale="en", abort_invalid=True)

    messages, dynamic = collect_messages()
    #biến lưu các câu đã dịch để tránh dịch lại những câu đã có trong messages.po
    already_translated = {entry.id for entry in catalog if entry.string}
    missing = sorted(messages - already_translated)
    print(f"{len(messages)} câu cố định, {len(missing)} câu chưa có bản dịch.")

    for location in dynamic:
        print(f"Cần xem câu động tại {location}")

    if not args.apply:
        for text in missing:
            print(f"- {text}")
        return

    if args.skip_unchanged and not missing and PO_PATH.with_suffix(".mo").is_file():
        print("Không có câu mới cần dịch.")
        return

    for start in range(0, len(missing), BATCH_SIZE):
        batch = missing[start:start + BATCH_SIZE]
        for original, translation in translate_batch(batch).items():
            entry = catalog.get(original)
            if entry is None:
                catalog.add(original, translation)
            else:
                entry.string = translation
                entry.flags.discard("fuzzy")

    save_catalog(catalog)
    print("Đã tạo messages.po và messages.mo.")


if __name__ == "__main__":
    main()