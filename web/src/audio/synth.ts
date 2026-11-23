export type SynthWaveform = 'sine' | 'triangle' | 'sawtooth' | 'square'

export type SoundMixer = {
  length: number
  density: number
  brightness: number
  space: number
  compact: number
  waveform: SynthWaveform
  pitch: number
  pitchSweep: number
  attack: number
}

export type SynthPreset = { id: string; name: string; description: string; mixer: SoundMixer }

export const DEFAULT_SOUND_MIXER: SoundMixer = {
  length: 1.2,
  density: 12,
  brightness: 62,
  space: 18,
  compact: 68,
  waveform: 'triangle',
  pitch: 260,
  pitchSweep: -28,
  attack: 4,
}

export const SYNTH_PRESETS: SynthPreset[] = [
  { id: 'click', name: 'UI 点击', description: '清晰、短促的界面确认音', mixer: { length: .24, density: 2, brightness: 78, space: 4, compact: 94, waveform: 'square', pitch: 620, pitchSweep: -18, attack: 1 } },
  { id: 'laser', name: '能量激光', description: '快速上扬的科幻能量发射', mixer: { length: .72, density: 6, brightness: 84, space: 24, compact: 76, waveform: 'sawtooth', pitch: 240, pitchSweep: 82, attack: 1 } },
  { id: 'reward', name: '奖励获得', description: '明亮上扬的奖励提示音', mixer: { length: .9, density: 0, brightness: 72, space: 28, compact: 52, waveform: 'sine', pitch: 680, pitchSweep: 38, attack: 3 } },
  { id: 'impact', name: '低沉冲击', description: '带噪声颗粒的低频撞击', mixer: { length: 1.25, density: 58, brightness: 32, space: 32, compact: 72, waveform: 'sine', pitch: 120, pitchSweep: -78, attack: 1 } },
  { id: 'glitch', name: '故障电子', description: '短促尖锐的数字故障', mixer: { length: .48, density: 36, brightness: 88, space: 8, compact: 90, waveform: 'square', pitch: 360, pitchSweep: 26, attack: 1 } },
  { id: 'wind', name: '风声噪流', description: '缓慢起伏的空气与噪声', mixer: { length: 3.2, density: 88, brightness: 28, space: 62, compact: 18, waveform: 'triangle', pitch: 130, pitchSweep: -8, attack: 38 } },
  { id: 'warning', name: '警告提示', description: '克制而醒目的循环警告感', mixer: { length: 1.05, density: 8, brightness: 56, space: 12, compact: 48, waveform: 'square', pitch: 220, pitchSweep: 0, attack: 4 } },
  { id: 'pulse', name: '环境脉冲', description: '带空间尾音的低频脉冲', mixer: { length: 1.8, density: 14, brightness: 48, space: 48, compact: 34, waveform: 'sine', pitch: 170, pitchSweep: 14, attack: 9 } },
]

const finite = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export function normalizeSoundMixer(value: Partial<SoundMixer> | null | undefined): SoundMixer {
  const waveform = value?.waveform
  return {
    length: clamp(finite(value?.length, DEFAULT_SOUND_MIXER.length), .2, 6),
    density: clamp(finite(value?.density, DEFAULT_SOUND_MIXER.density), 0, 100),
    brightness: clamp(finite(value?.brightness, DEFAULT_SOUND_MIXER.brightness), 0, 100),
    space: clamp(finite(value?.space, DEFAULT_SOUND_MIXER.space), 0, 100),
    compact: clamp(finite(value?.compact, DEFAULT_SOUND_MIXER.compact), 0, 100),
    waveform: waveform === 'sine' || waveform === 'triangle' || waveform === 'sawtooth' || waveform === 'square' ? waveform : DEFAULT_SOUND_MIXER.waveform,
    pitch: clamp(finite(value?.pitch, DEFAULT_SOUND_MIXER.pitch), 60, 1200),
    pitchSweep: clamp(finite(value?.pitchSweep, DEFAULT_SOUND_MIXER.pitchSweep), -100, 100),
    attack: clamp(finite(value?.attack, DEFAULT_SOUND_MIXER.attack), 0, 100),
  }
}

/** 音高走势的终点：-100 到 +100 对应向下/向上两个八度。 */
export function synthEndPitch(mixer: SoundMixer): number {
  const normalized = normalizeSoundMixer(mixer)
  return clamp(normalized.pitch * Math.pow(2, normalized.pitchSweep / 50), 30, 4800)
}

/** 给音频图和界面曲线共用的包络关键点，单位都是秒/线性增益。 */
export function synthEnvelope(mixer: SoundMixer) {
  const normalized = normalizeSoundMixer(mixer)
  const attack = Math.min(normalized.length * .6, .004 + normalized.length * normalized.attack / 285)
  const looseness = (100 - normalized.compact) / 100
  const decay = attack + (normalized.length - attack) * (.2 + looseness * .55)
  const sustain = .035 + looseness * .16
  return { duration: normalized.length, attack, decay, peak: .24, sustain }
}

/** 后端的声音计划接口仍使用原有五个语义参数，避免扩大前后端共享面。 */
export function soundPlanMixer(mixer: SoundMixer) {
  const normalized = normalizeSoundMixer(mixer)
  return { length: normalized.length, density: normalized.density, brightness: normalized.brightness, space: normalized.space, compact: normalized.compact }
}
