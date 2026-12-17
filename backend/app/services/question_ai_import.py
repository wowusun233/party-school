"""AI 智能识别题库导入。

流程：
    上传 .docx / .txt → 提取纯文本 → 按段落分块交给大模型 → 解析 JSON
    → 规范化 + 校验 → 返回逐题列表给管理员确认 → 由 import_questions 落库。
"""

from __future__ import annotations

import io
import json
import logging
import re
import zipfile
from typing import Any
from xml.etree import ElementTree as ET

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import BadRequestException
from app.models.question import (
    DifficultyEnum,
    Question,
    QuestionCategory,
    QuestionStatusEnum,
    QuestionTypeEnum,
)
from app.services.question_service import _validate_answer_format

logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_TEXT_CHARS = 30000
CHUNK_CHARS = 4000
MAX_CHUNKS = 8
AI_TIMEOUT_SECONDS = 90
MAX_IMPORT_ITEMS = 500

_W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
TYPE_LABELS = {"single_choice": "单选", "multi_choice": "多选", "true_false": "判断"}

SYSTEM_PROMPT = """你是题库录入助手。请从用户给出的文本中识别所有试题，输出 JSON。

只输出一个 JSON 对象，不要输出解释文字：
{"questions":[
  {"type":"single_choice|multi_choice|true_false",
   "category":"分类名（如 党章党规、党史知识），原文没有就留空字符串",
   "difficulty":"easy|medium|hard，原文没写就填 medium",
   "stem":"题干，不包含选项和答案",
   "options":{"A":"选项内容","B":"...","C":"...","D":"..."},
   "answer":"答案",
   "analysis":"解析，原文没有就留空字符串",
   "score":1}
]}

规则：
1. single_choice 答案填一个字母（如 A）；multi_choice 答案写在一起（如 ABD，按字母顺序）；true_false 的 options 留空 {}，answer 只能填「正确」或「错误」。
2. 原文的题型标记（单选题 / 多选题 / 判断题）要转换成上面的英文值。
3. 判断题没有选项，不要编造选项。
4. 答案必须来自原文；原文没写答案就留空字符串，不要推测。
5. 不要把说明文字、标题、分数说明当成题目。
6. 没有识别到题目时返回 {"questions":[]}。"""


# ── 文本提取 ────────────────────────────────────────────────────────────────


def extract_docx_text(data: bytes) -> str:
    """从 .docx（zip + document.xml）提取段落文本，不依赖 python-docx。"""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
        xml = zf.read("word/document.xml")
    except Exception as exc:  # noqa: BLE001
        raise BadRequestException("无法解析 Word 文件，请确认是 .docx 格式") from exc

    try:
        root = ET.fromstring(xml)
    except Exception as exc:  # noqa: BLE001
        raise BadRequestException("Word 文件内容损坏，无法解析") from exc

    paras: list[str] = []
    for p in root.iter(_W_NS + "p"):
        pieces = [t.text or "" for t in p.iter(_W_NS + "t")]
        line = "".join(pieces).strip()
        if line:
            paras.append(line)
    return "\n".join(paras)


def extract_text(filename: str, data: bytes) -> str:
    name = (filename or "").lower()
    if name.endswith(".docx"):
        text = extract_docx_text(data)
    elif name.endswith(".txt") or name.endswith(".md"):
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = data.decode("gbk", errors="replace")
    elif name.endswith(".doc"):
        raise BadRequestException("暂不支持旧版 .doc，请在 Word 里「另存为」.docx 再上传")
    else:
        raise BadRequestException("只支持 .docx / .txt 文件")

    text = text.strip()
    if not text:
        raise BadRequestException("文件里没有可识别的文字")
    if len(text) > MAX_TEXT_CHARS:
        text = text[:MAX_TEXT_CHARS]
    return text


def _split_chunks(text: str) -> list[str]:
    paras = [p.strip() for p in text.splitlines() if p.strip()]
    chunks: list[str] = []
    cur = ""
    for p in paras:
        pieces = [p] if len(p) <= CHUNK_CHARS else [p[i : i + CHUNK_CHARS] for i in range(0, len(p), CHUNK_CHARS)]
        for piece in pieces:
            if len(cur) + len(piece) + 1 <= CHUNK_CHARS:
                cur = (cur + "\n" + piece).strip()
            else:
                if cur:
                    chunks.append(cur)
                cur = piece
    if cur:
        chunks.append(cur)
    return chunks[:MAX_CHUNKS]


# ── AI 调用与解析 ───────────────────────────────────────────────────────────


