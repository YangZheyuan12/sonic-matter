import { z } from 'zod'
import { projectSchema } from '../projectSchema.ts'

export type MusicQualityDiagnosticCode =
  | 'no_audible_midi_notes'
  | 'silent_midi_track'
  | 'note_outside_project'
  | 'same_pitch_overlap'
  | 'flat_velocity'

export type MusicQualityDiagnostic = Readonly<{
  code: MusicQualityDiagnosticCode
  severity: 'warning' | 'info'
  message: string
  count: number
  trackIds: readonly string[]
}>

export type MusicQualityMetrics = Readonly<{
  durationSeconds: number
  trackCount: number
  midiTrackCount: number
  audioTrackCount: number
  mutedTrackCount: number
  noteCount: number
  audibleNoteCount: number
  noteOutsideProjectCount: number
  samePitchOverlapCount: number
  onsetDensityPerSecond: number
  activeCoverageRatio: number
  peakPolyphony: number
  pitchMin: number | null
  pitchMax: number | null
  pitchRangeSemitones: number | null
  meanVelocity: number | null
  velocityStandardDeviation: number | null
}>

export type MusicQualityReport = Readonly<{
  schemaVersion: 1
  scope: 'objective-musical-proxies'
  status: 'clear' | 'review'
  metrics: MusicQualityMetrics
  diagnostics: readonly MusicQualityDiagnostic[]
  limitations: readonly string[]
}>

export type MusicQualityResult =
  | Readonly<{ ok: true; report: MusicQualityReport }>
  | Readonly<{
      ok: false
      error: Readonly<{
        code: 'invalid_music_quality_input'
        message: string
        issues: readonly Readonly<{
          path: readonly (string | number)[]
          message: string
        }>[]
      }>
    }>

type Project = z.infer<typeof projectSchema>
type Note = NonNullable<Project['tracks'][number]['notes']>[number]

const round = (value: number) => Number(value.toFixed(6))

function unionDuration(intervals: readonly Readonly<{ start: number; end: number }>[]): number {
  if (intervals.length === 0) return 0
  const sorted = [...intervals].sort((left, right) =>
    left.start - right.start || left.end - right.end)
  let total = 0
  let start = sorted[0]!.start
  let end = sorted[0]!.end
  for (const interval of sorted.slice(1)) {
    if (interval.start <= end) {
      end = Math.max(end, interval.end)
    } else {
      total += end - start
      start = interval.start
      end = interval.end
    }
  }
  return total + end - start
}

function peakPolyphony(intervals: readonly Readonly<{ start: number; end: number }>[]): number {
  const events = intervals.flatMap(interval => [
    { time: interval.start, delta: 1 },
    { time: interval.end, delta: -1 },
  ]).sort((left, right) => left.time - right.time || left.delta - right.delta)
  let active = 0
  let peak = 0
  for (const event of events) {
    active += event.delta
    peak = Math.max(peak, active)
  }
  return peak
}

function overlapCount(notes: readonly Note[]): number {
  const byPitch = new Map<number, Note[]>()
  for (const note of notes) {
    const group = byPitch.get(note.pitch)
    if (group === undefined) byPitch.set(note.pitch, [note])
    else group.push(note)
  }
  let overlaps = 0
  for (const group of byPitch.values()) {
    const sorted = [...group].sort((left, right) =>
      left.start - right.start || left.duration - right.duration)
    let activeEnd = -Infinity
    for (const note of sorted) {
      if (note.start < activeEnd) overlaps += 1
      activeEnd = Math.max(activeEnd, note.start + note.duration)
    }
  }
  return overlaps
}

const diagnostic = (
  code: MusicQualityDiagnosticCode,
  severity: 'warning' | 'info',
  message: string,
  count: number,
  trackIds: readonly string[],
): MusicQualityDiagnostic => ({ code, severity, message, count, trackIds })

/**
 * 只分析可从结构化工程稳定计算的代理指标。它不调用模型、不读取音频，也不声称判断审美质量。
 */
