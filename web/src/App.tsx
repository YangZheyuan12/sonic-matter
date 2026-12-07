import { useEffect, useMemo, useRef, useState } from 'react'
import './index.css'
import './concept-ui.css'
import { LONG_TIMEOUT_MS, apiFetch, apiFetchBlob, errorMessage } from './api/client'
import { useAsyncTask } from './hooks/useAsyncTask'
import { copyText, formatWhen, listCloudProjects, loadCloudProject, loadOwnerId, projectIdFromSearch, removeCloudProject, saveCloudProject, shareLink, type CloudSummary } from './cloud/cloud'
import { audioBufferToMp3, audioBufferToWav } from './audio/exportAudio'
import { audioSourceDuration, playProjectAudio, renderProjectAudio, stopProjectAudio } from './audio/projectAudio'
import { WAVEFORM_BUCKETS, previewWaveform } from './audio/waveform'
import { encodeSoundClip, playSoundPreview } from './audio/sfxPreview'
import { DEFAULT_SOUND_MIXER, SYNTH_PRESETS, normalizeSoundMixer, soundPlanMixer, synthEnvelope, type SoundMixer, type SynthWaveform } from './audio/synth'
import HistoryBar from './studio/HistoryBar'
import CloudBar, { type CloudBarProps } from './studio/CloudBar'
import Timeline from './studio/Timeline'
import PianoRoll from './studio/PianoRoll'
import TrackList from './studio/TrackList'
import type { HistoryState } from './project/history'
import { createHistory, currentProject, pushHistory, redo, undo } from './project/history'
import { canRemoveTrack, createTrack, duplicateTrack, insertTrack, moveTrack, removeTrack, renameTrack, setTrackInstrument } from './project/tracks'
import { DEFAULT_PROJECT_TITLE, LOCAL_SOUND_CLIP_PREFIX, loadLocalProject, melodyTrackTemplate, normalizeProject, primaryMelodyTrack, projectDuration, projectWithGameDefinition, pitchName, type Note, type Project, type Track } from './project/model'
import { clipDurationFor, clipsOf, createClip, setTrackClips, type Clip } from './project/clips'
import { homeActions, type Page } from './navigation'
import { emptyGameDefinition, GAME_DEFINITION_LIMITS, gameBriefComplete, seedDefinitionFromIdea, type GameDefinition } from './project/gameDefinition'
import { buildMusicPrompt } from './project/musicPrompt'
import { buildUnderstandingInput, mapAgentConcepts, type Concept, type ConceptId } from './project/gameUnderstanding'
import AbstractLab from './studio/AbstractLab'
import AccountPanel from './account/AccountPanel'
import { runPlatformGeneration } from './account/api'
import { loadPersonalConfig, normalizePersonalConfig, type ApiConfig } from './account/personalConfig'
import WorkflowHeader from './app/WorkflowHeader'
import type { AgentMode } from './app/types'
import { claimApprovedRun } from './agent/approval'
import AgentReviewPanel from './agent/AgentReviewPanel'
import AgentRequirementPanel from './agent/AgentRequirementPanel'
import AgentTracePanel from './agent/AgentTracePanel'
import { useAgentRun, type AgentRunController } from './agent/useAgentRun'
import {
  canConfirmRequirements,
  confirmedConstraints,
  parseAgentRequirements,
  type ParsedAgentRequirement,
} from './agent/requirements'

type AgentProtocol = 'responses' | 'chat-completions'
type SoundPlan = { title: string; prompt: string; duration_seconds: number; texture: string; envelope: string; space: string; events: Array<{ time: number; event: string }> }
type GeneratedAudio = { filename: string; url: string; provider: string; model?: string; source: 'audio-model' }
type ThemeChoice = 'dark' | 'light' | 'system'
type FontChoice = 'sans' | 'serif' | 'mono'
type Preferences = { theme: ThemeChoice; font: FontChoice; fontSize: 'compact' | 'default' | 'large'; reducedMotion: boolean }


const chordPitches = (root: number) => [root, root + 4, root + 7]
const loadApiConfig = () => loadPersonalConfig(localStorage)
const defaultPreferences: Preferences = { theme: 'dark', font: 'sans', fontSize: 'default', reducedMotion: false }
const loadPreferences = (): Preferences => { try { return { ...defaultPreferences, ...JSON.parse(localStorage.getItem('sonic-matter-preferences') ?? '{}') } } catch { return defaultPreferences } }
const gestureScale = [48, 50, 52, 55, 57, 60, 62, 64, 67, 69, 72, 74, 76]
const notes: Note[] = [{ id: '1', pitch: 60, start: 0, duration: .45, velocity: 92 }, { id: '2', pitch: 64, start: .55, duration: .35, velocity: 76 }, { id: '3', pitch: 67, start: 1.02, duration: .55, velocity: 88 }, { id: '4', pitch: 71, start: 1.7, duration: .35, velocity: 72 }, { id: '5', pitch: 67, start: 2.2, duration: .7, velocity: 84 }]
const base: Project = { title: DEFAULT_PROJECT_TITLE, tempo: 92, key: 'C Major', duration: 10, masterGain: .9, tracks: [{ id: 'melody', name: '灵感旋律', kind: 'midi', instrument: 'Glass Keys', color: '#7dd3fc', gain: .8, pan: 0, muted: false, solo: false, start: 0, notes }] }
const hz = (p: number) => 440 * Math.pow(2, (p - 69) / 12)
function downloadBlob(blob: Blob, filename: string) { const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url) }

