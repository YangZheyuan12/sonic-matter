import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readRepositoryFile = relativePath => readFile(path.join(repositoryRoot, relativePath), 'utf8')

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const [manifestSource, readme, workflow] = await Promise.all([
  readRepositoryFile('docs/agent/evidence-version.json'),
  readRepositoryFile('README.md'),
  readRepositoryFile('.github/workflows/ci.yml'),
])
const manifest = JSON.parse(manifestSource)
const metadata = JSON.parse(await readRepositoryFile(manifest.demo.metadataPath))
const videoPath = path.join(repositoryRoot, manifest.demo.path)
const [video, videoInfo] = await Promise.all([readFile(videoPath), stat(videoPath)])

assert(manifest.schemaVersion === 1, '证据版本清单 schemaVersion 必须为 1。')
assert(/^agent-evidence-v\d+$/.test(manifest.version), '证据版本必须使用 agent-evidence-vN 格式。')
assert(readme.includes(`证据版本：\`${manifest.version}\``), 'README 没有指向当前证据版本。')
assert(readme.includes(`branch=${manifest.branch}`), 'README 的 CI 徽章没有指向证据分支。')
assert(workflow.includes(`EVIDENCE_VERSION: ${manifest.version}`), 'CI 没有声明当前证据版本。')
assert(metadata.evidenceVersion === manifest.version, 'Demo 元数据与证据版本不一致。')
assert(metadata.schemaVersion === 2, 'Demo 元数据 schemaVersion 必须为 2。')
assert(metadata.durationSeconds === manifest.demo.durationSeconds, 'Demo 时长与证据版本清单不一致。')
assert(metadata.generatedBy === 'npm run demo:agent', 'Demo 元数据缺少可复现命令。')
assert(metadata.recordingMode === 'deterministic-browser-canvas', 'Demo 必须声明可复现的浏览器录制模式。')
assert(metadata.width === 960 && metadata.height === 540, 'Demo 分辨率必须为 960×540。')
assert(metadata.framesPerSecond === 8, 'Demo 帧率声明必须为 8 FPS。')
assert(metadata.hasAudio === false, '当前 Demo 应明确声明为无音轨版本。')
assert(metadata.bytes === videoInfo.size, 'Demo 元数据记录的字节数与视频不一致。')
assert(metadata.sha256 === createHash('sha256').update(video).digest('hex'), 'Demo SHA-256 与视频不一致。')
assert(JSON.stringify(metadata.workflow) === JSON.stringify(['需求解析', 'Agent 修改', '验收失败', '自动修订', '人工批准']), 'Demo 工作流阶段不完整或顺序错误。')
assert(videoInfo.size > 10_000, 'Demo 视频文件过小。')
assert(video.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), 'Demo 不是有效的 WebM 文件。')

console.log(`证据版本一致：${manifest.version}（README / CI / Demo）`)
