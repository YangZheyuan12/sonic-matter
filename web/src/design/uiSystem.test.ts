import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const css = readFileSync(new URL('../concept-ui.css', import.meta.url), 'utf8')
const baseCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8')
const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
const pianoRoll = readFileSync(new URL('../studio/PianoRoll.tsx', import.meta.url), 'utf8')
const header = readFileSync(new URL('../app/WorkflowHeader.tsx', import.meta.url), 'utf8')
const refresh = css.split('2026 interface refresh:')[1] ?? ''

test('界面使用统一的可读字号与控件变量', () => {
  for (const token of ['--font-sans', '--type-caption', '--type-label', '--type-body', '--type-title', '--type-page', '--control-height']) {
    assert.match(css, new RegExp(`${token}:`))
  }
  assert.match(refresh, /\.app p\{font-size:var\(--type-body\)\}/)
  assert.match(refresh, /\.app button,.app input,.app select,.app textarea\{font-size:var\(--type-label\)\}/)
  assert.match(css, /--type-caption:\.875rem/)
  assert.match(css, /--type-label:1rem/)
  assert.match(css, /--type-body:1\.0625rem/)
  assert.match(refresh, /:root\[data-font-size="compact"\]\{font-size:16px\}/)
  assert.match(baseCss, /:root\[data-font-size="default"\]\{font-size:17px\}/)
  assert.match(baseCss, /:root\[data-font-size="large"\]\{font-size:19px\}/)
  assert.match(refresh, /\.app span,\.app label,\.app time,\.app output,\.app code,\.app dt,\.app dd\{font-size:var\(--type-caption\)\}/)
  assert.match(refresh, /\.app strong,\.app b\{font-size:var\(--type-label\)\}/)
})

test('顶部导航使用语义文本、清晰选中态和移动端滚动布局', () => {
  assert.match(header, /<i aria-hidden="true" \/><span>\{item\.label\}<\/span>/)
  assert.match(refresh, /\.workflow-nav button\.active:after/)
  assert.match(refresh, /\.workflow-nav\{grid-column:1\/-1;grid-row:2;justify-content:flex-start;overflow-x:auto/)
})

test('主页面标题使用约定文案、无句号并留出舒展的上下间距', () => {
  assert.match(app, /<h1>为游戏赋予<em>音乐<\/em><\/h1>/)
  assert.match(app, /定义游戏的<em>声音起点<\/em>/)
  assert.match(app, /将情绪化为<em>可调参数<\/em>/)
  assert.match(app, /把声音雕刻成<em>可用素材<\/em>/)
  for (const oldTitle of ['声音的形状。', '声音起点。', '可听见的参数。', '可用素材。']) {
    assert.doesNotMatch(app, new RegExp(`<em>${oldTitle}<\\/em>`))
  }
  assert.match(refresh, /\.concept-intro>div:first-child>small\{display:block;margin-bottom:18px\}/)
  assert.match(refresh, /\.concept-intro h1\{font-size:var\(--type-page\);margin:0 0 20px\}/)
  assert.match(refresh, /\.home-copy>small\{display:block;margin-bottom:18px\}/)
  assert.match(refresh, /\.home-copy h1\{font-size:clamp\(3\.5rem,5\.6vw,4\.75rem\);margin:0 0 30px\}/)
})

test('音乐工作室使用自适应三栏工作台与真实的 Agent 区域标题', () => {
  assert.match(app, /className="project-rail-header"/)
  assert.match(app, /className="inspector-heading"/)
  assert.match(app, /className="inspector-mode-strip"/)
  assert.match(app, /className="studio-status"/)
  assert.match(app, /AI 编排助手/)
  assert.doesNotMatch(app, /className="inspector-tabs"/)
  assert.match(refresh, /\.studio-shell\{[\s\S]*height:auto;[\s\S]*max-height:none;[\s\S]*grid-template-rows:72px minmax\(420px,auto\) auto/)
  assert.match(css, /\.studio-piano \.piano-roll\{height:720px/)
  assert.match(pianoRoll, /className="velocity-lane"/)
  assert.match(refresh, /\.studio-workspace>\.cloud-bar>\.setting-row\{min-height:56px/)
  assert.match(refresh, /grid-template-areas:"tracks commandbar inspector" "tracks arrangement inspector" "tracks piano inspector"/)
  assert.match(refresh, /grid-template-areas:"tracks commandbar" "tracks arrangement" "tracks piano" "inspector inspector"/)
  assert.match(refresh, /grid-template-areas:"tracks" "commandbar" "arrangement" "piano" "inspector"/)
})

test('音效实验室提供可即时试听并加入工程的极简合成器', () => {
  for (const className of ['synth-layout', 'synth-presets', 'waveform-picker', 'synth-wave', 'synth-controls']) {
    assert.match(app, new RegExp(`className="${className}`))
    assert.match(css, new RegExp(`\\.${className}`))
  }
  for (const label of ['基础波形', '音高走势', '音量起势', '颗粒感', '明暗', '空间感', '加入当前工程']) {
    assert.match(app, new RegExp(label))
  }
  assert.match(app, /soundPlanMixer\(mixer\)/)
  assert.match(app, /add\('synth'\)/)
  assert.match(refresh, /\.synth-layout\{grid-template-columns:1fr\}/)
})
