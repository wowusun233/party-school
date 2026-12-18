from app.services.chart_recommender import recommend


def test_chart_intent_and_guards():
    def choose(q, values, key="有效秒数"):
        rows = [{"组织":str(i),key:v} for i,v in enumerate(values)]
        return recommend(q, rows, {"key":key}, "时长", [])["type"]
    assert choose("占比", [0,2,3]) == "pie"
    assert choose("用环形图展示", [2,3]) == "ring"
    assert choose("用柱状图展示排名", range(10)) == "bar"
    assert choose("学员排名", [1,2]) == "horizontal"
    assert choose("考试平均分排名", [92,0], "考试均分") == "dot"
    assert choose("饼图", [90,72], "考试均分") == "bar"
    assert choose("饼图", [0,1,None]) == "bar"
    assert choose("饼图", range(9)) == "horizontal"
    assert choose("通过率", [0], "通过率%") == "gauge"
    assert choose("通过率", [None], "通过率%") == "table"
    assert choose("明细", [1,2]) == "table"
    assert choose("总计", [15]) == "card"


def test_profile_never_fills_missing_scores():
    def mode(values):
        row = dict(zip("甲乙丙丁",values), 综合分=50)
        return recommend("六维画像", [row], {"key":"综合分"}, "画像", "甲乙丙丁")["type"]
    assert mode([0,80,None,65]) == "radar"
    assert mode([0,80,None,None]) == "horizontal"
