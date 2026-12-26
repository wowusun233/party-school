"""Excel layout for already scoped statistics. No database or identity lookups."""

from datetime import datetime, timezone
from io import BytesIO

from openpyxl import Workbook
from openpyxl.cell.cell import Cell, ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from app.services.learning_metrics import BJ

_ALIGNMENT = Alignment(vertical="center", wrap_text=True)
_STRIPE = PatternFill("solid", fgColor="F9F4F2")


def _local_time(value):
    if not value:
        return None
    instant = datetime.fromisoformat(value)
    if instant.tzinfo is None:
        instant = instant.replace(tzinfo=timezone.utc)
    # Excel does not store time zones.
    return instant.astimezone(BJ).replace(tzinfo=None, microsecond=0)


def _percent(value):
    return value / 100 if value is not None else None


def _row(sheet, values, *, header=False, title=False, formats=None):
    """Keep numeric values sortable and user-supplied text literal, including leading equals."""
    cells = [Cell(sheet) for _ in values]
    sheet.append(cells)
    number = cells[0].row
    for cell, value in zip(cells, values):
        if isinstance(value, str):
            cell.value = ILLEGAL_CHARACTERS_RE.sub("", value)
            cell.data_type = "s"
        else:
            cell.value = "—" if value is None else value
        if formats and cell.column in formats:
            cell.number_format = formats[cell.column]
        if isinstance(value, datetime):
            cell.number_format = "yyyy-mm-dd hh:mm:ss"
        if title or header:
            cell.font = Font(name="微软雅黑", size=12 if title else 11, bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="86232D" if title else "A73A41")
        elif number % 2:
            cell.fill = _STRIPE
        cell.alignment = _ALIGNMENT
    if title or header:
        sheet.row_dimensions[number].height = 30


def _sheet(book, name, scope, widths):
    sheet = book.create_sheet(name)
    sheet.sheet_format.defaultRowHeight = 23
    for index, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    _row(sheet, [f"{name}  ·  {scope}"], title=True)
    sheet.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(widths))
    sheet.freeze_panes = "A3"
    sheet.sheet_view.showGridLines = False
    return sheet


def _section(sheet, heading, headers):
    sheet.append([])
    _row(sheet, [heading], title=True)
    sheet.merge_cells(start_row=sheet.max_row, start_column=1,
                      end_row=sheet.max_row, end_column=len(headers))
    _row(sheet, headers, header=True)


