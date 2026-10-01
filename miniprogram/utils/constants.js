const ROLE_MAP = {
  super_admin: '超级管理员',
  admin: '管理员',
  branch_secretary: '支部书记',
  member: '党员'
}

const CONTENT_TYPE_MAP = {
  article: '文章',
  video: '视频'
}

const DIFFICULTY_MAP = {
  easy: '简单',
  medium: '中等',
  hard: '困难'
}

const TEST_TYPE_MAP = {
  practice: '练习',
  formal_exam: '正式考试'
}

module.exports = { ROLE_MAP, CONTENT_TYPE_MAP, DIFFICULTY_MAP, TEST_TYPE_MAP }
