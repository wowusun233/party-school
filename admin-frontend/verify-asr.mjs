// Check the actual build or deployed files, including SPA fallbacks returning HTTP 200.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'

const base = process.argv[2] ?? 'static'
const remote = /^https?:\/\//.test(base)
const expected = {
  'vosk.js': '29504515526e974f4cb053cf08811c4de5fb2a74007c0a5a957db50eaa8d5d0c',
  // Hash the tar stream so gzip timestamps and compression levels can vary.
  'cn.tar.gz': 'b64cc098ae792110c851e409f7171dedb011ea14b23a3b23e95c058e75f6b788',
}

async function open(name) {
  if (!remote) return createReadStream(join(base, 'asr', name))
  const url = new URL('asr/' + name, base.replace(/\/?$/, '/'))
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) })
  if (!response.ok) throw new Error(url + ' HTTP ' + response.status)
  return response.body
}

for (const name of [...Object.keys(expected), 'voice-processor.js']) {
  const hash = createHash('sha256')
  const source = await open(name)
  if (name === 'cn.tar.gz') await pipeline(source, createGunzip(), hash)
  else await pipeline(source, hash)
  let digest = expected[name]
  if (!digest) {
    const original = createHash('sha256')
    await pipeline(createReadStream('static/asr/' + name), original)
    digest = original.digest('hex')
  }
  if (hash.digest('hex') !== digest) throw new Error('语音文件校验失败: ' + name)
  console.log('已验证', name)
}
