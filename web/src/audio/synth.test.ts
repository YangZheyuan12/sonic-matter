import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_SOUND_MIXER, SYNTH_PRESETS, normalizeSoundMixer, soundPlanMixer, synthEndPitch, synthEnvelope } from './synth.ts'

test('合成器参数会补默认值并钳制到安全范围', () => {
  assert.deepEqual(normalizeSoundMixer(undefined), DEFAULT_SOUND_MIXER)
  const normalized = normalizeSoundMixer({ length: 99, density: -2, pitch: 20, pitchSweep: 180, attack: -4, waveform: 'invalid' as never })
  assert.equal(normalized.length, 6)
  assert.equal(normalized.density, 0)
  assert.equal(normalized.pitch, 60)
  assert.equal(normalized.pitchSweep, 100)
  assert.equal(normalized.attack, 0)
  assert.equal(normalized.waveform, DEFAULT_SOUND_MIXER.waveform)
})

test('音高走势覆盖上下两个八度并保持频率安全', () => {
  assert.equal(synthEndPitch({ ...DEFAULT_SOUND_MIXER, pitch: 220, pitchSweep: 0 }), 220)
  assert.equal(synthEndPitch({ ...DEFAULT_SOUND_MIXER, pitch: 220, pitchSweep: 100 }), 880)
  assert.equal(synthEndPitch({ ...DEFAULT_SOUND_MIXER, pitch: 220, pitchSweep: -100 }), 55)
})

test('音量包络的起势、衰减和收尾按时间顺序排列', () => {
  const envelope = synthEnvelope({ ...DEFAULT_SOUND_MIXER, length: 2, attack: 30, compact: 70 })
  assert.ok(envelope.attack > 0)
  assert.ok(envelope.decay > envelope.attack)
  assert.ok(envelope.duration > envelope.decay)
  assert.ok(envelope.peak > envelope.sustain)
})

test('预设覆盖常用游戏音效，平台请求只保留原有语义参数', () => {
  assert.deepEqual(SYNTH_PRESETS.map(preset => preset.id), ['click', 'laser', 'reward', 'impact', 'glitch', 'wind', 'warning', 'pulse'])
  assert.deepEqual(Object.keys(soundPlanMixer(DEFAULT_SOUND_MIXER)), ['length', 'density', 'brightness', 'space', 'compact'])
})
