import { useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { pitchName, projectDuration, type Note, type Project, type Track } from '../project/model'
import {
  copyNotes,
  deleteNotes,
  FREE_STEP_SECONDS,
  makeNoteIds,
  mergeNotes,
  MIN_NOTE_DURATION,
  moveNotes,
  notesInRange,
  nudgeNotes,
  pasteNotes,
  pasteOffsetFor,
  quantizeNotes,
  resizeNotes,
  setVelocity,
  snapDuration,
  snapSeconds,
  snapTime,
  sortNotes,
  summarizeSelection,
  toggleSelection,
  velocityFromLanePosition,
  replaceSelection,
  type NoteWindow,
  type SnapChoice,
} from '../project/notes'
import { isDrumTrack, noteLabel, rowIndexForPitch, snapPitchToDrum, trackRows } from '../project/tracks'

type DragMode = 'move' | 'resize'
type Drag = { mode: DragMode; ids: string[]; base: Note[]; startX: number; startY: number }
type Marquee = { x0: number; y0: number; x1: number; y1: number; moved: boolean }

const SNAP_OPTIONS: Array<{ value: SnapChoice; label: string }> = [
  { value: '1/4', label: '1/4 拍' },
  { value: '1/8', label: '1/8 拍' },
  { value: '1/16', label: '1/16 拍' },
  { value: 'off', label: '自由（不吸附）' },
]

/** 指针捕获：合成事件或已被系统释放的指针会抛错，这里忽略即可，不影响拖拽本身。 */
const capturePointer = (element: Element, pointerId: number) => { try { element.setPointerCapture(pointerId) } catch { /* 忽略 */ } }

/** 框选判定的最小拖动距离（像素），低于它视为单击新增。 */
const MARQUEE_THRESHOLD = 4

export default function PianoRoll({ project, playhead = 0, trackId, onTrackChange, updateTrack }: { project: Project; playhead?: number; trackId: string; onTrackChange: (id: string) => void; updateTrack: (id: string, patch: Partial<Track>, label?: string) => void }) {
  const midiTracks = project.tracks.filter(track => track.kind === 'midi')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [snapChoice, setSnapChoice] = useState<SnapChoice>('1/8')
  const [drag, setDrag] = useState<Drag | null>(null)
  const [marquee, setMarquee] = useState<Marquee | null>(null)
  const [clipboard, setClipboard] = useState<Note[]>([])
  const [velocityDragId, setVelocityDragId] = useState<string | null>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const velocityLaneRef = useRef<HTMLDivElement>(null)

  const track = midiTracks.find(item => item.id === trackId) ?? midiTracks[0]
  const drum = isDrumTrack(track)
  // 行：普通轨是 37 行半音阶，鼓组轨换成鼓件行；所有交互都按“行”定位，两种轨道共用同一套逻辑。
  const rows = trackRows(track)
  const rowCount = rows.length
  const notes = sortNotes(track?.notes ?? [])
  const duration = projectDuration(project)
  const beat = 60 / project.tempo
  const snap = snapSeconds(snapChoice, beat)
  const window: NoteWindow = { duration, snap, lowPitch: rows[rowCount - 1].pitch, highPitch: rows[0].pitch }
  // 选中集合直接从渲染期派生：音符被删除或轨道被替换后失效的 id 会自动被过滤掉，不需要 effect 回写状态。
  const selection = selectedIds.filter(id => notes.some(item => item.id === id))
  const summary = summarizeSelection(notes, selection)
  const soleNote = summary && summary.count === 1 ? notes.find(item => item.id === selection[0]) : undefined

  const write = (next: Note[]) => { if (track) updateTrack(track.id, { notes: sortNotes(next) }, '编辑音符') }
  /** 鼓组轨上音高只允许落在鼓件上：拖出来的中间音高会吸附到最近的鼓件。 */
  const snapPatches = (patches: Note[]) => drum ? patches.map(note => { const base = notes.find(item => item.id === note.id); return base && base.pitch !== note.pitch ? { ...note, pitch: snapPitchToDrum(note.pitch) } : note }) : patches
  const applyPatches = (patches: Note[]) => { if (patches.length) write(mergeNotes(notes, snapPatches(patches))) }
  const focusGrid = () => gridRef.current?.focus({ preventScroll: true })
  const gridRect = () => {
    const rect = gridRef.current?.getBoundingClientRect()
    return rect && rect.width > 0 && rect.height > 0 ? rect : null
  }
  const rowAt = (rect: DOMRect, clientY: number) => Math.min(rowCount - 1, Math.max(0, Math.floor((clientY - rect.top) / rect.height * rowCount)))
  const pitchAt = (rect: DOMRect, clientY: number) => rows[rowAt(rect, clientY)].pitch
  const timeAt = (rect: DOMRect, clientX: number) => (clientX - rect.left) / rect.width * duration

  const addNote = (rect: DOMRect, clientX: number, clientY: number, additive: boolean) => {
    if (!track) return
    const length = snap > 0 ? snap : Math.max(MIN_NOTE_DURATION, beat / 2)
    const [id] = makeNoteIds(track.id, notes, 1)
    const fresh: Note = { id, pitch: pitchAt(rect, clientY), start: snapTime(timeAt(rect, clientX), snap, duration), duration: length, velocity: 90 }
    write([...notes, fresh])
    setSelectedIds(current => (additive ? [...current, id] : [id]))
  }

  const removeSelection = (ids: string[]) => {
    if (!ids.length) return
    write(deleteNotes(notes, ids))
    setSelectedIds(current => current.filter(id => !ids.includes(id)))
  }

  const selectInMarquee = (rect: DOMRect, box: Marquee, additive: boolean) => {
    const [from, to] = [Math.min(box.x0, box.x1), Math.max(box.x0, box.x1)]
    const [top, bottom] = [Math.min(box.y0, box.y1), Math.max(box.y0, box.y1)]
    const hits = notesInRange(notes, {
      startTime: from / rect.width * duration,
      endTime: to / rect.width * duration,
      lowPitch: rows[rowAt(rect, rect.top + bottom)].pitch,
      highPitch: rows[rowAt(rect, rect.top + top)].pitch,
    })
    setSelectedIds(current => (additive ? [...new Set([...current, ...hits])] : hits))
  }

  const gridPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const rect = gridRect()
    if (!rect) return
    capturePointer(event.currentTarget, event.pointerId)
    focusGrid()
    setMarquee({ x0: event.clientX - rect.left, y0: event.clientY - rect.top, x1: event.clientX - rect.left, y1: event.clientY - rect.top, moved: false })
  }

  const gridPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!marquee) return
    const rect = gridRect()
    if (!rect) return
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    setMarquee({ ...marquee, x1: x, y1: y, moved: marquee.moved || Math.hypot(x - marquee.x0, y - marquee.y0) > MARQUEE_THRESHOLD })
  }

  const gridPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!marquee) { setDrag(null); return }
    const box = marquee
    const rect = gridRect()
    setMarquee(null)
    if (!rect) return
    if (box.moved) { selectInMarquee(rect, box, event.shiftKey); return }
    if (!event.shiftKey) setSelectedIds([])
    addNote(rect, event.clientX, event.clientY, event.shiftKey)
  }

  const notePointerDown = (event: PointerEvent<HTMLElement>, note: Note, mode: DragMode) => {
    if (!track) return
    event.stopPropagation()
    capturePointer(event.currentTarget, event.pointerId)
    focusGrid()
    let ids = selection
    if (event.shiftKey) {
      ids = toggleSelection(ids, note.id)
      setSelectedIds(ids)
      if (!ids.includes(note.id)) return
    } else if (!ids.includes(note.id)) {
      ids = replaceSelection(ids, note.id)
      setSelectedIds(ids)
    }
    const target = new Set(ids)
    setDrag({ mode, ids: [...ids], base: notes.filter(item => target.has(item.id)).map(item => ({ ...item })), startX: event.clientX, startY: event.clientY })
  }

  const notePointerMove = (event: PointerEvent<HTMLElement>) => {
    if (!drag) return
    // 指针在编辑区外释放（或有合成事件）时兜底结束拖拽，避免松手后继续跟着鼠标走。
    if (event.buttons === 0) { setDrag(null); return }
    const rect = gridRect()
    if (!rect) return
    if (drag.mode === 'resize') {
      applyPatches(resizeNotes(drag.base, drag.ids, timeAt(rect, event.clientX) - timeAt(rect, drag.startX), window))
      return
    }
    applyPatches(moveNotes(drag.base, drag.ids, { time: timeAt(rect, event.clientX) - timeAt(rect, drag.startX), pitch: -Math.round((event.clientY - drag.startY) / rect.height * rowCount) }, window))
  }

  const noteContextMenu = (event: MouseEvent<HTMLElement>, note: Note) => {
    event.preventDefault()
    removeSelection(selection.includes(note.id) ? selection : [note.id])
  }

  const copySelection = () => { if (selection.length) setClipboard(copyNotes(notes, selection)) }

  const pasteAt = (items: Note[], offset: number) => {
    if (!track || !items.length) return
    const result = pasteNotes(notes, items, { offset, duration, snap, lowPitch: rows[rowCount - 1].pitch, highPitch: rows[0].pitch, makeIds: count => makeNoteIds(track.id, notes, count) })
    if (!result.ids.length) return
    write(result.notes)
    setSelectedIds(result.ids)
  }

  const pasteClipboard = () => { if (clipboard.length) pasteAt(clipboard, pasteOffsetFor(playhead, Math.min(...clipboard.map(item => item.start)), snap)) }
  const duplicateSelection = () => { if (selection.length) pasteAt(copyNotes(notes, selection), snap > 0 ? snap : FREE_STEP_SECONDS) }
  const quantizeSelection = () => applyPatches(quantizeNotes(notes, selection, window))
  /** 按行移动音高：普通轨就是半音，鼓组轨是上/下一个鼓件。delta 为正表示往上（音更高）。 */
  const moveSelectionRows = (delta: number) => {
    const target = new Set(selection)
    const patches: Note[] = []
    for (const note of notes) {
      if (!target.has(note.id)) continue
      const pitch = rows[Math.min(rowCount - 1, Math.max(0, rowIndexForPitch(rows, note.pitch) - delta))].pitch
      if (pitch !== note.pitch) patches.push({ ...note, pitch })
    }
    applyPatches(patches)
  }
  const setSelectionVelocity = (velocity: number) => applyPatches(setVelocity(notes, selection, velocity))
  const setNoteVelocity = (id: string, velocity: number) => applyPatches(setVelocity(notes, [id], velocity))
  const velocityAt = (clientY: number) => {
    const rect = velocityLaneRef.current?.getBoundingClientRect()
    return rect ? velocityFromLanePosition(clientY, rect.top, rect.height) : null
  }
  const velocityPointerDown = (event: PointerEvent<HTMLButtonElement>, note: Note) => {
    event.preventDefault()
    event.stopPropagation()
    capturePointer(event.currentTarget, event.pointerId)
    setSelectedIds([note.id])
    setVelocityDragId(note.id)
    const velocity = velocityAt(event.clientY)
    if (velocity !== null) setNoteVelocity(note.id, velocity)
  }
  const velocityPointerMove = (event: PointerEvent<HTMLButtonElement>, note: Note) => {
    if (velocityDragId !== note.id) return
    if (event.buttons === 0) { setVelocityDragId(null); return }
    const velocity = velocityAt(event.clientY)
    if (velocity !== null) setNoteVelocity(note.id, velocity)
  }
  const velocityKeyDown = (event: KeyboardEvent<HTMLButtonElement>, note: Note) => {
    const direction = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
    if (!direction) return
    event.preventDefault()
    event.stopPropagation()
    setSelectedIds([note.id])
    setNoteVelocity(note.id, note.velocity + direction * (event.shiftKey ? 10 : 1))
  }
  const patchSelection = (patch: Partial<Note>) => {
    const target = new Set(selection)
    const patches: Note[] = []
    for (const item of notes) {
      if (!target.has(item.id)) continue
      const next = { ...item, ...patch }
      if (next.pitch !== item.pitch || next.start !== item.start || next.duration !== item.duration || next.velocity !== item.velocity) patches.push(next)
    }
    applyPatches(patches)
  }

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const meta = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (meta && key === 'a') { event.preventDefault(); setSelectedIds(notes.map(item => item.id)); return }
    if (meta && key === 'c') { event.preventDefault(); copySelection(); return }
    if (meta && key === 'x') { event.preventDefault(); copySelection(); removeSelection(selection); return }
    if (meta && key === 'v') { event.preventDefault(); pasteClipboard(); return }
    if (meta && key === 'd') { event.preventDefault(); duplicateSelection(); return }
    if (event.key === 'Escape') { setSelectedIds([]); return }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeSelection(selection); return }
    const vertical = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
    const horizontal = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!vertical && !horizontal) return
    if (!selection.length) return
    event.preventDefault()
    if (vertical) moveSelectionRows(vertical * (event.shiftKey ? (drum ? 2 : 12) : 1))
    else applyPatches(nudgeNotes(notes, selection, { steps: horizontal * (event.shiftKey ? 4 : 1) }, window))
  }

  const activeCount = summary?.count ?? 0
  const velocityPoints = notes.map(note => `${((note.start + note.duration / 2) / duration * 100).toFixed(3)},${127 - note.velocity}`).join(' ')
  return <section className="piano-roll-panel">
    <div className="paneltitle">
      <span>PIANO ROLL</span>
      <span>DAW EDITOR · CLICK ADD · DRAG MOVE · SHIFT SELECT · MARQUEE</span>
    </div>
    <div className="piano-roll-toolbar">
      <select aria-label="编辑 MIDI 轨道" value={track?.id ?? ''} onChange={event => { onTrackChange(event.target.value); setSelectedIds([]) }}>{midiTracks.map(item => <option key={item.id} value={item.id}>{item.name} · {item.instrument}</option>)}</select>
      <label className="quantize-control">
        <span>吸附</span>
        <select aria-label="钢琴卷帘吸附网格" value={snapChoice} onChange={event => setSnapChoice(event.target.value as SnapChoice)}>{SNAP_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
      </label>
      <div className="roll-actions">
        <button className="roll-action" onClick={copySelection} disabled={!activeCount} title="复制选中音符（Ctrl/Cmd + C）">复制</button>
        <button className="roll-action" onClick={pasteClipboard} disabled={!clipboard.length} title="粘贴到播放头（Ctrl/Cmd + V）">粘贴</button>
        <button className="roll-action" onClick={duplicateSelection} disabled={!activeCount} title="原位错开一格复制（Ctrl/Cmd + D）">再制</button>
        <button className="roll-action" onClick={quantizeSelection} disabled={!activeCount || snap <= 0} title="把选中音符吸附到当前网格">量化</button>
        <button className="roll-action" onClick={() => setSelectedIds(notes.map(item => item.id))} disabled={!notes.length}>全选</button>
        <button className="roll-action" onClick={() => removeSelection(selection)} disabled={!activeCount}>删除</button>
        <button className="roll-action" onClick={() => { write([]); setSelectedIds([]) }} disabled={!notes.length}>清空</button>
      </div>
    </div>
    <div className="roll-status">
      <span>网格 {snap > 0 ? `${snap.toFixed(2)}s` : '自由'} · {drum ? `${rowCount} 个鼓件` : `音域 ${pitchName(rows[rowCount - 1].pitch)}–${pitchName(rows[0].pitch)}`} · {notes.length} 个音符</span>
      <span>{activeCount ? `已选 ${activeCount} 个 · 方向键微调 · Shift + 方向键 = 4 格 / ${drum ? '两个鼓件' : '八度'}` : '点击空白新增 · 拖动框选 · Shift + 点击加选'}</span>
    </div>
    <div className="piano-roll">
      <div className="piano-keys">{rows.map(row => <span key={row.pitch} className={row.black ? 'black-key' : ''}>{row.label}</span>)}</div>
      <div
        ref={gridRef}
        className="roll-grid"
        tabIndex={0}
        role="application"
        aria-label="钢琴卷帘编辑器"
        onPointerDown={gridPointerDown}
        onPointerMove={gridPointerMove}
        onPointerUp={gridPointerUp}
        onPointerCancel={() => setMarquee(null)}
        onKeyDown={keyDown}
      >
        {Array.from({ length: rowCount }, (_, index) => <i className={`roll-row${rows[index].black ? ' black-key' : ''}`} key={index} style={{ top: `${index / rowCount * 100}%`, height: `${100 / rowCount}%` }} />)}
        {Array.from({ length: Math.floor(duration / (snap || beat / 4)) + 1 }, (_, index) => <i className={`roll-beat ${index % 2 === 0 ? 'strong' : ''}`} key={index} style={{ left: `${index * (snap || beat / 4) / duration * 100}%` }} />)}
        {notes.map(note => <button
          key={note.id}
          className={`roll-note ${selection.includes(note.id) ? 'selected' : ''}`}
          title={`${noteLabel(track, note.pitch)} · ${note.start.toFixed(2)}s · ${note.duration.toFixed(2)}s · 力度 ${note.velocity}`}
          style={{ left: `${note.start / duration * 100}%`, top: `${rowIndexForPitch(rows, note.pitch) / rowCount * 100}%`, width: `${Math.max(.8, note.duration / duration * 100)}%`, height: `${Math.max(2.5, 100 / rowCount - .8)}%`, background: track?.color }}
          onPointerDown={event => notePointerDown(event, note, 'move')}
          onPointerMove={notePointerMove}
          onPointerUp={() => setDrag(null)}
          onPointerCancel={() => setDrag(null)}
          onContextMenu={event => noteContextMenu(event, note)}
        >
          <span className="roll-note-label">{noteLabel(track, note.pitch)}</span>
          <i className="roll-resize" onPointerDown={event => notePointerDown(event, note, 'resize')} />
        </button>)}
        {marquee?.moved ? <span className="roll-marquee" style={{ left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1), width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0) }} /> : null}
      </div>
      <div className="velocity-label"><strong>力度走势</strong><span>127</span><span>64</span><span>1</span></div>
      <div className="velocity-lane" aria-label="音符力度走势">
        <div ref={velocityLaneRef} className="velocity-plot">
          <i className="velocity-guide top" /><i className="velocity-guide middle" /><i className="velocity-guide bottom" />
          <svg className="velocity-curve" viewBox="0 0 100 126" preserveAspectRatio="none" aria-hidden="true">
            <polyline points={velocityPoints} style={{ stroke: track?.color }} />
          </svg>
          {notes.map(note => <button
            key={note.id}
            type="button"
            className={`velocity-bar ${selection.includes(note.id) ? 'selected' : ''}`}
            aria-label={`${noteLabel(track, note.pitch)} 力度 ${note.velocity}`}
            aria-valuemin={1}
            aria-valuemax={127}
            aria-valuenow={note.velocity}
            role="slider"
            title={`${noteLabel(track, note.pitch)} · 力度 ${note.velocity} · 上下拖动调节`}
            style={{ left: `${(note.start + note.duration / 2) / duration * 100}%`, width: `${Math.max(.9, note.duration / duration * 100)}%`, height: `${note.velocity / 127 * 100}%`, background: track?.color }}
            onPointerDown={event => velocityPointerDown(event, note)}
            onPointerMove={event => velocityPointerMove(event, note)}
            onPointerUp={() => setVelocityDragId(null)}
            onPointerCancel={() => setVelocityDragId(null)}
            onKeyDown={event => velocityKeyDown(event, note)}
          ><span>{note.velocity}</span></button>)}
        </div>
        <p>上下拖动力度柱，调整每个音符的音量走向；试听、音频渲染与 MIDI 导出同步更新。</p>
      </div>
    </div>
    <div className="note-inspector">
      <div>
        <small>{activeCount > 1 ? 'MULTI SELECTION' : 'SELECTED NOTE'}</small>
        <strong>{activeCount > 1 ? `${activeCount} 个音符` : soleNote ? noteLabel(track, soleNote.pitch) : '未选择'}</strong>
      </div>
      {activeCount > 1 ? <div>
        <small>音高范围 / 时间范围</small>
        <strong>{noteLabel(track, summary!.lowPitch)}–{noteLabel(track, summary!.highPitch)} · {summary!.minStart.toFixed(2)}–{summary!.maxEnd.toFixed(2)}s</strong>
      </div> : <label>音高{drum
        ? <select aria-label="选中音符音高" value={snapPitchToDrum(soleNote?.pitch ?? rows[0].pitch)} disabled={!soleNote} onChange={event => patchSelection({ pitch: Number(event.target.value) })}>{rows.map(row => <option key={row.pitch} value={row.pitch}>{row.label}</option>)}</select>
        : <input aria-label="选中音符音高" type="number" min={rows[rowCount - 1].pitch} max={rows[0].pitch} value={soleNote?.pitch ?? 60} disabled={!soleNote} onChange={event => patchSelection({ pitch: Math.round(Number(event.target.value)) })} />}</label>}
      {activeCount > 1 ? <div className="roll-nudge-cell">
        <small>{drum ? '移动鼓件（行）' : '移调（半音）'}</small>
        <span className="roll-nudge">
          <button className="roll-action" title={drum ? '往下 2 个鼓件' : '往下八度'} onClick={() => moveSelectionRows(drum ? -2 : -12)}>{drum ? '−2' : '−12'}</button>
          <button className="roll-action" title={drum ? '往下一个鼓件' : '往下半音'} onClick={() => moveSelectionRows(-1)}>−1</button>
          <button className="roll-action" title={drum ? '往上一个鼓件' : '往上半音'} onClick={() => moveSelectionRows(1)}>+1</button>
          <button className="roll-action" title={drum ? '往上 2 个鼓件' : '往上八度'} onClick={() => moveSelectionRows(drum ? 2 : 12)}>{drum ? '+2' : '+12'}</button>
        </span>
      </div> : <label>起点(s)<input aria-label="选中音符起点" type="number" min="0" max={duration} step="0.01" value={soleNote?.start.toFixed(2) ?? '0.00'} disabled={!soleNote} onChange={event => patchSelection({ start: snapTime(Number(event.target.value), snap, duration) })} /></label>}
      {activeCount > 1 ? <label>力度<input aria-label="选中音符力度" type="number" min="1" max="127" value={summary!.minVelocity} onChange={event => setSelectionVelocity(Number(event.target.value))} /></label> : <label>时长(s)<input aria-label="选中音符时长" type="number" min={Math.max(MIN_NOTE_DURATION, snap).toFixed(2)} max={duration} step="0.01" value={soleNote?.duration.toFixed(2) ?? MIN_NOTE_DURATION.toFixed(2)} disabled={!soleNote} onChange={event => patchSelection({ duration: snapDuration(Number(event.target.value), soleNote?.start ?? 0, snap, duration) })} /></label>}
      {activeCount > 1 ? null : <label>力度<input aria-label="选中音符力度" type="number" min="1" max="127" value={soleNote?.velocity ?? 90} disabled={!soleNote} onChange={event => setSelectionVelocity(Number(event.target.value))} /></label>}
      <div className="roll-inspector-actions">
        <button className="roll-action" onClick={quantizeSelection} disabled={!activeCount || snap <= 0}>量化选中</button>
        <button className="secondary" onClick={() => removeSelection(selection)} disabled={!activeCount}>删除选中</button>
      </div>
    </div>
    <p className="hint">{drum ? '鼓组轨：纵向每一行是一件鼓，方向键 / 上下拖动直接换鼓件，音高自动吸附到最近的鼓件。' : ''}点击空白新增；拖动音符改变时间和音高，拖右下角改变时长；拖动空白框选、Shift + 点击加选；方向键微调（Shift 为 4 格 / 八度）；Ctrl/Cmd + C/V/D 复制、粘贴到播放头（播放头靠前时错开一格）、再制；Ctrl/Cmd + A 全选；Delete 删除；右键删除。下方力度走势可上下拖动，变化会立即写回 Project JSON 并进入试听与导出。</p>
  </section>
}
