"""给助手的完整回答或流式回答追加同一段提示。"""


def notes_suffix(body: str, notes: list[str]) -> str:
    """仅返回新增内容，流式正文可以原样逐块发出。"""
    if not notes or not body.strip():
        return ""
    # 模型可能省略标题前的空行。只识别单独成行的标题，不改写已发出的正文。
    heading = "\n温馨提示\n"
    _, separator, existing = body.rpartition(heading)
    seen = set(existing.splitlines()) if separator else set()
    pending = []
    for note in notes:
        note = note.strip()
        if note and note not in seen:
            pending.append(note)
            seen.add(note)
    if not pending:
        return ""
    prefix = "" if body.endswith("\n") else "\n"
    if not separator:
        prefix += heading
    return prefix + "\n".join(pending)


def with_notes(body: str, notes: list[str]) -> str:
    return body + notes_suffix(body, notes)
