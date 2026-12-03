import { z } from 'zod'
import { projectSchema } from '../../projectSchema.ts'

type Project = z.infer<typeof projectSchema>

export type QualityEvalCase = Readonly<{
  id: string
  title: string
  project: Project
  expectedDiagnosticCodes: readonly string[]
  expectedMetrics: Readonly<Record<string, number | null>>
}>

const note = (id: string, pitch: number, start: number, duration = .5, velocity = 80) => ({
  id, pitch, start, duration, velocity,
})

const midiTrack = (
  id: string,
  notes: ReturnType<typeof note>[],
  extras: Partial<Project['tracks'][number]> = {},
): Project['tracks'][number] => ({
  id, name: id, kind: 'midi', instrument: 'Piano', color: '#ffffff', notes, ...extras,
})

const project = (id: string, tracks: Project['tracks'], duration = 4): Project => ({
  title: id, tempo: 100, key: 'C Major', duration, tracks,
})

const cases: QualityEvalCase[] = [
  {
    id: 'quality-01-monophonic-clean', title: '单旋律结构健康',
    project: project('单旋律', [midiTrack('melody', [
      note('a', 60, 0, .5, 70), note('b', 62, 1, .5, 80),
      note('c', 64, 2, .5, 90), note('d', 65, 3, .5, 100),
    ])]),
    expectedDiagnosticCodes: [],
    expectedMetrics: { audibleNoteCount: 4, peakPolyphony: 1, activeCoverageRatio: .5, pitchRangeSemitones: 5 },
  },
  {
    id: 'quality-02-chord-polyphony', title: '和弦复音描述',
    project: project('和弦', [midiTrack('chord', [
      note('c', 60, 0, 1, 70), note('e', 64, 0, 1, 80), note('g', 67, 0, 1, 90),
    ])]),
    expectedDiagnosticCodes: [],
    expectedMetrics: { peakPolyphony: 3, activeCoverageRatio: .25, samePitchOverlapCount: 0 },
  },
  {
    id: 'quality-03-same-pitch-overlap', title: '同音高重叠',
    project: project('重叠', [midiTrack('melody', [note('a', 60, 0, 2), note('b', 60, 1, 1)])]),
    expectedDiagnosticCodes: ['same_pitch_overlap'],
    expectedMetrics: { samePitchOverlapCount: 1, peakPolyphony: 2 },
  },
  {
    id: 'quality-04-note-outside', title: '音符超出工程',
    project: project('越界', [midiTrack('melody', [note('a', 60, 3.75, 1)])]),
    expectedDiagnosticCodes: ['note_outside_project'],
    expectedMetrics: { noteOutsideProjectCount: 1, activeCoverageRatio: .0625 },
  },
  {
    id: 'quality-05-empty-track', title: '启用的空 MIDI 轨',
    project: project('空轨', [midiTrack('empty', [])]),
    expectedDiagnosticCodes: ['no_audible_midi_notes', 'silent_midi_track'],
    expectedMetrics: { audibleNoteCount: 0, peakPolyphony: 0, pitchMin: null },
  },
  {
    id: 'quality-06-muted-track', title: '静音轨不误报为空轨',
    project: project('静音', [midiTrack('muted', [note('a', 60, 0)], { muted: true })]),
    expectedDiagnosticCodes: ['no_audible_midi_notes'],
    expectedMetrics: { mutedTrackCount: 1, noteCount: 1, audibleNoteCount: 0 },
  },
  {
    id: 'quality-07-flat-velocity', title: '力度完全一致需人工复核',
    project: project('力度', [midiTrack('melody', [
      note('a', 60, 0), note('b', 62, 1), note('c', 64, 2), note('d', 65, 3),
    ])]),
    expectedDiagnosticCodes: ['flat_velocity'],
    expectedMetrics: { meanVelocity: 80, velocityStandardDeviation: 0 },
  },
  {
    id: 'quality-08-audio-and-midi', title: '混合轨统计',
    project: project('混合', [
      midiTrack('melody', [note('a', 60, 0, 1, 70), note('b', 67, 2, 1, 90)]),
      { id: 'ambience', name: '环境', kind: 'audio', instrument: '', color: '#000', clips: [] },
    ]),
    expectedDiagnosticCodes: [],
    expectedMetrics: { midiTrackCount: 1, audioTrackCount: 1, meanVelocity: 80, pitchRangeSemitones: 7 },
  },
]

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item)
  }
  return value
}

export const QUALITY_EVAL_CASES: readonly QualityEvalCase[] = deepFreeze(cases)
