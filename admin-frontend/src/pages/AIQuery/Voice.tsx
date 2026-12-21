import { App, Button } from 'antd'
import { AudioOutlined, StopOutlined } from '@ant-design/icons'
import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import './voice.css'

type Decoder = {
  acceptWaveformFloat(data: Float32Array, rate: number): void
  retrieveFinalResult(): void
  remove(): void
  on(event: 'partialresult' | 'result' | 'error', cb: (v: { result: { text?: string; partial?: string } }) => void): void
}
type Model = EventTarget & {
  ready: boolean
  terminate(): void
  KaldiRecognizer: new (rate: number) => Decoder
}
type Vosk = { Model: new (url: string) => Model }

const root = import.meta.env.BASE_URL + 'asr/'
type VoiceAsset = 'vosk.js' | 'cn.tar.gz' | 'voice-processor.js'
const embeddedAssets = () => (window as Window & { __assistantAsset?: (name: string) => string }).__assistantAsset

function voiceAsset(name: VoiceAsset) {
  const resolve = embeddedAssets()
  return resolve ? resolve(name) : new URL(root + name, document.baseURI).href
}
const missingFiles = '站点缺少语音文件，请联系管理员重新部署，或改用文字输入'
const loadFailure = '中文语音模型加载失败，请检查语音文件后重试'
const micUnavailable = '请使用支持麦克风的浏览器，通过 HTTPS 或 localhost 打开'
const maxSeconds = 60
let cached: Promise<Model> | undefined
let ready = false

async function installed() {
  // The single-file preview decodes large assets on demand. Only the Vosk
  // worker's load event can confirm that the embedded model actually works.
  if (embeddedAssets()) return true
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 8000)
  try {
    const files = await Promise.all(['vosk.js', 'cn.tar.gz'].map(async name => {
      const res = await fetch(root + name, { method: 'HEAD', signal: controller.signal, cache: 'no-store' })
      // Some static hosts only support GET. Let the loader check the actual files.
      if (res.status === 405 || res.status === 501) return true
      if (res.status === 404 || res.headers.get('content-type')?.includes('text/html')) return false
      if (!res.ok) throw new Error()
      return res.headers.get('content-length') !== '0'
    }))
    return files.every(Boolean)
  } catch {
    throw new Error('无法访问语音文件，请检查网络后重试')
  } finally {
    window.clearTimeout(timer)
  }
}

async function loadModel() {
  if (!await installed()) throw new Error(missingFiles)
  return new Promise<Model>((resolve, reject) => {
    const script = document.createElement('script')
    let pack: Model | undefined
    const timer = window.setTimeout(() => fail('语音加载超时，请重试或改用文字输入'), 90000)

    function cleanup() {
      window.clearTimeout(timer)
      script.onload = script.onerror = null
      script.remove()
      pack?.removeEventListener('load', loaded)
      pack?.removeEventListener('error', failed)
    }
    function fail(reason: string) {
      cleanup()
      reject(new Error(reason))
      pack?.terminate()
    }
    function failed() { fail(loadFailure) }
    function loaded() {
      if (!pack?.ready) return failed()
      cleanup()
      ready = true
      window.dispatchEvent(new Event('school-voice-loaded'))
      resolve(pack)
    }
    const runtime = () => (window as Window & { Vosk?: Vosk }).Vosk
    function init() {
      const api = runtime()
      if (!api?.Model) return failed()
      try {
        pack = new api.Model(voiceAsset('cn.tar.gz'))
        pack.addEventListener('load', loaded)
        pack.addEventListener('error', failed)
      } catch { failed() }
    }
    if (runtime()?.Model) return init()
    try { script.src = voiceAsset('vosk.js') }
    catch { return failed() }
    script.onerror = failed
    script.onload = init
    document.head.append(script)
  })
}

function model() {
  return cached ??= loadModel().catch(error => {
    cached = undefined
    throw error
  })
}

function micError(error: unknown) {
  switch ((error as DOMException)?.name) {
    case 'SecurityError':
    case 'NotAllowedError': return '未获麦克风权限，请在浏览器的网站设置中允许访问后重试'
    case 'NotFoundError': return '未找到麦克风，请连接设备后重试'
    case 'NotReadableError': return '无法打开麦克风，请检查设备是否被占用后重试'
    default: return '麦克风不可用，请检查设备和权限后重试'
  }
}

function stopTracks(stream?: MediaStream) {
  stream?.getTracks().forEach(track => track.stop())
}

