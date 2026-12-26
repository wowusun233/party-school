"""对一版题目/知识点独立建模。纯函数不读数据库，不按时钟或随机数改变结果。"""
from collections import defaultdict
from math import exp, expm1, isfinite, sqrt


def _number(x) -> bool:
    return type(x) in (int, float) and isfinite(x)


def _clip(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def bkt_update(prior: float, correct: bool, guess: float = .25, slip: float = .10,
               learn: float = .12) -> float:
    """经典二状态 BKT，先按首答做贝叶斯更新，再应用学习转移。

    prior 只代表当前知识点和版本，跨版时由调用方决定是否重置或折减。
    guess 是未掌握时猜对的概率，slip 是掌握时答错的概率。参数为教学先验。
    """
    if type(correct) is not bool:
        raise ValueError("缺答不能当作答错")
    if not all(_number(x) and 0 <= x <= 1 for x in (prior, guess, slip, learn)):
        raise ValueError("BKT 概率必须在 0 和 1 之间")
    if guess + slip >= 1:
        raise ValueError("猜对概率应低于掌握后的答对概率")
    mastered = prior * (1 - slip if correct else slip)
    unmastered = (1 - prior) * (guess if correct else 1 - guess)
    if not mastered + unmastered:
        raise ValueError("当前先验下该观测的概率为零")
    posterior = mastered / (mastered + unmastered)
    return posterior + (1 - posterior) * learn


# FSRS-5 的 19 个默认参数及遗忘曲线。参考 py-fsrs 5.1.3 的默认值，
# https://pypi.org/project/fsrs/5.1.3/ 。应用按整天调度，关闭随机扰动及分钟级步骤。
_W = (.40255, 1.18385, 3.173, 15.69105, 7.1949, .5345, 1.4604, .0046, 1.54575,
      .1192, 1.01925, 1.9395, .11, .29605, 2.2698, .2315, 2.9898, .51655, .6621)
_FACTOR = .9 ** -2 - 1


def _check_days(days):
    if type(days) is not int or days < 0:
        raise ValueError("距离上次复习的天数必须是非负整数")


def retrievability(stability: float, elapsed_days: int) -> float:
    """FSRS-5 遗忘曲线。经过一个稳定期 S，预测回忆率恰为 90%。"""
    _check_days(elapsed_days)
    if not _number(stability) or stability <= 0:
        raise ValueError("稳定性必须为正数")
    return 1 / sqrt(1 + _FACTOR * elapsed_days / stability)


def _initial_difficulty(rating):
    return _clip(_W[4] - expm1(_W[5] * (rating - 1)), 1., 10.)


def fsrs_update(state: dict | None, rating: int, elapsed_days: int,
                retention: float = .9) -> dict:
    """1 忘记、2 困难、3 良好、4 容易。输入距上次复习经过的完整天数。"""
    _check_days(elapsed_days)
    if type(rating) is not int or not 1 <= rating <= 4:
        raise ValueError("记忆反馈应为 1 到 4 的整数")
    if not _number(retention) or not 0 < retention < 1:
        raise ValueError("目标回忆率必须大于 0 且小于 1")
    w = _W
    if state is None:
        stability, difficulty = w[rating - 1], _initial_difficulty(rating)
    else:
        s, d = state.get("stability"), state.get("difficulty")
        if not _number(d) or not 1 <= d <= 10:
            raise ValueError("FSRS 难度必须在 1 到 10 之间")
        r = retrievability(s, elapsed_days)
        if elapsed_days == 0:
            stability = s * exp(w[17] * (rating - 3 + w[18]))
        elif rating == 1:
            lapse = w[11] * d ** -w[12] * ((1 + s) ** w[13] - 1) * exp(w[14] * (1 - r))
            stability = min(lapse, s * exp(-w[17] * w[18]))
        else:
            multiplier = {2: w[15], 3: 1., 4: w[16]}[rating]
            gain = exp(w[8]) * (11 - d) * s ** -w[9] * expm1(w[10] * (1 - r))
            stability = s * (1 + gain * multiplier)
        damped = d - w[6] * (rating - 3) * (10 - d) / 9
        difficulty = _clip((1 - w[7]) * damped + w[7] * _initial_difficulty(4), 1., 10.)
    # 防止极端连续同日作答使稳定性趋零或溢出。实际排程最长 36500 天。
    stability = _clip(stability, 1e-6, 1e8)
    interval = stability * (max(1e-8, retention) ** -2 - 1) / _FACTOR
    return dict(stability=stability, difficulty=difficulty, interval_days=round(_clip(interval, 1, 36500)))


def probability(ability: float, difficulty: float, discrimination: float) -> float:
    """IRT 2PL 正确率，logit = a(θ-b)，统一使用自然指数尺度。"""
    return 1 / (1 + exp(_clip(discrimination * (difficulty - ability), -40., 40.)))


# 以下为保守的上线门槛，不代表统计显著性检验。每个用户、每个题版仅取首答。
_MIN_PEOPLE = 20
_MIN_ITEMS = 5
_MIN_CLASS = 3
_MIN_VARIANCE = .04
_ITERATIONS = 8


def _estimate_item(prior, rows):
    """给定其他题估计的能力，用有界 Fisher 评分同时估计难度 b 和区分度 a。"""
    n = len(rows)
    hits = sum(correct for _, correct in rows)
    if n < _MIN_PEOPLE or min(hits, n - hits) < _MIN_CLASS:
        return prior, 1., False
    mean = sum(theta for theta, _ in rows) / n
    if sum((theta - mean) ** 2 for theta, _ in rows) / n < _MIN_VARIANCE:
        return prior, 1., False

    # b ~ N(题库先验, 1)，a ~ N(1, 0.5²)。正则项使信息矩阵在稀疏时可逆。
    b, a = prior, 1.
    for _ in range(_ITERATIONS):
        gb, ga = prior - b, 4 * (1 - a)
        bb, aa, ba = 1., 4., 0.
        for theta, correct in rows:
            p = probability(theta, b, a)
            residual, var = correct - p, p * (1 - p)
            # logit 对 b、a 的偏导分别为 -a 和 θ-b。
            x = theta - b
            gb -= a * residual
            ga += x * residual
            bb += a * a * var
            aa += x * x * var
            ba -= a * x * var
        det = bb * aa - ba * ba
        db, da = (aa * gb - ba * ga) / det, (bb * ga - ba * gb) / det
        b = _clip(b + _clip(db, -.75, .75), -4., 4.)
        a = _clip(a + _clip(da, -.5, .5), .25, 3.)
        if max(abs(db), abs(da)) < 1e-5:
            break
    return b, a, True


def _estimate_person(answers, items):
    # 固定题参后求 MAP 能力。标准正态先验保证全对、全错也不会发散。
    theta = 0.
    for _ in range(_ITERATIONS):
        gradient, precision = -theta, 1.
        for qid, correct in answers.items():
            item = items[qid]
            a = item["discrimination"]
            p = probability(theta, item["difficulty"], a)
            gradient += a * (correct - p)
            precision += a * a * p * (1 - p)
        step = gradient / precision
        theta = _clip(theta + _clip(step, -1., 1.), -4., 4.)
        if abs(step) < 1e-5:
            break
    return theta


def fit_irt(observations: list[tuple[int, int, bool]], priors: dict[int, float]) -> tuple[dict, dict]:
    """分两阶段近似校准 2PL，输入为按时间排序的 (学员, 题版, 对错)。

    用其他题的 Rasch 得分作锚点，避免用本题正误解释本题区分度。只估计有
    足够正误样本和能力跨度的题，其他题沿用难度先验和单位区分度。个人能力
    至少需五题且有正有误才能展示。固定轮数，空间和时间随观测数线性增长。
    """
    difficulty = dict(priors)
    if not all(_number(x) and -4 <= x <= 4 for x in difficulty.values()):
        raise ValueError("IRT 先验难度必须在 -4 到 4 之间")
    people = defaultdict(dict)
    for uid, qid, correct in observations:
        if type(correct) is not bool:
            raise ValueError("只接受已判分的 IRT 作答")
        difficulty.setdefault(qid, 0.)
        people[uid].setdefault(qid, correct)

    initial = {qid: probability(0., b, 1.) for qid, b in difficulty.items()}
    samples = defaultdict(int)
    comparisons = defaultdict(list)
    for answers in people.values():
        for qid in answers:
            samples[qid] += 1
        if len(answers) < _MIN_ITEMS:
            continue
        # 以 θ=0 为起点做一次 Rasch MAP 牛顿步。先合计再减去当前题，避免 O(n²)。
        residual = sum(y - initial[q] for q, y in answers.items())
        precision = 1 + sum(initial[q] * (1 - initial[q]) for q in answers)
        for qid, correct in answers.items():
            p = initial[qid]
            rest_theta = (residual - (correct - p)) / (precision - p * (1 - p))
            comparisons[qid].append((rest_theta, correct))

    items = {}
    for qid, prior in difficulty.items():
        b, a, calibrated = _estimate_item(prior, comparisons[qid])
        items[qid] = dict(difficulty=b, discrimination=a, samples=samples[qid], calibrated=calibrated)
    persons = {}
    for uid, answers in people.items():
        n = len(answers)
        ready = n >= _MIN_ITEMS and 0 < sum(answers.values()) < n
        persons[uid] = dict(ability=_estimate_person(answers, items), samples=n, calibrated=ready)
    return items, persons