def _parse_ai_content(content: str) -> list[dict]:
    content = (content or "").strip()
    if not content:
        return []
    if content.startswith("```"):
        content = re.sub(r"^```[a-zA-Z]*\s*", "", content)
        content = re.sub(r"\s*```$", "", content)
    try:
        data = json.loads(content)
    except Exception:  # noqa: BLE001
        m = re.search(r"\{[\s\S]*\}", content)
        if not m:
            return []
        data = json.loads(m.group(0))

    if isinstance(data, list):
        return [x for x in data if isinstance(x, dict)]
    if isinstance(data, dict):
        for key in ("questions", "items", "data", "list"):
            v = data.get(key)
            if isinstance(v, list):
                return [x for x in v if isinstance(x, dict)]
    return []


async def _ask_ai(text: str) -> list[dict]:
    from ai_models import create_client, get_model  # noqa: PLC0415

    client = create_client()
    model = get_model()
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": text},
    ]
    try:
        try:
            resp = await client.chat.completions.create(
                model=model,
                messages=messages,
                temperature=0,
                max_tokens=4000,
                response_format={"type": "json_object"},
                timeout=AI_TIMEOUT_SECONDS,
            )
        except Exception:  # noqa: BLE001 — 模型/SDK 不支持 json_object 时退回普通调用
            resp = await client.chat.completions.create(
                model=model,
                messages=messages,
                temperature=0,
                max_tokens=4000,
                timeout=AI_TIMEOUT_SECONDS,
            )
        content = (resp.choices[0].message.content or "").strip()
        return _parse_ai_content(content)
    except Exception as exc:  # noqa: BLE001
        logger.warning("[ai_question_import] AI 调用失败: %s", exc)
        raise BadRequestException(f"AI 识别失败：{exc}") from exc


# ── 规范化 ──────────────────────────────────────────────────────────────────


def _norm_type(value: Any) -> str:
    s = str(value or "").strip().lower()
    if s in {"single_choice", "single", "单选", "单选题", "单项选择", "单项选择题"}:
        return "single_choice"
    if s in {"multi_choice", "multiple", "multi", "多选", "多选题", "多项选择", "多项选择题"}:
        return "multi_choice"
    if s in {"true_false", "judge", "judgement", "判断", "判断题", "对错题"}:
        return "true_false"
    return ""


def _letters(answer: str) -> list[str]:
    return sorted(set(re.findall(r"[A-H]", (answer or "").upper())))


def _infer_type(options: dict, answer: str) -> str:
    if options:
        return "multi_choice" if len(_letters(answer)) > 1 else "single_choice"
    return "true_false" if answer else "single_choice"


def _norm_difficulty(value: Any) -> str:
    s = str(value or "").strip().lower()
    if s in {"easy", "简单", "容易", "低"}:
        return "easy"
    if s in {"hard", "difficult", "困难", "难", "高"}:
        return "hard"
    return "medium"


def _norm_options(value: Any) -> dict[str, str]:
    result: dict[str, str] = {}
    if isinstance(value, dict):
        for k, v in value.items():
            key = str(k).strip().upper()
            text = str(v or "").strip()
            if key and text:
                result[key] = text
    elif isinstance(value, list):
        for i, item in enumerate(value):
            if isinstance(item, dict):
                key = str(item.get("key") or item.get("label") or "").strip().upper()
                text = str(item.get("text") or item.get("content") or "").strip()
            else:
                key, text = "", str(item).strip()
            if not key:
                key = chr(65 + i)
            if text:
                result[key] = text
    return result


def _norm_answer(qtype: str, answer: str) -> str:
    a = str(answer or "").strip()
    if not a:
        return ""
    if qtype == "true_false":
        s = a.upper().replace(" ", "")
        if s in {"正确", "对", "是", "T", "TRUE", "√", "A"}:
            return "正确"
        if s in {"错误", "错", "否", "F", "FALSE", "×", "B"}:
            return "错误"
        if a.startswith("对") or a.startswith("正"):
            return "正确"
        if a.startswith("错") or a.startswith("否"):
            return "错误"
        return ""
    if qtype == "multi_choice":
        return "".join(_letters(a))
    letters = _letters(a)
    return letters[0] if letters else ""


