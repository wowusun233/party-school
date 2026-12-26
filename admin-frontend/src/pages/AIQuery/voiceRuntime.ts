export type VoiceProgress = { label: string; received?: number; total?: number }
export type Report = (progress: VoiceProgress) => void

// vosk-browser 0.0.8 embeds its worker as base64. Keep the original file intact
// and instrument its existing streaming write, without buffering a second model.
const runtimeHash = '29504515526e974f4cb053cf08811c4de5fb2a74007c0a5a957db50eaa8d5d0c'
const cacheName = 'school-voice-runtime'
const runtimeBytes = 5804767

function instrument(source: string) {
  const hooks = [
    ['bytesWritten=bytesWritten+value.length;', `
      bytesWritten+=value.length;
      const total=length || 43846632;
      const percent=Math.floor(bytesWritten*100/total);
      if (percent!==self.lastPercent) {
        self.lastPercent=percent;
        self.postMessage({event:'voiceprogress',received:bytesWritten,total});
      }`],
    ['yield extract(archivePath,localPath,true);', `
      self.postMessage({event:'voiceprogress',label:'正在解压中文模型'});
      yield extract(archivePath,localPath,true);`],
    ['if(isFile(extractedOk)){', `if(isFile(extractedOk)){
      self.postMessage({event:'voiceprogress',label:'已读取本机缓存，正在初始化'});`],
    ['reject("Failed to sync file system: "+err);', `
      self.postMessage({event:'voiceprogress',temporary:true});
      resolve();`],
  ]
  const marker = 'var source = decodeBase64(base64, enableUnicode);'
  if (!source.includes(marker)) throw new Error('语音程序版本不匹配')
  return source.replace(marker, () => marker + hooks.map(([key, value]) =>
    'source=source.replace(' + JSON.stringify(key) + ',' + JSON.stringify(value) + ');'
  ).join(''))
}

async function verified(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') === runtimeHash
}

export async function runtimeURL(url: string, signal: AbortSignal, report: Report) {
  let cache: Cache | undefined
  let bytes: ArrayBuffer | undefined
  try {
    cache = await caches.open(cacheName)
    const entry = await cache.match(url)
    if (entry) {
      const data = await entry.arrayBuffer()
      if (await verified(data)) bytes = data
      else await cache.delete(url)
    }
  } catch { /* Private browsing may block Cache Storage. */ }
  if (!bytes) {
    const res = await fetch(url, { signal })
    if (!res.ok || res.headers.get('content-type')?.includes('text/html')) throw new Error('无法下载语音程序，请检查网络后重试')
    const reader = res.body?.getReader()
    if (!reader) bytes = await res.arrayBuffer()
    else {
      const data = new Uint8Array(runtimeBytes)
      let received = 0, previous = -1
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (received + value.length > data.length) {
          await reader.cancel()
          throw new Error('语音程序大小不匹配')
        }
        data.set(value, received)
        received += value.length
        const percent = Math.floor(received * 100 / runtimeBytes)
        if (percent !== previous) {
          report({ label: '下载语音程序', received, total: runtimeBytes })
          previous = percent
        }
      }
      bytes = data.buffer
    }
    if (!await verified(bytes)) throw new Error('语音程序校验失败，请刷新重试')
    try { await cache?.put(url, new Response(bytes)) } catch { /* Still usable in memory. */ }
  }
  const source = instrument(new TextDecoder().decode(bytes))
  return URL.createObjectURL(new Blob([source], { type: 'application/javascript' }))
}
