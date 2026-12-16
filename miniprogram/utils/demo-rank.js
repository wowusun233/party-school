/**
 * 头像工具。
 *
 * 原来这里生成过"演示榜单"，现在改为后端直接返回全部真实用户
 * （0 分也入榜、同分随机），所以只剩头像映射这一个函数。
 */

function avatarOf(gender) {
  return gender === 'female' ? '/images/avatars/girl.png' : '/images/avatars/boy.png'
}

module.exports = { avatarOf }
