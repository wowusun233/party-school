export const careSizes = [16, 18, 20, 22, 24, 26] as const
export type Mode = 'normal' | 'care'

export function parsePreference(savedMode: string | null, savedLevel: string | null) {
  // 旧版在关怀版时将字号写入主键，切回普通版时才单独保存字号。
  const legacy = savedMode === 'large' || savedMode === 'larger'
  const mode: Mode | null = legacy || savedMode === 'care' ? 'care' : savedMode === 'normal' ? 'normal' : null
  const stored = legacy ? savedMode : savedLevel
  const level = stored === 'larger' ? 4 : Number(stored)
  return {
    mode,
    level: Number.isInteger(level) && level >= 1 && level <= careSizes.length ? level : 2,
  }
}
