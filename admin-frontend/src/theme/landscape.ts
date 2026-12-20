const landscapes = ['snowfield', 'coast', 'meadow', 'summit', 'tulips']
const storageKey = 'school:last-landscape'

// 入口只调用一次。避开本标签页上一张和所有标签页最近抽中的那一张。
export function chooseLandscape(browser: Pick<Window, 'sessionStorage' | 'localStorage'> = window) {
  const previous = new Set<string | null>()
  try {
    previous.add(browser.sessionStorage.getItem(storageKey))
    previous.add(browser.localStorage.getItem(storageKey))
  } catch { /* 禁用存储时仍可随机选图。 */ }

  const choices = landscapes.filter(name => !previous.has(name))
  const selected = choices[Math.floor(Math.random() * choices.length)]
  try {
    browser.sessionStorage.setItem(storageKey, selected)
    browser.localStorage.setItem(storageKey, selected)
  } catch { /* 写入失败只影响下次去重。 */ }
  return selected
}
