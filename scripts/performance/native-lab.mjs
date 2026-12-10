import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
export class JsonHelper {
  constructor(binary, args, prefix) {
    this.pending = new Map(); this.sequence = 0
    this.child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'ignore'] })
    this.ready = new Promise((resolve, reject) => { this.readyResolve = resolve; this.readyReject = reject })
    this.ready.catch(() => {})
    const startup = setTimeout(() => { fail(new Error('Native helper startup timed out')); this.close() }, prefix === 'CVINPUT:' ? 3000 : 120000)
    this.ready.then(() => clearTimeout(startup), () => clearTimeout(startup))
    const fail = error => {
      this.readyReject(error)
      for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error) }
      this.pending.clear()
    }
    createInterface({ input: this.child.stdout }).on('line', line => {
      if (!line.startsWith(prefix)) return
      let value
      try { value = JSON.parse(line.slice(prefix.length)) } catch (error) { fail(error); return }
      if (value.event === 'ready') { this.readyResolve(); return }
      if (!value.id) { if (value.error) fail(new Error(value.error)); return }
      const item = this.pending.get(value.id)
      if (!item) return
      clearTimeout(item.timer); this.pending.delete(value.id)
      if (value.error) item.reject(new Error(value.error)); else item.resolve(value)
    })
    this.child.on('error', fail)
    this.child.on('exit', () => fail(new Error('Native helper exited')))
  }
  async request(payload) {
    await this.ready
    const id = String(++this.sequence)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Native helper timed out')) }, 60000)
      this.pending.set(id, { resolve, reject, timer })
      this.child.stdin.write(JSON.stringify({ id, ...payload }) + '\n')
    })
  }
  close() { this.child.kill('SIGTERM'); setTimeout(() => { if (this.child.exitCode === null) this.child.kill('SIGKILL') }, 1000).unref() }
}
export function readWav(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') throw new Error('Invalid WAV')
  let valid = false
  for (let pos = 12; pos + 8 <= buffer.length;) {
    const size = buffer.readUInt32LE(pos + 4), start = pos + 8, end = start + size
    if (end > buffer.length) throw new Error('Truncated WAV')
    const tag = buffer.toString('ascii', pos, pos + 4)
    if (tag === 'fmt ') valid = buffer.readUInt16LE(start) === 1 && buffer.readUInt16LE(start + 2) === 1 && buffer.readUInt32LE(start + 4) === 16000 && buffer.readUInt16LE(start + 14) === 16
    if (tag === 'data') {
      if (!valid) throw new Error('Expected mono 16 kHz PCM16')
      const values = new Float32Array(size / 2)
      for (let i = 0; i < values.length; i++) values[i] = buffer.readInt16LE(start + i * 2) / 32768
      return values
    }
    pos = end + size % 2
  }
  throw new Error('No WAV samples')
}
export function encodeWav(samples) {
  const data = Buffer.alloc(44 + samples.length * 2)
  data.write('RIFF', 0); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(16000, 24); data.writeUInt32LE(32000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((value, i) => { const v = Number.isFinite(value) ? Math.min(1, Math.max(-1, value)) : 0; data.writeInt16LE(Math.round(v * (v < 0 ? 32768 : 32767)), 44 + i * 2) })
  return data
}
