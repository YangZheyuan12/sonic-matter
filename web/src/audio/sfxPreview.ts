// 显式带 .ts 后缀：与源码同目录的测试用 Node 原生 TS 支持运行（node --test），
// 原生运行时不支持省略扩展名的相对导入；Vite 与 tsc 均已开启 allowImportingTsExtensions。
import { LOCAL_SOUND_CLIP_PREFIX } from '../project/model.ts'
import { normalizeSoundMixer, synthEndPitch, synthEnvelope, type SoundMixer } from './synth.ts'

export type { SoundMixer } from './synth.ts'

let previewContext: AudioContext | null = null
let activeNodes: AudioScheduledSourceNode[] = []

/** 把“描述 + 调音台参数”画成一段声音图，返回本次创建的音频源，便于停止。
 *  实时试听与离线渲染共用同一套合成逻辑，保证试听和加入工程后的声音一致。 */
function buildSoundGraph(context: BaseAudioContext, _description: string, mixer: SoundMixer, startTime: number) {
  const sources: AudioScheduledSourceNode[] = []
  const normalized = normalizeSoundMixer(mixer)
  const { duration, attack, decay, peak, sustain } = synthEnvelope(normalized)
  const master = context.createGain()
  const filter = context.createBiquadFilter()
  const wet = context.createDelay(1)
  const feedback = context.createGain()
  const space = normalized.space / 100
  master.gain.setValueAtTime(.0001, startTime)
  master.gain.linearRampToValueAtTime(peak, startTime + attack)
  master.gain.exponentialRampToValueAtTime(sustain, startTime + decay)
  master.gain.exponentialRampToValueAtTime(.0001, startTime + duration)
  filter.type = 'lowpass'
  filter.frequency.value = 320 + normalized.brightness * 78
  filter.Q.value = .7 + normalized.brightness / 30
  wet.delayTime.value = .08 + space * .32
  feedback.gain.value = space * .3
  master.connect(filter).connect(context.destination)
  filter.connect(wet).connect(feedback).connect(wet)
  wet.connect(context.destination)

  const oscillator = context.createOscillator()
  oscillator.type = normalized.waveform
  oscillator.frequency.setValueAtTime(normalized.pitch, startTime)
  oscillator.frequency.exponentialRampToValueAtTime(synthEndPitch(normalized), startTime + duration)
  oscillator.connect(master)
  oscillator.start(startTime)
  oscillator.stop(startTime + duration + .02)
  sources.push(oscillator)

  if (normalized.density > 0) {
    const buffer = context.createBuffer(1, Math.max(1, Math.ceil(context.sampleRate * duration)), context.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * .34
    const source = context.createBufferSource(); source.buffer = buffer; source.loop = false
    const noiseFilter = context.createBiquadFilter(); noiseFilter.type = 'bandpass'; noiseFilter.frequency.value = 380 + normalized.brightness * 54; noiseFilter.Q.value = .6
    const noiseGain = context.createGain(); noiseGain.gain.value = normalized.density / 100 * .9
    source.connect(noiseFilter).connect(noiseGain).connect(master)
    source.start(startTime)
    sources.push(source)
  }
  return sources
}

export function playSoundPreview(description: string, mixer: SoundMixer) {
  previewContext ??= new AudioContext()
  const context = previewContext
  activeNodes.forEach(node => { try { node.stop() } catch { /* already ended */ } })
  activeNodes = []
  void context.resume()
  activeNodes = buildSoundGraph(context, description, mixer, context.currentTime + 0.04)
}

/** 离线渲染同一段声音，用于把音效真正加入工程、参与播放与 WAV / MP3 导出。 */
export async function renderSoundPreview(description: string, mixer: SoundMixer) {
  const sampleRate = 44100
  const normalized = normalizeSoundMixer(mixer)
  const duration = normalized.length + .5
  const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(duration * sampleRate)), sampleRate)
  buildSoundGraph(context, description, normalized, 0)
  return context.startRendering()
}

/** 把音效计划压进 clip 字符串，工程里只保存参数（几十字节），播放时再本地渲染。 */
export function encodeSoundClip(description: string, mixer: SoundMixer) {
  const bytes = new TextEncoder().encode(JSON.stringify({ description, mixer }))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `${LOCAL_SOUND_CLIP_PREFIX}${btoa(binary)}`
}

export function decodeSoundClip(clip?: string): { description: string; mixer: SoundMixer } | null {
  if (!clip || !clip.startsWith(LOCAL_SOUND_CLIP_PREFIX)) return null
  try {
    const binary = atob(clip.slice(LOCAL_SOUND_CLIP_PREFIX.length))
    const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0)))) as { description?: unknown; mixer?: Partial<SoundMixer> }
    if (typeof parsed.description !== 'string' || !parsed.mixer) return null
    return { description: parsed.description, mixer: normalizeSoundMixer(parsed.mixer) }
  } catch {
    return null
  }
}
