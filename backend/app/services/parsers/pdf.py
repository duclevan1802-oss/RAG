# Đọc lớp văn bản có sẵn trong từng trang PDF và đánh dấu trang có chữ.

import pymupdf

from app.schemas.document import DocumentPageText


class PDFParsingError(Exception):
    pass


def extract_pdf_text(content: bytes) -> list[DocumentPageText]:
    try:
        with pymupdf.open(stream=content, filetype="pdf") as document:
            if not document.is_pdf:
                raise PDFParsingError("Nội dung file không phải PDF.")

            if document.needs_pass:
                raise PDFParsingError(
                    "PDF được bảo vệ bằng mật khẩu, chưa thể đọc."
                )

            pages = []

            for index, page in enumerate(document):
                text = page.get_text("text", sort=True).strip()

                pages.append(
                    DocumentPageText(
                        page_number=index + 1,
                        text=text,
                        has_text=bool(text),
                    )
                )

            return pages

    except (RuntimeError, ValueError) as error:
        raise PDFParsingError(
            "Không đọc được PDF. File có thể bị hỏng hoặc sai định dạng."
        ) from error


def highlight_pdf_chunk(
    content: bytes,
    chunk_text: str,
    page_number: int | None = None,
) -> bytes:
    """Tô sáng (highlight) trực tiếp đoạn chunk trên file PDF gốc bằng PyMuPDF."""
    needle = chunk_text.strip()
    if not needle:
        return content

    try:
        with pymupdf.open(stream=content, filetype="pdf") as document:
            if not document.is_pdf or document.needs_pass or len(document) == 0:
                return content

            if page_number is not None and 1 <= page_number <= len(document):
                target_pages = [document[page_number - 1]]
            else:
                target_pages = list(document)

            for page in target_pages:
                quads = page.search_for(needle, quads=True)
                if not quads:
                    # Nếu chunk trải nhiều dòng, tìm từng dòng không rỗng để bôi màu chính xác.
                    lines = [line.strip() for line in needle.splitlines() if len(line.strip()) >= 4]
                    for line in lines:
                        quads.extend(page.search_for(line, quads=True))
                if not quads:
                    # Fallback theo cụm từ ngắn khi xuống dòng trong PDF khác với chunk.
                    words = needle.split()
                    step = 8
                    for start in range(0, len(words), step):
                        phrase = " ".join(words[start:start + step])
                        if len(phrase) >= 6:
                            quads.extend(page.search_for(phrase, quads=True))

                if quads:
                    annot = page.add_highlight_annot(quads)
                    annot.set_colors(stroke=(1.0, 0.92, 0.23))
                    annot.update()
                    break

            return document.tobytes(deflate=True)
    except (RuntimeError, ValueError):
        return content