"""RAG 知识库的两张表。

为什么拆两张表而不是一张
------------------------
换 embedding 模型时，只需要清空 `content_embeddings` 重算，文本块与切块
结果原样保留。若把向量塞进 `content_chunks`，换模型就得连切块一起重做 ——
而切块恰恰是最难调的部分（边界、重叠、长度）。
"""

from datetime import datetime

from sqlalchemy import (
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class ContentChunk(Base):
    __tablename__ = "content_chunks"
    __table_args__ = (
        UniqueConstraint("content_id", "chunk_index", name="uq_chunk_content_idx"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    content_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("learning_contents.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    chunk_index: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    heading_path: Mapped[str] = mapped_column(String(300), default="")
    char_start: Mapped[int] = mapped_column(Integer, default=0)
    char_end: Mapped[int] = mapped_column(Integer, default=0)
    # 建块时该篇正文的 md5：判断内容变了没有，没变就跳过重建
    content_hash: Mapped[str] = mapped_column(String(32), default="", index=True)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    def __repr__(self) -> str:
        return f"<ContentChunk(content_id={self.content_id}, index={self.chunk_index})>"


class ContentEmbedding(Base):
    __tablename__ = "content_embeddings"

    chunk_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("content_chunks.id", ondelete="CASCADE"),
        primary_key=True,
    )
    model: Mapped[str] = mapped_column(String(80), default="")
    dim: Mapped[int] = mapped_column(Integer, default=0)
    vector: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)

    def __repr__(self) -> str:
        return f"<ContentEmbedding(chunk_id={self.chunk_id}, dim={self.dim})>"