export function VoiceCheck() {
  const [status, setStatus] = useState(ready ? '模型已加载' : '正在检查语音文件')
  const [mic, setMic] = useState('麦克风未测试')
  const [checking, setChecking] = useState(false)
  const [testing, setTesting] = useState(false)
  useEffect(() => {
    let live = true
    if (!cached) installed().then(ok => {
      if (live && !cached) setStatus(embeddedAssets() ? '内嵌语音待加载' : ok ? '语音文件已找到' : missingFiles)
    }).catch(error => { if (live && !cached) setStatus(error.message) })
    const loaded = () => setStatus('模型已加载')
    const allowed = () => setMic('麦克风可用')
    window.addEventListener('school-voice-loaded', loaded)
    window.addEventListener('school-mic-open', allowed)
    return () => {
      live = false
      window.removeEventListener('school-voice-loaded', loaded)
      window.removeEventListener('school-mic-open', allowed)
    }
  }, [])

  async function check() {
    setChecking(true)
    setStatus('正在加载中文模型')
    try {
      await model()
      setStatus('模型已加载')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : loadFailure)
    } finally { setChecking(false) }
  }

  async function testMic() {
    if (!navigator.mediaDevices?.getUserMedia) return setMic(micUnavailable)
    setTesting(true)
    setMic('请允许访问麦克风')
    try {
      stopTracks(await navigator.mediaDevices.getUserMedia({ audio: true }))
      setMic('麦克风可用')
    } catch (error) { setMic(micError(error)) }
    finally { setTesting(false) }
  }

  return <div className="voice-check">
    <span role="status">{status} · {mic}</span>
    <Button size="small" onClick={check} loading={checking}>检测模型</Button>
    <Button size="small" onClick={testMic} loading={testing}>测试麦克风</Button>
  </div>
}

// Vosk separates Chinese words with spaces. Convert spoken query quantities
// only where the analytics parser expects digits, leaving names untouched.
function transcript(text: string) {
  const compact = text.replace(/\s+/g, '')
  const digit = (v: string) => '零一二三四五六七八九'.indexOf(v === '两' ? '二' : v)
  return compact.replace(/(?:[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])(?=(天|分钟|道题|篇文章|名))/g, (n, unit, index) => {
    const before = compact[index - 1]
    if (unit === '天' && before !== '近') return n
    if (unit === '名' && before !== '第' && before !== '前') return n
    if (/[零〇一二两三四五六七八九十百千万]/.test(before)) return n
    if (!n.includes('十')) return String(digit(n))
    const [tens, ones] = n.split('十')
    return String((tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0))
  })
}

type Phase = 'idle' | 'audio' | 'loading' | 'permission' | 'recording' | 'finishing'
const labels: Record<Phase, string> = {
  idle: '本地语音输入', audio: '初始化音频', loading: '加载本地模型', permission: '等待麦克风权限',
  recording: '停止并填入', finishing: '正在整理文字',
}

