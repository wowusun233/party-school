// Batch short microphone frames off the UI thread. The final partial batch
// must reach the recognizer before the main thread asks for the final result.
class VoiceProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = new Float32Array(1024)
    this.used = 0
    this.done = false
    this.port.onmessage = () => {
      this.done = true
      if (this.used) this.port.postMessage(this.samples.slice(0, this.used))
      this.port.postMessage(null)
    }
  }

  process(inputs) {
    if (this.done) return false
    const channel = inputs[0]?.[0]
    if (!channel) return true
    for (let offset = 0; offset < channel.length;) {
      const count = Math.min(channel.length - offset, this.samples.length - this.used)
      this.samples.set(channel.subarray(offset, offset + count), this.used)
      this.used += count
      offset += count
      if (this.used === this.samples.length) {
        this.port.postMessage(this.samples)
        this.used = 0
      }
    }
    return true
  }
}
registerProcessor('voice-processor', VoiceProcessor)
