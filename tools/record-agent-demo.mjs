import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(await readFile(path.join(repositoryRoot, 'docs', 'agent', 'evidence-version.json'), 'utf8'))
const outputPath = path.join(repositoryRoot, manifest.demo.path)
const metadataPath = path.join(repositoryRoot, manifest.demo.metadataPath)
const durationMs = manifest.demo.durationSeconds * 1000
const demoMetadata = {
  schemaVersion: 2,
  evidenceVersion: manifest.version,
  durationSeconds: manifest.demo.durationSeconds,
  format: 'video/webm',
  recordingMode: 'deterministic-browser-canvas',
  width: 960,
  height: 540,
  framesPerSecond: 8,
  hasAudio: false,
  generatedBy: 'npm run demo:agent',
  workflow: ['需求解析', 'Agent 修改', '验收失败', '自动修订', '人工批准'],
}

const chromeCandidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean)

async function findChrome() {
  for (const candidate of chromeCandidates) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // Try the next platform-specific location.
    }
  }
  throw new Error('未找到 Chrome。可通过 CHROME_PATH 指定浏览器路径。')
}

function pageHtml() {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>Audio Director Agent Demo</title>
<style>html,body{margin:0;background:#070b16;color:#eef2ff;font-family:Arial,"Microsoft YaHei",sans-serif;display:grid;place-items:center;height:100%}canvas{width:960px;height:540px;box-shadow:0 24px 80px #0008}</style>
<canvas id="demo" width="960" height="540"></canvas>
<script>
const canvas=document.querySelector('#demo');const c=canvas.getContext('2d');
const DURATION=${durationMs};const started=performance.now();
const scenes=[
  {from:0,to:20000,kicker:'SONIC / MATTER · ${manifest.version}',title:'Audio Director Agent 闭环',body:['需求解析 → Agent 修改 → 验收失败','自动修订 → 人工批准','结果始终是可继续编辑的音乐工程'],accent:'#7dd3fc'},
  {from:20000,to:50000,kicker:'01 需求解析',title:'把主旋律改成大提琴',body:['硬约束：instrument = Cello','硬约束：duration = 10s','偏好：降低音符密度','✓ 用户确认要求快照'],accent:'#a78bfa'},
  {from:50000,to:80000,kicker:'02 AGENT 修改',title:'Planner 只调用白名单工具',body:['源工程：3 条轨道 · 主旋律 Piano','Tool Call 1：inspect_project','候选快照已创建','当前工程仍然保持不变'],accent:'#34d399'},
  {from:80000,to:110000,kicker:'03 验收失败',title:'Evaluator 拒绝不完整候选',body:['✕ instrument 仍是 Piano','✕ Cello 硬约束未满足','Trace 写入明确失败原因','状态：revising'],accent:'#fb7185'},
  {from:110000,to:140000,kicker:'04 自动修订',title:'根据失败原因做最小修复',body:['Tool Call 2：update_track','instrument：Piano → Cello','✓ 重新验收通过','2 次调用 · 1 次有界修订'],accent:'#fbbf24'},
  {from:140000,to:165000,kicker:'05 人工批准',title:'验证通过不等于自动写入',body:['Review：展示源工程 / 候选工程差异','● awaiting_approval','用户点击“批准并应用”','✓ 写入 History，可撤销'],accent:'#34d399'},
  {from:165000,to:DURATION,kicker:'06 可重复证据',title:'README · CI · Demo 同一版本',body:['20 / 20 固定离线案例通过','真实模型结果单独披露，不混入离线满分','复现：npm run verify'],accent:'#60a5fa'}
];
function rounded(x,y,w,h,r){c.beginPath();c.roundRect(x,y,w,h,r);c.fill()}
function text(value,x,y,size,color='#eef2ff',weight=500){c.fillStyle=color;c.font=weight+' '+size+'px Arial,"Microsoft YaHei",sans-serif';c.fillText(value,x,y)}
function draw(now){
 const elapsed=Math.min(DURATION,now-started);const scene=scenes.find(s=>elapsed>=s.from&&elapsed<s.to)||scenes.at(-1);
 const local=(elapsed-scene.from)/(scene.to-scene.from);const fade=Math.min(1,local*5,(1-local)*5+0.05);
 const g=c.createLinearGradient(0,0,960,540);g.addColorStop(0,'#07111f');g.addColorStop(1,'#140d25');c.fillStyle=g;c.fillRect(0,0,960,540);
 c.globalAlpha=.18;for(let i=0;i<28;i++){const x=(i*173+elapsed*.006)%1000-20;const y=(i*97)%560-10;c.fillStyle=i%3?'#7dd3fc':'#a78bfa';c.beginPath();c.arc(x,y,1+(i%3),0,Math.PI*2);c.fill()}
 c.globalAlpha=fade;c.fillStyle='#0f172acc';rounded(54,54,852,404,28);c.strokeStyle=scene.accent+'66';c.lineWidth=2;c.strokeRect(55,55,850,402);
 c.fillStyle=scene.accent;rounded(86,91,96,5,3);text(scene.kicker,86,132,17,scene.accent,700);text(scene.title,86,194,34,'#f8fafc',700);
 scene.body.forEach((line,index)=>{c.fillStyle=index===scene.body.length-1?scene.accent:'#cbd5e1';rounded(86,235+index*49,10,10,5);text(line,112,248+index*49,21,index===scene.body.length-1?scene.accent:'#cbd5e1',500)});
 const progress=elapsed/DURATION;c.fillStyle='#1e293b';rounded(86,421,788,7,4);c.fillStyle=scene.accent;rounded(86,421,Math.max(8,788*progress),7,4);text(Math.floor(elapsed/60000)+':'+String(Math.floor(elapsed/1000)%60).padStart(2,'0')+' / 3:00',786,448,14,'#94a3b8',500);
 c.globalAlpha=1;if(elapsed<DURATION)requestAnimationFrame(draw)
}
requestAnimationFrame(draw);
const stream=canvas.captureStream(8);const mime=MediaRecorder.isTypeSupported('video/webm;codecs=vp9')?'video/webm;codecs=vp9':'video/webm';
const recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:260000});const chunks=[];
recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
recorder.onstop=async()=>{const blob=new Blob(chunks,{type:mime});const response=await fetch('/upload',{method:'POST',headers:{'content-type':'video/webm'},body:blob});document.title=response.ok?'录制完成':'录制失败'};
recorder.start(1000);setTimeout(()=>recorder.stop(),DURATION);
</script></html>`
}

const temporaryProfile = await mkdtemp(path.join(tmpdir(), 'sonic-agent-demo-'))
let resolveUpload
let rejectUpload
const uploaded = new Promise((resolve, reject) => {
  resolveUpload = resolve
  rejectUpload = reject
})

const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(pageHtml())
    return
  }
  if (request.method === 'POST' && request.url === '/upload') {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('error', rejectUpload)
    request.on('end', async () => {
      try {
        const video = Buffer.concat(chunks)
        if (video.length < 10_000 || !video.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) {
          throw new Error('Chrome 返回的内容不是有效的 WebM 视频。')
        }
        const metadata = {
          ...demoMetadata,
          bytes: video.length,
          sha256: createHash('sha256').update(video).digest('hex'),
        }
        await Promise.all([
          writeFile(outputPath, video),
          writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8'),
        ])
        response.writeHead(204).end()
        resolveUpload(video.length)
      } catch (error) {
        response.writeHead(500).end()
        rejectUpload(error)
      }
    })
    return
  }
  response.writeHead(404).end()
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
if (typeof address === 'string' || address === null) throw new Error('无法启动演示录制服务。')

const chrome = await findChrome()
const browser = spawn(chrome, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  `--user-data-dir=${temporaryProfile}`,
  `http://127.0.0.1:${address.port}/`,
], { stdio: 'ignore' })

let timeoutId
try {
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('演示视频录制超时。')), durationMs + 30_000)
  })
  const size = await Promise.race([uploaded, timeout])
  console.log(`演示视频已生成：${path.relative(repositoryRoot, outputPath)}（${size} bytes，3:00，${manifest.version}）`)
} finally {
  clearTimeout(timeoutId)
  browser.kill()
  await new Promise(resolve => server.close(resolve))
  const resolvedTemp = path.resolve(temporaryProfile)
  if (path.dirname(resolvedTemp) === path.resolve(tmpdir()) && path.basename(resolvedTemp).startsWith('sonic-agent-demo-')) {
    await rm(resolvedTemp, { recursive: true, force: true }).catch(() => undefined)
  }
}