export default function App() {
  const playbackRequest = useRef(0)
  const appliedAgentRuns = useRef(new Set<string>())
  const [page, setPage] = useState<Page>('explore'); const [history, setHistory] = useState(() => createHistory(loadLocalProject(base))); const project = currentProject(history); const [activeTrackId, setActiveTrackId] = useState(''); const midiTracks = project.tracks.filter(track => track.kind === 'midi'); const currentTrackId = midiTracks.some(track => track.id === activeTrackId) ? activeTrackId : (midiTracks[0]?.id ?? ''); const [recording, setRecording] = useState(false); const [playing, setPlaying] = useState(false); const [playhead, setPlayhead] = useState(0); const [conceptWord, setConceptWord] = useState('冰山'); const [choice, setChoice] = useState<ConceptId>('psychological'); const [concepts, setConcepts] = useState<Record<ConceptId, Concept> | null>(null); const conceptTask = useAsyncTask(); const conceptLoading = conceptTask.loading; const agentRun = useAgentRun(); const [agentRequirement, setAgentRequirement] = useState<ParsedAgentRequirement | null>(null); const [agentRequirementLoading, setAgentRequirementLoading] = useState(false); const [agentRequirementError, setAgentRequirementError] = useState<string | null>(null); const requirementRequest = useRef<AbortController | null>(null); const agentLoading = agentRun.busy || agentRequirementLoading; const soundTask = useAsyncTask(); const soundLoading = soundTask.loading; const musicTask = useAsyncTask(); const musicLoading = musicTask.loading; const [soundText, setSoundText] = useState('远处冰层断裂，落入深海，带有空旷回声'); const [soundReady, setSoundReady] = useState(false); const [soundPlan, setSoundPlan] = useState<SoundPlan | null>(null); const [soundAudio, setSoundAudio] = useState<GeneratedAudio | null>(null); const [mixer, setMixer] = useState<SoundMixer>(DEFAULT_SOUND_MIXER); const [notice, setNotice] = useState('准备好把抽象灵感变成声音了吗？'); const [agentMode, setAgentMode] = useState<AgentMode>('local'); const [agentInstruction, setAgentInstruction] = useState(''); const [apiConfig, setApiConfig] = useState<ApiConfig>(() => loadApiConfig()); const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences()); const audio = useRef<AudioContext | null>(null); const canvas = useRef<HTMLCanvasElement>(null); const projectFile = useRef<HTMLInputElement>(null); const gesture = useRef({ active: false, x: 0, y: 0, at: 0, cell: '' }); const recordingStarted = useRef(0); const playbackStarted = useRef(0); const playbackOffset = useRef(0); const playbackFrame = useRef(0); const cursor = useRef({ x: 0, y: 0, active: false }); const particles = useRef<{ x: number; y: number; r: number; life: number; color: string }[]>([]); const currentNotes = useMemo(() => primaryMelodyTrack(project)?.notes ?? [], [project])
  const [homeBrainstormOpen, setHomeBrainstormOpen] = useState(false)
  const [gameDefinition, setGameDefinition] = useState<GameDefinition>(() => project.gameDefinition ?? emptyGameDefinition())
  const persistedProject = useMemo(() => projectWithGameDefinition(project, gameDefinition), [project, gameDefinition])
  const [definitionStep, setDefinitionStep] = useState<'brief' | 'sound'>('brief')
  const [soundLab, setSoundLab] = useState<'abstract' | 'fine'>('abstract')
  // 云端工程（Demo 级）：身份是本机随机串，分享靠 ?p=<id>。实现见 web/src/cloud/cloud.ts。
  const [cloudOwner] = useState(() => loadOwnerId()); const [cloudId, setCloudId] = useState(''); const [clouds, setClouds] = useState<CloudSummary[]>([]); const [cloudNotice, setCloudNotice] = useState(''); const [cloudBusy, setCloudBusy] = useState(false)
  const tasks = [conceptTask, soundTask, musicTask]; const activeTask = tasks.find(item => item.loading) ?? tasks.find(item => item.error || item.canceled) ?? conceptTask
  const play = (pitch: number, velocity = .8, duration = .28, brightness = .55) => { const ctx = audio.current ?? (audio.current = new AudioContext()); if (ctx.state === 'suspended') void ctx.resume(); const now = ctx.currentTime; const gain = ctx.createGain(); const filter = ctx.createBiquadFilter(); const pan = ctx.createStereoPanner(); const main = ctx.createOscillator(); const air = ctx.createOscillator(); main.type = brightness < .34 ? 'sine' : brightness < .72 ? 'triangle' : 'sawtooth'; air.type = 'sine'; main.frequency.value = hz(pitch); air.frequency.value = hz(pitch) * 2; air.detune.value = 5; filter.type = 'lowpass'; filter.frequency.value = 750 + brightness * 4600; filter.Q.value = 1.5 + brightness * 3; pan.pan.value = brightness * 1.2 - .6; gain.gain.setValueAtTime(.0001, now); gain.gain.exponentialRampToValueAtTime(.075 * velocity, now + .012 + (1 - brightness) * .035); gain.gain.exponentialRampToValueAtTime(.0001, now + duration); main.connect(filter); air.connect(filter); filter.connect(gain).connect(pan).connect(ctx.destination); main.start(now); air.start(now); main.stop(now + duration + .04); air.stop(now + duration + .04) }
  const playChord = (pitches: number[], velocity = .8, duration = .28, brightness = .55) => { pitches.forEach((pitch, index) => play(pitch, velocity * (index === 0 ? 1 : .62), duration, Math.min(1, brightness + index * .025))) }
  // 手势记录是高频写入：这里直接调 setHistory（而不是 applyProject），既能被 React Compiler 认成事件处理器，也能靠合并 key 把一次连续手势记成一步。
  const triggerGesture = (e: React.PointerEvent<HTMLCanvasElement>, force = false) => { const el = canvas.current; if (!el || (!gesture.current.active && !force)) return; const r = el.getBoundingClientRect(); const x = Math.max(0, Math.min(r.width, e.clientX - r.left)); const y = Math.max(0, Math.min(r.height, e.clientY - r.top)); const nx = x / r.width; const ny = y / r.height; const now = performance.now(); const row = Math.max(0, Math.min(gestureScale.length - 1, Math.floor((1 - ny) * gestureScale.length))); const column = Math.max(0, Math.min(5, Math.floor(nx * 6))); const cell = `${row}:${column}`; const elapsed = Math.max(16, now - gesture.current.at); const distance = Math.hypot(x - gesture.current.x, y - gesture.current.y); cursor.current = { x, y, active: true }; if (!force && (cell === gesture.current.cell || now - gesture.current.at < 58)) return; const velocity = Math.max(.35, Math.min(1, .38 + distance / elapsed * .55)); const duration = .22 + nx * .28; const pitch = gestureScale[row]; const chord = chordPitches(pitch); gesture.current = { active: true, x, y, at: now, cell }; playChord(chord, velocity, duration, nx); const color = nx > .66 ? '#fb9ab0' : nx > .33 ? '#b9a7ff' : '#7dd3fc'; for (let i = 0; i < 3; i++) particles.current.push({ x: x + (Math.random() - .5) * 16, y: y + (Math.random() - .5) * 16, r: 2 + Math.random() * 5, life: 1, color }); if (recording) { const start = Math.min(9.8, Math.max(0, (now - recordingStarted.current) / 1000)); const chordNotes: Note[] = chord.map((chordPitch, index) => ({ id: `${now}-${row}-${column}-${index}`, pitch: chordPitch, start, duration, velocity: Math.round(velocity * 127 * (index === 0 ? 1 : .72)) })); setHistory(current => { const previous = currentProject(current); const target = primaryMelodyTrack(previous); const next = target ? { ...previous, tracks: previous.tracks.map(t => t.id === target.id ? { ...t, notes: [...(t.notes ?? []), ...chordNotes].slice(-96) } : t) } : { ...previous, tracks: [...previous.tracks, melodyTrackTemplate(chordNotes.slice(-96))] }; return pushHistory(current, next, '记录手势音符', { key: 'gesture-notes' }) }) } }
  const gestureStart = (e: React.PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); e.currentTarget.setPointerCapture(e.pointerId); gesture.current = { active: true, x: e.clientX - r.left, y: e.clientY - r.top, at: performance.now() - 100, cell: '' }; triggerGesture(e, true) }
  const gestureEnd = (e: React.PointerEvent<HTMLCanvasElement>) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); gesture.current.active = false; gesture.current.cell = ''; cursor.current.active = false }
  useEffect(() => { const c = canvas.current; if (!c) return; const ctx = c.getContext('2d'); if (!ctx) return; const resize = () => { const r = c.getBoundingClientRect(); const d = devicePixelRatio || 1; c.width = r.width * d; c.height = r.height * d; ctx.setTransform(d, 0, 0, d, 0, 0) }; resize(); addEventListener('resize', resize); let frame = 0; const draw = () => { const r = c.getBoundingClientRect(); ctx.clearRect(0, 0, r.width, r.height); const g = ctx.createRadialGradient(r.width / 2, r.height / 2, 0, r.width / 2, r.height / 2, r.width * .65); g.addColorStop(0, 'rgba(84,88,190,.2)'); g.addColorStop(1, 'rgba(5,6,19,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, r.width, r.height); ctx.strokeStyle = 'rgba(185,192,255,.08)'; ctx.lineWidth = 1; for (let i = 1; i < gestureScale.length; i++) { const y = i / gestureScale.length * r.height; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(r.width, y); ctx.stroke() } for (let i = 1; i < 6; i++) { const x = i / 6 * r.width; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, r.height); ctx.stroke() } particles.current = particles.current.map(p => ({ ...p, y: preferences.reducedMotion ? p.y : p.y - .45, life: p.life - .018, r: p.r * .992 })).filter(p => p.life > 0); particles.current.forEach(p => { ctx.globalAlpha = p.life; ctx.fillStyle = p.color; ctx.shadowBlur = 18; ctx.shadowColor = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill() }); if (cursor.current.active) { ctx.globalAlpha = .9; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(cursor.current.x, cursor.current.y, 12, 0, Math.PI * 2); ctx.stroke() } ctx.globalAlpha = 1; ctx.shadowBlur = 0; frame = requestAnimationFrame(draw) }; draw(); return () => { cancelAnimationFrame(frame); removeEventListener('resize', resize) } }, [preferences.reducedMotion])
  const stopPlayback = (reset = false) => { playbackRequest.current++; stopProjectAudio(); cancelAnimationFrame(playbackFrame.current); setPlaying(false); if (reset) setPlayhead(0) }
  const startPlayback = async (from = playhead) => { const request = ++playbackRequest.current; const duration = projectDuration(project); const offset = from >= duration ? 0 : Math.max(0, from); stopProjectAudio(); cancelAnimationFrame(playbackFrame.current); playbackOffset.current = offset; setPlayhead(offset); setPlaying(true); try { const started = await playProjectAudio(project, offset); if (request !== playbackRequest.current || !started) return; playbackStarted.current = performance.now(); const tick = () => { const next = playbackOffset.current + (performance.now() - playbackStarted.current) / 1000; if (next >= duration) { stopProjectAudio(); setPlayhead(0); setPlaying(false); setNotice('工程播放完成，可以继续调整混音。'); return } setPlayhead(next); playbackFrame.current = requestAnimationFrame(tick) }; playbackFrame.current = requestAnimationFrame(tick) } catch (error) { if (request !== playbackRequest.current) return; setPlaying(false); setNotice(error instanceof Error ? error.message : '工程播放失败。') } }
  const seekPlayback = (next: number) => { const position = Math.max(0, Math.min(projectDuration(project), next)); if (playing) void startPlayback(position); else setPlayhead(position) }
  useEffect(() => () => { stopProjectAudio(); cancelAnimationFrame(playbackFrame.current) }, [])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      event.preventDefault()
      stopPlayback()
      const forward = key === 'y' || event.shiftKey
      setHistory(current => (forward ? redo(current) : undo(current)))
    }
    addEventListener('keydown', onKeyDown)
    return () => removeEventListener('keydown', onKeyDown)
  }, [])
  useEffect(() => { localStorage.setItem('sonic-matter-project', JSON.stringify(persistedProject)) }, [persistedProject])
  const go = (next: Page) => { setPage(next); setNotice(next === 'explore' ? '移动光标，寻找你的下一颗音符。' : '工程状态会在页面之间持续保留。') }
  useEffect(() => { document.documentElement.dataset.theme = preferences.theme; document.documentElement.dataset.font = preferences.font; document.documentElement.dataset.fontSize = preferences.fontSize; document.documentElement.dataset.motion = preferences.reducedMotion ? 'reduced' : 'full'; localStorage.setItem('sonic-matter-preferences', JSON.stringify(preferences)) }, [preferences])
  const pauseAgentRun = agentRun.pause
  const resumeAgentRun = agentRun.resume
  useEffect(() => { if (page === 'studio') resumeAgentRun(); else pauseAgentRun() }, [page, pauseAgentRun, resumeAgentRun])
  useEffect(() => () => requirementRequest.current?.abort(), [])
  const agentConnection = () => ({ baseUrl: apiConfig.baseUrl || undefined, apiKey: apiConfig.apiKey || undefined, model: apiConfig.model || undefined, protocol: apiConfig.protocol })
  const agentBody = (body: object) => ({ ...body, agent: agentConnection() })
  const agentRequest = <T,>(path: string, body: object, signal: AbortSignal) => apiFetch<T>(path, agentBody(body), { signal })
  const applyConcept = (concept: Concept, word = conceptWord) => { applyProject(`应用概念「${concept.title}」`, p => ({ ...p, title: `${word} · ${concept.title}`, tempo: concept.musicMapping?.tempo ?? p.tempo, key: concept.musicMapping?.key ?? p.key, concept: { word, title: concept.title, story: concept.story }, tracks: p.tracks.some(t => t.id === 'cello') ? p.tracks : [...p.tracks, { id: 'cello', name: '水下大提琴', kind: 'midi', instrument: concept.musicMapping?.instruments?.[1] ?? 'Cello', color: '#a78bfa', notes: [{ id: 'c1', pitch: 48, start: 1.8, duration: 1.2, velocity: 70 }, { id: 'c2', pitch: 51, start: 3.8, duration: 1.4, velocity: 78 }, { id: 'c3', pitch: 46, start: 6.9, duration: 1.8, velocity: 84 }] } as Track] })) }
  const generateConcept = (prompt = conceptWord, definition = gameDefinition) => conceptTask.run(async signal => { const input = buildUnderstandingInput(definition, prompt); const data = await agentRequest<{ concept: string; source?: AgentMode; warning?: string; interpretations: Parameters<typeof mapAgentConcepts>[1] }>('/api/concept/interpret', input, signal); const next = mapAgentConcepts(data.concept, data.interpretations); setConcepts(next); setAgentMode(data.source === 'agent' ? 'agent' : 'fallback'); setNotice(data.warning ?? `已结合游戏资料生成“${data.concept}”的三种游戏理解。`) }, '游戏理解')
  const applySelectedConcept = () => { const selected = concepts?.[choice]; if (!selected) return setNotice('请先生成游戏理解，再选择一个视角应用到音乐工程。'); applyConcept(selected, gameDefinition.brief.title.trim() || conceptWord); setNotice(`已将“${selected.title}”应用到音乐工程，可以前往音乐工作室继续编辑。`) }
  const changeAgentInstruction = (value: string) => { setAgentInstruction(value); if (agentRequirement?.instruction !== value.trim()) setAgentRequirement(null); setAgentRequirementError(null) }
  const prepareAgentRun = (instructionOverride?: string) => { const instruction = (instructionOverride ?? agentInstruction).trim(); if (!instruction) { setNotice('先告诉 Agent 你想如何修改工程。'); return } requirementRequest.current?.abort(); const controller = new AbortController(); requirementRequest.current = controller; setAgentInstruction(instruction); setAgentRequirement(null); setAgentRequirementError(null); setAgentRequirementLoading(true); void parseAgentRequirements({ instruction, project: persistedProject, agent: agentConnection() }, { signal: controller.signal }).then(requirement => { if (controller.signal.aborted) return; setAgentRequirement(requirement); setAgentMode(requirement.parserSource === 'model' ? 'agent' : 'local'); setNotice(requirement.blockingIssues.length > 0 ? '检测到互相冲突的要求，请返回修改后重新解析。' : '要求已解析。请核对约束与创作偏好，确认后才会创建 Run。') }).catch(reason => { if (controller.signal.aborted) return; const message = errorMessage(reason, '解析 Agent 要求失败。'); setAgentRequirementError(message); setNotice(message) }).finally(() => { if (requirementRequest.current === controller) { requirementRequest.current = null; setAgentRequirementLoading(false) } }) }
  const confirmAgentRun = () => { if (!agentRequirement || !canConfirmRequirements(agentRequirement)) { setNotice('要求仍有冲突，暂时不能创建 Run。'); return } void agentRun.start({ instruction: agentRequirement.instruction, project: persistedProject, constraints: confirmedConstraints(agentRequirement), requirementContext: agentRequirement, agent: agentConnection() }).then(created => { if (!created) return; setAgentRequirement(null); setAgentInstruction(''); setNotice('Agent Run 已创建，可以在右侧查看计划、工具调用和验收进度。') }) }
  const requestSoundPlan = async (signal: AbortSignal) => { const data = await agentRequest<SoundPlan & { source?: AgentMode; warning?: string }>('/api/sfx/plan', { description: soundText, mixer: soundPlanMixer(mixer) }, signal); setSoundPlan(data); setSoundReady(true); setAgentMode(data.source === 'agent' ? 'agent' : 'fallback'); return data }
  const generateSound = () => soundTask.run(async signal => { const data = await requestSoundPlan(signal); setNotice(data.warning ?? '音效 Agent 已生成结构化声音计划，可以交给实际音频模型。') }, '音效计划')
  const generateRealSound = () => soundTask.run(async signal => { if (!soundPlan) await requestSoundPlan(signal); const result = await runPlatformGeneration<GeneratedAudio>('/api/sfx/generate', { description: soundText, mixer: soundPlanMixer(mixer) }, { signal, timeoutMs: LONG_TIMEOUT_MS }); setSoundAudio(result); setSoundReady(true); setAgentMode('agent'); setNotice('真实音效已生成，可以试听或加入工程。') }, '真实音效生成')
  const previewSound = () => { playSoundPreview(soundText, mixer); setSoundReady(true); setNotice('正在试听当前合成器参数；调整后可以立即再次播放。') }
  const addSound = async (mode: 'synth' | 'generated' = 'synth') => { if (mode === 'generated' && !soundAudio) return setNotice('请先生成平台音效，再把真实音频加入工程。'); setSoundReady(true); try { const source = mode === 'generated' ? soundAudio!.url : encodeSoundClip(soundText, mixer); const duration = source.startsWith(LOCAL_SOUND_CLIP_PREFIX) ? clipDurationFor(source) : await audioSourceDuration(source) || clipDurationFor(source, projectDuration(project)); const clips = [createClip([], source, 0, duration)]; const track: Track = { id: 'sfx', name: mode === 'generated' ? soundPlan?.title ?? '平台音效' : '合成音效', kind: 'audio', instrument: 'SFX', color: '#fb7185', clips, gain: .8, pan: 0, muted: false, solo: false, start: 0 }; applyProject('加入音效轨', p => ({ ...p, tracks: p.tracks.some(t => t.id === 'sfx') ? p.tracks.map(t => t.id === 'sfx' ? { ...track, start: t.start ?? 0, gain: t.gain ?? .8, pan: t.pan ?? 0, muted: Boolean(t.muted), solo: Boolean(t.solo) } : t) : [...p.tracks, track] })); setNotice(mode === 'generated' ? `真实音效已加入当前工程（${duration.toFixed(1)}s），可以继续裁剪和调整淡入淡出。` : '合成器音效已加入工程，试听和 WAV / MP3 导出都会复用当前参数。') } catch (error) { setNotice(error instanceof Error ? error.message : '音效加入工程失败。') } }
  const generateMusic = () => musicTask.run(async signal => { const prompt = buildMusicPrompt({ title: project.title, key: project.key, tempo: project.tempo, concept: project.concept?.title ?? '抽象声音草图', definition: gameDefinition, notes: currentNotes }); const result = await agentRequest<{ title: string; tempo: number; key: string; duration: number; tracks: Array<{ id: string; name: string; instrument: string; color: string; notes: Note[] }>; source?: AgentMode; warning?: string }>('/api/music/plan', { project: persistedProject, prompt }, signal); const generatedTracks = result.tracks.map(track => ({ ...track, kind: 'midi' as const, gain: .8, pan: 0, muted: false, solo: false, start: 0 })); applyProject('Agent 生成可编辑工程', previous => ({ ...previous, title: result.title, tempo: result.tempo, key: result.key, duration: result.duration, tracks: [...previous.tracks.filter(track => !track.id.startsWith('ai-structure-')), ...generatedTracks] })); setAgentMode(result.source === 'agent' ? 'agent' : 'fallback'); setNotice(result.warning ?? 'Agent 已生成可编辑的 MIDI / 和弦工程；现在可以继续修改、本地渲染并导出 MIDI。') }, '可编辑音乐生成')
  const exportMidi = async () => { try { downloadBlob(await apiFetchBlob('/api/export/midi', { project }), `${project.title}.mid`); setNotice('MIDI 已导出。') } catch (error) { setNotice(errorMessage(error, 'MIDI 导出失败。')) } }
  const exportWav = async () => { try { setNotice('正在离线渲染完整工程…'); const rendered = await renderProjectAudio(project); downloadBlob(audioBufferToWav(rendered), `${project.title}.wav`); setNotice('MIDI 与真实音频轨已混音并导出 WAV。') } catch (error) { setNotice(error instanceof Error ? error.message : 'WAV 导出失败。') } }
  const exportMp3 = async () => { try { setNotice('正在离线渲染完整工程…'); const rendered = await renderProjectAudio(project); downloadBlob(audioBufferToMp3(rendered), `${project.title}.mp3`); setNotice('MIDI 与真实音频轨已混音并导出 MP3。') } catch (error) { setNotice(error instanceof Error ? error.message : 'MP3 导出失败。') } }
  const saveProject = () => { downloadBlob(new Blob([JSON.stringify(persistedProject, null, 2)], { type: 'application/json' }), `${project.title}.sonic.json`); setNotice('工程文件已保存；浏览器内也会持续自动保存。') }
  const openProject = async (file: File) => { try { const next = normalizeProject(JSON.parse(await file.text())); stopPlayback(true); resetHistory(next, `打开工程「${next.title}」`); setGameDefinition(next.gameDefinition ?? emptyGameDefinition()); setNotice(`已打开工程“${next.title}”。`) } catch (error) { setNotice(error instanceof Error ? error.message : '工程文件读取失败。') } finally { if (projectFile.current) projectFile.current.value = '' } }
  // 所有工程修改都走这里：updater 返回同一引用表示没有变化，也就不会产生历史。
  const applyProject = (label: string, updater: (previous: Project) => Project, key = '') => setHistory(current => pushHistory(current, updater(currentProject(current)), label, { key }))
  const applyApprovedAgentProject = (runId: string, approved: Project) => {
    if (!claimApprovedRun(appliedAgentRuns.current, runId)) {
      setNotice('这次 Agent 修改已经应用过，不会重复写入工程。')
      return
    }
    setHistory(current => pushHistory(current, approved, '批准 Agent 工程修改', { key: '' }))
    setGameDefinition(approved.gameDefinition ?? emptyGameDefinition())
    setNotice('候选工程已批准并写入历史；点击撤销即可回到批准前状态。')
  }
  const resetHistory = (next: Project, label: string) => setHistory(createHistory(next, label))
  /** 载入云端工程并接管为当前工程。第一个同步动作就是发请求，所以可以在 effect 里直接调用。 */
  const adoptCloudProject = async (id: string, shared = false) => { try { const data = await loadCloudProject(id); const next = normalizeProject(data.project); stopPlayback(true); resetHistory(next, `${shared ? '打开分享的' : '打开云端工程'}「${next.title}」`); setGameDefinition(next.gameDefinition ?? emptyGameDefinition()); setCloudId(data.id); setCloudNotice(`已打开云端工程“${next.title}”（${formatWhen(data.updatedAt)}更新，第 ${data.revision} 版）。`) } catch (error) { setCloudNotice(errorMessage(error, shared ? '这个分享链接打不开：它可能已被删除，或者链接不完整。' : '打开云端工程失败。')) } }
  const openCloud = (id: string) => { setCloudBusy(true); return adoptCloudProject(id).finally(() => setCloudBusy(false)) }
  const refreshClouds = async () => { setCloudBusy(true); try { const data = await listCloudProjects(cloudOwner); setClouds(data.projects); setCloudNotice(`这台浏览器在云端有 ${data.owned} 个工程（上限 ${data.perOwnerLimit} 个）。`) } catch (error) { setCloudNotice(errorMessage(error, '云端工程列表读取失败。')) } finally { setCloudBusy(false) } }
  const saveToCloud = async () => { setCloudBusy(true); try { const saved = await saveCloudProject(cloudOwner, persistedProject, cloudId); setCloudId(saved.id); setCloudNotice(`${saved.revision > 1 ? `已更新云端工程（第 ${saved.revision} 版）` : '已保存到云端'}，分享链接：${shareLink(saved.id, location.origin)}`); setClouds((await listCloudProjects(cloudOwner)).projects) } catch (error) { setCloudNotice(errorMessage(error, '保存到云端失败。')) } finally { setCloudBusy(false) } }
  const deleteCloud = async (id: string) => { if (!confirm('删除后这个分享链接会立刻失效，确定删除吗？')) return; setCloudBusy(true); try { await removeCloudProject(cloudOwner, id); setClouds(list => list.filter(item => item.id !== id)); if (id === cloudId) setCloudId(''); setCloudNotice('云端工程已删除。') } catch (error) { setCloudNotice(errorMessage(error, '删除云端工程失败。')) } finally { setCloudBusy(false) } }
  const copyCloudLink = async () => { if (!cloudId) return; const link = shareLink(cloudId, location.origin); setCloudNotice((await copyText(link)) ? `分享链接已复制：${link}` : `浏览器不允许自动复制，请手动复制：${link}`) }
  const cloud: CloudBarProps = { cloudId, busy: cloudBusy, notice: cloudNotice, projects: clouds, onSave: () => void saveToCloud(), onRefresh: () => void refreshClouds(), onOpen: id => void openCloud(id), onDelete: id => void deleteCloud(id), onCopyLink: () => void copyCloudLink() }
  // 别人发来的分享链接：打开时按 ?p=<id> 载入。前端没有路由，所以只认这一个查询参数。
  // 这里必须用 effect 发一次请求：URL 是外部输入，首屏渲染时才知道要载入哪个工程，没法在渲染期同步拿到。
  // oxlint-disable-next-line react/set-state-in-effect -- 载入分享工程是一次真正的网络同步，不是可派生的状态
  useEffect(() => { const shared = projectIdFromSearch(location.search); if (shared) void adoptCloudProject(shared, true) }, [])
  const undoProject = () => { stopPlayback(); setHistory(current => undo(current)) }
  const redoProject = () => { stopPlayback(); setHistory(current => redo(current)) }
  const updateTrack = (id: string, patch: Partial<Track>, label = '调整轨道') => { if (playing) stopPlayback(); applyProject(label, previous => ({ ...previous, tracks: previous.tracks.map(track => track.id === id ? { ...track, ...patch } : track) }), `track:${id}:${Object.keys(patch).sort().join(',')}`) }
  // 新建 / 复制之后直接切到那条轨道，用户可以马上在钢琴卷帘里编辑它。
  const editClips = (id: string, edit: (clips: Clip[]) => Clip[], label: string) => { if (playing) stopPlayback(); applyProject(label, previous => { const track = previous.tracks.find(item => item.id === id); return track ? setTrackClips(previous, id, edit(clipsOf(track))) : previous }, `track:${id}:clips`) }
  const addTrack = (instrument: string, name: string) => { const created = createTrack(project, instrument, name); setActiveTrackId(created.id); applyProject(`新建轨道「${name.trim() || instrument}」`, previous => insertTrack(previous, created)) }
  const copyTrack = (id: string) => { const track = project.tracks.find(item => item.id === id); if (!track) return; const next = duplicateTrack(project, id); const copy = next.tracks.find(item => !project.tracks.some(source => source.id === item.id)); if (copy) setActiveTrackId(copy.id); applyProject(`复制轨道「${track.name}」`, () => next) }
  const removeTrackById = (id: string) => { const track = project.tracks.find(item => item.id === id); if (!track || !canRemoveTrack(project, id)) return; if (playing) stopPlayback(); applyProject(`删除轨道「${track.name}」`, previous => removeTrack(previous, id)) }
  const moveTrackById = (id: string, delta: number) => applyProject(delta < 0 ? '轨道上移' : '轨道下移', previous => moveTrack(previous, id, delta))
  const renameTrackById = (id: string, name: string) => applyProject('重命名轨道', previous => renameTrack(previous, id, name), `track-name:${id}`)
  const changeInstrument = (id: string, instrument: string) => { if (playing) stopPlayback(); applyProject('切换乐器', previous => setTrackInstrument(previous, id, instrument), `track-instrument:${id}`) }
  const updateMasterGain = (gain: number) => { if (playing) stopPlayback(); applyProject('调整主音量', previous => ({ ...previous, masterGain: gain }), 'master-gain') }

  const saveApiConfig = (next: ApiConfig) => { setApiConfig(next); localStorage.setItem('sonic-matter-agent', JSON.stringify(normalizePersonalConfig(next))); setNotice('个人 Agent 配置已保存在当前浏览器；可选 ElevenLabs 音效密钥由管理员统一配置。') }
  return <div className={`app page-${page}${page === 'concept' ? ` definition-${definitionStep}` : ''}`}>
    <WorkflowHeader page={page} definitionStep={definitionStep} agentMode={agentMode} go={go} setDefinitionStep={setDefinitionStep} />
    <main>
      {page === 'explore' && <Explore canvas={canvas} recording={recording} move={triggerGesture} start={gestureStart} end={gestureEnd} setRecording={() => { setRecording(v => { if (!v) recordingStarted.current = performance.now(); return !v }); setNotice(recording ? '已停止录制，旋律已保存。' : '录制已开始，按住并拖动来演奏。') }} play={() => playing ? stopPlayback() : void startPlayback(0)} playing={playing} noteCount={currentNotes.length} projectTitle={project.title} trackCount={project.tracks.length} goDefine={() => { setDefinitionStep('brief'); go('concept') }} onBrainstorm={prompt => { const nextDefinition = seedDefinitionFromIdea(gameDefinition, prompt); setGameDefinition(nextDefinition); setConceptWord(prompt); setHomeBrainstormOpen(false); setDefinitionStep('brief'); go('concept'); void generateConcept(prompt, nextDefinition); setNotice('灵感已带入游戏资料草稿，并整理出一份概念理解。你可以继续补全游戏信息。') }} brainstormOpen={homeBrainstormOpen} setBrainstormOpen={setHomeBrainstormOpen} />}
      {page === 'concept' && <GameDefinitionPage definition={gameDefinition} setDefinition={setGameDefinition} setConceptWord={setConceptWord} step={definitionStep} setStep={setDefinitionStep} goStudio={() => go('studio')} goSound={() => go('sound')} />}
      {page === 'studio' && <Studio history={history} undoHistory={undoProject} redoHistory={redoProject} quickAddTrack={() => prepareAgentRun('添加一条与当前概念协调的新 MIDI 轨道')} project={project} playing={playing} play={() => void startPlayback()} stop={() => stopPlayback()} playhead={playhead} seek={seekPlayback} updateTrack={updateTrack} editClips={editClips} updateMasterGain={updateMasterGain} activeTrackId={currentTrackId} selectTrack={setActiveTrackId} addTrack={addTrack} copyTrack={copyTrack} removeTrack={removeTrackById} shiftTrack={moveTrackById} renameTrack={renameTrackById} changeInstrument={changeInstrument} saveProject={saveProject} openProject={() => projectFile.current?.click()} instruction={agentInstruction} setInstruction={changeAgentInstruction} submit={() => prepareAgentRun()} parsing={agentRequirementLoading} requirement={agentRequirement} requirementError={agentRequirementError} confirmRequirement={confirmAgentRun} reviseRequirement={() => setAgentRequirement(null)} loading={agentLoading} agentRun={agentRun} applyApprovedAgentProject={applyApprovedAgentProject} rejectAgentProject={() => setNotice('候选工程已拒绝，当前工程没有发生变化。')} exportMidi={exportMidi} exportWav={exportWav} exportMp3={exportMp3} generateMusic={generateMusic} musicLoading={musicLoading} cloud={cloud} />}
      {page === 'sound' && <Sound definition={gameDefinition} conceptWord={conceptWord} setConceptWord={setConceptWord} concepts={concepts} choice={choice} setChoice={setChoice} generateConcept={generateConcept} conceptLoading={conceptLoading} applyConcept={applySelectedConcept} lab={soundLab} setLab={setSoundLab} preview={previewSound} text={soundText} setText={setSoundText} ready={soundReady} plan={soundPlan} audio={soundAudio} mixer={mixer} setMixer={setMixer} generate={generateSound} generateReal={generateRealSound} soundLoading={soundLoading} add={addSound} />}
      {page === 'settings' && <Settings value={apiConfig} preferences={preferences} onPreferences={setPreferences} onSave={saveApiConfig} onNotice={setNotice} />}
    </main>
    <input ref={projectFile} className="project-file" type="file" accept="application/json,.json" onChange={event => { const file = event.target.files?.[0]; if (file) void openProject(file) }} />
    <div className="toast-stack">{activeTask.loading ? <div className="toast pending" role="status" aria-live="polite"><strong>{activeTask.label}中…</strong><span>{activeTask.elapsed}s</span><button className="outline" onClick={activeTask.cancel}>取消</button></div> : null}{activeTask.error ? <div className="toast error" role="alert"><strong>出错了</strong><span>{activeTask.error}</span>{activeTask.retryable ? <button className="outline" onClick={activeTask.retry}>重试</button> : null}<button className="outline" onClick={activeTask.dismiss}>知道了</button></div> : null}{activeTask.canceled ? <div className="toast" role="status"><span>已取消这次请求。</span><button className="outline" onClick={activeTask.dismiss}>知道了</button></div> : null}<div className="toast">{notice}</div></div>
  </div>
}
function Explore({ canvas, recording, move, start, end, setRecording, play, playing, noteCount, projectTitle, trackCount, goDefine, onBrainstorm, brainstormOpen, setBrainstormOpen }: { canvas: React.RefObject<HTMLCanvasElement | null>; recording: boolean; move: (e: React.PointerEvent<HTMLCanvasElement>) => void; start: (e: React.PointerEvent<HTMLCanvasElement>) => void; end: (e: React.PointerEvent<HTMLCanvasElement>) => void; setRecording: () => void; play: () => void; playing: boolean; noteCount: number; projectTitle: string; trackCount: number; goDefine: () => void; onBrainstorm: (prompt: string) => void; brainstormOpen: boolean; setBrainstormOpen: (open: boolean) => void }) {
  const [prompt, setPrompt] = useState('')
  return <section className="explore home-explore">
    <div className="home-main">
      <div className="home-copy hero"><small>AI GAME AUDIO WORKSPACE · 01</small><h1>为游戏赋予<em>音乐</em></h1><p>从玩法、世界观与情绪开始，让 Agent 把抽象概念变成可编辑的音乐工程、轨道和音效，而不是一次性的音频文件。</p><div className="home-primary-actions"><button className="primary home-primary" onClick={goDefine}>{homeActions.define} <span>→</span></button><button className="secondary home-primary" onClick={() => setBrainstormOpen(!brainstormOpen)}>{homeActions.brainstorm}</button></div><div className="home-metrics"><div><strong>05</strong><span>创作阶段</span></div><div><strong>{String(trackCount).padStart(2, '0')}</strong><span>可编辑轨道</span></div><div><strong>WAV · MP3 · MIDI</strong><span>本地导出</span></div></div></div>
      <div className="sound-stage"><div className="orb"><canvas ref={canvas} onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} /><div className="pitch-ruler" aria-hidden="true">{gestureScale.map((pitch, index) => <span key={pitch} className={pitch % 12 === 0 ? 'root-note' : ''} style={{ top: `${100 - (index + .5) / gestureScale.length * 100}%` }}><i />{pitchName(pitch)}<small>{pitch}</small></span>)}</div><div className="center"><strong>触碰声场</strong><span>拖动以演奏 · 松开以记录</span></div></div><div className="floating-card live"><small>LIVE INPUT</small><strong>C 小调 · 92 BPM</strong><span>▂▅▃▇▂▆▄</span></div><div className="floating-card listening"><small>AGENT LISTENING</small><strong>情绪正在形成：克制、悬浮、未知</strong></div><div className="home-transport"><button className="mini-control" aria-label={recording ? '停止录制' : '开始录制'} onClick={setRecording}>{recording ? '■' : '●'}</button><button className="mini-control" aria-label={playing ? '停止播放' : '播放旋律'} onClick={play}>{playing ? 'Ⅱ' : '▶'}</button><span>{noteCount} 个音符</span></div></div>
    </div>
    {brainstormOpen && <div className="brainstorm-panel"><div><small>IDEA CONVERSATION</small><strong>把一个模糊念头交给 Agent</strong><p>对话结果会带入游戏简报，你可以继续修改后再建立声音方向。</p></div><div className="brainstorm-input"><input autoFocus value={prompt} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && prompt.trim()) onBrainstorm(prompt.trim()) }} placeholder="例如：一款关于潮汐与记忆的探索游戏" /><button className="primary" disabled={!prompt.trim()} onClick={() => onBrainstorm(prompt.trim())}>开始对话 ↵</button></div></div>}
    <div className="home-bottom"><article className="concept-panel recent-project"><div className="paneltitle"><span>最近工程</span><span>浏览器自动保存</span></div><div className="recent-project-row"><i /><div><strong>{projectTitle}</strong><span>{trackCount} 条轨道 · {noteCount} 个旋律音符 · 92 BPM</span></div><b>可继续编辑</b><button className="secondary" onClick={goDefine}>继续创作</button></div></article><article className="concept-panel flow-progress"><div className="paneltitle"><span>创作进度</span><span>1 / 5</span></div><div className="flow-bars"><i className="active" /><i /><i /><i /><i /></div><strong>从一段游戏想法开始</strong><p>下一步：补充核心玩法、世界观和玩家情绪。</p></article></div>
  </section>
}
function GameDefinitionPage({ definition, setDefinition, setConceptWord, step, setStep, goStudio, goSound }: { definition: GameDefinition; setDefinition: React.Dispatch<React.SetStateAction<GameDefinition>>; setConceptWord: (value: string) => void; step: 'brief' | 'sound'; setStep: (step: 'brief' | 'sound') => void; goStudio: () => void; goSound: () => void }) {
  const [error, setError] = useState('')
  const briefValues = Object.values(definition.brief)
  const completeness = Math.round(briefValues.filter(value => value.trim()).length / briefValues.length * 100)
  const updateBrief = (key: keyof GameDefinition['brief'], value: string) => setDefinition(current => ({ ...current, brief: { ...current.brief, [key]: value.slice(0, GAME_DEFINITION_LIMITS[key]) } }))
  const updateSound = (key: keyof GameDefinition['sound'], value: string) => setDefinition(current => ({ ...current, sound: { ...current.sound, [key]: value.slice(0, GAME_DEFINITION_LIMITS[key]) } }))
  const continueToSound = () => {
    if (!gameBriefComplete(definition.brief)) {
      setError('请先完整填写游戏名称、类型、核心玩法、世界设定和玩家体验。')
      return
    }
    setError('')
    setConceptWord(definition.brief.title.trim())
    setStep('sound')
  }
  return <section className="page definition-page">
    <div className="concept-intro"><div><small>{step === 'brief' ? 'GAME DEFINITION · 01 / 05' : 'SOUND DIRECTION · 02 / 05'}</small><h1>{step === 'brief' ? <>定义游戏的<em>声音起点</em></> : <>将情绪化为<em>可调参数</em></>}</h1><p>{step === 'brief' ? '把玩法、世界与体验讲清楚。Agent 会把这份简报作为音乐与音效共同的创作背景。' : '选择核心情绪、推进方式和声音质感，建立音乐与音效都能遵循的声音指纹。'}</p></div><div className="completion"><span style={{ '--progress': `${step === 'brief' ? completeness : 86}%` } as React.CSSProperties}><b>{step === 'brief' ? completeness : 86}%</b></span><div><strong>{step === 'brief' ? '简报完整度' : '方向清晰度'}</strong><small>{step === 'brief' && completeness < 100 ? '继续补全创作背景' : '适合进入创作阶段'}</small></div></div></div>
    {step === 'brief' ? <div className="brief-layout">
      <aside className="brief-steps"><button className="done"><b>✓</b><span><strong>项目身份</strong><small>名称与类型</small></span></button><button className="active"><b>02</b><span><strong>核心循环</strong><small>玩家反复做什么</small></span></button><button><b>03</b><span><strong>世界设定</strong><small>时间、地点、规则</small></span></button><button><b>04</b><span><strong>玩家体验</strong><small>情绪与节奏变化</small></span></button><button onClick={continueToSound}><b>05</b><span><strong>声音方向</strong><small>风格与质感</small></span></button></aside>
      <div className="brief-form concept-panel"><div className="paneltitle"><strong>游戏资料 / Game Brief</strong><span>LOCAL DRAFT · AUTO SAVE</span></div><div className="definition-form"><label><span>游戏名称</span><input value={definition.brief.title} onChange={event => updateBrief('title', event.target.value)} placeholder="例如：潮汐档案" /><small>PROJECT TITLE</small></label><label><span>游戏类型</span><input value={definition.brief.genre} onChange={event => updateBrief('genre', event.target.value)} placeholder="叙事探索 / Roguelike / 解谜" /><small>GENRE / FORM</small></label><label className="wide-field"><span>核心玩法</span><textarea value={definition.brief.coreLoop} onChange={event => updateBrief('coreLoop', event.target.value)} placeholder="玩家反复做什么？" rows={4} /><small>CORE LOOP</small></label><label><span>世界设定</span><textarea value={definition.brief.world} onChange={event => updateBrief('world', event.target.value)} placeholder="时间、地点、规则和视觉氛围" rows={4} /><small>WORLD / RULES</small></label><label><span>希望玩家获得的体验</span><textarea value={definition.brief.playerExperience} onChange={event => updateBrief('playerExperience', event.target.value)} placeholder="紧张、好奇、平静，或某种情绪变化" rows={4} /><small>PLAYER EXPERIENCE</small></label><div className="definition-submit"><span>所有内容保存在当前工程，可随时返回修改。</span>{error && <p role="alert">{error}</p>}<button className="primary" onClick={continueToSound}>继续设置声音方向 →</button></div></div></div>
      <aside className="brief-summary concept-panel"><div className="paneltitle"><strong>实时游戏摘要</strong><span>AGENT CONTEXT</span></div><div className="summary-visual"><i /><i /></div><h2>{definition.brief.title.trim() || '等待游戏名称'}</h2><p>{definition.brief.coreLoop.trim() || '填写核心玩法后，这里会形成音乐与音效共享的创作背景。'}</p><dl><div><dt>游戏类型</dt><dd>{definition.brief.genre || '待补充'}</dd></div><div><dt>世界尺度</dt><dd>{definition.brief.world ? '已建立' : '待补充'}</dd></div><div><dt>情绪曲线</dt><dd>{definition.brief.playerExperience ? '已建立' : '待补充'}</dd></div></dl><div className="agent-tip"><small>AGENT 提示</small><p>{completeness === 100 ? '简报信息已经完整，可以继续建立跨音乐与音效的声音方向。' : '补充失败、危险或奖励出现时的玩家感受，会帮助声音系统区分状态。'}</p></div></aside>
    </div> : <div className="direction-layout">
      <div className="direction-console concept-panel"><div className="paneltitle"><strong>声音方向控制台</strong><span>{definition.brief.title || 'CURRENT PROJECT'}</span></div><div className="direction-group"><label>核心情绪 <span>选择一个方向</span></label><div className="direction-chips">{['克制而神秘', '温暖而怀旧', '紧张而压迫', '明亮而冒险', '荒凉而宏大'].map(mood => <button key={mood} className={definition.sound.mood === mood ? 'active' : ''} onClick={() => updateSound('mood', mood)}>{mood}</button>)}</div></div><label className="direction-field"><span>节奏倾向</span><select value={definition.sound.pace} onChange={event => updateSound('pace', event.target.value)}><option>舒缓流动</option><option>稳定推进</option><option>断续且不可预测</option><option>快速而有冲击力</option></select></label><label className="direction-field"><span>声音质感</span><select value={definition.sound.texture} onChange={event => updateSound('texture', event.target.value)}><option>有机与电子交织</option><option>纯合成与数字颗粒</option><option>原声乐器与环境录音</option><option>低保真与复古硬件</option></select></label><label className="direction-field"><span>需要避免</span><textarea value={definition.sound.avoid} onChange={event => updateSound('avoid', event.target.value)} placeholder="例如：过于英雄化、密度太高" rows={3} /></label><div className="direction-actions"><span>该方向会自动传递给音乐工作室与音效实验室。</span><button className="primary" onClick={goStudio}>保存并进入音乐工作室 →</button></div></div>
      <aside className="fingerprint-column"><div className="fingerprint-card concept-panel"><div className="paneltitle"><strong>声音指纹</strong><span>LIVE PROFILE</span></div><div className="fingerprint"><i /><i /><i /><b /><span>神秘</span><span>推进</span><span>电子</span><span>有机</span><span>留白</span></div><div className="fingerprint-copy"><strong>{definition.sound.mood} · {definition.sound.pace}</strong><p>{definition.sound.texture}。音乐与音效共享这一组约束，避免两套生成结果互相冲突。</p></div></div><div className="direction-destinations concept-panel"><small>NEXT WORKSPACE</small><button className="secondary" onClick={goStudio}>音乐工作室 <span>生成和编辑游戏 BGM →</span></button><button className="secondary" onClick={goSound}>音效实验室 <span>设计、试听和微调音效 →</span></button></div></aside>
    </div>}
  </section>
}
function Studio({ project, history, undoHistory, redoHistory, playing, play, stop, playhead, seek, updateTrack, editClips, updateMasterGain, activeTrackId, selectTrack, addTrack, copyTrack, removeTrack, shiftTrack, renameTrack, changeInstrument, saveProject, openProject, instruction, setInstruction, submit, quickAddTrack, loading, parsing, requirement, requirementError, confirmRequirement, reviseRequirement, agentRun, applyApprovedAgentProject, rejectAgentProject, exportMidi, exportWav, exportMp3, generateMusic, musicLoading, cloud }: { project: Project; history: HistoryState; undoHistory: () => void; redoHistory: () => void; playing: boolean; play: () => void; stop: () => void; playhead: number; seek: (value: number) => void; updateTrack: (id: string, patch: Partial<Track>) => void; editClips: (id: string, edit: (clips: Clip[]) => Clip[], label: string) => void; updateMasterGain: (value: number) => void; activeTrackId: string; selectTrack: (id: string) => void; addTrack: (instrument: string, name: string) => void; copyTrack: (id: string) => void; removeTrack: (id: string) => void; shiftTrack: (id: string, delta: number) => void; renameTrack: (id: string, name: string) => void; changeInstrument: (id: string, instrument: string) => void; saveProject: () => void; openProject: () => void; instruction: string; setInstruction: (v: string) => void; submit: () => void; quickAddTrack: () => void; loading: boolean; parsing: boolean; requirement: ParsedAgentRequirement | null; requirementError: string | null; confirmRequirement: () => void; reviseRequirement: () => void; agentRun: AgentRunController; applyApprovedAgentProject: (runId: string, project: Project) => void; rejectAgentProject: () => void; exportMidi: () => void; exportWav: () => void; exportMp3: () => void; generateMusic: () => void; musicLoading: boolean; cloud: CloudBarProps }) {
  const duration = projectDuration(project)
  const time = (value: number) => `00:${Math.floor(value).toString().padStart(2, '0')}`
  return <section className="page studio-workspace">
    <div className="studio-shell">
      <div className="studio-tracks concept-panel">
        <div className="project-rail-header">
          <small>当前工程</small>
          <strong>{project.title}</strong>
          <span>游戏 BGM · 可编辑工程</span>
        </div>
        <TrackList project={project} activeTrackId={activeTrackId} quickAddTrack={quickAddTrack} loading={loading} onSelect={selectTrack} onPatch={updateTrack} onInstrument={changeInstrument} onAdd={addTrack} onDuplicate={copyTrack} onRemove={removeTrack} onMove={shiftTrack} onRename={renameTrack} />
      </div>
      <div className="studio-commandbar concept-panel">
        <HistoryBar state={history} undo={undoHistory} redo={redoHistory} />
        <div className="transport"><button className="transport-play" onClick={playing ? stop : play} aria-label={playing ? '停止播放' : '播放工程'}>{playing ? 'Ⅱ' : '▶'}</button><strong className="transport-time">{time(playhead)}.{Math.floor(playhead % 1 * 10)} / {time(duration)}</strong><input aria-label="工程播放位置" type="range" min="0" max={duration} step="0.01" value={playhead} onChange={event => seek(Number(event.target.value))} /></div>
        <div className="project-facts"><span><strong>{project.tempo}</strong>BPM</span><span><strong>4 / 4</strong>拍号</span><span><strong>{project.key}</strong>调式</span></div>
      </div>
      <div className="studio-arrangement concept-panel"><div className="workspace-label"><strong>编排时间线</strong><span>拖动、裁剪与分割片段</span></div><Timeline project={project} playhead={playhead} activeTrackId={activeTrackId} seek={seek} editClips={editClips} selectTrack={selectTrack} /></div>
      <div className="studio-piano concept-panel"><PianoRoll project={project} playhead={playhead} trackId={activeTrackId} onTrackChange={selectTrack} updateTrack={updateTrack} /></div>
      <aside className="studio-inspector concept-panel">
        <div className="inspector-heading"><div><small>AI 编排助手</small><strong>Agent 工作区</strong></div><span>建议 · 执行 · 审批</span></div>
        <div className="inspector-mode-strip"><span className="active">协作编排</span><span>任务记录</span></div>
        <div className="agent-card"><strong>声音编排建议</strong><p>先解析并确认执行要求，再创建 Run；候选工程在审批前不会覆盖当前工程。</p><div className="agent-prompt"><textarea value={instruction} onChange={event => setInstruction(event.target.value)} placeholder="让第 2 段更紧张，加入低沉的冲击声…" /><button onClick={submit} disabled={loading}>{parsing ? '正在解析要求…' : agentRun.busy ? 'Run 执行中…' : '解析执行要求'}</button>{requirementError && <p className="requirement-inline-error" role="alert">{requirementError}</p>}</div></div>
        {requirement && <AgentRequirementPanel requirement={requirement} running={agentRun.busy} onConfirm={confirmRequirement} onBack={reviseRequirement} />}
        <AgentTracePanel controller={agentRun} />
        <AgentReviewPanel controller={agentRun} onApproved={applyApprovedAgentProject} onRejected={rejectAgentProject} />
        <label className="inspector-range"><span>主输出</span><output>{Math.round((project.masterGain ?? .9) * 100)}%</output><input aria-label="主音量" type="range" min="0" max="1" step="0.01" value={project.masterGain ?? .9} onChange={event => updateMasterGain(Number(event.target.value))} /></label>
        <button className="secondary wide" onClick={generateMusic} disabled={musicLoading}>{musicLoading ? '生成中…' : '生成可编辑工程'}</button>
      </aside>
    </div>
    <CloudBar {...cloud} />
    <div className="studio-bottom">
      <div className="studio-status"><strong>工程就绪</strong><span>{duration.toFixed(1)}s · {project.tracks.length} 条轨道 · {project.key} · {project.tempo} BPM</span></div>
      <div className="project-file-actions"><button className="secondary" onClick={openProject}>打开工程</button><button className="secondary" onClick={saveProject}>保存工程</button></div>
      <div className="export-actions"><button className="secondary" onClick={exportMidi}>导出 MIDI</button><button className="secondary" onClick={exportWav}>导出 WAV</button><button className="primary" onClick={exportMp3}>导出 MP3</button></div>
    </div>
  </section>
}
type SoundControlsProps = { preview: () => void; text: string; setText: (v: string) => void; ready: boolean; plan: SoundPlan | null; audio: GeneratedAudio | null; mixer: SoundMixer; setMixer: React.Dispatch<React.SetStateAction<SoundMixer>>; generate: () => void; generateReal: () => void; soundLoading: boolean; add: (mode?: 'synth' | 'generated') => void }
type SoundProps = SoundControlsProps & { definition: GameDefinition; conceptWord: string; setConceptWord: (value: string) => void; concepts: Record<ConceptId, Concept> | null; choice: ConceptId; setChoice: (value: ConceptId) => void; generateConcept: (prompt?: string, definition?: GameDefinition) => void; conceptLoading: boolean; applyConcept: () => void; lab: 'abstract' | 'fine'; setLab: (lab: 'abstract' | 'fine') => void }

