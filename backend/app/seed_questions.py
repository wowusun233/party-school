"""Seed sample questions — 生成 165 道党建示例试题(5 分类 × 3 难度 × 3 题型)。

幂等:题库已有题目即跳过。答案格式与 _validate_answer_format / _compare_answer 兼容:
- 单选:字母键(如 "A")
- 多选:逗号分隔字母键(如 "A,C")
- 判断:存中文文本("正确"/"错误"),选项 {"A": "正确", "B": "错误"}
  (判分时考生字母键会经选项映射为中文文本再比较)
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.question import (
    DifficultyEnum,
    Question,
    QuestionCategory,
    QuestionStatusEnum,
    QuestionTypeEnum,
)
from app.models.user import User

# 每个分类 8 个知识点条目:topic=主题, true=正确表述, false=错误表述, analysis=解析
CATEGORY_FACTS: dict[str, list[dict]] = {
    "党章党规": [
        {"topic": "党的根本宗旨", "true": "中国共产党的根本宗旨是全心全意为人民服务。",
         "false": "中国共产党的根本宗旨是实现共同富裕。",
         "analysis": "党章规定,党的根本宗旨是全心全意为人民服务。"},
        {"topic": "入党宣誓", "true": "预备党员必须面向党旗进行入党宣誓。",
         "false": "预备党员转为正式党员之后才可以进行入党宣誓。",
         "analysis": "党章规定,预备党员必须面向党旗进行入党宣誓。"},
        {"topic": "党徽图案", "true": "中国共产党党徽为镰刀和锤头组成的图案。",
         "false": "中国共产党党徽为镰刀和麦穗组成的图案。",
         "analysis": "党章规定,中国共产党党徽为镰刀和锤头组成的图案。"},
        {"topic": "党章地位", "true": "党章是党的总章程,是全党必须共同遵守的根本行为规范。",
         "false": "《中国共产党纪律处分条例》是党的总章程。",
         "analysis": "党章是党的根本大法、党的总章程。"},
        {"topic": "党龄计算", "true": "党员的党龄从预备期满转为正式党员之日算起。",
         "false": "党员的党龄从被批准为预备党员之日算起。",
         "analysis": "党章规定,党龄从预备期满转为正式党员之日算起。"},
        {"topic": "党的组织原则", "true": "民主集中制是党的根本组织原则。",
         "false": "民主集中制只是党的工作方法,不是组织原则。",
         "analysis": "民主集中制是党的根本组织原则和领导制度。"},
        {"topic": "交纳党费", "true": "按期交纳党费是党员必须履行的义务。",
         "false": "生活困难的党员可以不经批准长期不交纳党费。",
         "analysis": "按期交纳党费是党章规定的党员义务;确有困难的党员经党组织批准可以少交或免交。"},
        {"topic": "四个服从", "true": "党员个人服从党的组织,少数服从多数,下级组织服从上级组织,全党各个组织和全体党员服从党的全国代表大会和中央委员会。",
         "false": "下级组织服从上级组织不属于民主集中制的基本原则。",
         "analysis": "党章规定,坚持四个服从是民主集中制的基本要求。"},
    ],
    "二十大精神": [
        {"topic": "大会主题", "true": "党的二十大主题提出要为全面建设社会主义现代化国家、全面推进中华民族伟大复兴而团结奋斗。",
         "false": "党的二十大提出的目标是全面建成小康社会。",
         "analysis": "党的二十大主题是高举中国特色社会主义伟大旗帜,为全面建设社会主义现代化国家、全面推进中华民族伟大复兴而团结奋斗。"},
        {"topic": "中心任务", "true": "中国共产党的中心任务是团结带领全国各族人民全面建成社会主义现代化强国、实现第二个百年奋斗目标,以中国式现代化全面推进中华民族伟大复兴。",
         "false": "党的中心任务是继续扩大粗放式高耗能经济增长。",
         "analysis": "党的二十大报告明确了新时代新征程中国共产党的中心任务。"},
        {"topic": "中国式现代化", "true": "中国式现代化是人口规模巨大的现代化、全体人民共同富裕的现代化、物质文明和精神文明相协调的现代化、人与自然和谐共生的现代化、走和平发展道路的现代化。",
         "false": "中国式现代化只追求经济增长,与共同富裕无关。",
         "analysis": "中国式现代化具有五个方面的中国特色。"},
        {"topic": "两个确立", "true": "党确立习近平同志党中央的核心、全党的核心地位,确立习近平新时代中国特色社会主义思想的指导地位,反映了全党全军全国各族人民共同心愿。",
         "false": "两个确立是指确立社会主义制度和确立改革开放基本国策。",
         "analysis": "两个确立是党在新时代取得的重大政治成果。"},
        {"topic": "三件大事", "true": "新时代十年的三件大事包括:迎来中国共产党成立一百周年,中国特色社会主义进入新时代,完成脱贫攻坚、全面建成小康社会的历史任务。",
         "false": "新时代十年三件大事之一是在本世纪中叶全面建成社会主义现代化强国。",
         "analysis": "党的二十大报告概括了新时代十年的三件大事。"},
        {"topic": "理论新飞跃", "true": "习近平新时代中国特色社会主义思想实现了马克思主义中国化时代化新的飞跃。",
         "false": "习近平新时代中国特色社会主义思想是照搬照抄国外经验的教条。",
         "analysis": "习近平新时代中国特色社会主义思想是马克思主义中国化时代化的最新成果。"},
        {"topic": "高质量发展", "true": "高质量发展是全面建设社会主义现代化国家的首要任务。",
         "false": "粗放式规模扩张是全面建设社会主义现代化国家的首要任务。",
         "analysis": "党的二十大报告指出,高质量发展是全面建设社会主义现代化国家的首要任务。"},
        {"topic": "全过程人民民主", "true": "全过程人民民主是社会主义民主政治的本质属性。",
         "false": "西方代议制民主才是人民民主的最高形态。",
         "analysis": "全过程人民民主是社会主义民主政治的本质属性,是最广泛、最真实、最管用的民主。"},
    ],
    "党史知识": [
        {"topic": "党的一大", "true": "中国共产党第一次全国代表大会于1921年7月在上海开幕,后转移到浙江嘉兴南湖的游船上继续举行。",
         "false": "中国共产党成立于1927年8月。",
         "analysis": "中共一大于1921年召开,标志着中国共产党的成立。"},
        {"topic": "南昌起义", "true": "南昌起义打响了武装反抗国民党反动派的第一枪,标志着中国共产党独立领导革命战争、创建人民军队的开始。",
         "false": "南昌起义发生于1921年,与党的成立同年。",
         "analysis": "南昌起义发生于1927年8月1日,是创建人民军队的开始。"},
        {"topic": "遵义会议", "true": "遵义会议开始确立以毛泽东同志为主要代表的马克思主义正确路线在党中央的领导地位,是党的历史上一个生死攸关的转折点。",
         "false": "遵义会议是在红军长征之前召开的。",
         "analysis": "遵义会议于1935年长征途中召开,是党的历史上生死攸关的转折点。"},
        {"topic": "红军长征", "true": "红军长征的胜利宣告了国民党反动派消灭中国共产党和红军的图谋彻底失败。",
         "false": "红军长征行程不足一千里。",
         "analysis": "红军长征历时两年,行程二万五千里,胜利实现战略转移。"},
        {"topic": "新中国成立", "true": "1949年10月1日,中华人民共和国成立,标志着中国新民主主义革命的基本胜利。",
         "false": "中华人民共和国成立于1945年抗日战争胜利之时。",
         "analysis": "1949年10月1日中华人民共和国成立。"},
        {"topic": "改革开放", "true": "1978年12月召开的党的十一届三中全会开启了改革开放和社会主义现代化建设新时期。",
         "false": "改革开放始于党的十四大。",
         "analysis": "党的十一届三中全会于1978年12月召开,作出实行改革开放的历史性决策。"},
        {"topic": "全面小康", "true": "2021年7月1日,在庆祝中国共产党成立100周年大会上,习近平总书记庄严宣告全面建成小康社会。",
         "false": "全面建成小康社会的目标到本世纪中叶才能实现。",
         "analysis": "2021年7月1日,全面建成小康社会的目标如期实现。"},
        {"topic": "新时代", "true": "党的十八大以来,中国特色社会主义进入了新时代。",
         "false": "中国特色社会主义进入新时代是从党的十四大开始的。",
         "analysis": "党的十八大以来,中国特色社会主义进入新时代。"},
    ],
    "时政热点": [
        {"topic": "两个一百年", "true": "第一个百年奋斗目标是到建党一百年时全面建成小康社会,已如期实现。",
         "false": "第一个百年奋斗目标是到建党一百年时全面建成社会主义现代化强国。",
         "analysis": "第一个百年奋斗目标全面建成小康社会已如期实现;第二个百年奋斗目标是全面建成社会主义现代化强国。"},
        {"topic": "乡村振兴", "true": "全面推进乡村振兴是新时代三农工作的总抓手。",
         "false": "乡村振兴战略只涉及城市基础设施建设。",
         "analysis": "乡村振兴战略是新时代三农工作的总抓手。"},
        {"topic": "双碳目标", "true": "我国力争2030年前实现碳达峰、2060年前实现碳中和。",
         "false": "我国力争2025年前实现碳达峰、2035年前实现碳中和。",
         "analysis": "我国双碳目标:2030年前碳达峰、2060年前碳中和。"},
        {"topic": "新质生产力", "true": "新质生产力是由技术革命性突破、生产要素创新性配置、产业深度转型升级而催生的先进生产力质态。",
         "false": "新质生产力就是传统的粗放式生产方式。",
         "analysis": "新质生产力以高科技、高效能、高质量为特征,本质是先进生产力。"},
        {"topic": "一带一路", "true": "共建一带一路倡议秉持共商共建共享原则。",
         "false": "共建一带一路是封闭排外的小圈子。",
         "analysis": "共建一带一路秉持共商共建共享原则,是开放包容的国际合作平台。"},
        {"topic": "现代化产业体系", "true": "建设现代化产业体系是推动高质量发展的重要着力点。",
         "false": "高质量发展不需要建设现代化产业体系。",
         "analysis": "建设现代化产业体系是高质量发展的必然要求。"},
        {"topic": "数字中国", "true": "建设数字中国是数字时代推进中国式现代化的重要引擎。",
         "false": "数字经济发展与实体经济发展互不相干。",
         "analysis": "建设数字中国是推进中国式现代化的重要引擎,要促进数字经济和实体经济深度融合。"},
        {"topic": "美丽中国", "true": "建设人与自然和谐共生的现代化是美丽中国建设的重要内容。",
         "false": "推进美丽中国建设可以不用考虑生态环境保护。",
         "analysis": "美丽中国建设要求牢固树立和践行绿水青山就是金山银山的理念。"},
    ],
    "党建基础": [
        {"topic": "三会一课", "true": "三会一课是指定期召开支部党员大会、支部委员会、党小组会,按时上好党课。",
         "false": "三会一课是指党委常委会、政府常务会、人大会议和政协会议。",
         "analysis": "三会一课是党的组织生活的基本制度。"},
        {"topic": "发展党员方针", "true": "发展党员工作应当贯彻坚持标准、保证质量、改善结构、慎重发展的方针。",
         "false": "发展党员工作应当贯彻只重数量、不看质量的方针。",
         "analysis": "发展党员工作必须贯彻十六字方针。"},
        {"topic": "双重组织生活", "true": "党员领导干部既要参加所在党支部、党小组的组织生活会,又要参加党员领导干部民主生活会,这称为双重组织生活制度。",
         "false": "党员领导干部只需参加其中一种组织生活即可。",
         "analysis": "双重组织生活制度是加强党员领导干部管理监督的重要制度。"},
        {"topic": "支部党员大会", "true": "支部党员大会一般每季度召开一次,是党支部的议事决策机构。",
         "false": "支部党员大会一般每五年召开一次。",
         "analysis": "支部党员大会一般每季度召开1次,根据需要可以随时召开。"},
        {"topic": "民主评议党员", "true": "民主评议党员一般每年进行一次。",
         "false": "民主评议党员一般每十年进行一次。",
         "analysis": "民主评议党员一般每年开展1次,结合组织生活会进行。"},
        {"topic": "主题党日", "true": "党支部每月相对固定1天开展主题党日。",
         "false": "主题党日活动每年只需开展一次。",
         "analysis": "党支部每月相对固定1天开展主题党日,组织党员集中学习、过组织生活等。"},
        {"topic": "党员组织关系", "true": "党员组织关系是指党员对党的基层组织的隶属关系。",
         "false": "党员可以长期不转组织关系、游离于组织之外。",
         "analysis": "每个党员都必须编入党的一个支部、小组或其他特定组织,参加党的组织生活。"},
        {"topic": "谈心谈话", "true": "党组织应当经常开展谈心谈话,交流思想、交换意见、帮助提高。",
         "false": "谈心谈话只适用于犯了错误的党员。",
         "analysis": "谈心谈话是党内政治生活的重要内容,应当经常开展。"},
    ],
}

# 难度抽题偏移(决定使用哪个知识点条目,使各难度题目内容不同)
_DIFF_OFFSET = {"easy": 0, "medium": 2, "hard": 5}
_DIFF_RANK = {"easy": 0, "medium": 1, "hard": 2}
_KEYS = ("A", "B", "C", "D")


def _build_single_choice(facts: list[dict], n: int, diff_offset: int) -> dict:
    """单选:正确表述放轮换位置,干扰项取相邻条目的错误表述。"""
    f_idx = (diff_offset + n) % len(facts)
    correct = facts[f_idx]["true"]
    pos = n % 4
    distractors = [facts[(f_idx + 1 + k) % len(facts)]["false"] for k in range(3)]
    statements = list(distractors)
    statements.insert(pos, correct)
    options = {key: text for key, text in zip(_KEYS, statements)}
    return {
        "question_type": QuestionTypeEnum.single_choice,
        "stem": f"关于「{facts[f_idx]['topic']}」,下列说法正确的是?",
        "options": options,
        "answer": _KEYS[pos],
        "analysis": facts[f_idx]["analysis"],
    }


def _build_multi_choice(facts: list[dict], n: int, diff_offset: int, diff_rank: int) -> dict:
    """多选:取 4 个相邻条目,正确/错误表述布局随难度交替轮换。"""
    w = (diff_offset + n) % len(facts)
    items = [facts[(w + k) % len(facts)] for k in range(4)]
    layout = (n + diff_rank) % 2
    if layout == 0:
        options = {
            "A": items[0]["true"],
            "B": items[1]["false"],
            "C": items[2]["true"],
            "D": items[3]["false"],
        }
        answer = "A,C"
        analysis = items[0]["analysis"] + items[2]["analysis"]
    else:
        options = {
            "A": items[0]["false"],
            "B": items[1]["true"],
            "C": items[2]["false"],
            "D": items[3]["true"],
        }
        answer = "B,D"
        analysis = items[1]["analysis"] + items[3]["analysis"]
    return {
        "question_type": QuestionTypeEnum.multi_choice,
        "stem": "以下关于党建知识的表述,正确的有(多选):",
        "options": options,
        "answer": answer,
        "analysis": analysis,
    }


def _build_true_false(facts: list[dict], n: int, diff_offset: int) -> dict:
    """判断:第 0 题取正确表述(答案 A/正确),第 1 题取错误表述(答案 B/错误)。

    注意:判分时考生字母键会经选项映射为中文文本再与答案比较,
    因此答案必须存中文文本,选项固定 {"A": "正确", "B": "错误"}。
    """
    f_idx = (diff_offset + n) % len(facts)
    if n % 2 == 0:
        statement = facts[f_idx]["true"]
        answer = "正确"
    else:
        statement = facts[f_idx]["false"]
        answer = "错误"
    return {
        "question_type": QuestionTypeEnum.true_false,
        "stem": f"判断正误:{statement}",
        "options": {"A": "正确", "B": "错误"},
        "answer": answer,
        "analysis": facts[f_idx]["analysis"],
    }


async def seed_questions(db: AsyncSession) -> None:
    """生成 165 道示例试题。

    幂等判断只看"种子题"自身(按题干特征识别),用户通过 Excel 导入的
    题目不会阻止种子生成,两者共存。
    """
    existing = await db.execute(
        select(Question).where(
            Question.stem.like("关于「%」,下列说法正确的是?")
        ).limit(1)
    )
    if existing.scalar_one_or_none() is not None:
        print("   [跳过]种子试题已存在,不再重复生成")
        return

    admin_result = await db.execute(select(User).where(User.username == "admin"))
    admin = admin_result.scalar_one_or_none()
    admin_id = admin.id if admin else None

    created = 0
    for cat_name, facts in CATEGORY_FACTS.items():
        cat_result = await db.execute(
            select(QuestionCategory).where(QuestionCategory.name == cat_name)
        )
        category = cat_result.scalar_one_or_none()
        if category is None:
            continue

        for diff_name, diff_offset in _DIFF_OFFSET.items():
            difficulty = DifficultyEnum(diff_name)

            for n in range(6):  # 单选 6 道
                item = _build_single_choice(facts, n, diff_offset)
                db.add(Question(
                    category_id=category.id,
                    question_type=item["question_type"],
                    difficulty=difficulty,
                    stem=item["stem"],
                    options=item["options"],
                    answer=item["answer"],
                    analysis=item["analysis"],
                    score=1.0,
                    status=QuestionStatusEnum.active,
                    created_by=admin_id,
                ))
                created += 1

            for n in range(3):  # 多选 3 道
                item = _build_multi_choice(
                    facts, n, diff_offset, _DIFF_RANK[diff_name]
                )
                db.add(Question(
                    category_id=category.id,
                    question_type=item["question_type"],
                    difficulty=difficulty,
                    stem=item["stem"],
                    options=item["options"],
                    answer=item["answer"],
                    analysis=item["analysis"],
                    score=1.0,
                    status=QuestionStatusEnum.active,
                    created_by=admin_id,
                ))
                created += 1

            for n in range(2):  # 判断 2 道
                item = _build_true_false(facts, n, diff_offset)
                db.add(Question(
                    category_id=category.id,
                    question_type=item["question_type"],
                    difficulty=difficulty,
                    stem=item["stem"],
                    options=item["options"],
                    answer=item["answer"],
                    analysis=item["analysis"],
                    score=1.0,
                    status=QuestionStatusEnum.active,
                    created_by=admin_id,
                ))
                created += 1

    await db.commit()
    print(f"   [OK]已生成种子试题 {created} 道(单选90 / 多选45 / 判断30)")
