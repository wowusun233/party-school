"""遗传组卷的可重复性、硬约束、优化目标和 IRT 预估。"""
from collections import Counter
from copy import deepcopy
import math
import random

import pytest

from app.services.genetic_paper import optimize


TYPES = ("single_choice", "multi_choice", "true_false")
BANK = [
    dict(id=i, question_type=TYPES[i % 3], topic_ids=[f"p{i % 7}"],
         difficulty=((i * 11) % 19 - 9) / 5, discrimination=1. + (i % 3) * .25,
         revised=i % 6 < 2, repeated=i % 4 == 0, priority=0.)
    for i in range(1, 61)
]
QUOTAS = dict(single_choice=5, multi_choice=3, true_false=4)


def test_seeded_selection_improves_and_respects_all_constraints():
    args = (12, QUOTAS, [], .26, 3, 5)
    old_pool, old_random = deepcopy(BANK), random.getstate()
    ids, plan = optimize(BANK, *args)
    assert (ids, plan) == optimize(BANK[::-1], *args)
    assert old_random == random.getstate() and BANK == old_pool
    assert len(set(ids)) == len(ids) == 12
    rows = [BANK[i - 1] for i in ids]
    assert Counter(row["question_type"] for row in rows) == QUOTAS
    assert plan["revised_count"] == sum(row["revised"] for row in rows) >= 3
    assert plan["repeated_count"] == sum(row["repeated"] for row in rows)
    assert plan["mean_difficulty"] == pytest.approx(sum(row["difficulty"] for row in rows) / 12)
    predicted = [1 / (1 + math.exp(row["difficulty"] * row["discrimination"])) for row in rows]
    assert plan["expected_accuracy"] == pytest.approx(sum(predicted) / 12)
    assert 0 <= plan["initial_fitness"] < plan["fitness"] <= 1
    assert plan["coverage"] == len(plan["topic_ids"]) / 7
    assert 1 <= plan["generations"] <= 24


@pytest.mark.parametrize("seed", [0, 1, 2, 42, 2 ** 31 - 1])
def test_repair_at_maximum_revised_capacity(seed):
    # 所有判断题均未修订，另两类必须满额选修订题。
    ids, plan = optimize(BANK, 12, QUOTAS, [], -.6, 8, seed)
    assert len(set(ids)) == 12
    assert plan["revised_count"] == 8
    assert plan["fitness"] >= plan["initial_fitness"]
    assert Counter(BANK[i - 1]["question_type"] for i in ids) == QUOTAS


def test_single_candidate_and_multiple_tags():
    question = {**BANK[0], "topic_ids": ["法条", "制度"], "difficulty": .7, "revised": True}
    ids, plan = optimize([question], 1, None, [], .7, 1, 41, ability=.7)
    assert ids == [question["id"]] and plan["expected_accuracy"] == .5
    assert plan["coverage"] == 1 and len(plan["topic_ids"]) == 2
    _, selected = optimize([question], 1, None, ["法条", "未覆盖"], .7, 0, 3, ability=1.4)
    assert selected["topic_ids"] == ["法条"] and selected["coverage"] == .5
    assert selected["expected_accuracy"] > .5


def test_personal_priority_and_repetition_are_independent_signals():
    pool = [{**BANK[0], "id": i, "repeated": i > 0} for i in range(3)]
    assert optimize(pool, 1, None, [], 0., 0, 1)[0] == [0]
    pool[2]["priority"] = 1.
    assert optimize(pool, 1, None, [], 0., 0, 1, ability=0.)[0] == [2]


@pytest.mark.parametrize("kwargs", [
    {"count": 0}, {"count": 101}, {"count": True}, {"min_revised": -1},
    {"min_revised": 9}, {"counts": {"other": 12}}, {"counts": {"single_choice": 1}},
    {"counts": {"multi_choice": 13, "single_choice": -1}}, {"targets": ["p0"]},
    {"target_difficulty": math.nan}, {"seed": None}, {"pool": BANK + [BANK[0]]},
])
def test_invalid_and_infeasible_blueprints(kwargs):
    args = dict(pool=BANK, count=12, counts=QUOTAS, targets=[], target_difficulty=.2, min_revised=2, seed=1)
    with pytest.raises(ValueError):
        optimize(**{**args, **kwargs})
