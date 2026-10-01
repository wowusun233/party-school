"""党建内容源配置(白名单)。

设计原则
--------
* **只采集权威党建媒体**:全部为官方媒体站点,硬编码在本文件,不接受任意 URL;
* 站点改版时**只改这里**:每个源一份配置(列表页、链接规则、正文容器);
* 抓不到的源不影响其他源:某源失效时跳过并在结果中标注。

新增一个源 = 在 SOURCES 里加一条,不需要改 crawler。
"""

from dataclasses import dataclass, field


@dataclass
class Source:
    """一个内容源的抓取配置。"""

    key: str                      # 内部标识
    name: str                     # 展示名(写入内容 source 字段)
    list_urls: list[str]          # 列表页(可多个,依次抓取)
    # 文章链接必须匹配其中之一(缩小范围,避免抓到导航/图片)
    link_pattern: str
    # 文章链接必须包含其中之一(为空则不限制)
    link_must_contain: list[str] = field(default_factory=list)
    # 文章链接必须排除其中之一
    link_exclude: list[str] = field(default_factory=list)
    # 正文容器(按顺序尝试的正则;<p> 兜底始终可用)
    body_patterns: list[str] = field(default_factory=list)
    # 站点固定来源名(为空则用 name)
    credit: str = ""


# ── 源白名单 ────────────────────────────────────────────────────────────────
SOURCES: dict[str, Source] = {
    "qstheory": Source(
        key="qstheory",
        name="求是网",
        list_urls=[
            "http://www.qstheory.cn/",
        ],
        # 注意:求是网的链接是**相对路径**(形如 20260930/xxxx/c.html,无前导斜杠)
        link_pattern=r'href="([^"]*?\d{8}/[0-9a-f]{32}/c\.html)"',
        link_must_contain=[],
        link_exclude=["index.htm", "special"],
        body_patterns=[
            r'<div[^>]+class="[^"]*content[^"]*"[^>]*>(.*?)</div>\s*</div>',
            r'<div[^>]+id="[^"]*content[^"]*"[^>]*>(.*?)</div>',
        ],
        credit="求是网",
    ),
    "people_dangjian": Source(
        key="people_dangjian",
        name="人民网 · 党建",
        list_urls=[
            "http://dangjian.people.com.cn/",
            "http://cpc.people.com.cn/",
        ],
        link_pattern=r'href="(https?://[a-z]+\.people\.com\.cn/n\d/\d{4}/\d{4}/c\d+-\d+\.html)"',
        link_exclude=["index.html"],
        body_patterns=[
            r'<div[^>]+class="rm_txt_con[^"]*"[^>]*>(.*?)</div>',
            r'<div[^>]+id="rwb_zw"[^>]*>(.*?)</div>',
        ],
        credit="人民网 · 中国共产党新闻网",
    ),
    "xinhua": Source(
        key="xinhua",
        name="新华网",
        list_urls=[
            "http://www.news.cn/politics/",
            "http://www.news.cn/politics/leaders/",
        ],
        link_pattern=r'href="(https?://(?:www\.)?news\.cn/\d{8}/[0-9a-f]+/c\.html)"',
        link_exclude=[],
        body_patterns=[
            r'<div[^>]+id="detail"[^>]*>(.*?)</div>',
            r'<div[^>]+class="[^"]*main-aticle[^"]*"[^>]*>(.*?)</div>',
        ],
        credit="新华网",
    ),
    "12371": Source(
        key="12371",
        name="共产党员网",
        # 注意:首页与 /special/ 是 JS 渲染抓不到,这个"学习"栏目页是静态的(实测 300+ 条)
        list_urls=["https://www.12371.cn/special/xxzd/"],
        # 文章链接形如 https://www.12371.cn/2026/09/30/ARTI1790766717912350.shtml
        link_pattern=r'href="([^"]*?/20\d{2}/\d{2}/\d{2}/ARTI\d+\.s?html?)"',
        link_exclude=["index.html", "special/"],
        body_patterns=[
            r'<div[^>]+class="[^"]*content[^"]*"[^>]*>(.*?)</div>\s*</div>',
            r'<div[^>]+id="content"[^>]*>(.*?)</div>',
        ],
        credit="共产党员网",
    ),
    "people_theory": Source(
        key="people_theory",
        name="人民网 · 理论",
        list_urls=["http://theory.people.com.cn/"],
        link_pattern=r'href="(https?://[a-z]+\.people\.com\.cn/n\d/\d{4}/\d{4}/c\d+-\d+\.html)"',
        link_exclude=["index.html"],
        body_patterns=[
            r'<div[^>]+class="rm_txt_con[^"]*"[^>]*>(.*?)</div>',
            r'<div[^>]+id="rwb_zw"[^>]*>(.*?)</div>',
        ],
        credit="人民网 · 理论频道",
    ),
    "cctv": Source(
        key="cctv",
        name="央视网",
        list_urls=["https://news.cctv.com/"],
        link_pattern=r'href="(https?://news\.cctv\.com/\d{4}/\d{2}/\d{2}/ARTI[^"]+)"',
        link_exclude=[],
        body_patterns=[
            r'<div[^>]+class="[^"]*content_area[^"]*"[^>]*>(.*?)</div>',
            r'<div[^>]+id="content_area"[^>]*>(.*?)</div>',
        ],
        credit="央视网",
    ),
}