def _normalize_question(raw: Any) -> tuple[dict | None, str | None]:
    if not isinstance(raw, dict):
        return None, "题目格式不是对象"

    stem = str(raw.get("stem") or raw.get("question") or raw.get("title") or "").strip()
    if not stem:
        return None, "缺少题干"

    options = _norm_options(raw.get("options"))
    answer_raw = raw.get("answer") if raw.get("answer") is not None else raw.get("correct_answer", "")
    qtype = _norm_type(raw.get("type")) or _infer_type(options, str(answer_raw or ""))
    if qtype == "true_false":
        options = {}

    answer = _norm_answer(qtype, str(answer_raw or ""))
    try:
        score = float(raw.get("score") or 1)
    except (TypeError, ValueError):
        score = 1.0
    if score <= 0:
        score = 1.0

    q: dict[str, Any] = {
        "type": qtype,
        "type_label": TYPE_LABELS.get(qtype, qtype),
        "category": str(raw.get("category") or raw.get("category_name") or "").strip(),
        "difficulty": _norm_difficulty(raw.get("difficulty")),
        "stem": stem,
        "options": options,
        "answer": answer,
        "analysis": str(raw.get("analysis") or raw.get("explanation") or "").strip(),
        "score": score,
    }

    problem = None
    if not answer:
        problem = "未识别到答案"
    else:
        try:
            _validate_answer_format(
                QuestionTypeEnum(qtype),
                answer,
                [{"key": k, "text": v} for k, v in options.items()],
            )
        except Exception as exc:  # noqa: BLE001
            problem = str(exc)
    if problem:
        q["problem"] = problem
    return q, None


# ── 对外：解析上传文件 ──────────────────────────────────────────────────────


async def parse_upload(file) -> dict[str, Any]:
    filename = getattr(file, "filename", "") or ""
    data = await file.read()
    if not data:
        raise BadRequestException("文件为空")
    if len(data) > MAX_UPLOAD_BYTES:
        raise BadRequestException("文件不能超过 10MB")

    text = extract_text(filename, data)
    chunks = _split_chunks(text)
    if not chunks:
        raise BadRequestException("文件里没有可识别的文字")

    raw_questions: list[dict] = []
    errors: list[dict] = []
    for i, ch in enumerate(chunks, 1):
        try:
            raw_questions.extend(await _ask_ai(ch))
        except BadRequestException as exc:
            if len(chunks) == 1:
                raise
            errors.append({"chunk": i, "error": str(exc)})

    questions: list[dict] = []
    for raw in raw_questions:
        q, err = _normalize_question(raw)
        if q:
            questions.append(q)
        elif err:
            errors.append({"row": len(raw_questions), "error": err})

    return {
        "total": len(questions),
        "questions": questions,
        "errors": errors,
        "chunks": len(chunks),
        "truncated": len(text) >= MAX_TEXT_CHARS,
    }


# ── 对外：导入已确认的题目 ──────────────────────────────────────────────────


async def import_questions(db: AsyncSession, items: list, user_id: int) -> dict[str, Any]:
    if not isinstance(items, list) or not items:
        raise BadRequestException("没有可导入的题目")
    if len(items) > MAX_IMPORT_ITEMS:
        raise BadRequestException(f"一次最多导入 {MAX_IMPORT_ITEMS} 题")

    total = len(items)
    success = 0
    errors: list[dict] = []

    for idx, raw in enumerate(items, 1):
        try:
            q, err = _normalize_question(raw)
            if not q:
                raise BadRequestException(err or "题目格式不正确")
            if not q["answer"]:
                raise BadRequestException("答案为空，请核对原文件后手动补全")

            qtype = QuestionTypeEnum(q["type"])
            options = q["options"]
            _validate_answer_format(
                qtype, q["answer"], [{"key": k, "text": v} for k, v in options.items()]
            )

            category_id = None
            if q["category"]:
                cat = (
                    await db.execute(
                        select(QuestionCategory).where(QuestionCategory.name == q["category"])
                    )
                ).scalar_one_or_none()
                if cat:
                    category_id = cat.id

            question = Question(
                category_id=category_id,
                question_type=qtype,
                difficulty=DifficultyEnum(q["difficulty"]),
                stem=q["stem"],
                options=options,
                answer=q["answer"],
                analysis=q["analysis"] or None,
                score=q["score"],
                status=QuestionStatusEnum.active,
                created_by=user_id,
            )
            db.add(question)
            success += 1
        except Exception as exc:  # noqa: BLE001
            errors.append({"row": idx, "error": str(exc)})

    if success > 0:
        await db.commit()

    return {"total": total, "success": success, "errors": errors}


# ── 对外：Word 文本提取（供测试与其它入口复用）──────────────────────────────


def extract_from_bytes(filename: str, data: bytes) -> str:
    return extract_text(filename, data)
