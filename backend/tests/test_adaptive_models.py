"""纯模型回归测试；不依赖第三方模型服务、网络或时钟。"""
import math
import random

import pytest

from app.services.adaptive_models import bkt_update, fit_irt, fsrs_update, probability, retrievability


def test_bkt_bayes_evidence_then_transition():
    # P(L|+) = .45 / (.45 + .125)，然后还未掌握的学生以 12% 的概率学会。
    assert bkt_update(.5, True) == pytest.approx(.45 / .575 + .125 / .575 * .12)
    assert bkt_update(.5, False, learn=0) == pytest.approx(.05 / (.05 + .375))
    assert bkt_update(.5, False) < .5 < bkt_update(.5, True, guess=.5) < bkt_update(.5, True)
    assert bkt_update(1, False) == 1
    assert bkt_update(0, True) == .12


@pytest.mark.parametrize("prior,correct,options", [
    (1.1, True, {}), (math.nan, True, {}), (.4, None, {}), (.3, True, {"guess": .95}),
    (.2, True, {"slip": -.1}), (.25, False, {"learn": 1.1}), (0, True, {"guess": 0}),
])
def test_bkt_rejects_invalid_or_impossible_evidence(prior, correct, options):
    with pytest.raises(ValueError):
        bkt_update(prior, correct, **options)


@pytest.mark.parametrize("rating,s,d,days", [
    (1, .40255, 7.1949, 1), (2, 1.18385, 6.488305268471453, 1),
    (3, 3.173, 5.282434422319005, 3), (4, 15.69105, 3.224501589371368, 16),
])
def test_fsrs_initial_state(rating, s, d, days):
    assert fsrs_update(None, rating, 0) == pytest.approx(dict(stability=s, difficulty=d, interval_days=days))


def test_fsrs5_reference_sequence():
    # 由 py-fsrs 5.1.3 Scheduler(enable_fuzzing=False, learning_steps=(), relearning_steps=())
    # 独立生成的基准，覆盖短期复习、遗忘、困难、容易。项目运行和单测均无需安装该包。
    state = None
    for days, rating, s, d, delay in [
        (0, 3, 3.173, 5.282434422319005, 3),
        (3, 3, 10.73892584613159, 5.272967931287446, 11),
        (12, 4, 87.7723190582287, 4.500033631888484, 88),
        (47, 1, 5.194571217144568, 6.270877960031505, 5),
        (0, 2, 4.362615830326324, 6.85919331561147, 4),
        (2, 2, 5.219444591924076, 7.349777583126804, 5),
        (1, 1, 1.1745622571123724, 8.186930435209005, 1),
        (1, 3, 2.5849121044355017, 8.16410326251815, 3),
        (0, 3, 3.63896485325094, 8.141381094821673, 4),
    ]:
        state = fsrs_update(state, rating, days)
        assert state == pytest.approx(dict(stability=s, difficulty=d, interval_days=delay), abs=1e-11)


def test_fsrs_memory_curve_and_scheduling_bounds():
    assert retrievability(3, 0) == 1.
    assert retrievability(3, 3) == pytest.approx(.9)
    assert retrievability(3, 6) < retrievability(8, 6)
    state = fsrs_update(None, 3, 0)
    assert fsrs_update(state, 3, 4, .95)["interval_days"] < fsrs_update(state, 3, 4, .85)["interval_days"]
    for rating, bound in [(1, 1), (4, 36500)]:
        current = state.copy()
        for _ in range(180):
            current = fsrs_update(current, rating, 0)
        assert current["interval_days"] == bound
        assert 1 <= current["difficulty"] <= 10 and math.isfinite(current["stability"])
    assert state == fsrs_update(None, 3, 0)


@pytest.mark.parametrize("params", [
    (None, True, 0), (None, 5, 1), (None, 3, -1), (None, 3, 1, 1), (None, 2, 0, math.nan),
    ({"difficulty": 0, "stability": 3}, 1, 4), ({"difficulty": 4, "stability": 0}, 3, 1),
])
def test_fsrs_invalid_state_or_rating(params):
    with pytest.raises(ValueError):
        fsrs_update(*params)


def test_irt_cold_start_dedup_and_extremes():
    priors = {1: .7, 2: -.9}
    empty, students = fit_irt([], priors)
    assert not students
    assert empty[1] == dict(difficulty=.7, discrimination=1., samples=0, calibrated=False)
    # 重复提交只取首次；新题版不继承旧题统计。
    obs = [(uid, i, uid == 1) for uid in (1, 2) for i in range(3, 24)]
    items, people = fit_irt(obs + [(1, 3, False)] * 30, priors)
    assert items[3] == dict(difficulty=0., discrimination=1., samples=2, calibrated=False)
    assert items[1] == empty[1] and not people[1]["calibrated"] and not people[2]["calibrated"]
    assert -4 <= people[2]["ability"] < 0 < people[1]["ability"] <= 4
    assert people[1]["samples"] == 21 and priors == {1: .7, 2: -.9}
    with pytest.raises(ValueError):
        fit_irt([(1, 1, None)], priors)


def test_irt_needs_independent_anchor_variance_and_both_response_classes():
    constant = [(uid, q, q < 2) for uid in range(30) for q in range(5)]
    varied = [(uid, q, uid < 15) for uid in range(30) for q in range(5)]
    target = [(uid, 5, bool(uid % 2)) for uid in range(30)]
    assert not fit_irt(constant + target, {})[0][5]["calibrated"]
    assert not fit_irt(varied + target[:19], {})[0][5]["calibrated"]
    assert not fit_irt(varied + [(i, 5, i < 2) for i in range(30)], {})[0][5]["calibrated"]
    assert fit_irt(varied + target[:20], {})[0][5]["calibrated"]


def test_irt_recovers_order_on_seeded_synthetic_bank():
    rng = random.Random(39)
    bank = [(-1, 1), (1, 1), (0, 2), (0, .3)] + [(rng.gauss(0, .8), 1.) for _ in range(20)]
    obs = []
    for uid in range(100):
        theta = rng.gauss(0, 1.3)
        for qid, (b, a) in enumerate(bank):
            obs.append((uid, qid, rng.random() < 1 / (1 + math.exp(a * (b - theta)))))
    items, people = fit_irt(obs, {})
    assert items[0]["difficulty"] < 0 < items[1]["difficulty"]
    assert items[2]["discrimination"] > 1 > items[3]["discrimination"]
    assert all(items[qid]["calibrated"] for qid in range(4))
    assert any(row["calibrated"] for row in people.values())
    assert (items, people) == fit_irt(obs, {})
    assert probability(0., 0., 1.) == .5
    assert probability(1., 0., 1.) < probability(1., 0., 2.)