# 默认勾选的源(前端初始状态)
# 共产党员网是党建第一权威源,置首;其余按收录量依次排列
DEFAULT_SOURCES = ["12371", "qstheory", "people_dangjian"]

# 正文中需要剔除的噪声行(导航、版权、编辑署名等)
NOISE_PATTERNS = [
    "责任编辑", "版权所有", "人民日报社概况", "关于人民网", "报社招聘", "招聘英才",
    "广告服务", "合作加盟", "供稿服务", "数据服务", "网站声明", "网站律师",
    "信息保护", "联系我们", "举报电话", "京ICP", "互联网新闻信息服务许可证",
    "增值电信业务经营许可证", "广播电视节目制作经营许可证", "网络文化经营许可证",
    "扫一扫", "分享到", "打印本页", "关闭窗口", "返回顶部", "手机看新闻",
    "人民网版权所有", "Copyright", "All Rights Reserved",
    # 登录/订阅类导航(人民网等站点正文区常见)
    "登录人民网通行证", "立即注册", "订阅取消订阅已收藏", "大字号", "小字号",
    "来源：人民网", "来源:人民网", "分享到微信", "新浪微博", "腾讯微博",
]

# 标题黑名单(期刊目录、专题索引等非文章页)
TITLE_EXCLUDE_RE = [
    r"^20\d{2}年第\d+期$",       # 求是网期刊目录
    r"^第\d+期$",
    r"^目录$", r"^索引$",
]

# 正文里要剔除的行(正则):发文时间、来源行、点击量等版式信息
NOISE_LINE_RE = [
    r"^20\d{2}年\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2}",   # 2026年09月29日08:41
    r"^来源[：:]\s*\S+$",
    r"^[（(]?责编[：:]?\s*\S*[)）]?$",
    r"^\s*\d{2,}\s*$",                                  # 孤立的数字(点击数)
    r"^(浏览量|阅读量|点击量)[：:]?\s*\d*$",
]


def get_source(key: str) -> Source | None:
    """按 key 取源配置(不存在返回 None,调用方忽略即可)。"""
    return SOURCES.get(key)


def resolve_sources(keys: list[str] | None) -> list[Source]:
    """把前端传来的 key 列表解析成源配置;未指定则用默认源。

    未知 key 直接忽略 —— 保证只能采集白名单内的源。
    """
    if not keys:
        keys = DEFAULT_SOURCES
    return [SOURCES[k] for k in keys if k in SOURCES]
