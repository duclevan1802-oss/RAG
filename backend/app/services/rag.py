# Tạo prompt có hoặc không có nguồn, chuẩn hóa lịch sử trích dẫn và bổ sung chủ đề câu hỏi nối tiếp.

import re
from textwrap import dedent

from app.schemas.retrieval import RetrievedChunk

# Khớp các thẻ trích dẫn [Nguồn N] / [Source N] trong câu trả lời cũ để tránh lệch số nguồn ở lượt mới.
OLD_CITATION_PATTERN = re.compile(
    r"\s*\[\s*(?:ngu[ồo]n|source)\s+\d+\b[^\[\]\r\n]*\]",
    re.IGNORECASE,
)


def strip_old_citations(text: str) -> str:
    """Xóa thẻ [Nguồn N] / [Source N] khỏi câu trả lời cũ trước khi đưa vào history cho LLM."""
    return OLD_CITATION_PATTERN.sub("", text).strip()


def _escape_attr(value: str) -> str:
    return value.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;").replace(">", "&gt;")


def _escape_source_body(text: str) -> str:
    # Ngăn nội dung tài liệu tự đóng thẻ </source> hoặc </sources> để giả mạo cấu trúc prompt.
    return re.sub(r"</\s*sources?\s*>", lambda m: m.group(0).replace("<", "&lt;"), text, flags=re.IGNORECASE)


def build_general_prompt(question: str) -> str:
    instructions = dedent("""
        Không tìm thấy đoạn tài liệu phù hợp trong thư viện của người dùng cho câu hỏi này.

        QUY TẮC:
        - Nếu người dùng chào hỏi hoặc trò chuyện thông thường, trả lời tự nhiên và không nhắc đến tài liệu hay RAG.
        - Nếu câu hỏi rõ ràng hỏi về nội dung tài liệu riêng của người dùng, hãy nói rõ rằng thư viện hiện chưa có đoạn tài liệu phù hợp để trả lời.
        - Với câu hỏi kiến thức chung, trả lời trực tiếp bằng kiến thức chung và tuyệt đối không tạo hoặc ghi nguồn tài liệu giả.
    """).strip()
    return f"{instructions}\n\nCÂU HỎI:\n{question.strip()}"


def build_rag_prompt(
    question: str,
    chunks: list[RetrievedChunk],
) -> str:
    source_blocks: list[str] = []

    for index, chunk in enumerate(chunks, start=1):
        number = chunk.source_number or index
        safe_file = _escape_attr(chunk.filename)
        page_attr = f' page="{chunk.page_number}"' if chunk.page_number is not None else ""
        safe_body = _escape_source_body(chunk.text.strip())
        source_blocks.append(
            f'<source id="{number}" file="{safe_file}"{page_attr}>\n'
            f"{safe_body}\n"
            f"</source>"
        )

    sources_xml = "\n\n".join(source_blocks)
    rules = dedent("""
        QUY TẮC TRẢ LỜI & TRÍCH DẪN:
        - Bước 1 — Kiểm tra mức độ liên quan: Nếu các <source> nói về chủ đề khác và không thực sự trả lời cho câu hỏi, hãy bỏ qua hoàn toàn <source>, trả lời tự nhiên bằng kiến thức chung và tuyệt đối không gắn [Nguồn N] hay [Source N].
        - Bước 2 — Trả lời từ tài liệu khi thực sự liên quan: Ưu tiên trả lời trực tiếp, đầy đủ dựa trên các <source> liên quan. Nếu hai nguồn có thông tin khác nhau, nêu rõ cả hai kèm số nguồn tương ứng.
        - Chỉ gắn [Nguồn N] (khi trả lời tiếng Việt) hoặc [Source N] (khi trả lời tiếng Anh/ngôn ngữ khác) ngay sau câu thực sự lấy thông tin từ <source id="N">. Không gắn trích dẫn hình thức cho thông tin không nằm trong tài liệu.
        - Giữ đúng định dạng [Nguồn N] hoặc [Source N] (ví dụ: "Thông tin trích từ tài liệu [Nguồn 1]."). Nếu một câu dùng nhiều nguồn, tách thành từng thẻ riêng như [Nguồn 1] [Nguồn 2], không gộp thành [Nguồn 1, 2]. Chỉ dùng id xuất hiện trong lượt này; số nguồn ở các lượt hội thoại trước không còn hiệu lực.
        - Nếu tài liệu có liên quan nhưng chưa đủ cho một phần câu hỏi, hãy nói rõ phần nào tài liệu không đề cập. Nếu bổ sung bằng kiến thức chung, tách thành đoạn riêng (mở đầu bằng "Theo kiến thức chung:" hoặc "From general knowledge:") và tuyệt đối không gắn [Nguồn N]/[Source N] vào phần đó.
    """).strip()

    return (
        "Dưới đây là các đoạn trích từ thư viện tài liệu của người dùng:\n\n"
        f"<sources>\n{sources_xml}\n</sources>\n\n"
        f"{rules}\n\n"
        f"CÂU HỎI:\n{question.strip()}"
    )

# Nhận diện câu hỏi nối tiếp (quy chiếu hoặc yêu cầu giải thích sâu hơn) để ghép chủ đề lượt trước.
FOLLOW_UP_PATTERN = re.compile(
    r"\b(?:"
    r"nó|cái đó|điều đó|ý đó|phần đó|phần trên|đoạn trên|bước trước|vừa rồi|"
    r"giải thích kỹ hơn|giải thích rõ hơn|giải thích thêm|nói rõ hơn|nói thêm|"
    r"chi tiết hơn|cụ thể hơn|sâu hơn|cho ví dụ|ví dụ cụ thể|tóm tắt lại|"
    r"mở rộng thêm|còn gì nữa|tiếp tục|explain more|tell me more|elaborate|more details"
    r")\b",
    re.IGNORECASE,
)


def build_retrieval_query(
    question: str,
    history: list[dict[str, str]],
    *,
    force_context: bool = False,
) -> str:
    question = question.strip()

    if not force_context and not FOLLOW_UP_PATTERN.search(question):
        return question

    for message in reversed(history):
        if message["role"] != "user":
            continue

        previous_question = message["content"].strip()
        if (
            previous_question
            and not FOLLOW_UP_PATTERN.search(previous_question)
            and not is_casual_message(previous_question)
        ):
            # Ghép chủ đề cũ vào truy vấn embedding. Câu hỏi gốc vẫn được dùng khi dựng prompt trả lời.
            return f"{previous_question[:300]}\n{question}"

    return question

def is_casual_message(
    question: str,
) -> bool:
    normalized = (
        question
        .strip()
        .casefold()
        .rstrip("!?.")
    )

    casual_messages = {
        "xin chào",
        "chào",
        "chào bạn",
        "hello",
        "hi",
        "hey",
        "cảm ơn",
        "cảm ơn bạn",
        "bạn là ai",
        "bạn khỏe không",
    }

    return normalized in casual_messages
