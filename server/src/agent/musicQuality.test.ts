import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeMusicQuality } from './musicQuality.ts'

const note = (id: string, pitch: number, start: number, duration: number, velocity: number) => ({
  id, pitch, start, duration, velocity,
})

const project = (notes: ReturnType<typeof note>[]) => ({
  title: '质量诊断测试', tempo: 100, key: 'C Major', duration: 4,
  tracks: [{ id: 'melody', name: '旋律', kind: 'midi' as const, instrument: 'Piano', color: '#fff', notes }],
})

test('质量诊断稳定计算覆盖率、复音、音域与力度分布且不修改输入', () => {
  const input = project([
    note('c', 60, 0, 1, 70),
    note('e', 64, 0, 1, 80),
    note('g', 67, 0, 1, 90),
    note('d', 62, 2, 1, 100),
  ])
  const snapshot = structuredClone(input)
  const first = analyzeMusicQuality(input)
  const second = analyzeMusicQuality(input)
  assert.deepEqual(first, second)
  assert.deepEqual(input, snapshot)
  assert.equal(first.ok, true)
  if (!first.ok) return
  assert.equal(first.report.status, 'clear')
  assert.deepEqual(first.report.metrics, {
    durationSeconds: 4,
    trackCount: 1,
    midiTrackCount: 1,
    audioTrackCount: 0,
    mutedTrackCount: 0,
    noteCount: 4,
    audibleNoteCount: 4,
    noteOutsideProjectCount: 0,
    samePitchOverlapCount: 0,
    onsetDensityPerSecond: 1,
    activeCoverageRatio: .5,
    peakPolyphony: 3,
    pitchMin: 60,
    pitchMax: 67,
    pitchRangeSemitones: 7,
    meanVelocity: 85,
    velocityStandardDeviation: 11.18034,
  })
})

test('质量诊断指出越界、同音高重叠、静音轨和力度单一但不生成审美分数', () => {
  const input = {
    ...project([
      note('one', 60, 0, 2, 80),
      note('two', 60, 1, 1, 80),
      note('three', 64, 2, 1, 80),
      note('outside', 67, 3.5, 1, 80),
    ]),
    tracks: [
      ...project([
        note('one', 60, 0, 2, 80),
        note('two', 60, 1, 1, 80),
        note('three', 64, 2, 1, 80),
        note('outside', 67, 3.5, 1, 80),
      ]).tracks,
      { id: 'empty', name: '空轨', kind: 'midi' as const, instrument: 'Cello', color: '#000', notes: [] },
    ],
  }
  const result = analyzeMusicQuality(input)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.report.status, 'review')
  assert.deepEqual(result.report.diagnostics.map(item => item.code), [
    'silent_midi_track',
    'note_outside_project',
    'same_pitch_overlap',
    'flat_velocity',
  ])
  assert.equal('score' in result.report, false)
  assert.match(result.report.limitations.join(' '), /不判断.*好听/)
})

test('无可听音符与非法工程都有明确结果', () => {
  const silent = analyzeMusicQuality({
    ...project([note('silent', 60, 0, 1, 0)]),
    tracks: [{ ...project([note('silent', 60, 0, 1, 0)]).tracks[0], muted: true }],
  })
  assert.equal(silent.ok, true)
  if (silent.ok) {
    assert.equal(silent.report.metrics.audibleNoteCount, 0)
    assert.deepEqual(silent.report.diagnostics.map(item => item.code), ['no_audible_midi_notes'])
  }
  const audioOnly = analyzeMusicQuality({
    title: '纯音频工程', tempo: 100, key: 'C Major', duration: 4,
    tracks: [{
      id: 'ambience', name: '环境', kind: 'audio', instrument: '', color: '#000', clips: [],
    }],
  })
  assert.equal(audioOnly.ok, true)
  if (audioOnly.ok) assert.deepEqual(audioOnly.report.diagnostics, [])
  const invalid = analyzeMusicQuality({ title: '' })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.error.code, 'invalid_music_quality_input')
})
