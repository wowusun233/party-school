"""Searchable PDF reports. Embed the glyphs used by each snapshot."""
import re
from io import BytesIO
from itertools import zip_longest
from pathlib import Path
from threading import Lock
from xml.sax.saxutils import escape

from fastapi.responses import Response
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Flowable, LongTable, Paragraph, SimpleDocTemplate, TableStyle

FONT = "SchoolSC"
BLUE = "#184E84"
INK = "#213851"
MUTED = "#556D83"
WIDTH = A4[0] - 84
_lock = Lock()
pdfmetrics.registerFont(TTFont(FONT, str(Path(__file__).parents[1] / "fonts/NotoSansSC.ttf")))


def paragraph(value, size=10, color=INK, heading=False):
    text = escape(str(value if value is not None else "暂无数据")).replace("\n", "<br/>")
    text = re.sub(r"\*\*(.+?)\*\*", r'<font color="#1263A7">\1</font>', text)
    return Paragraph(text, ParagraphStyle(
        "text", fontName=FONT, fontSize=size, leading=size * 1.55, textColor=colors.HexColor(color),
        wordWrap="CJK", spaceBefore=9 if heading else 0, spaceAfter=6, keepWithNext=heading,
    ))


class Overview(Flowable):
    """Vector bars for the first ten snapshot rows, preserving their original order."""
    def __init__(self, points):
        super().__init__()
        self.points = points
        self.width, self.height = WIDTH, 20 * len(points) + 12

    def draw(self):
        c = self.canv
        values = [v for _, v in self.points if v is not None]
        low, high = min(0, *values), max(0, *values)
        scale = (WIDTH - 220) / (high - low or 1)
        zero = 148 - low * scale
        c.setFont(FONT, 9)
        for i, (name, value) in enumerate(self.points):
            y = self.height - 19 - i * 20
            c.setFillColor(colors.HexColor(INK))
            if pdfmetrics.stringWidth(name, FONT, 9) > 136:
                name = name[:13] + "…"
            c.drawString(0, y, name)
            c.drawRightString(WIDTH, y, str(value) if value is not None else "暂无数据")
            if value is not None:
                c.setFillColor(colors.HexColor("#EEF3F9"))
                c.rect(148, y, WIDTH - 220, 8, stroke=0, fill=1)
                c.setFillColor(colors.HexColor("#2772B6" if value >= 0 else "#BD5841"))
                c.rect(zero, y, value * scale, 8, stroke=0, fill=1)


def overview(rows, config):
    key = config.get("key")
    if not rows or not key:
        return []
    def number(v):
        return v if isinstance(v, (int, float)) else None

    if config.get("type") == "radar":
        from app.services.learning_metrics import NAMES
        points = [(label, number(rows[0].get(label))) for label in NAMES.values()]
        key = "维度得分"
    else:
        x = config.get("x_field") or next((k for k, v in rows[0].items() if isinstance(v, str)), "")
        points = [(str(r.get(x) or f"记录 {i}"), number(r.get(key))) for i, r in enumerate(rows[:10], 1)]
        if len(rows) > 10:
            key += " · 前 10 条"
    if not any(v is not None for _, v in points):
        return []
    return [paragraph(key, 12, BLUE, True), Overview(points)]


