"""Generate in-memory exports from authorized snapshots only."""
from io import BytesIO
import textwrap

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
    # Standard PDF Chinese CID font, no host font paths or external conversion services.
    text = [part for line in lines if line for part in textwrap.wrap(str(line), 39)]
    pages = [text[i:i+31] for i in range(0,len(text),31)] or [[]]
    kids = " ".join(f"{5+2*i} 0 R" for i in range(len(pages)))
    objects = ["<< /Type /Catalog /Pages 2 0 R >>",
               f"<< /Type /Pages /Count {len(pages)} /Kids [{kids}] >>",
               "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [4 0 R] >>",
               "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>"]
    for i, page in enumerate(pages):
        stream = "BT /F 18 Tf 48 785 Td 0.08 0.28 0.52 rg "
        for line in [f"{title}    {i+1}/{len(pages)}", *page]:
            stream += f"<{line.encode('utf-16-be').hex()}> Tj 0 -23 Td /F 12 Tf 0.1 0.16 0.23 rg\n"
        stream += "ET"
        objects.extend([f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F 3 0 R >> >> /Contents {6+2*i} 0 R >>",
                        f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream"])
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i,obj in enumerate(objects,1):
        offsets.append(len(out))
        out.extend(f"{i} 0 obj\n{obj}\nendobj\n".encode())
    start = len(out)
    out.extend(f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n".encode())
    for off in offsets:
        out.extend(f"{off:010d} 00000 n \n".encode())
    out.extend(f"trailer << /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n".encode())
    return Response(bytes(out), media_type="application/pdf", headers={"Content-Disposition":"attachment; filename=report.pdf"})
