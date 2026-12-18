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
    yield report.get("comments")
    if ev.get("sufficiency"):
        yield f"{ev['sufficiency']} · 参与评分 {ev.get('scored_dimensions', sum(1 for d in ev.get('details', []) if d.get('weight') and d.get('score') is not None))} 维"
    if ev.get("organization_note"):
        yield ev["organization_note"]
    yield ev.get("rule","历史报告未记录权重快照")
    for name, value in report["dimensions"].items():
        yield f"{name}  {value if value is not None else '暂无数据'}"
        for d in ev.get("details", []):
            if d["name"] == name:
                yield f"权重 {d['weight']}%  贡献 {d['contribution'] if d['contribution'] is not None else '—'}  {d['status']}"
                yield d["formula"]
                yield from d["metrics"]
                yield d["advice"]
    yield from report.get("suggestions", [])
    yield from ev.get("sources", [])


def pdf(title, lines):
    from app.services.learning_pdf import paragraph, render
    return render(title, [paragraph(line) for line in lines if line])
