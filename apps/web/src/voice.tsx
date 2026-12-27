import { useEffect, useRef, useState } from 'react'
import { MicrophoneIcon, SpeakerHighIcon } from '@phosphor-icons/react'
import { Warning } from './ui.js'

interface Recognition {
  lang: string
  onresult: (e: { results: { 0: { 0: { transcript: string } } } }) => void
  onerror: () => void
  onend: () => void
  start(): void
  abort(): void
}
type Browser = Window & {
  SpeechRecognition?: new () => Recognition
  webkitSpeechRecognition?: new () => Recognition
}
export function Dictate({ append }: { append: (value: string) => void }) {
  const engine = useRef<Recognition | null>(null),
    cb = useRef(append)
  cb.current = append
  const [error, warn] = useState(''),
    [listening, listen] = useState(false)
  const [consent, ask] = useState(false)
  useEffect(
    () => () => {
      const old = engine.current
      engine.current = null
      old?.abort()
    },
    [],
  )
  const start = () => {
    const browser = window as Browser,
      Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
    if (!Recognition) return warn('此浏览器不支持语音识别，请使用系统听写或键盘输入。')
    try {
      warn('')
      ask(false)
      const r = (engine.current = new Recognition())
      r.lang = 'zh-CN'
      r.onresult = (e) => {
        if (engine.current === r) cb.current(e.results[0][0].transcript)
      }
      r.onerror = () => {
        if (engine.current === r) warn('未识别到语音，请检查浏览器的麦克风权限与听写服务。')
      }
      r.onend = () => {
        if (engine.current === r) {
          engine.current = null
          listen(false)
        }
      }
      listen(true)
      r.start()
    } catch {
      listen(false)
      warn('无法启动语音识别。')
    }
  }
  return (
    <div>
      <button
        type="button"
        className="link"
        onClick={() => {
          if (listening) engine.current?.abort()
          else ask(!consent)
        }}
      >
        <MicrophoneIcon />
        {listening ? '停止听写' : '语音输入'}
      </button>
      {consent && (
        <div className="hint">
          浏览器可能将音频发送给其语音识别服务。文字会先填入输入框。{' '}
          <button className="link" type="button" onClick={start}>
            开始听写
          </button>
        </div>
      )}
      <Warning text={error} />
    </div>
  )
}
export function Speak({ text, seat }: { text: string; seat: string }) {
  const [playing, set] = useState(false),
    [error, warn] = useState('')
  const current = useRef<SpeechSynthesisUtterance | null>(null)
  useEffect(
    () => () => {
      if (current.current) {
        current.current = null
        window.speechSynthesis?.cancel()
      }
    },
    [],
  )
  function play() {
    const synth = window.speechSynthesis
    if (!synth) return warn('此设备不支持朗读。')
    synth.cancel()
    if (playing) {
      current.current = null
      set(false)
      return
    }
    const voices = synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith('zh') && v.localService)
    if (!voices.length) return warn('请在系统中安装中文本地语音后重试。')
    const index = Math.max((Number(seat) || 1) - 1, 0)
    const u = new SpeechSynthesisUtterance(text.slice(0, 1600))
    current.current = u
    u.voice = voices[index % voices.length]
    u.lang = u.voice.lang
    u.rate = [1, 0.93, 1.08, 0.98, 1.12, 0.89][index % 6]
    u.pitch = [1.05, 0.85, 1.22, 0.95, 1.15, 0.79][index % 6]
    u.onend = u.onerror = () => {
      if (current.current === u) {
        current.current = null
        set(false)
      }
    }
    warn('')
    set(true)
    synth.speak(u)
  }
  return (
    <>
      <button className="link" type="button" onClick={play}>
        <SpeakerHighIcon />
        {playing ? '停止朗读' : '朗读'}
      </button>
      <Warning text={error} />
    </>
  )
}
