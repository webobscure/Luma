import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { postProcessTranscript } from '../../../src/shared/transcript-postprocessor'
import logo from '../../../assets/branding/luma-liquid-glass-icon.png'
import './style.css'
const call = (command, payload = {}) => window.lumaLab
  ? window.lumaLab.invoke(command, payload)
  : window.__TAURI__.core.invoke('lab', { command, payload })
const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
function App() {
  const [backend, setBackend] = useState('Luma')
  const [status, setStatus] = useState('Готов к сравнению')
  const [text, setText] = useState('')
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState(false)
  async function run(backendName = backend) {
    setBusy(true)
    const results = []
    const context = []
    try {
      setStatus('Проверяю связь с клавиатурным помощником…')
      for (let i = 0; i < 35; i++) context.push((await call('context')).elapsedMs)
      for (const fixture of ['russian', 'english']) {
        const samples = await call('samples', { fixture })
        for (let iteration = 0; iteration < 4; iteration++) {
          setStatus(`Распознаю ${fixture === 'russian' ? 'русскую' : 'английскую'} фразу · ${iteration + 1}/4`)
          const started = performance.now()
          const result = await call('transcribe', { samples })
          const transcript = postProcessTranscript(result.text)
          setText(transcript)
          await frame()
          const row = { fixture, iteration, ...result, stopToEditorMs: performance.now() - started, audioSeconds: samples.length / 16000, text: transcript }
          results.push(row); setRows([...results])
        }
      }
      setStatus('Сравнение завершено')
      await frame()
      await call('report', { backend: backendName, results, context, note: 'Prepared mono 16 kHz PCM → shared React editor. No microphone capture or OS text insertion. Same ASR helper for both hosts.' })
    } catch (error) {
      setStatus(String(error)); await call('report', { error: String(error), results, context }).catch(() => {})
    } finally { setBusy(false) }
  }
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const config = await call('config')
      setBackend(config.backend)
      await frame()
      await call('ready')
      if (config.autoRun) {
        while (!cancelled && !await call('should_start')) await delay(100)
        if (!cancelled) await run(config.backend)
      }
    })().catch(error => setStatus(String(error)))
    return () => { cancelled = true }
  }, [])
  return <main>
    <header><img src={logo} alt="" /><div><h1>Luma</h1><p>Performance Lab</p></div><span className="badge">{backend}</span></header>
    <section className="intro"><span className="eyebrow">ОДИНАКОВЫЙ ТЕСТ ДЛЯ ДВУХ ОБОЛОЧЕК</span><h2>От звука к тексту</h2><p>Тот же интерфейс React, те же записи и локальная модель Parakeet V3.</p></section>
    <section className="editor"><label htmlFor="transcript">Тестовый редактор</label><textarea id="transcript" value={text} onChange={event => setText(event.target.value)} placeholder="Здесь появится распознанная фраза…" /></section>
    <footer><span role="status">{status}</span><button disabled={busy} onClick={() => void run(backend)}>{busy ? 'Выполняется…' : 'Повторить сравнение'}</button></footer>
    {rows.length > 0 && <div className="measurements">{rows.slice(-4).map(row => <span key={`${row.fixture}-${row.iteration}`}>{row.fixture} · {Math.round(row.stopToEditorMs)} мс</span>)}</div>}
  </main>
}
createRoot(document.getElementById('root')).render(<App />)
