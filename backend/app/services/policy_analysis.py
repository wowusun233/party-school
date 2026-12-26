"""本地修订比对与审题草案。只核对可验证的措辞和单一数值条件，不执行发布。"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from difflib import SequenceMatcher
from html.parser import HTMLParser

_NUM = r"[0-9零〇一二两三四五六七八九十百千]{1,12}"
_ARTICLE = re.compile(rf"第\s*({_NUM})\s*条(?:之{_NUM})?")
_HEADING = re.compile(rf"第\s*{_NUM}\s*[编章节]")
_THRESHOLD = 0.60
_MAX_PARTS = 500


class _VisibleText(HTMLParser):
    """保留段落边界，避免内联样式把条号与正文切开。"""

    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = None

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "template") and not self.hidden:
            self.hidden = tag
        if tag in ("br", "p", "div", "li", "tr", "h1", "h2", "h3", "section"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag == self.hidden:
            self.hidden = None
        if tag in ("p", "div", "li", "tr", "h1", "h2", "h3", "section"):
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def _parse(text: str) -> list[tuple[str, str]]:
    parser = _VisibleText()
    text = re.sub(r"\A\ufeff?---\s*\n.*?\n---[ \t]*\r?\n", "", text, flags=re.S)
    parser.feed(text)
    parser.close()
    lines = []
    for line in "".join(parser.parts).splitlines():
        line = re.sub(r"^\s*(?:#{1,6}|[-+*>])\s+", "", line)
        line = re.sub(r"\[([^]]+)]\([^)]*\)", r"\1", line)
        line = line.replace("**", "").replace("__", "").strip()
        if line:
            lines.extend(re.split(rf"(?<=。)\s*(?=第{_NUM}条\s)", line))

    # 正式条文下的款、项留在本条，避免与他条同名事项误合并。
    articles, paragraphs = [], []
    chapter = label = ""
    body = []
    for line in lines:
        article = _ARTICLE.match(line)
        heading = _HEADING.match(line)
        if article or heading:
            if label and body:
                articles.append((label, "\n".join(body)))
            label, body = "", []
            if heading:
                chapter = heading.group()
                continue
            label = re.sub(r"\s+", "", article.group())
            line = line[article.end():].lstrip().lstrip(".、：:").lstrip()
        if line:
            body.append(line)
            paragraphs.append((chapter + f"第{len(paragraphs) + 1}段", line))
    if label and body:
        articles.append((label, "\n".join(body)))
    parts = articles or paragraphs
    if not parts:
        raise ValueError("未找到可核对的正文，请检查材料内容。")
    if len(parts) > _MAX_PARTS:
        raise ValueError(f"单版超过{_MAX_PARTS}条或段，请分章核对。")
    return parts


def _number(token: str) -> int:
    if token.isdigit():
        return int(token)
    total = digit = 0
    for c in token.replace("两", "二").replace("〇", "零"):
        if c in "十百千":
            total += (digit or 1) * {"十": 10, "百": 100, "千": 1000}[c]
            digit = 0
        else:
            digit = digit * 10 + ("零一二三四五六七八九".index(c) if not c.isdigit() else int(c))
    return total + digit


def _grams(text):
    cleaned = re.sub(r"\W", "", text.casefold())
    return set(zip(cleaned, cleaned[1:]))


def _cosines(old, new):
    """按批推理，避免将整部长文同时填充至模型的最大输入长度。"""
    try:
        import numpy as np
        from ai_models import embedding

        if not embedding.embedding_available():
            return None
        docs = [body for _, body in old + new]
        matrix = np.vstack([embedding.encode_documents(docs[i:i + 8])
                            for i in range(0, len(docs), 8)])
        return matrix[:len(old)] @ matrix[len(old):].T
    except Exception:
        logging.getLogger(__name__).warning("条款对齐退回双字 Dice 匹配", exc_info=True)
        return None


def _align(old, new):
    """带跳过操作的加权最长公共子序列。条号不计入相似度。"""
    cos = _cosines(old, new)
    ga, gb = ([_grams(s) for _, s in parts] for parts in (old, new))
    m, n = len(old), len(new)
    scores = []
    for i, a in enumerate(ga):
        row = []
        for j, b in enumerate(gb):
            dice = 2 * len(a & b) / max(1, len(a) + len(b))
            score = dice if cos is None else .55 * float(cos[i, j]) + .45 * dice
            row.append(1.0 if old[i][1] == new[j][1] else min(1.0, max(0.0, score)))
        scores.append(row)

    # 只保留两行 DP 值及回溯方向。对角表示匹配，上/左表示旧/新文未配对。
    prev = [0.] * (n + 1)
    via = [bytearray(n + 1) for _ in range(m + 1)]
    for i, row in enumerate(scores, 1):
        dp = [0.]
        for j, score in enumerate(row, 1):
            choices = (prev[j], dp[-1], prev[j - 1] + score - _THRESHOLD)
            dp.append(max(choices))
            via[i][j] = choices.index(dp[-1])
        prev = dp

    changes = []
    i, j = m, n
    while i or j:
        move = via[i][j] if i and j else (1 if j else 0)
        a, x = old[i - 1] if move != 1 else ("", "")
        b, y = new[j - 1] if move != 0 else ("", "")
        i -= move != 1
        j -= move != 0
        if (a, x) == (b, y):
            continue
        score = 0.
        if move != 2:
            kind = "删除待核" if x else "新增待核"
        else:
            score = scores[i][j]
            # 近似并列时即使保序解唯一，也可能发生条文拆并或跨章移动。
            competing = max([v for k, v in enumerate(scores[i]) if k != j]
                            + [r[j] for k, r in enumerate(scores) if k != i], default=0.)
            if score - competing < .03:
                kind = "对应待核"
            else:
                kind = "条号调整" if x == y else "正文修订"
        # 长段保留完整证据，避免重复文本使逐字差分耗时过长。
        if x == y:
            diff = []
        elif max(len(x), len(y)) > 4000:
            diff = [dict(old=x, new=y)]
        else:
            diff = [dict(old=x[l:r], new=y[s:t]) for op, l, r, s, t in
                    SequenceMatcher(None, x, y, autojunk=False).get_opcodes() if op != "equal"]
        changes.append(dict(old_label=a, new_label=b, old_text=x, new_text=y, kind=kind,
                            score=round(score, 5), diff=diff))
    method = "BGE + Dice" if cos is not None else "Dice（本地向量不可用）"
    return changes[::-1], method + " · 保序动态规划"


_QUOTED = re.compile(r"""[“‘「『"']([^“”‘’「」『』"'\n]{1,90})[”’」』"']""")
_LITERAL = re.compile(r"(?:明确|明文|原文|逐字|直接)?(?:列举|列出|列明|明列|提及|出现|包含|列有|写有|找到|使用了|提到|包括)")
_VALUE = re.compile(rf"(?<![\d.负-])({_NUM})(个工作日|工作日|自然日|天|日|个月|年|小时|分钟|学时|次|分|人)")
_LIMIT = re.compile(r"(至少提前|不得少于|不得低于|不少于|不低于|至少|提前|超过|多于|大于|不超过|不得超过|至多|最多|少于|低于|不足)$")
_WAIVED = re.compile(r"已(?:经)?获(?:准|得)?(?:时限)?豁免|已(?:获)?批准免除时限")
_NOT_WAIVED = re.compile(r"未(?:经|获|获准|得到|取得)?(?:时限)?豁免|未(?:获)?批准免除时限|无豁免")
_EXCEPTION = re.compile(r"经批准免除时限的?除外|获准(?:时限)?豁免者?除外|经批准(?:可)?(?:豁免|免除)(?:时限)?")
_IMPLICATION = re.compile(r"允许|意味着|说明|因此|违法|合法|可以|禁止|适用于|应当|属于|不属于|但|除非|否则")


def _bool(value):
    return "正确" if value else "错误"


def _item(stem, answer, analysis):
    return dict(stem=stem, answer=_bool(answer), analysis=analysis)


def _literal_group(change, phrase, previous, current):
    """指定版本为唯一变量。同版改写，换版对照，均为逐字核对，不能推导许可。"""
    def item(version, verdict, form):
        label = change[f"{version}_label"]
        edition = "新版" if version == "new" else "旧版"
        where = f"旧版{change['old_label']}与新版{change['new_label']}对照"
        prompt = f"{where}。" + form.format(edition=edition, phrase=phrase)
        evidence = f"{edition}{label}{'可' if verdict else '未能'}逐字找到“{phrase}”。仅核对用语。"
        return _item(prompt, verdict, evidence)

    base = "{edition}原文出现了“{phrase}”。"
    return [
        item("new", current, base),
        item("new", current, "查阅{edition}对应条款，可以逐字找到“{phrase}”。"),
        item("old", previous, base),
    ], item("new", current, "核对摘录时，将“{phrase}”标为{edition}该条原文用语是准确的。")


def _literal(stem, change):
    """受限语法。只有直接问字面的题才把未出现判为否。"""
    quotes = list(_QUOTED.finditer(stem))
    if len(quotes) != 1:
        return None
    match = quotes[0]
    phrase = match[1]
    context = stem[:match.start()] + stem[match.end():]
    if not _LITERAL.search(context) or _IMPLICATION.search(context):
        return None
    if re.search(r"仅|只|全部|并非|并不|没有不|未必|不一定|除了|以外|之外|或|均|都|不是", context):
        return None
    negation = re.compile(r"(?:未|没有|不曾|不)(?:明确|明文|逐字|曾)?(?:列|提|出现|包含|包括|写)")
    negated = bool(negation.search(context))
    if re.search("否定|不|未|没有|从无", negation.sub("", context)):
        return None
    old, new = phrase in change["old_text"], phrase in change["new_text"]
    if not old and not new:
        return None
    proof = f"逐字核对“{phrase}”，旧版{'有' if old else '无'}，新版{'有' if new else '无'}。不据此推断行为是否允许。"
    group, delayed = _literal_group(change, phrase, old, new) if old != new else ([], None)
    return old != negated, new != negated, proof, group, delayed


@dataclass(frozen=True)
class _Limit:
    value: int
    unit: str
    operator: str
    wording: str
    waiver: bool
    scope: str

    def accepts(self, n, waived=False):
        if waived and self.waiver:
            return True
        return {">=": n >= self.value, ">": n > self.value,
                "<=": n <= self.value, "<": n < self.value}[self.operator]


def _limit(text):
    text = re.sub(r"\s+", "", text)
    values = list(_VALUE.finditer(text))
    if len(values) != 1 or len(values[0][1]) > 6:
        return None
    match = values[0]
    prefix = _LIMIT.search(text[:match.start()])
    suffix = re.match(r"(?:以上|以内|以下|内)", text[match.end():])
    rule = _EXCEPTION.sub("", text)
    if re.search(r"豁免|例外|除外|除非|但|不得提前|不能提前|无需|不必|或者|或是|不满", rule):
        return None
    if bool(prefix) == bool(suffix):
        return None
    word = (prefix or suffix).group()
    if word in ("超过", "多于", "大于"):
        operator = ">"
    elif word in ("少于", "低于", "不足"):
        operator = "<"
    elif word in ("最多", "至多", "不超过", "不得超过", "以内", "以下", "内"):
        operator = "<="
    else:
        operator = ">="
    wording = text[prefix.start() if prefix else match.start():
                   match.end() + (len(word) if suffix else 0)]
    return _Limit(_number(match[1]), match[2], operator, wording, bool(_EXCEPTION.search(text)),
                  text.replace(wording, "#"))


def _numeric_group(change, old, new, value):
    """从阈值左右和豁免状态寻找只改变一个输入即可翻转结论的对照。"""
    def item(number, waived=False, form=0):
        duration = f"{number}{new.unit}"
        condition = ("已获豁免，" if waived else "未获豁免，") if new.waiver else ""
        label = f"新版{change['new_label']}"
        if "提前" in new.wording and "请假" in new.scope and "提交" in new.scope:
            leave = "普通请假" if "普通请假" in new.scope else "请假"
            stem = (
                f"按{label}，{leave}时，{condition}提前{duration}提交就符合时限要求。",
                f"小李在{leave}生效前{duration}递交申请，{condition}这次提交符合{label}的时限要求。",
                f"小王的{leave}申请比请假开始时间早交了{duration}，{condition}按{label}可以认定为按时提交。",
            )[form]
        else:
            subject = "提前量" if "提前" in new.wording else "数值"
            stem = (
                f"按{label}，{condition}{subject}为{duration}，符合该项要求。",
                f"仅考虑{label}的这一项，{condition}{subject}是{duration}，可以达标。",
                f"复核{label}时，{condition}记录的{subject}是{duration}，可判为满足该条件。",
            )[form]
        accepted = new.accepts(number, waived)
        reason = "已获时限豁免" if waived else f"{duration}{'满足' if accepted else '不满足'}“{new.wording}”"
        return _item(stem, accepted, f"{label}规定“{new.wording}”。{reason}。")

    choices = sorted({v + k for v in (value, old.value, new.value)
                      for k in (-1, 0, 1) if v + k >= 0}, key=lambda n: (abs(n - value), n))
    base = next((n for n in choices if old.accepts(n) != new.accepts(n)), None)
    if base is None:
        return [], None
    contrast = next((n for n in choices if new.accepts(n) != new.accepts(base)), None)
    if new.waiver and not new.accepts(base):
        third = item(base, True)
    elif contrast is not None:
        third = item(contrast)
    else:
        return [], None
    other = next((n for n in choices if n != base and old.accepts(n) != new.accepts(n)), base)
    return [item(base), item(base, form=1), third], item(other, form=2)


def _numeric(stem, change):
    stem = re.sub(r"\s+", "", stem)
    old, new = (_limit(change[k]) for k in ("old_text", "new_text"))
    values = list(_VALUE.finditer(stem))
    if not old or not new or len(values) != 1 or len(values[0][1]) > 6:
        return None
    if old.unit != new.unit or old.unit != values[0][2] or old.scope != new.scope:
        return None
    if ("提前" in old.wording) != ("提前" in new.wording):
        return None
    if "提前" in old.wording and "提前" not in stem:
        return None
    if not re.search("符合|满足|达标", stem) or re.search(
        "不|未达|未符合|未满足|至少|至多|超过|以上|以下|少于|多于|或|但|除非|一定|仅需|没有|并非", stem
    ):
        return None
    waived, ordinary = bool(_WAIVED.search(stem)), bool(_NOT_WAIVED.search(stem))
    if (old.waiver and waived == ordinary) or (waived and not old.waiver):
        return None
    value = _number(values[0][1])
    a, b = old.accepts(value, waived), new.accepts(value, waived)
    status = "已获豁免" if waived else f"{value}{old.unit}"
    proof = f"仅核对数值条件。旧版要求“{old.wording}”，新版要求“{new.wording}”。{status}在新版下{'满足' if b else '不满足'}要求。"
    group, delayed = _numeric_group(change, old, new, value) if a != b else ([], None)
    return a, b, proof, group, delayed


def _reference(match):
    return _number(match[1]), match.group().split("条", 1)[1]


def _excerpt_group(change):
    """开放问题不代解。只从真实的差异上下文另拟版本辨析题。"""
    old, new = change["old_text"], change["new_text"]
    if old == new or max(len(old), len(new)) > 4000:
        return [], None
    for kind, i, j, k, l in SequenceMatcher(None, old, new).get_opcodes():
        if kind == "equal":
            continue
        for source, other, start, end, appeared in (
            (new, old, k, l, True), (old, new, i, j, False)
        ):
            if start == end:
                continue
            phrase = source[max(0, start - 6):min(start + 18, end + 6)].strip("。，； \n")
            if len(phrase) >= 3 and phrase not in other and not re.search("[“”\n]", phrase):
                return _literal_group(change, phrase, not appeared, appeared)
    return [], None


def suggest(question: dict, change: dict) -> dict:
    """显式关联也要核验原答案。无法双向求证时不改写原题。"""
    proposal = {key: question.get(key) or "" for key in ("stem", "answer", "analysis")}
    proposal["options"] = question.get("options") or []
    stem = proposal["stem"]

    def result(reason, group=None, delayed=None):
        return dict(question_id=question["id"], proposal=proposal, reason=reason,
                    group=group or [], delayed=delayed)

    if re.search(r"(?:19|20)\d\d(?:\s*年|[-./]|版)|[一二][〇零一二三四五六七八九]{3}年|旧版|原版|修订前|当时|过去|旧规定", stem):
        return result("题干指定历史日期或版本。保留原题，核实适用文本。")
    if not change["old_text"] or not change["new_text"]:
        return result("缺少一侧原文，可能新增、删除、移位或拆并。请人工确认依据，暂留原答案。")
    if change.get("kind") == "对应待核" or change.get("score", 1.) <= _THRESHOLD:
        return result("条款匹配证据不足。请核对两版对应关系，暂留原答案。")
    refs = list(_ARTICLE.finditer(stem))
    original = _ARTICLE.fullmatch(change["old_label"])
    if refs and (len(refs) > 1 or not original or _reference(refs[0]) != _reference(original)):
        return result("题干引用多个条款或与原条号不一致。请核对引用范围，暂留原答案。")
    solved = None
    if question.get("question_type") == "true_false":
        solved = _literal(stem, change) or _numeric(stem, change)
    if solved is None:
        if change["old_text"] == change["new_text"]:
            return result("正文未变。保留答案，请核对条号与解析。")
        group, delayed = _excerpt_group(change)
        return result("无法唯一判定原题。保留原答案，需人工复核。"
                      + ("另拟原文辨析题供审阅。" if group else ""), group, delayed)

    before, after, proof, group, delayed = solved
    actual = {"正确": True, "错误": False, "A": True, "B": False}.get(proposal["answer"])
    if proposal["answer"] in ("A", "B") and proposal["options"]:
        option = next((o["text"] for o in proposal["options"] if o["key"] == proposal["answer"]), "")
        actual = {"正确": True, "错误": False, "对": True, "错": False}.get(option.strip())
    if actual != before:
        return result(f"旧版核对为“{_bool(before)}”，与原答案不一致或无法识别。请人工核实，暂留原答案。")

    if refs:
        proposal["stem"] = _ARTICLE.sub(change["new_label"], stem, count=1)
    if before != after:
        proposal["answer"] = _bool(after)
        action = f"答案可能由“{_bool(before)}”变更为“{_bool(after)}”，请审核。"
    else:
        action = "答案不变，请核对引用和解析。"
    proposal["analysis"] = f"依据新版{change['new_label']}。{proof}"
    return result(action + proof, group, delayed)


def _candidate(question, index):
    """以条号、引文和相邻双字召回人工候选。只相同的题型或通用语不构成证据。"""
    stem = question.get("stem") or ""
    rest = " ".join([question.get("analysis") or ""]
                    + [o["text"] for o in question.get("options") or []])
    text = stem + " " + rest
    terms = _grams(_ARTICLE.sub("", text))
    if not terms:
        return None
    refs = {_reference(m) for m in _ARTICLE.finditer(stem)}
    quotes = _QUOTED.findall(stem)
    scores = []
    for idx, (body, grams, old_ref, new_ref) in enumerate(index):
        common = len(terms & grams)
        ref = old_ref in refs
        quoted = any(len(q) >= 2 and q in body for q in quotes)
        if refs and not ref and new_ref not in refs:
            continue
        coverage = common / len(terms)
        if not (quoted or ref and common >= 1 or common >= 4 and coverage >= .17 or common >= 8):
            continue
        scores.append((ref * 2 + quoted + coverage, idx))
    if not scores:
        return None
    scores.sort(reverse=True)
    score, idx = scores[0]
    return idx, len(scores) > 1 and score - scores[1][0] < .05


def analyze(old_text: str, new_text: str, questions: list[dict]) -> dict:
    """生成管理员待核对清单。线程内执行，不访问数据库或远程服务。"""
    changes, method = _align(_parse(old_text), _parse(new_text))
    index, candidates = [], []
    for change in changes:
        body = change["old_text"] + "\n" + change["new_text"]
        refs = [_ARTICLE.fullmatch(change[key]) for key in ("old_label", "new_label")]
        index.append((body, _grams(body), *(_reference(m) if m else None for m in refs)))
    for question in questions:
        match = _candidate(question, index)
        if match is None:
            continue
        idx, ambiguous = match
        change = changes[idx]
        if ambiguous:
            change = dict(change, kind="对应待核")
        candidates.append(dict(suggest(question, change), change_index=idx))
    return dict(changes=changes, candidates=candidates, method=method)
