"""带硬约束的遗传组卷。题版可用性、权限和入库由调用方负责。"""
from heapq import nlargest
from math import isfinite
from random import Random

from app.services.adaptive_models import probability


_TYPES = ("single_choice", "multi_choice", "true_false")
_POPULATION = 24
_GENERATIONS = 24


def _finite(value):
    return type(value) in (int, float) and isfinite(value)


def optimize(pool: list[dict], count: int, counts: dict[str, int] | None,
             targets: list[str], target_difficulty: float, min_revised: int, seed: int,
             ability: float | None = None) -> tuple[list[int], dict]:
    """以题目 ID 为基因，按题型分段编码。每段无重复，交叉和变异后修复修订题下限。

    老师侧强调平均难度、知识点覆盖、少复用。个人侧额外优先薄弱和到期知识点。
    搜索过程只使用本地随机源。适应度是目标函数分值，不能解释为考试分数。
    """
    if type(count) is not int or not 1 <= count <= 100:
        raise ValueError("题量应在 1 至 100 之间")
    if counts is not None and (set(counts) - set(_TYPES)
                               or any(type(n) is not int or n < 0 for n in counts.values())
                               or sum(counts.values()) != count):
        raise ValueError("题型配额应为非负整数且合计等于总题量")
    if type(min_revised) is not int or not 0 <= min_revised <= count:
        raise ValueError("修订题下限不能小于零或超过总题量")
    if not _finite(target_difficulty) or abs(target_difficulty) > 4 or (ability is not None and not _finite(ability)):
        raise ValueError("目标难度或能力参数无效")
    if type(seed) is not int:
        raise ValueError("随机种子必须为整数")

    rng = Random(seed)
    requested = set(targets)
    sizes = {k: counts[k] for k in _TYPES if counts.get(k)} if counts is not None else {"all": count}
    buckets = {k: [] for k in sizes}
    difficulty, priority, expected, topics = {}, {}, {}, {}
    revised, repeated, all_topics = set(), set(), set()
    for row in pool:
        qid = row["id"]
        if row["question_type"] not in _TYPES or qid in difficulty:
            raise ValueError("候选题型无效或题号重复")
        key = row["question_type"] if counts is not None else "all"
        labels = set(row["topic_ids"])
        if key not in sizes or (requested and not labels.intersection(requested)):
            continue
        b, a, p = row["difficulty"], row["discrimination"], row["priority"]
        if not all(map(_finite, (a, b, p))) or not (a > 0 and -4 <= b <= 4 and 0 <= p <= 1):
            raise ValueError("题目难度、区分度或个人优先级无效")
        difficulty[qid], priority[qid] = b, p
        expected[qid] = probability(ability if ability is not None else 0., b, a)
        topics[qid] = labels.intersection(requested) if requested else labels
        all_topics.update(topics[qid])
        buckets[key].append(qid)
        if row["revised"]:
            revised.add(qid)
        if row["repeated"]:
            repeated.add(qid)

    # 有配额时各题型池互斥，修订题容量的和是下限可行的充分必要条件。
    segments = []
    upper, capacity = 0, 0
    type_names = dict(single_choice="单选题", multi_choice="多选题", true_false="判断题", all="题目")
    for key, n in sizes.items():
        ids = sorted(buckets[key])
        if len(ids) < n:
            raise ValueError(f"可用{type_names[key]}不足，需要 {n} 道，仅有 {len(ids)} 道")
        changed = [q for q in ids if q in revised]
        capacity += min(n, len(changed))
        upper += sum(nlargest(n, (len(topics[q]) for q in ids)))
        segments.append((n, ids, changed))
    if capacity < min_revised:
        raise ValueError(f"按当前题型配额最多可选 {capacity} 道修订题，无法满足下限 {min_revised}")
    # 指定知识点时严格按目标总数计算。未指定时以各题型容量可覆盖的上界归一化。
    denominator = len(requested) or min(upper, len(all_topics))
    personalized = ability is not None or any(priority.values())

    def repair(genes):
        missing = min_revised - sum(q in revised for q in genes)
        if missing > 0:
            swaps, chosen, offset = [], set(genes), 0
            for n, _, changed in segments:
                positions = [i for i in range(offset, offset + n) if genes[i] not in revised]
                rng.shuffle(positions)
                # 最多已有 n 个该段基因。采 n 个修订题后，去除已选题仍足够修复。
                candidates = rng.sample(changed, min(n, len(changed)))
                swaps.extend(zip(positions, (q for q in candidates if q not in chosen)))
                offset += n
            for pos, q in rng.sample(swaps, missing):
                genes[pos] = q
        return tuple(genes)

    def traits(genes):
        mean = sum(difficulty[q] for q in genes) / count
        tags = set().union(*(topics[q] for q in genes))
        reused = sum(q in repeated for q in genes)
        coverage = len(tags) / denominator if denominator else 0.
        return mean, tags, reused, coverage

    def fitness(genes):
        mean, _, reused, coverage = traits(genes)
        closeness = 1 / (1 + abs(mean - target_difficulty))
        freshness = 1 - reused / count
        if personalized:
            need = sum(priority[q] for q in genes) / count
            return .24 * closeness + .22 * coverage + .16 * freshness + .38 * need
        return .45 * closeness + .30 * coverage + .25 * freshness

    def individual(q):
        # 一个启发式初始个体，防止大题库中稀少的优先题完全错过抽样。
        closeness = 1 / (1 + abs(difficulty[q] - target_difficulty))
        return (.24 * closeness + .16 * (q not in repeated) + .38 * priority[q]
                if personalized else .45 * closeness + .25 * (q not in repeated))

    def child(left, right):
        genes, offset = [], 0
        for n, ids, _ in segments:
            # 从双亲本段的并集无放回采样。每段用不同的随机掷骰决定是否变异。
            union = list(dict.fromkeys(left[offset:offset + n] + right[offset:offset + n]))
            part = rng.sample(union, n)
            if len(ids) > n and rng.random() < .55:
                picked = set(part)
                # 有界选取一个未入卷的替换题，避免题库接近用尽时无限重抽。
                replacement = next(q for q in rng.sample(ids, n + 1) if q not in picked)
                part[rng.randrange(n)] = replacement
            genes.extend(part)
            offset += n
        return repair(genes)

    population = [repair([q for n, ids, _ in segments for q in rng.sample(ids, n)])
                  for _ in range(_POPULATION - 1)]
    population.append(repair([q for n, ids, _ in segments for q in nlargest(n, ids, key=individual)]))
    population.sort(key=fitness, reverse=True)
    initial = fitness(population[0])
    # 排序后的下标越小适应度越高，三人锦标赛选择，前两名直接进入下一代。
    def tournament():
        return population[min(rng.sample(range(_POPULATION), 3))]

    for generation in range(1, _GENERATIONS + 1):
        population = population[:2] + [child(tournament(), tournament()) for _ in range(_POPULATION - 2)]
        population.sort(key=fitness, reverse=True)
        if fitness(population[0]) >= 1 - 1e-12:
            break
    best = population[0]
    mean, tags, reused, coverage = traits(best)
    return list(best), dict(
        fitness=fitness(best), initial_fitness=initial, generations=generation, coverage=coverage,
        mean_difficulty=mean, expected_accuracy=sum(expected[q] for q in best) / count,
        revised_count=sum(q in revised for q in best), repeated_count=reused, topic_ids=sorted(tags),
    )
