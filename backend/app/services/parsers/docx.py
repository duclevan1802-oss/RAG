# Đọc đoạn văn và nội dung bảng DOCX theo thứ tự xuất hiện trong file.

import html
import re
from io import BytesIO
from zipfile import BadZipFile

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.exceptions import PackageNotFoundError
from docx.table import Table
from docx.text.paragraph import Paragraph
from lxml.etree import XMLSyntaxError

from app.schemas.document import DocumentTextBlock


class DOCXParsingError(Exception):
    pass


def _find_highlight_span(text: str, needle: str) -> tuple[int, int] | None:
    cleaned = needle.strip()
    if not cleaned or not text:
        return None

    exact_index = text.find(cleaned)
    if exact_index != -1:
        return exact_index, exact_index + len(cleaned)

    tokens = cleaned.split()
    if not tokens:
        return None

    pattern = r"\s+".join(re.escape(token) for token in tokens)
    match = re.search(pattern, text)
    if match:
        return match.start(), match.end()

    # Nếu chunk chỉ chứa một phần hoặc bị cắt ranh giới, khớp theo phần đầu (tối đa 12 từ).
    if len(tokens) > 6:
        head_pattern = r"\s+".join(re.escape(token) for token in tokens[:12])
        head_match = re.search(head_pattern, text)
        if head_match:
            end = min(len(text), head_match.start() + len(cleaned))
            return head_match.start(), end

    return None


def _wrap_run_style(escaped_text: str, *, bold: bool, italic: bool, underline: bool) -> str:
    result = escaped_text.replace("\n", "<br>")
    if underline:
        result = f"<u>{result}</u>"
    if italic:
        result = f"<em>{result}</em>"
    if bold:
        result = f"<strong>{result}</strong>"
    return result


def _render_plain_with_highlight(
    text: str,
    span: tuple[int, int] | None,
    has_anchor: list[bool],
) -> str:
    if not span:
        return html.escape(text).replace("\n", "<br>")

    start, end = span
    before = html.escape(text[:start]).replace("\n", "<br>")
    middle = html.escape(text[start:end]).replace("\n", "<br>")
    after = html.escape(text[end:]).replace("\n", "<br>")
    anchor = ' id="chunk-highlight"' if not has_anchor[0] else ""
    has_anchor[0] = True
    return f'{before}<mark{anchor} class="chunk-highlight">{middle}</mark>{after}'


def _render_paragraph_inner(
    paragraph: Paragraph,
    span: tuple[int, int] | None,
    has_anchor: list[bool],
) -> str:
    full_text = paragraph.text
    runs = paragraph.runs
    runs_concat = "".join(run.text for run in runs)

    # Nếu paragraph chứa hyperlink/XML ngoài runs, render theo full_text để không mất chữ.
    if not runs or runs_concat != full_text:
        return _render_plain_with_highlight(full_text, span, has_anchor)

    parts: list[str] = []
    cursor = 0
    for run in runs:
        run_text = run.text
        if not run_text:
            continue

        run_start = cursor
        run_end = cursor + len(run_text)
        cursor = run_end

        bold = bool(run.bold)
        italic = bool(run.italic)
        underline = bool(run.underline)

        if span is None or run_end <= span[0] or run_start >= span[1]:
            parts.append(
                _wrap_run_style(
                    html.escape(run_text),
                    bold=bold,
                    italic=italic,
                    underline=underline,
                )
            )
            continue

        hl_start = max(span[0], run_start) - run_start
        hl_end = min(span[1], run_end) - run_start

        if hl_start > 0:
            parts.append(
                _wrap_run_style(
                    html.escape(run_text[:hl_start]),
                    bold=bold,
                    italic=italic,
                    underline=underline,
                )
            )

        highlighted = _wrap_run_style(
            html.escape(run_text[hl_start:hl_end]),
            bold=bold,
            italic=italic,
            underline=underline,
        )
        anchor = ' id="chunk-highlight"' if not has_anchor[0] else ""
        has_anchor[0] = True
        parts.append(f'<mark{anchor} class="chunk-highlight">{highlighted}</mark>')

        if hl_end < len(run_text):
            parts.append(
                _wrap_run_style(
                    html.escape(run_text[hl_end:]),
                    bold=bold,
                    italic=italic,
                    underline=underline,
                )
            )

    return "".join(parts)


