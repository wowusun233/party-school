"""Generate in-memory exports from authorized snapshots only."""
from io import BytesIO

from fastapi.responses import Response


def excel(rows):
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell
    book = Workbook(write_only=True)
    sheet = book.create_sheet("查询结果")
    columns = list(rows[0]) if rows else []
    sheet.append(columns)
    for row in rows:
        cells = []
        for key in columns:
            value = row.get(key)
            cell = WriteOnlyCell(sheet, value=value)
            if isinstance(value, str):
                cell.data_type = "s"
            cells.append(cell)
        sheet.append(cells)
    buffer = BytesIO()
    book.save(buffer)
    return Response(buffer.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition":"attachment; filename=analysis.xlsx"})


def report_lines(report):
    ev = report.get("evidence") or {}
    yield f"{report.get('period_start')} 至 {report.get('period_end')}  ·  综合分 {report.get('composite_score') if report.get('composite_score') is not None else '暂无数据'}"
    import re
    from itertools import zip_longest
    from app.services.learning_metrics import duration

    def clean(text):
        text = re.sub(r"内容\s*#\d+", "学习内容", text)
        text = re.sub(r"\s*·\s*记录\s*#\d+|\s*#\d+", "", text)
        return re.sub(r"(\d+)\s*秒", lambda m: duration(m[1]), text)

    if "seconds" in ev:
        yield f"有效学习 {duration(ev['seconds'])} · 活跃 {ev.get('active',0)} 天 · 完成 {ev.get('completed',0)} 项 · 练习 {ev.get('practice_count',0)} 次 · 考试 {ev.get('exam_count',0)} 次"
    yield clean(report.get("comments") or "")[:300]
    details = {d["name"]: d for d in ev.get("details", [])}
    divisor = sum(d["weight"] for d in details.values() if d["score"] is not None)
    missing = []
    for name, value in report["dimensions"].items():
        if value is None:
            missing.append(name)
            continue
        line = f"{name}  {value} 分"
        d = details.get(name)
        if d and divisor and d["score"] is not None:
            line += f" · 配置 {d['weight']}% · 实际 {100*d['weight']/divisor:.2f}% · 贡献 {d['contribution']} 分 · {d['status']}"
        yield line
    if missing:
        yield "缺少数据，未计分：" + "、".join(missing)
    diagnostic = ev.get("transfer_diagnostic")
    if diagnostic:
        if diagnostic["completed"]:
            yield (f"修订补学（不计分） · 完整题组 {diagnostic['completed']} · 全部答对 {diagnostic['passed']}"
                   f" · 基题与改写均正确 {diagnostic['paraphrase']} · 基题与条件题均正确 {diagnostic['condition']}")
        if diagnostic["retested"]:
            yield f"七日复测（不计分） · 答对 {diagnostic['retained']} / {diagnostic['retested']}"
    if ev.get("weak"):
        yield "优先复习：" + "、".join(w["category"] for w in ev["weak"][:3])[:100]
    for tip in list(dict.fromkeys(report.get("suggestions") or []))[:5]:
        yield "建议 · " + clean(tip)[:100]
    groups = {}
    for row in sorted(ev.get("sources") or [], reverse=True):
        label = re.match(r"(?:\d{4}-\d\d-\d\d )?(学习|完成|任务|练习|考试)", row)
        groups.setdefault(label[1] if label else "复习", []).append(clean(row))
    if groups:
        yield "依据摘要 · " + "、".join(f"{k} {len(v)} 条" for k,v in groups.items())
        examples = (row for batch in zip_longest(*groups.values()) for row in batch if row)
        for _, row in zip(range(5), examples):
            yield row if len(row) <= 45 else row[:44] + "…"


def pdf(title, lines):
    from app.services.learning_pdf import paragraph, render
    return render(title, [paragraph(line) for line in lines if line])
