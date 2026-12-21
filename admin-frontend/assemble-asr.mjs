import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const target = fileURLToPath(new URL('./static/asr/cn.tar.gz', import.meta.url))
const digest = 'f0a339ade934aba102bc01fd6769669eb2077b889eabd4f8f2c1624d5eb02cf1'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

// Keep the two GitHub-signed parts outside Vite's public directory.
const parts = [0, 1].map(i => readFileSync(new URL('./asr-model/cn.tar.gz.part' + i, import.meta.url)))
const model = Buffer.concat(parts)
if (sha256(model) !== digest) throw new Error('中文语音模型分片损坏，请从 Git 恢复 asr-model 目录')
if (!existsSync(target) || sha256(readFileSync(target)) !== digest) {
  const temp = fileURLToPath(new URL('./.asr-' + randomUUID(), import.meta.url))
  try {
    writeFileSync(temp, model)
    renameSync(temp, target)
  } finally {
    rmSync(temp, { force: true })
  }
}
