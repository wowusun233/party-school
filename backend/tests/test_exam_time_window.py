"""考试时间窗口判定(纯函数单测)。

回归 2026-10-01 的真实故障:管理后台按**北京时间**提交考试时间
(rangePicker.format('YYYY-MM-DD HH:mm:ss'),不带时区),小程序也按本地时间读,
但 start_attempt 把裸时间当 UTC —— 北京 14:00 的考试被算成 22:00,
考生点「开始考试」被「考试尚未开始」拦住。
"""

from datetime import datetime, timedelta, timezone

from app.services.result_service import LOCAL_TZ, exam_window_state

CST = timezone(timedelta(hours=8))


def _cn(y, mo, d, h, mi):
    """北京时间某时刻,转成等价的 UTC aware 时间(now 的口径)。"""
    return datetime(y, mo, d, h, mi, tzinfo=CST).astimezone(timezone.utc)


class TestExamTimeWindow:
    def test_real_failure_case_now_passes(self):
        """当时线上那条考试:14:00~23:59,考生 16:20 来考试,应可进场。"""
        assert exam_window_state(
            datetime(2026, 10, 1, 14, 0), datetime(2026, 10, 1, 23, 59),
            _cn(2026, 10, 1, 16, 20),
        ) == "open"

    def test_before_start(self):
        assert exam_window_state(
            datetime(2026, 10, 1, 14, 0), datetime(2026, 10, 1, 23, 59),
            _cn(2026, 10, 1, 13, 59),
        ) == "not_started"

    def test_after_end(self):
        assert exam_window_state(
            datetime(2026, 10, 1, 14, 0), datetime(2026, 10, 1, 23, 59),
            _cn(2026, 10, 2, 0, 1),
        ) == "ended"

    def test_boundaries_are_inclusive(self):
        start, end = datetime(2026, 10, 1, 14, 0), datetime(2026, 10, 1, 23, 59)
        assert exam_window_state(start, end, _cn(2026, 10, 1, 14, 0)) == "open"
        assert exam_window_state(start, end, _cn(2026, 10, 1, 23, 59)) == "open"

    def test_no_start_means_already_open(self):
        assert exam_window_state(None, datetime(2026, 10, 1, 23, 59),
                                 _cn(2026, 10, 1, 0, 1)) == "open"

    def test_no_end_means_never_ends(self):
        assert exam_window_state(datetime(2026, 10, 1, 14, 0), None,
                                 _cn(2030, 1, 1, 0, 0)) == "open"

    def test_no_window_at_all(self):
        assert exam_window_state(None, None, _cn(2026, 10, 1, 12, 0)) == "open"

    def test_utc_misreading_would_have_blocked(self):
        """守住这个坑:若按 UTC 解读,14:00 的考试在 16:20 北京时间会被误判为未开始。

        这条断言就是当年的 bug 本身 —— 如果有人把 LOCAL_TZ 改回 UTC,它会立刻失败。
        """
        naive_start = datetime(2026, 10, 1, 14, 0)
        now = _cn(2026, 10, 1, 16, 20)
        as_utc = naive_start.replace(tzinfo=timezone.utc)   # 错误的旧写法
        assert now < as_utc                                  # 旧写法:拦住考生
        assert exam_window_state(naive_start, None, now) == "open"  # 新写法:放行

    def test_local_tz_is_beijing(self):
        assert LOCAL_TZ.utcoffset(None) == timedelta(hours=8)
