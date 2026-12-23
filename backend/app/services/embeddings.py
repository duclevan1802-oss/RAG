# Dùng cùng model Sentence Transformers để tạo vector cho tài liệu và câu hỏi.

from collections.abc import Callable
from functools import lru_cache

from sentence_transformers import SentenceTransformer

from app.core.config import settings
from app.core.constants import BATCH_SIZE, EMBEDDING_MAX_SEQ_LENGTH


@lru_cache(maxsize=1)
def get_embedding_model() -> SentenceTransformer:
    model = SentenceTransformer(settings.embedding_model)
    model.max_seq_length = EMBEDDING_MAX_SEQ_LENGTH

    return model


def create_embeddings(
    texts: list[str],
    on_progress: Callable[[int, int], None] | None = None,
    is_cancelled: Callable[[], bool] | None = None,
) -> list[list[float]]:
    if not texts:
        return []

    model = get_embedding_model()
    total = len(texts)

    if on_progress is None and is_cancelled is None:
        vectors = model.encode(
            texts,
            batch_size=BATCH_SIZE,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        return vectors.tolist()

    all_vectors: list[list[float]] = []
    for start in range(0, total, BATCH_SIZE):
        if is_cancelled is not None and is_cancelled():
            raise InterruptedError("Quá trình tạo embedding đã bị hủy.")
        batch = texts[start:start + BATCH_SIZE]
        vectors = model.encode(
            batch,
            batch_size=BATCH_SIZE,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        all_vectors.extend(vectors.tolist())
        if on_progress is not None:
            on_progress(min(start + len(batch), total), total)

    return all_vectors