function Sound({ definition, conceptWord, setConceptWord, concepts, choice, setChoice, generateConcept, conceptLoading, applyConcept, lab, setLab, ...controls }: SoundProps) {
  return <section className={`page sound-page sound-${lab}`}><div className="concept-intro"><div><small>SOUND DESIGN · 04 / 05</small><h1>把声音雕刻成<em>可用素材</em></h1><p>从游戏语义生成结构化声音计划，试听、微调并加入当前工程。</p></div><button className="primary" onClick={() => setLab('fine')}>＋ 新建音效</button></div><div className="sound-labs" role="group" aria-label="音效实验室工作区"><button className={lab === 'abstract' ? 'active' : ''} aria-pressed={lab === 'abstract'} onClick={() => setLab('abstract')}><span>01</span><strong>抽象实验室</strong><small>从游戏资料生成声音叙事</small></button><button className={lab === 'fine' ? 'active' : ''} aria-pressed={lab === 'fine'} onClick={() => setLab('fine')}><span>02</span><strong>微调实验室</strong><small>生成、试听与雕刻音效</small></button></div><div className="sound-workspace concept-panel">{lab === 'abstract' ? <AbstractLab definition={definition} focus={conceptWord} setFocus={setConceptWord} concepts={concepts} choice={choice} setChoice={setChoice} loading={conceptLoading} generate={() => generateConcept()} apply={applyConcept} /> : <SoundFineTune {...controls} />}</div></section>
}

