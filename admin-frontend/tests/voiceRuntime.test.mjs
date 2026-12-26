import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { runtimeURL } from '../src/pages/AIQuery/voiceRuntime.ts'

const bytes = readFileSync(new URL('../static/asr/vosk.js', import.meta.url))
const url = 'https://example.invalid/asr/vosk.js'

test('语音程序校验后持久缓存，命中后不请求网络，缓存损坏后重新下载', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'caches', original)
    else delete globalThis.caches
  })
  let entry
  globalThis.caches = { open: async () => ({
    match: async () => entry?.clone(),
    put: async (_, response) => { entry = response },
    delete: async () => { entry = undefined },
  }) }
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(bytes))
  const load = async () => {
    const steps = []
    const blob = await runtimeURL(url, new AbortController().signal, step => steps.push(step))
    URL.revokeObjectURL(blob)
    return steps
  }
  assert.equal((await load()).at(-1).received, bytes.length)
  assert.deepEqual(await load(), [])
  assert.equal(fetch.mock.callCount(), 1)
  entry = new Response('damaged')
  await load()
  assert.equal(fetch.mock.callCount(), 2)
  globalThis.caches.open = async () => { throw new Error('storage blocked') }
  await load()
  assert.equal(fetch.mock.callCount(), 3)
})

test('Vosk 工作线程保留解压缓存逻辑并报告真实字节数和缓存状态', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(bytes))
  const blob = await runtimeURL(url, new AbortController().signal, () => {})
  fetch.mock.restore()
  const source = await (await globalThis.fetch(blob)).text()
  URL.revokeObjectURL(blob)
  let worker
  const context = { EventTarget, atob, Blob, URL: { createObjectURL: value => { worker = value } },
    Worker: class { addEventListener() {} postMessage() {} }, console }
  vm.runInNewContext(source, context)
  new context.Vosk.Model('https://example.invalid/asr/cn.tar.gz')
  const code = await worker.text()
  assert.match(code, /event:'voiceprogress',received:bytesWritten,total/)
  assert.match(code, /已读取本机缓存/)
  assert.match(code, /正在解压中文模型/)
  assert.match(code, /event:'voiceprogress',temporary:true/)
  assert.match(code, /touchFile\(extractedOk\)/)
})