def build_workbook(scope, scoped, overview, learning, exams, students) -> bytes:
    book = Workbook()
    book.remove(book.active)
    summary = _sheet(book, "概览", scope, [30, 22, 65])
    _row(summary, ["指标", "数值", "统计说明"], header=True)
    has_records = overview["learning_record_count"] > 0
    metrics = [
        ("学员总数", overview["total_users"], "在用党员和支部书记，按人去重"),
        ("近30天活跃学员", overview["active_users"], "近30天有有效学习记录的学员，按人去重"),
        ("已发布学习内容", overview["total_contents"], "公共内容和范围内组织获分配的已发布内容，按内容去重" if scoped else "全校已发布内容"),
        ("学习记录完成率", _percent(overview["completion_rate"]) if has_records else None,
         "已完成记录数 ÷ 学习记录总数"),
        ("人均学习时长（秒）", overview["avg_study_seconds"] if has_records else None,
         "累计学习秒数 ÷ 学员总数"),
        ("正式考试计分人次", overview["total_exams"], "每人每场只计算一次，自主练习单独统计"),
        ("正式考试平均分", overview["avg_score"], "每人每场取最高百分制成绩，再求平均"),
        ("正式考试通过率", _percent(overview["pass_rate"]), "只统计已判定通过或未通过的正式考试人次"),
    ]
    for label, value, note in metrics:
        _row(summary, [label, value, note], formats={2: "0.00%"} if label.endswith("率") else None)
    _row(summary, ["学员概况", "应学完成率", "按学员直属组织的必修内容去重，只计算对应任务下的完成记录。"])
    _row(summary, ["导出时间（北京时间）", datetime.now(BJ).replace(tzinfo=None, microsecond=0),
                   "“—”表示暂无数据或无对应记录。所有时间采用北京时间。"])

    study = _sheet(book, "学习统计", scope, [34, 44, 16, 16, 20])
    _row(study, ["组织", "已完成记录", "学习记录数", "完成率", "累计时长（秒）"], header=True)
    durations = {row["org_id"]: row["seconds"] for row in learning["duration_by_org"]}
    for row in learning["completion_by_org"]:
        _row(study, [row["org_name"], row["completed"], row["total"], _percent(row["rate"]),
                     durations.get(row["org_id"])], formats={4: "0.00%"})
    _section(study, "内容热度排名", ["排名", "内容标题", "学习人数" if scoped else "浏览量"])
    for index, row in enumerate(learning["top_contents"], 1):
        _row(study, [index, row["title"], row["learner_count" if scoped else "view_count"]])
    _section(study, "近30天学习活跃情况", ["有学习记录的日期", "活跃学员数"])
    for row in learning["daily_active"]:
        _row(study, [row["date"], row["count"]])

    results = _sheet(book, "考试统计", scope, [42, 18, 18, 18, 18])
    _row(results, ["试卷名称（每人每卷取最高分）", "平均分", "通过率", "参与人数", "已判定人数"],
         header=True)
    for row in exams["paper_stats"]:
        _row(results, [row["name"], row["avg_score"], _percent(row["pass_rate"]),
                       row["participants"], row["graded"]], formats={3: "0.0%"})
    _section(results, "成绩分布 · 按学员正式考试平均分分组", ["分数段", "人数", "平均分"])
    for row in exams["score_distribution"]:
        _row(results, [row["range"], row["count"], row["avg_score"]])
    _section(results, "正式考试通过率", ["组织", "通过人次", "已判定人次", "通过率"])
    for row in exams["pass_rate_by_org"]:
        _row(results, [row["org_name"], row["passed"], row["total"], _percent(row["rate"])],
             formats={4: "0.00%"})
    _section(results, "正式考试平均分趋势", ["月份", "计分人次", "平均分"])
    for row in exams["score_trend"]:
        _row(results, [row["month"], row["count"], row["score"]])

    tests = _sheet(book, "考试列表", scope, [40, 18, 36, 24, 14, 14, 22, 16, 15])
    _row(tests, ["考试名称", "类型", "使用试卷", "创建时间", "应考人数", "计分人数",
                 "平均分（百分制）", "已判定人数", "通过率"], header=True)
    for row in exams["test_stats"]:
        practice = row["test_type"] == "practice"
        _row(tests, [row["title"], "自主练习" if practice else "正式考试", row["paper_title"],
                     _local_time(row["created_at"]), row["expected"], row["participants"],
                     row["avg_score"], None if practice else row["graded"],
                     "不适用" if practice else _percent(row["pass_rate"])], formats={9: "0.0%"})
    tests.auto_filter.ref = f"A2:I{tests.max_row}"

    learners = _sheet(book, "学员概况", scope, [14, 20, 28, 18, 14, 14, 14, 16, 24, 18, 16, 20, 16])
    _row(learners, ["学员编号", "姓名", "所属组织", "学习时长（秒）", "已学内容数", "应学内容数",
                    "已完成数", "应学完成率", "最近学习", "正式考试场数", "通过场数",
                    "正式考试平均分", "有效练习次数"], header=True)
    for row in students:
        _row(learners, [row["user_id"], row["real_name"], row["org_name"] or None,
                        row["duration_seconds"], row["learned_count"], row["required_count"],
                        row["completed_count"], _percent(row["rate"]) if row["required_count"] else None,
                        _local_time(row["last_learned_at"]), row["exam_count"], row["passed_count"],
                        row["avg_score"], row["practice_count"]], formats={8: "0.0%"})
    learners.auto_filter.ref = f"A2:M{learners.max_row}"
    learners.freeze_panes = "C3"

    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()