export default function Voice({ onText, onBusy }: { onText: (value: string) => void; onBusy: (busy: boolean) => void }) {
  const { message } = App.useApp()
  const location = useLocation()
  const [phase, setPhase] = useState<Phase>('idle')
  const [preview, setPreview] = useState('')
  const [seconds, setSeconds] = useState(maxSeconds)
  const active = useRef<{ cancel: () => void; flush: () => void } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (location.hash !== '#voice') return
    trigger.current?.focus({ preventScroll: true })
    trigger.current?.scrollIntoView({ block: 'nearest' })
  }, [location])

  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') active.current?.cancel()
    }
    function hide() {
      if (document.hidden) active.current?.cancel()
    }
    document.addEventListener('keydown', escape)
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('keydown', escape)
      document.removeEventListener('visibilitychange', hide)
      active.current?.cancel()
    }
  }, [])

  async function start() {
    if (active.current) return
    if (!navigator.mediaDevices?.getUserMedia) return message.warning(micUnavailable)
    if (!window.AudioContext) return message.warning('当前浏览器不支持本地语音输入，请改用文字')
    let stream: MediaStream | undefined
    let decoder: Decoder | undefined
    let audio: AudioContext | undefined
    let source: MediaStreamAudioSourceNode | undefined
    let node: AudioWorkletNode | ScriptProcessorNode | undefined
    let ended = false, finishing = false, final = '', partial = ''
    let timer = 0, clock = 0

    function cancel() {
      if (ended) return
      ended = true
      active.current = null
      window.clearTimeout(timer)
      window.clearInterval(clock)
      stopTracks(stream)
      source?.disconnect()
      node?.disconnect()
      if (node && 'port' in node) node.port.close()
      if (node && 'onaudioprocess' in node) node.onaudioprocess = null
      if (audio && audio.state !== 'closed') void audio.close().catch(() => {})
      setPhase('idle')
      setPreview('')
      onBusy(false)
      decoder?.remove()
    }

    function fail(reason: string) {
      if (ended) return
      cancel()
      message.error(reason)
    }

    function finish() {
      if (ended) return
      cancel()
      const text = transcript(final + partial)
      if (text) onText(text)
      else message.info('没有听清，请靠近麦克风重试或输入文字')
    }

    function flush() {
      if (ended || finishing) return
      finishing = true
      window.clearInterval(clock)
      window.clearTimeout(timer)
      setPhase('finishing')
      stopTracks(stream)
      stream = undefined
      // Normally the final result arrives immediately. Allow a slower CPU
      // time to decode the last buffered frames before taking the partial text.
      timer = window.setTimeout(finish, 5000)
      if (node && 'port' in node) node.port.postMessage('flush')
      else decoder?.retrieveFinalResult()
    }

    active.current = { cancel, flush }
    onBusy(true)
    function startAudioTimer() {
      setPhase('audio')
      timer = window.setTimeout(() => fail('音频初始化超时，请换用其他浏览器或输入文字'), 10000)
    }
    startAudioTimer()
    let stage: 'audio' | 'model' | 'mic' = 'audio'
    try {
      // Unlock the context in the click handler. Do not start the microphone
      // until the model is ready and this request is still active.
      audio = new AudioContext({ sampleRate: 16000 })
      await audio.resume()
      if (ended) return
      window.clearTimeout(timer)
      stage = 'model'
      setPhase('loading')
      const pack = await model()
      if (ended) return
      stage = 'audio'
      startAudioTimer()
      if (audio.audioWorklet && window.AudioWorkletNode) {
        try {
          await audio.audioWorklet.addModule(voiceAsset('voice-processor.js'))
          if (ended) return
          const worklet = new AudioWorkletNode(audio, 'voice-processor')
          worklet.port.onmessage = ({ data }) => {
            if (ended) return
            if (data === null) decoder?.retrieveFinalResult()
            else decoder?.acceptWaveformFloat(data, audio!.sampleRate)
          }
          worklet.onprocessorerror = () => fail('录音中断，请重新开始')
          node = worklet
        } catch {
          if (ended) return
          // Fall through for browsers or static hosts without AudioWorklet.
        }
      }
      if (!node) {
        const processor = audio.createScriptProcessor(2048, 1, 1)
        processor.onaudioprocess = ({ inputBuffer }) => {
          if (!ended && !finishing) decoder?.acceptWaveformFloat(inputBuffer.getChannelData(0), inputBuffer.sampleRate)
        }
        node = processor
      }

      window.clearTimeout(timer)
      stage = 'mic'
      setPhase('permission')
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (ended) { stopTracks(stream); return }
      window.dispatchEvent(new Event('school-mic-open'))
      stream.getAudioTracks().forEach(track => track.addEventListener('ended', () => {
        if (!finishing) fail('麦克风已断开，请连接后重试')
      }, { once: true }))

      stage = 'audio'
      startAudioTimer()
      decoder = new pack.KaldiRecognizer(audio.sampleRate)
      decoder.on('error', () => fail('本地识别中断，请重试或使用文字输入'))
      decoder.on('result', ({ result }) => {
        if (ended) return
        final += result.text || ''
        partial = ''
        setPreview(transcript(final))
        if (finishing) finish()
      })
      decoder.on('partialresult', ({ result }) => {
        if (ended) return
        partial = result.partial || ''
        setPreview(transcript(final + partial))
      })
      source = audio.createMediaStreamSource(stream)
      source.connect(node)
      node.connect(audio.destination)
      setPhase('recording')
      setSeconds(maxSeconds)
      const deadline = Date.now() + maxSeconds * 1000
      clock = window.setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))), 1000)
      timer = window.setTimeout(flush, maxSeconds * 1000)
    } catch (error) {
      if (stage === 'mic') fail(micError(error))
      else if (stage === 'model') fail(error instanceof Error ? error.message : loadFailure)
      else fail('浏览器无法处理音频，请刷新后重试或输入文字')
    }
  }

  const recording = phase === 'recording'
  return <>
    <Button ref={trigger} id="ai-voice-trigger" size="large" loading={!recording && phase !== 'idle'}
      icon={recording ? <StopOutlined /> : <AudioOutlined />}
      onClick={() => recording ? active.current?.flush() : start()}>
      {labels[phase]}
    </Button>
    {phase !== 'idle' && <>
      <Button size="large" onClick={() => active.current?.cancel()}>取消语音</Button>
      <div className="voice-feedback">
        {recording && <span className="voice-countdown" role="timer">剩余 {seconds} 秒</span>}
        <span role="status">{recording ? preview || '正在听，请说话…' : labels[phase]}</span>
        <span className="voice-note">录音只在本机识别，文字可修改后再发送。</span>
      </div>
    </>}
  </>
}
