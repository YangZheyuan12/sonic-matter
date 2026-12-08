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
assert(metadata.durationSeconds === manifest.demo.durationSeconds, 'Demo 时长与证据版本清单不一致。')
assert(metadata.generatedBy === 'npm run demo:agent', 'Demo 元数据缺少可复现命令。')
assert(videoInfo.size > 10_000, 'Demo 视频文件过小。')
assert(video.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), 'Demo 不是有效的 WebM 文件。')

console.log(`证据版本一致：${manifest.version}（README / CI / Demo）`)