def _paragraph_tag_and_class(paragraph: Paragraph) -> tuple[str, list[str]]:
    style_name = (paragraph.style.name if paragraph.style else "") or ""
    lower = style_name.lower()
    classes: list[str] = []

    if lower == "title":
        tag = "h1"
        classes.append("doc-title")
    elif lower == "subtitle":
        tag = "p"
        classes.append("doc-subtitle")
    elif lower.startswith("heading "):
        suffix = lower.removeprefix("heading ").strip()
        level = int(suffix) if suffix.isdigit() and 1 <= int(suffix) <= 6 else 2
        tag = f"h{level}"
    else:
        tag = "p"
        if "list" in lower or paragraph._p.find("./{http://schemas.openxmlformats.org/wordprocessingml/2006/main}pPr/{http://schemas.openxmlformats.org/wordprocessingml/2006/main}numPr") is not None:
            classes.append("doc-list-item")

    align_map = {
        WD_ALIGN_PARAGRAPH.CENTER: "align-center",
        WD_ALIGN_PARAGRAPH.RIGHT: "align-right",
        WD_ALIGN_PARAGRAPH.JUSTIFY: "align-justify",
    }
    align_class = align_map.get(paragraph.alignment)
    if align_class:
        classes.append(align_class)

    return tag, classes


