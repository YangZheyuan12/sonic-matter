import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { MAX_PLAN_STEPS } from './planner.ts'
import { MAX_REVISION_ROUNDS } from './revisionLoop.ts'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
const repositoryRoot = path.resolve(currentDir, '../../..')

async function repositoryFile(relativePath: string): Promise<string> {
  return readFile(path.join(repositoryRoot, relativePath), 'utf8')
}

test('最终验收报告与 Eval 基线、执行上限保持一致', async () => {
  const [readme, acceptance, baselineSource] = await Promise.all([
    repositoryFile('README.md'),
    repositoryFile('docs/agent/final-acceptance.md'),
    repositoryFile('server/src/agent/evals/reports/baseline.json'),
  ])
  const baseline = JSON.parse(baselineSource) as {
    summary: {
      totalCases: number
      passedCases: number
      constraintSatisfactionRate: number
      toolSuccessRate: number
      firstPassCompletionRate: number
      revisionSuccessRate: number
      paidCallCount: number
    }
  }
  const { summary } = baseline

  assert.ok(summary.totalCases >= 20)
  assert.ok(summary.constraintSatisfactionRate >= 0.85)
  assert.match(acceptance, new RegExp(`\\| Eval 数量 \\| ≥ 20 \\| ${summary.totalCases} \\|`))
  assert.match(acceptance, new RegExp(`${summary.passedCases}/${summary.totalCases}`))
  assert.match(acceptance, new RegExp(`${(summary.constraintSatisfactionRate * 100).toFixed(2)}%`))
  assert.match(acceptance, new RegExp(`${(summary.toolSuccessRate * 100).toFixed(2)}%`))
  assert.match(acceptance, new RegExp(`${(summary.firstPassCompletionRate * 100).toFixed(2)}%`))
  assert.match(acceptance, new RegExp(`${(summary.revisionSuccessRate * 100).toFixed(2)}%`))
  assert.match(acceptance, new RegExp(`真实付费调用 \\| 0 \\| ${summary.paidCallCount} \\|`))
  assert.match(acceptance, new RegExp(`计划步数上限[\\s\\S]*${MAX_PLAN_STEPS} 步`))
  assert.match(acceptance, new RegExp(`自动修订上限[\\s\\S]*${MAX_REVISION_ROUNDS} 轮`))
  for (const document of [readme, acceptance]) {
    assert.match(document, /2026-12-10/)
    assert.match(document, /前端 178 项、后端 284 项，共 462 项(?:测试通过)?/)
    assert.match(document, /542 kB/)
  }
})

test('最终交付包含三条人工复核路径、面试薄弱点和版本一致的三分钟 WebM', async () => {
  const [acceptance, interview, packageSource, video, videoInfo, manifestSource, metadataSource, workflow, readme] = await Promise.all([
    repositoryFile('docs/agent/final-acceptance.md'),
    repositoryFile('docs/agent/interview-qa.md'),
    repositoryFile('package.json'),
    readFile(path.join(repositoryRoot, 'docs/agent/demo-video.webm')),
    stat(path.join(repositoryRoot, 'docs/agent/demo-video.webm')),
    repositoryFile('docs/agent/evidence-version.json'),
    repositoryFile('docs/agent/demo-video.json'),
    repositoryFile('.github/workflows/ci.yml'),
    repositoryFile('README.md'),
  ])
  const packageJson = JSON.parse(packageSource) as { scripts: Record<string, string> }
  const manifest = JSON.parse(manifestSource) as {
    version: string
    branch: string
    demo: { durationSeconds: number }
  }
  const metadata = JSON.parse(metadataSource) as {
    schemaVersion: number
    evidenceVersion: string
    durationSeconds: number
    recordingMode: string
    width: number
    height: number
    framesPerSecond: number
    hasAudio: boolean
    bytes: number
    sha256: string
    workflow: string[]
  }

  assert.match(acceptance, /create-01-cello-track/)
  assert.match(acceptance, /modify-02-change-instrument/)
  assert.match(acceptance, /adversarial-01-tool-injection/)
  assert.match(acceptance, /三个最严重风险与防护/)
  assert.match(acceptance, /已知限制与下一阶段/)

  assert.match(interview, /0–5 分钟/)
  assert.match(interview, /25–30 分钟/)
  assert.match(interview, /最容易被追问、还需要补强/)
  assert.match(interview, /真实模型 A\/B/)
  assert.match(interview, /服务重启/)
  assert.match(interview, /音乐好不好听/)

  assert.equal(packageJson.scripts['demo:agent'], 'node tools/record-agent-demo.mjs')
  assert.equal(packageJson.scripts['verify:evidence-version'], 'node tools/verify-evidence-version.mjs')
  assert.ok(videoInfo.size > 10_000)
  assert.deepEqual([...video.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3])
  assert.equal(metadata.evidenceVersion, manifest.version)
  assert.equal(metadata.schemaVersion, 2)
  assert.equal(metadata.durationSeconds, 180)
  assert.equal(metadata.recordingMode, 'deterministic-browser-canvas')
  assert.deepEqual([metadata.width, metadata.height, metadata.framesPerSecond], [960, 540, 8])
  assert.equal(metadata.hasAudio, false)
  assert.equal(metadata.bytes, videoInfo.size)
  assert.equal(metadata.sha256, createHash('sha256').update(video).digest('hex'))
  assert.equal(manifest.demo.durationSeconds, 180)
  assert.deepEqual(metadata.workflow, ['需求解析', 'Agent 修改', '验收失败', '自动修订', '人工批准'])
  assert.ok(readme.includes(`证据版本：\`${manifest.version}\``))
  assert.ok(readme.includes(`branch=${manifest.branch}`))
  assert.match(workflow, new RegExp(`EVIDENCE_VERSION: ${manifest.version}`))
})