export function analyzeMusicQuality(rawProject: unknown): MusicQualityResult {
  const parsed = projectSchema.safeParse(rawProject)
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: 'invalid_music_quality_input',
        message: '音乐质量诊断输入未通过工程 Schema。',
        issues: parsed.error.issues.map(issue => ({
          path: issue.path.map(part => typeof part === 'symbol' ? part.toString() : part),
          message: issue.message,
        })),
      },
    }
  }

  const project = parsed.data
  const duration = project.duration ?? 10
  const midiTracks = project.tracks.filter(track => track.kind === 'midi')
  const allNotes = midiTracks.flatMap(track => track.notes ?? [])
  const audibleTracks = midiTracks.filter(track => !track.muted && (track.gain ?? 1) > 0)
  const audibleNotes = audibleTracks.flatMap(track =>
    (track.notes ?? []).filter(note => note.velocity > 0).map(note => ({ trackId: track.id, note })))
  const intervals = audibleNotes.flatMap(({ note }) => {
    const start = Math.min(duration, Math.max(0, note.start))
    const end = Math.min(duration, Math.max(0, note.start + note.duration))
    return end > start ? [{ start, end }] : []
  })
  const outsideByTrack = midiTracks.flatMap(track =>
    (track.notes ?? []).filter(note =>
      note.start >= duration || note.start + note.duration > duration)
      .map(() => track.id))
  const overlapByTrack = audibleTracks.flatMap(track => {
    const count = overlapCount((track.notes ?? []).filter(note => note.velocity > 0))
    return Array.from({ length: count }, () => track.id)
  })
  const silentTrackIds = audibleTracks
    .filter(track => !(track.notes ?? []).some(note => note.velocity > 0))
    .map(track => track.id)
  const velocities = audibleNotes.map(item => item.note.velocity)
  const meanVelocity = velocities.length === 0
    ? null
    : velocities.reduce((sum, value) => sum + value, 0) / velocities.length
  const velocityStandardDeviation = meanVelocity === null
    ? null
    : Math.sqrt(velocities.reduce(
        (sum, value) => sum + (value - meanVelocity) ** 2,
        0,
      ) / velocities.length)
  const pitches = audibleNotes.map(item => item.note.pitch)
  const pitchMin = pitches.length === 0 ? null : Math.min(...pitches)
  const pitchMax = pitches.length === 0 ? null : Math.max(...pitches)
  const diagnostics: MusicQualityDiagnostic[] = []

  if (midiTracks.length > 0 && audibleNotes.length === 0) {
    diagnostics.push(diagnostic(
      'no_audible_midi_notes',
      'warning',
      '工程没有可听的 MIDI 音符；请检查静音、轨道增益和音符力度。',
      1,
      midiTracks.map(track => track.id),
    ))
  }
  if (silentTrackIds.length > 0) {
    diagnostics.push(diagnostic(
      'silent_midi_track',
      'warning',
      `发现 ${silentTrackIds.length} 条启用但没有可听音符的 MIDI 轨道。`,
      silentTrackIds.length,
      silentTrackIds,
    ))
  }
  if (outsideByTrack.length > 0) {
    diagnostics.push(diagnostic(
      'note_outside_project',
      'warning',
      `发现 ${outsideByTrack.length} 个音符超出工程时长，导出时可能被截断。`,
      outsideByTrack.length,
      [...new Set(outsideByTrack)],
    ))
  }
  if (overlapByTrack.length > 0) {
    diagnostics.push(diagnostic(
      'same_pitch_overlap',
      'warning',
      `发现 ${overlapByTrack.length} 处同轨同音高重叠，MIDI Note Off 可能提前截断后一个音。`,
      overlapByTrack.length,
      [...new Set(overlapByTrack)],
    ))
  }
  if (velocities.length >= 4 && velocityStandardDeviation === 0) {
    diagnostics.push(diagnostic(
      'flat_velocity',
      'info',
      '全部可听音符使用相同力度；这可能是刻意风格，也可能需要人工检查动态层次。',
      velocities.length,
      [...new Set(audibleNotes.map(item => item.trackId))],
    ))
  }

  const metrics: MusicQualityMetrics = {
    durationSeconds: duration,
    trackCount: project.tracks.length,
    midiTrackCount: midiTracks.length,
    audioTrackCount: project.tracks.length - midiTracks.length,
    mutedTrackCount: project.tracks.filter(track => track.muted || (track.gain ?? 1) === 0).length,
    noteCount: allNotes.length,
    audibleNoteCount: audibleNotes.length,
    noteOutsideProjectCount: outsideByTrack.length,
    samePitchOverlapCount: overlapByTrack.length,
    onsetDensityPerSecond: round(audibleNotes.length / duration),
    activeCoverageRatio: round(unionDuration(intervals) / duration),
    peakPolyphony: peakPolyphony(intervals),
    pitchMin,
    pitchMax,
    pitchRangeSemitones: pitchMin === null || pitchMax === null ? null : pitchMax - pitchMin,
    meanVelocity: meanVelocity === null ? null : round(meanVelocity),
    velocityStandardDeviation: velocityStandardDeviation === null
      ? null
      : round(velocityStandardDeviation),
  }
  return {
    ok: true,
    report: {
      schemaVersion: 1,
      scope: 'objective-musical-proxies',
      status: diagnostics.some(item => item.severity === 'warning') ? 'review' : 'clear',
      metrics,
      diagnostics,
      limitations: [
        '这些指标只描述结构健康、密度、复音、音域和力度，不判断旋律、和声、情绪或游戏适配是否好听。',
        '音频轨内容未解码分析；最终质量仍需要试听、场景内验证和人工评价。',
      ],
    },
  }
}