def render_docx_highlighted_html(
    content: bytes,
    filename: str,
    download_url: str,
    chunk_text: str,
    block_number: int | None = None,
    *,
    embed: bool = False,
) -> str:
    """Render file DOCX gốc thành trang tài liệu HTML giữ định dạng và bôi vàng đúng đoạn chunk."""
    try:
        document = Document(BytesIO(content))
        body_parts: list[str] = []
        has_anchor = [False]
        block_index = 0
        chunk_lines = [line.strip() for line in chunk_text.splitlines() if line.strip()]

        for item in document.iter_inner_content():
            if isinstance(item, Paragraph):
                block_index += 1
                raw_text = item.text
                if not raw_text.strip():
                    body_parts.append('<p class="doc-spacer"></p>')
                    continue

                should_match = (block_number is None) or (block_index == block_number)
                span = _find_highlight_span(raw_text, chunk_text) if should_match else None
                tag, classes = _paragraph_tag_and_class(item)
                class_attr = f' class="{" ".join(classes)}"' if classes else ""
                inner = _render_paragraph_inner(item, span, has_anchor)
                body_parts.append(f"<{tag}{class_attr}>{inner}</{tag}>")

            elif isinstance(item, Table):
                block_index += 1
                should_match = (block_number is None) or (block_index == block_number)
                rows_html: list[str] = []
                for row_idx, row in enumerate(item.rows):
                    cell_tag = "th" if row_idx == 0 else "td"
                    cells_html: list[str] = []
                    for cell in row.cells:
                        cell_text = cell.text.strip()
                        cell_span = None
                        if should_match and cell_text:
                            cell_span = _find_highlight_span(cell_text, chunk_text)
                            if cell_span is None:
                                for line in chunk_lines:
                                    for piece in line.split("\t"):
                                        piece = piece.strip()
                                        if len(piece) >= 4 and piece in cell_text:
                                            cell_span = _find_highlight_span(cell_text, piece)
                                            if cell_span is not None:
                                                break
                                    if cell_span is not None:
                                        break
                        rendered_cell = _render_plain_with_highlight(
                            cell_text, cell_span, has_anchor
                        )
                        cells_html.append(f"<{cell_tag}>{rendered_cell}</{cell_tag}>")
                    rows_html.append(f"<tr>{''.join(cells_html)}</tr>")
                body_parts.append(f'<table class="doc-table"><tbody>{"".join(rows_html)}</tbody></table>')

        safe_title = html.escape(filename)
        safe_download = html.escape(download_url, quote=True)
        rendered_body = "\n".join(body_parts)
        toolbar_html = (
            ""
            if embed
            else f"""  <header class="viewer-bar">
    <span class="viewer-title" title="{safe_title}">{safe_title}</span>
    <a class="viewer-download" href="{safe_download}">Tải file gốc</a>
  </header>"""
        )

        return f"""<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{safe_title}</title>
  <style>
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      background: #2b2d31;
      color: #1f2328;
      font-family: "Calibri", "Segoe UI", system-ui, -apple-system, sans-serif;
      line-height: 1.65;
    }}
    .viewer-bar {{
      position: sticky;
      top: 0;
      z-index: 10;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 10px 20px;
      background: #1e1f22;
      color: #f2f3f5;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }}
    .viewer-title {{
      font-size: 14px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }}
    .viewer-download {{
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 6px;
      background: #2b2d31;
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: #f2f3f5;
      text-decoration: none;
      font-size: 13px;
      font-weight: 500;
    }}
    .viewer-download:hover {{
      background: #383a40;
    }}
    .paper-wrap {{
      padding: 28px 16px 48px;
      display: flex;
      justify-content: center;
    }}
    .paper {{
      width: 100%;
      max-width: 820px;
      min-height: calc(100vh - 120px);
      background: #ffffff;
      padding: 56px 64px;
      border-radius: 4px;
      box-shadow: 0 6px 28px rgba(0, 0, 0, 0.35);
      font-size: 15px;
    }}
    .paper h1, .paper h2, .paper h3, .paper h4, .paper h5, .paper h6 {{
      margin: 1.2em 0 0.45em;
      line-height: 1.3;
      color: #111827;
    }}
    .paper h1.doc-title {{
      font-size: 24px;
      margin-top: 0;
    }}
    .paper p {{
      margin: 0 0 0.75em;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }}
    .paper p.doc-subtitle {{
      color: #4b5563;
      font-size: 14px;
    }}
    .paper p.doc-spacer {{
      margin: 0.4em 0;
    }}
    .paper p.doc-list-item {{
      padding-left: 1.4em;
      position: relative;
    }}
    .paper p.doc-list-item::before {{
      content: "•";
      position: absolute;
      left: 0.4em;
      color: #4b5563;
    }}
    .align-center {{ text-align: center; }}
    .align-right {{ text-align: right; }}
    .align-justify {{ text-align: justify; }}
    .doc-table {{
      width: 100%;
      border-collapse: collapse;
      margin: 1em 0;
      font-size: 14px;
    }}
    .doc-table th, .doc-table td {{
      border: 1px solid #d1d5db;
      padding: 8px 10px;
      text-align: left;
      vertical-align: top;
    }}
    .doc-table th {{
      background: #f3f4f6;
      font-weight: 600;
    }}
    mark.chunk-highlight {{
      background: #fff176;
      color: #111827;
      padding: 1px 2px;
      border-radius: 2px;
    }}
    @media (max-width: 640px) {{
      .paper {{ padding: 28px 20px; }}
    }}
  </style>
</head>
<body>
{toolbar_html}
  <main class="paper-wrap">
    <article class="paper">
      {rendered_body}
    </article>
  </main>
  <script>
    window.addEventListener('DOMContentLoaded', function () {{
      var el = document.getElementById('chunk-highlight');
      if (el) el.scrollIntoView({{ behavior: 'smooth', block: 'center' }});
    }});
  </script>
</body>
</html>"""
    except (
        BadZipFile,
        PackageNotFoundError,
        XMLSyntaxError,
        KeyError,
        OSError,
        ValueError,
    ) as error:
        raise DOCXParsingError(
            "Không đọc được DOCX. File có thể bị hỏng hoặc sai định dạng."
        ) from error


def extract_docx_text(content: bytes) -> list[DocumentTextBlock]:
    try:
        document = Document(BytesIO(content))
        blocks = []

        for item in document.iter_inner_content():
            if isinstance(item, Paragraph):
                text = item.text.strip()
                kind = "paragraph"

            elif isinstance(item, Table):
                rows = [
                    "\t".join(cell.text.strip() for cell in row.cells)
                    for row in item.rows
                ]

                text = "\n".join(rows).strip()
                kind = "table"

            else:
                continue

            blocks.append(
                DocumentTextBlock(
                    block_number=len(blocks) + 1,
                    kind=kind,
                    text=text,
                    has_text=bool(text),
                )
            )

        return blocks

    except (
        BadZipFile,
        PackageNotFoundError,
        XMLSyntaxError,
        KeyError,
        OSError,
        ValueError,
    ) as error:
        raise DOCXParsingError(
            "Không đọc được DOCX. File có thể bị hỏng hoặc sai định dạng."
        ) from error