def tables(rows):
    keys = list(dict.fromkeys(k for r in rows for k in r))
    if not keys:
        return
    # 宽表按列拆分，每组保留原序号和首列。超长单元格拆行，跨页重复表头。
    groups = [keys[:1] + keys[i:i+6] for i in range(1, len(keys), 6)] or [keys]
    for part, fields in enumerate(groups, 1):
        caption = f"查询明细 · 共 {len(rows)} 条"
        if len(groups) > 1:
            caption += f" · 第 {part}/{len(groups)} 组"
        yield paragraph(caption, 12, BLUE, True)
        if "名次" not in fields:
            fields = [None, *fields]
        weights = [0.6 if k in (None, "名次") else 2.4 if k in ("评分依据", "内容", "任务") else
                   1.5 if k in ("组织", "学员") else 1 for k in fields]
        widths = [WIDTH * w / sum(weights) for w in weights]
        cells = [[paragraph(k or "序号", 9, "#FFFFFF") for k in fields]]
        for i, r in enumerate(rows, 1):
            pieces = []
            for k, width in zip(fields, widths):
                v = str(i if k is None else r[k] if r.get(k) is not None else "暂无数据")
                chunk = max(20, int((width - 12) / 10) * 12)
                pieces.append([v[n:n+chunk] for n in range(0, len(v), chunk)] or [""])
            for j, line in enumerate(zip_longest(*pieces, fillvalue="")):
                cells.append([paragraph(pieces[0][0] if j and n == 0 else val, 9)
                              for n, val in enumerate(line)])
        yield LongTable(cells, colWidths=widths, repeatRows=1, splitInRow=1, style=TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor(BLUE)),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F1F6FB")]),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LINEBELOW", (0, 1), (-1, -1), 0.4, colors.HexColor("#DAE5EF")),
            ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]))


def render(title, story):
    def decorate(canvas, doc):
        canvas.setFillColor(colors.HexColor(BLUE))
        canvas.setFont(FONT, 16)
        canvas.drawString(42, 790, title)
        canvas.setStrokeColor(colors.HexColor("#CADCEA"))
        canvas.line(42, 776, 42 + WIDTH, 776)
        canvas.setFont(FONT, 9)
        canvas.setFillColor(colors.HexColor(MUTED))
        canvas.drawRightString(42 + WIDTH, 32, f"第 {doc.page} 页")

    buffer = BytesIO()
    doc = SimpleDocTemplate(buffer, title=title, pagesize=A4, leftMargin=36, rightMargin=36,
                            topMargin=73, bottomMargin=48)
    # ReportLab tracks embedded font subsets by document.
    with _lock:
        doc.build(story, onFirstPage=decorate, onLaterPages=decorate)
    return Response(buffer.getvalue(), media_type="application/pdf",
                    headers={"Content-Disposition": "attachment; filename=report.pdf"})


def chart_image(png):
    import base64
    from PIL import Image, UnidentifiedImageError
    from reportlab.platypus import Image as PDFImage
    from app.core.exceptions import BadRequestException
    try:
        if not png.startswith("data:image/png;base64,"):
            raise ValueError
        raw = BytesIO(base64.b64decode(png.split(",",1)[1], validate=True))
        with Image.open(raw, formats=["PNG"]) as image:
            w, h = image.size
            if w*h > 10000000 or w > 6000 or h > 6000:
                raise ValueError
            clean = BytesIO()
            image.convert("RGB").save(clean, format="PNG")
        clean.seek(0)
        scale = min(WIDTH/w, 490/h)
        return PDFImage(clean, width=w*scale, height=h*scale)
    except (ValueError, OSError, UnidentifiedImageError, Image.DecompressionBombError, SyntaxError):
        raise BadRequestException("图表图片无效或尺寸过大") from None


def query_pdf(question, result, png=None):
    rows = result["data"]
    story = [paragraph(question, 15, BLUE), paragraph(" · ".join(result.get("filters") or []), 9, MUTED)]
    for label, field in [("查询结果", "answer_text"), ("数据分析", "analysis"),
                         ("培训建议", "advice"), ("统计口径", "source")]:
        if result.get(field):
            story.extend([paragraph(label, 12, BLUE, True), paragraph(result[field])])
    config = result.get("chart_config") or {}
    if png:
        story.extend([paragraph("当前图表 · 来自浏览器视图", 11, BLUE, True), chart_image(png)])
    elif config.get("type") not in ("table", "heatmap", "card"):
        story.extend(overview(rows, config))
    story.extend(tables(rows))
    return render("数智党校 · AI 查询报告", story)
