class CureVoicerRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.recording = true
    this.port.onmessage = (event) => {
      if (event.data?.type !== 'flush') return
      this.recording = false
      this.port.postMessage({ type: 'flushed' })
    }
  }
  process(inputs) {
    const input = inputs[0]
    const channel = input && input[0]

    if (channel && this.recording) {
      const copy = channel.slice()
      this.port.postMessage(copy.buffer, [copy.buffer])
    }

    return true
  }
}

registerProcessor('cure-voicer-recorder', CureVoicerRecorderProcessor)
