export const toolTitles = {
  organization: '组织与人员',
  content: '内容管理',
  questions: '题库管理',
  statistics: '数据统计',
  tasks: '学习任务',
  papers: '试卷管理',
  tests: '考试管理',
}

export type Tool = keyof typeof toolTitles
type OrganizationAction = 'tree' | 'people' | 'newOrg' | 'newPerson' | 'importPeople' | 'secretary' | 'move' | 'editOrg'
type Command =
  | { tool: 'organization'; action: OrganizationAction }
  | { tool: 'content'; create?: 'article' | 'video'; topic?: string }
  | { tool: 'questions'; action?: 'new' | 'import' | 'recognize' }
  | { tool: 'statistics' | 'tasks' | 'papers' | 'tests' }

// 只给明确要求打开页面的指令导航。出现“题库”“采集”等词也可能是在做统计或组卷。
function navigation(text: string): Command | undefined {
  const page = text.replace(/^(?:打开|进入|查看|前往|切换到|跳转到|带我去|管理|维护)(?:一下)?/, '')
    .replace(/(?:页面|面板|模块|界面|功能)$/, '')
  if (/^(?:组织[与和及]人员|组织管理|组织树|组织架构|组织图谱|组织|支部管理)$/.test(page)) {
    return { tool: 'organization', action: 'tree' }
  }
  if (/^(?:人员|成员|账号|用户|学员)(?:管理|列表|名单)?$/.test(page)) return { tool: 'organization', action: 'people' }
  if (/^(?:学习)?(?:内容库|内容管理|内容)$/.test(page)) return { tool: 'content' }
  if (/^(?:题库|试题库|试题管理|题目管理|题库管理)$/.test(page)) return { tool: 'questions' }
  if (/^(?:数据统计|统计看板|统计报表)$/.test(page)) return { tool: 'statistics' }
  if (/^(?:学习)?任务(?:管理|列表)$/.test(page) || /^(?:打开|进入|管理)学习任务$/.test(text)) return { tool: 'tasks' }
  if (/^试卷(?:管理|列表)$/.test(page) || /^(?:打开|进入|管理)试卷$/.test(text)) return { tool: 'papers' }
  if (/^考试(?:管理|列表)$/.test(page) || /^(?:打开|进入|管理)考试$/.test(text)) return { tool: 'tests' }
}