function SoundFineTune({ preview, text, setText, ready, plan, audio, mixer, setMixer, generate, generateReal, soundLoading, add }: SoundControlsProps) {
  const [presetId, setPresetId] = useState('')
  const waveformKey = `${text.trim()}|${JSON.stringify(mixer)}`
  const [waveform, setWaveform] = useState<{ key: string; peaks: number[] }>({ key: '', peaks: [] })
  useEffect(() => {
    const description = text.trim()
    let alive = true
    const timer = setTimeout(() => {
      const request = previewWaveform(description, mixer, WAVEFORM_BUCKETS)
      void request.then(peaks => { if (alive) setWaveform({ key: waveformKey, peaks }) })
    }, 180)
    return () => { alive = false; clearTimeout(timer) }
  }, [waveformKey, text, mixer])
  const peaks = waveform.key === waveformKey ? waveform.peaks : []
  const envelope = synthEnvelope(mixer)
  const attackX = envelope.attack / envelope.duration * 100
  const decayX = envelope.decay / envelope.duration * 100
  const sustainY = 88 - envelope.sustain / envelope.peak * 58
  const pitchY = Math.max(12, Math.min(88, 50 - mixer.pitchSweep * .36))
  const waveformOptions: Array<{ value: SynthWaveform; label: string; icon: string }> = [
    { value: 'sine', label: '正弦', icon: '∿' }, { value: 'triangle', label: '三角', icon: '△' },
    { value: 'sawtooth', label: '锯齿', icon: '⌁' }, { value: 'square', label: '方波', icon: '▱' },
  ]
  const controls: Array<{ key: 'pitch' | 'pitchSweep' | 'attack' | 'compact' | 'density' | 'brightness' | 'space' | 'length'; label: string; min: number; max: number; step: number; value: string }> = [
    { key: 'pitch', label: '音高', min: 60, max: 1200, step: 1, value: `${mixer.pitch} Hz` },
    { key: 'pitchSweep', label: '音高走势', min: -100, max: 100, step: 1, value: mixer.pitchSweep === 0 ? '平直' : `${mixer.pitchSweep > 0 ? '上扬' : '下坠'} ${Math.abs(mixer.pitchSweep)}` },
    { key: 'attack', label: '音量起势', min: 0, max: 100, step: 1, value: `${mixer.attack}%` },
    { key: 'compact', label: '收尾速度', min: 0, max: 100, step: 1, value: `${mixer.compact}%` },
    { key: 'density', label: '颗粒感', min: 0, max: 100, step: 1, value: `${mixer.density}%` },
    { key: 'brightness', label: '明暗', min: 0, max: 100, step: 1, value: `${mixer.brightness}%` },
    { key: 'space', label: '空间感', min: 0, max: 100, step: 1, value: `${mixer.space}%` },
    { key: 'length', label: '长度', min: .2, max: 6, step: .1, value: `${mixer.length.toFixed(1)} s` },
  ]
  const setControl = (key: typeof controls[number]['key'], value: number) => {
    setPresetId('')
    setMixer(current => normalizeSoundMixer({ ...current, [key]: value }))
  }
  const randomize = () => {
    const waveforms: SynthWaveform[] = ['sine', 'triangle', 'sawtooth', 'square']
    setPresetId('')
    setMixer(current => normalizeSoundMixer({ ...current, waveform: waveforms[Math.floor(Math.random() * waveforms.length)], pitch: Math.round(90 + Math.random() * 750), pitchSweep: Math.round(-85 + Math.random() * 170), attack: Math.round(Math.random() * 35), compact: Math.round(25 + Math.random() * 70), density: Math.round(Math.random() * 65), brightness: Math.round(25 + Math.random() * 70), space: Math.round(Math.random() * 58) }))
  }
  return <div className="sound-fine-tune">
    <div className="fine-tune-intro"><div><small>SIMPLE GAME SYNTH</small><strong>极简游戏音效合成器</strong></div><span>选择一种波形，再用几条直观的走势塑造声音</span></div>
    <div className="synth-layout">
      <aside className="synth-presets"><div className="paneltitle"><span>声音预设</span><span>8 PRESETS</span></div><div className="synth-preset-list">{SYNTH_PRESETS.map(preset => <button key={preset.id} className={presetId === preset.id ? 'active' : ''} onClick={() => { setPresetId(preset.id); setText(preset.description); setMixer(preset.mixer) }}><strong>{preset.name}</strong><span>{preset.description}</span></button>)}</div></aside>
      <section className="synth-main">
        <label className="synth-description"><span>声音用途</span><textarea value={text} onChange={event => setText(event.target.value)} rows={2} placeholder="例如：低沉的机械冲击" /></label>
        <div className="waveform-picker"><span>基础波形</span><div>{waveformOptions.map(option => <button key={option.value} className={mixer.waveform === option.value ? 'active' : ''} aria-pressed={mixer.waveform === option.value} onClick={() => { setPresetId(''); setMixer(current => ({ ...current, waveform: option.value })) }}><b>{option.icon}</b><span>{option.label}</span></button>)}</div></div>
        <div className="synth-wave" data-peaks={peaks.length}><div className="synth-bars">{Array.from({ length: WAVEFORM_BUCKETS }, (_, index) => <i key={index} style={{ height: `${8 + (peaks[index] ?? 0) * 78}%` }} />)}</div><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="音高与音量走势"><polyline className="volume-curve" points={`0,96 ${attackX.toFixed(2)},16 ${decayX.toFixed(2)},${sustainY.toFixed(2)} 100,96`} /><polyline className="pitch-curve" points={`0,50 100,${pitchY.toFixed(2)}`} /></svg><div className="curve-legend"><span>音量走势</span><span>音高走势</span></div><small>{peaks.length ? `${mixer.waveform.toUpperCase()} · ${mixer.pitch} Hz · ${mixer.length.toFixed(1)} s` : '正在绘制当前声音…'}</small></div>
        <div className="synth-transport"><button className="primary" onClick={preview}>▶ 即时试听</button><button className="secondary" onClick={randomize}>随机变化</button><button className="secondary" onClick={() => { setPresetId(''); setMixer(DEFAULT_SOUND_MIXER) }}>恢复默认</button><span>{ready ? '当前声音可加入工程' : '无需生成，调整后直接试听'}</span></div>
        {plan && <div className="soundplan"><strong>{plan.texture}</strong><span>{plan.envelope} · {plan.space}</span><p>{plan.events.map(event => `${event.time.toFixed(1)}s ${event.event}`).join(' / ')}</p></div>}
        {audio && <div className="audio-preview"><div><small>PLATFORM AUDIO</small><audio controls src={audio.url} /></div><button className="secondary" onClick={() => add('generated')}>加入真实音频</button></div>}
      </section>
      <aside className="synth-controls"><div className="paneltitle"><span>声音参数</span><span>LIVE SYNTH</span></div><div className="synth-control-list">{controls.map(control => <label className="synth-slider" key={control.key}><span><b>{control.label}</b><output>{control.value}</output></span><input aria-label={control.label} type="range" min={control.min} max={control.max} step={control.step} value={mixer[control.key]} onChange={event => setControl(control.key, Number(event.target.value))} /></label>)}</div><button className="primary wide synth-add" onClick={() => add('synth')}>＋ 加入当前工程</button><div className="platform-actions"><span>需要更复杂的真实素材？</span><button className="secondary" onClick={generate}>让 Agent 给方案</button><button className="secondary" onClick={generateReal} disabled={soundLoading}>{soundLoading ? '正在生成…' : '生成平台音效'}</button></div></aside>
    </div>
  </div>
}
function AgentSettings({ value, onSave, onNotice }: { value: ApiConfig; onSave: (value: ApiConfig) => void; onNotice: (value: string) => void }) {
  const [form, setForm] = useState(value)
  const [testing, setTesting] = useState(false)
  const update = <K extends keyof ApiConfig>(key: K, next: ApiConfig[K]) => setForm(current => ({ ...current, [key]: next }))
  const test = async () => {
    setTesting(true)
    try {
      const data = await apiFetch<{ message?: string }>('/api/agent/test', { agent: { baseUrl: form.baseUrl || undefined, apiKey: form.apiKey || undefined, model: form.model || undefined, protocol: form.protocol } }, { timeoutMs: 30_000 })
      onNotice(`连接成功：${data.message ?? 'Agent 已响应。'}`)
    } catch (error) { onNotice(errorMessage(error, '连接失败。')) } finally { setTesting(false) }
  }
  return <div className="settings-grid service-settings-grid">
    <div className="settings-card">
      <div className="paneltitle"><span>AGENT SERVICE</span><span>JSON SCHEMA</span></div>
      <label className="setting-row"><span>Base URL</span><input value={form.baseUrl} onChange={e => update('baseUrl', e.target.value)} placeholder="https://api.openai.com/v1" /></label>
      <label className="setting-row"><span>API Key</span><input type="password" value={form.apiKey} onChange={e => update('apiKey', e.target.value)} placeholder="sk-..." /></label>
      <label className="setting-row"><span>Model</span><input value={form.model} onChange={e => update('model', e.target.value)} placeholder="模型名称" /></label>
      <label className="setting-row"><span>Protocol</span><select value={form.protocol} onChange={e => update('protocol', e.target.value as AgentProtocol)}><option value="responses">Responses API</option><option value="chat-completions">Chat Completions / JSON Schema</option></select></label>
      <label className="check-row"><input type="checkbox" checked={form.rememberKey} onChange={e => update('rememberKey', e.target.checked)} /><span>记住 API Key（仅当前浏览器 localStorage）</span></label>
      <div className="settings-actions"><button className="secondary" onClick={test} disabled={testing}>{testing ? '测试中…' : '测试 Agent'}</button><button className="primary" onClick={() => onSave(form)}>保存个人配置</button></div>
      <p className="security-note">Agent 负责概念解读、结构化音乐工程和轨道编辑。个人 API Key 通过本站后端转发，不会写入项目文件。</p>
    </div>
    <div className="settings-card">
      <div className="paneltitle"><span>MUSIC WORKFLOW</span><span>EDITABLE BY DEFAULT</span></div>
      <div className="provider"><strong>可编辑音乐工程</strong><span>通用 Agent 生成 MIDI、和弦与轨道结构，浏览器使用本地音色渲染，不再依赖独立的音乐音频模型。</span></div>
      <p className="security-note">生成结果可在钢琴卷帘和时间线中继续修改，并可导出 MIDI、WAV 或 MP3。</p>
    </div>
    <div className="settings-card">
      <div className="paneltitle"><span>SFX SERVICE</span><span>OPTIONAL</span></div>
      <div className="provider"><strong>ElevenLabs · 平台音效服务</strong><span>管理员配置服务器密钥后，登录账号可在音效实验室生成真实音效。</span></div>
      <p className="security-note">本地试听和声音计划仍可直接体验；“生成真实音效”需登录并使用平台服务。</p>
    </div>
    <div className="settings-card explain">
      <div className="paneltitle"><span>PIPELINE</span><span>RECOMMENDED</span></div>
      <div className="provider"><strong>1 / Agent</strong><span>把概念、和弦、节奏和轨道写成可校验的 Project JSON。</span></div>
      <div className="provider"><strong>2 / Local Render</strong><span>使用本地音色和 WebAudio 渲染，保留 MIDI 可编辑性和导出能力。</span></div>
      <div className="provider"><strong>3 / Optional SFX</strong><span>只有真实音效是需登录的可选增强层；未配置 ElevenLabs 时仍可本地试听。</span></div>
    </div>
  </div>
}
function Settings({ value, preferences, onPreferences, onSave, onNotice }: { value: ApiConfig; preferences: Preferences; onPreferences: (value: Preferences) => void; onSave: (value: ApiConfig) => void; onNotice: (value: string) => void }) {
  const [tab, setTab] = useState<'account' | 'appearance' | 'agent'>('account')
  return <section className="page settings-page">
    <div className="concept-intro"><div><small>MY WORKSPACE · SETTINGS</small><h1>管理你的<em>创作环境。</em></h1><p>集中管理登录账号、平台服务、界面偏好与个人 Agent 连接。</p></div></div>
    <div className="settings-layout"><div className="settings-tabs" role="tablist"><button className={tab === 'account' ? 'active' : ''} onClick={() => setTab('account')}>▦　账号与存储</button><button className={tab === 'appearance' ? 'active' : ''} onClick={() => setTab('appearance')}>◐　外观与显示</button><button className={tab === 'agent' ? 'active' : ''} onClick={() => setTab('agent')}>✦　Agent 服务</button></div><div className="settings-content concept-panel">
      <div className="paneltitle"><strong>{tab === 'account' ? '项目与创作环境' : tab === 'appearance' ? '外观预览与偏好' : 'Agent 与生成服务'}</strong><span>LOCAL WORKSPACE · SECURE</span></div>
      {tab === 'account' && <AccountPanel onNotice={onNotice} />}
      {tab === 'appearance' && <div className="settings-card appearance-card"><div className="preference-preview"><i /><div><b /><span /></div></div><div className="preference-row"><div><strong>主题</strong><span>跟随系统或固定明暗模式</span></div><div className="segmented">{(['dark', 'light', 'system'] as ThemeChoice[]).map(item => <button key={item} className={preferences.theme === item ? 'active' : ''} onClick={() => onPreferences({ ...preferences, theme: item })}>{item === 'dark' ? '深色' : item === 'light' ? '浅色' : '跟随系统'}</button>)}</div></div><div className="preference-row"><div><strong>字体</strong><span>改变全站正文和控件字形</span></div><div className="segmented">{(['sans', 'serif', 'mono'] as FontChoice[]).map(item => <button key={item} className={preferences.font === item ? 'active' : ''} onClick={() => onPreferences({ ...preferences, font: item })}>{item === 'sans' ? '现代' : item === 'serif' ? '人文' : '等宽'}</button>)}</div></div><div className="preference-row"><div><strong>字号</strong><span>控制界面信息密度</span></div><div className="segmented">{(['compact', 'default', 'large'] as Preferences['fontSize'][]).map(item => <button key={item} className={preferences.fontSize === item ? 'active' : ''} onClick={() => onPreferences({ ...preferences, fontSize: item })}>{item === 'compact' ? '紧凑' : item === 'default' ? '标准' : '放大'}</button>)}</div></div><label className="preference-row switch-row"><div><strong>减少动态效果</strong><span>降低粒子漂移和界面过渡</span></div><input type="checkbox" checked={preferences.reducedMotion} onChange={e => onPreferences({ ...preferences, reducedMotion: e.target.checked })} /></label></div>}
      {tab === 'agent' && <AgentSettings value={value} onSave={onSave} onNotice={onNotice} />}
    </div></div>
  </section>
}