function collectionTopic(text: string) {
  const quoted = text.match(/[“《「"‘]([^”》」"’]+)[”》」"’]/)?.[1]
  const topic = quoted ?? text.replace(/^.*?(?:采集|抓取|搜集)/, '')
    .replace(/^(?:一些|一下|关于|有关|一批|几篇|[一二两三四五六七八九十\d]+篇|的|[:：\s])+/, '')
    .replace(/(?:[，。,.！!]|并(?:将|放|存|导入|加入)|放到|放入|入库).*$/, '')
    .replace(/(?:一下|吧|好吗|可以吗|吗|[？?])+$/, '')
    .replace(/(?:相关的?|的)?(?:文章|内容|资讯|材料)\s*$/, '')
    .replace(/^(?:页面|面板|功能)$/, '')
  // 与采集接口的主题长度限制保持一致，避免拆开 Unicode 字符。
  return Array.from(topic.trim()).slice(0, 40).join('')
}

export function managementCommand(input: string): Command | undefined {
  const raw = input.trim().replace(/[。！!，,.\s]+$/, '')
  // 标题中的“成绩”“学习任务”等词不参与操作判断，采集主题仍从原文提取。
  const text = raw.normalize('NFKC').replace(/[“《「"‘][^”》」"’]+[”》」"’]/g, '…')
    .replace(/\s/g, '').replace(/^(?:请(?!问)|麻烦|帮我|给我|我要|我想要?|帮忙|(?:能否|可以)(?=帮我|给我|打开|进入))+/, '')
    .replace(/(?:一下|吧|好吗|可以吗|吗|[？?])+$/, '')
  const destination = navigation(text)
  if (destination) return destination
  // “查看人员名单”可以导航，但“查一下新增人员”和“导入人员的记录”只查数据。
  if (!text || /^(?:统计|查|分析|对比|看看|列出|筛选|搜索|本周|上周|本月|上月|今天|昨日|昨天|今年|最近|上次|之前|已经?|曾经?)/.test(text)
    || /不要|不用|无需|取消|先不|暂不|不想|别再|^别|请问|知道|了解|能否|可以|能不能|如何|怎么|什么|哪里|哪些|是否|有没有/.test(text)
    || /多少|几人|人数|数量|次数|排行|完成率|正确率|错误率|趋势|最[多少]|学习(?:情况|进度|数据|时长)|活跃度|积分|成绩/.test(text)
    || /(?:记录|日志|结果|状态|情况|进度|时间|详情|明细|步骤|流程|方法|权限|了)$|(?:导入|上传|创建|新增|添加|修改|发布)(?:过|了|的)/.test(text)) return

  if (/^(?:打开)?(?:AI)?(?:智能)?(?:采集|抓取|搜集)(?!率|量|记录|结果|情况|了)/i.test(text)) {
    return { tool: 'content', topic: collectionTopic(raw) }
  }
  // 题库抽题组卷、使用内容库布置任务等复合要求交由方案助手处理。
  if (/组卷|组一|出卷|试卷|学习计划|任务|安排考试|创建考试|新建考试|发布考试/.test(text)) return
  if (/^(?:上传|新建|新增|创建|添加|发布)(?:一个|一条|一段|一篇)?(?:学习)?视频/.test(text)) {
    return { tool: 'content', create: 'video' }
  }
  if (/^(?:撰写|新建|新增|创建|添加|发布)(?:一个|一条|一篇)?(?:学习)?文章/.test(text)) {
    return { tool: 'content', create: 'article' }
  }
  if (/题库|试题|题目|考题|选择题|判断题/.test(text)) {
    if (/识别|导入|上传/.test(text)) {
      const recognize = !/excel|xlsx?|表格/i.test(text) && /word|docx|txt|文本|识别|智能|ai/i.test(text)
      return { tool: 'questions', action: recognize ? 'recognize' : 'import' }
    }
    if (/新建|新增|创建|添加|录入/.test(text)) return { tool: 'questions', action: 'new' }
  }
  const people = /人员|成员|账号|用户|学员|党员/.test(text)
  const organization = /组织|支部|党委/.test(text)
  if (/考试|测验|测试|试题|题库|文章|视频/.test(text)) return
  if (/调动|转移|调整归属|移动|调入|调出|调到|(?:修改|调整).*(?:所属组织|组织归属)/.test(text) && (people || organization)) {
    return { tool: 'organization', action: 'move' }
  }
  if (people && /导入/.test(text)) return { tool: 'organization', action: 'importPeople' }
  if (/新建|新增|创建|添加/.test(text)) {
    if (/书记/.test(text)) return { tool: 'organization', action: 'secretary' }
    if (people) return { tool: 'organization', action: 'newPerson' }
    if (organization) return { tool: 'organization', action: 'newOrg' }
  }
  if (/调整|修改|编辑/.test(text)) {
    if (people) return { tool: 'organization', action: 'people' }
    if (organization) return { tool: 'organization', action: 'editOrg' }
  }
}

export function toolFor(text: string) {
  return managementCommand(text)?.tool
}

export function canUseTool(role: string | undefined, tool: Tool, query = '') {
  if (role === 'admin' || role === 'super_admin') return true
  if (role !== 'branch_secretary') return false
  if (tool === 'organization') {
    const command = managementCommand(query)
    return command?.tool !== 'organization' || command.action === 'tree' || command.action === 'people'
  }
  return ['tasks', 'papers', 'tests', 'statistics'].includes(tool)
}
