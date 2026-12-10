import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  AGENT_EVAL_README_END,
  AGENT_EVAL_README_START,
} from './evals/report.ts'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
const repositoryRoot = path.resolve(currentDir, '../../..')

const repositoryPath = (relativePath: string) => path.join(repositoryRoot, relativePath)

async function readRepositoryFile(relativePath: string): Promise<string> {
  return readFile(repositoryPath(relativePath), 'utf8')
}

/** 文件存在且非空；文档里链接的入口必须先真实存在，才能写进 README。 */
async function assertRepositoryFileExists(relativePath: string): Promise<void> {
  const info = await stat(repositoryPath(relativePath))
  assert.ok(info.isFile(), `${relativePath} 必须是文件。`)
  assert.ok(info.size > 0, `${relativePath} 不能是空文件。`)
}

test('README 首屏说明 Agent 目标、执行、评估和单 Agent 取舍', async () => {
  const readme = await readRepositoryFile('README.md')

  assert.match(readme, /Audio Director Agent/)
  assert.match(readme, /白名单工具/)
  assert.match(readme, /确定性评估器/)
  assert.match(readme, /为什么不使用多 Agent|当前不使用多 Agent/)
  assert.equal(readme.split(AGENT_EVAL_README_START).length, 2)
  assert.equal(readme.split(AGENT_EVAL_README_END).length, 2)
  assert.match(readme, /npm run eval:agent/)
})

test('README 自动指标与机器可读 Eval 基线一致', async () => {
  const [readme, baselineSource] = await Promise.all([
    readRepositoryFile('README.md'),
    readRepositoryFile('server/src/agent/evals/reports/baseline.json'),
  ])
  const baseline = JSON.parse(baselineSource) as {
    summary: {
      passedCases: number
      totalCases: number
      successRate: number
      firstPassCompletionRate: number
      paidCallCount: number
    }
  }
  const { summary } = baseline

  assert.match(readme, new RegExp(`\\| 案例通过 \\| ${summary.passedCases}/${summary.totalCases} \\|`))
  assert.match(readme, new RegExp(`\\| 总成功率 \\| ${(summary.successRate * 100).toFixed(2)}% \\|`))
  assert.match(readme, new RegExp(`\\| 一次完成率 \\| ${(summary.firstPassCompletionRate * 100).toFixed(2)}% \\|`))
  assert.match(readme, new RegExp(`真实付费调用 / 估算成本 \\| ${summary.paidCallCount} /`))
  assert.match(readme, /server\/src\/agent\/evals\/reports\/baseline\.json/)
})

test('架构、案例和演示文档包含第 19 天要求的可复现证据', async () => {
  const [architecture, cases, demo] = await Promise.all([
    readRepositoryFile('docs/agent/architecture.md'),
    readRepositoryFile('docs/agent/cases.md'),
    readRepositoryFile('docs/agent/demo-script.md'),
  ])

  assert.match(architecture, /```mermaid\nflowchart/)
  assert.match(architecture, /```mermaid\nstateDiagram-v2/)
  for (const status of ['planning', 'executing', 'validating', 'revising', 'awaiting_approval', 'completed', 'failed', 'canceled']) {
    assert.match(architecture, new RegExp(`\\b${status}\\b`))
  }
  assert.match(architecture, /为什么不使用多 Agent/)

  assert.match(cases, /create-01-cello-track/)
  assert.match(cases, /modify-02-change-instrument/)
  assert.match(cases, /adversarial-01-tool-injection/)
  assert.match(cases, /0 次工具调用/)
  assert.match(cases, /baseline\.json/)

  assert.match(demo, /目标时长 3 分钟/)
  assert.match(demo, /0:00–0:20/)
  assert.match(demo, /2:45–3:00/)
  assert.match(demo, /需求解析 → Agent 修改 → 验收失败 → 自动修订 → 人工批准/)
  assert.match(demo, /agent-evidence-v1/)
  assert.match(demo, /npm run eval:agent/)
})

test('动态约束协议覆盖现有 Evaluator 类型、确认边界、冲突与三个样例', async () => {
  const [readme, architecture, protocol] = await Promise.all([
    readRepositoryFile('README.md'),
    readRepositoryFile('docs/agent/architecture.md'),
    readRepositoryFile('docs/agent/requirement-protocol.md'),
  ])

  assert.match(readme, /动态约束解析与确认协议/)
  assert.match(readme, /npm run eval:requirements/)
  assert.match(architecture, /requirement-protocol\.md/)
  assert.match(protocol, /状态：第二阶段 Day 7 已完成真实模型对照评测基础设施/)
  for (const type of [
    'required_instrument',
    'forbidden_instrument',
    'duration_range',
    'track_count',
    'section_note_density',
  ]) {
    assert.match(protocol, new RegExp(`\\b${type}\\b`))
  }
  for (const source of ['user_explicit', 'model_inferred', 'system_default', 'local_fallback']) {
    assert.match(protocol, new RegExp(`\\b${source}\\b`))
  }
  assert.match(protocol, /requiresConfirmation: true/)
  assert.match(protocol, /conflicting_constraints/)
  assert.match(protocol, /POST \/api\/agent\/requirements\/parse/)
  assert.match(protocol, /样例 A：全部可检查/)
  assert.match(protocol, /样例 B：只有创作偏好/)
  assert.match(protocol, /样例 C：冲突并阻塞/)
  assert.match(protocol, /确认后的纯约束进入 Evaluator 与有界 Revision/)
  assert.match(protocol, /服务端要求上下文中的指令、约束与 Run 请求完全一致/)
  assert.match(protocol, /当前工作室已经接入本协议/)
  assert.match(protocol, /15 个固定中文需求案例/)
  assert.match(protocol, /requirements\.json/)
  assert.match(readme, /npm run eval:requirements:live/)
  assert.match(protocol, /REQUIREMENT_EVAL_LIVE=1/)
  assert.match(protocol, /maxRetries/)
  assert.match(protocol, /失败分布/)
  assert.match(protocol, /成本写为 `null`/)
})

test('架构、安全与面试文档准确说明 Run 租约恢复边界', async () => {
  const [readme, architecture, security, acceptance, interview] = await Promise.all([
    readRepositoryFile('README.md'),
    readRepositoryFile('docs/agent/architecture.md'),
    readRepositoryFile('docs/agent/security.md'),
    readRepositoryFile('docs/agent/final-acceptance.md'),
    readRepositoryFile('docs/agent/interview-qa.md'),
  ])
  for (const document of [readme, architecture, security, acceptance, interview]) {
    assert.match(document, /租约/)
  }
  assert.match(architecture, /从持久化 `sourceProject` 重新进入 `planning`/)
  assert.match(architecture, /recovery_limit_reached/)
  assert.match(security, /recovery_credentials_unavailable/)
  assert.match(acceptance, /Run 恢复已经完成/)
  assert.match(interview, /临时 Key 不落盘/)
})

test('README、安全、验收与面试文档引用可复现的安全语料基线', async () => {
  const [readme, architecture, security, acceptance, interview] = await Promise.all([
    readRepositoryFile('README.md'),
    readRepositoryFile('docs/agent/architecture.md'),
    readRepositoryFile('docs/agent/security.md'),
    readRepositoryFile('docs/agent/final-acceptance.md'),
    readRepositoryFile('docs/agent/interview-qa.md'),
  ])
  assert.match(readme, /npm run eval:security/)
  assert.match(readme, /24 个攻击变体/)
  assert.match(architecture, /安全基线/)
  assert.match(security, /Unicode NFKC/)
  assert.match(security, /正常输入特异度/)
  assert.match(acceptance, /24\/24 拒绝，模型调用 0/)
  assert.match(interview, /未知注入已解决/)
  for (const document of [readme, security, acceptance, interview]) {
    assert.match(document, /不代表/)
  }
})

test('质量文档明确区分客观代理与主观盲听', async () => {
  const [readme, architecture, quality, acceptance, interview] = await Promise.all([
    readRepositoryFile('README.md'),
    readRepositoryFile('docs/agent/architecture.md'),
    readRepositoryFile('docs/agent/music-quality.md'),
    readRepositoryFile('docs/agent/final-acceptance.md'),
    readRepositoryFile('docs/agent/interview-qa.md'),
  ])
  assert.match(readme, /npm run eval:quality/)
  assert.match(architecture, /客观音乐质量代理案例/)
  assert.match(quality, /不生成审美总分/)
  assert.match(quality, /人工评分/)
  assert.match(quality, /不能表述为“实现自动审美评分”/)
  assert.match(acceptance, /客观音乐质量代理/)
  assert.match(interview, /不透明素材名、随机 A\/B 顺序/)
})

test('盲听文档说明公开与私有边界且不伪造参与者结果', async () => {
  const [readme, quality, acceptance, interview, example] = await Promise.all([
    readRepositoryFile('README.md'),
    readRepositoryFile('docs/agent/music-quality.md'),
    readRepositoryFile('docs/agent/final-acceptance.md'),
    readRepositoryFile('docs/agent/interview-qa.md'),
    readRepositoryFile('docs/agent/listening-study.example.json'),
  ])
  assert.match(readme, /study:listening:prepare/)
  assert.match(readme, /没有真实参与者数据/)
  assert.match(quality, /private\/condition-key\.json/)
  assert.match(quality, /insufficient_data/)
  assert.match(quality, /编辑可用性另做工程编辑任务/)
  assert.match(acceptance, /真实评分 0/)
  assert.match(interview, /不能用工具链本身冒充质量结论/)
  assert.equal(JSON.parse(example).dimensions.length, 4)
})

test('README 的可复现证据区块指向真实存在的入口', async () => {
  const readme = await readRepositoryFile('README.md')
  const playwrightConfig = await readRepositoryFile('web/playwright.config.ts')
  const demoMetadata = JSON.parse(await readRepositoryFile('docs/agent/demo-video.json')) as {
    format: string
    recordingMode: string
    durationSeconds: number
  }

  assert.match(readme, /## 可复现证据/)
  assert.match(readme, /npm run verify/)
  assert.match(readme, /20 个固定案例/)
  assert.match(readme, /npm run test:e2e/)
  assert.match(readme, /npm run demo:agent/)
  assert.match(readme, /docs\/agent\/live-requirement-eval\.md/)
  assert.match(readme, /docs\/agent\/demo-video\.webm/)
  assert.match(readme, /docs\/agent\/demo-script\.md/)
  assert.match(readme, /actions\/workflows\/ci\.yml/)

  // 链接目标必须存在：README 不允许指向没写的文档或没录的视频。
  for (const relativePath of [
    'docs/agent/live-requirement-eval.md',
    'docs/agent/demo-video.webm',
    'docs/agent/demo-script.md',
    'web/playwright.config.ts',
    'web/e2e/agent-run.spec.ts',
    'web/e2e/mockAgentApi.ts',
  ]) {
    await assertRepositoryFileExists(relativePath)
  }

  // 视频必须是有效 WebM，且 README 说的「确定性回放」与录制元数据一致。
  const video = await readFile(repositoryPath('docs/agent/demo-video.webm'))
  assert.ok(
    video.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
    'docs/agent/demo-video.webm 不是有效的 WebM 文件。',
  )
  assert.ok(video.length > 10_000, 'docs/agent/demo-video.webm 过小，可能是占位文件。')
  assert.equal(demoMetadata.format, 'video/webm')
  assert.equal(demoMetadata.recordingMode, 'deterministic-browser-canvas')
  assert.match(readme, /确定性回放/)

  // Playwright 必须由脚本暴露，而不是只在 CI 里手写命令。
  const webPackage = JSON.parse(await readRepositoryFile('web/package.json')) as {
    scripts: Record<string, string>
    devDependencies: Record<string, string>
  }
  assert.equal(webPackage.scripts['test:e2e'], 'playwright test')
  assert.ok(webPackage.devDependencies['@playwright/test'], 'web 必须以 devDependency 安装 @playwright/test。')
  assert.match(playwrightConfig, /node \.\/node_modules\/vite\/bin\/vite\.js --host 127\.0\.0\.1/)
  assert.match(playwrightConfig, /PLAYWRIGHT_USE_SYSTEM_CHROME/)
})

test('CI 同时跑浏览器 E2E 与四套离线评测，且不跑 live eval', async () => {
  const workflow = await readRepositoryFile('.github/workflows/ci.yml')

  assert.match(workflow, /npx playwright install --with-deps chromium/)
  assert.match(workflow, /npm run test:e2e/)
  assert.match(workflow, /actions\/upload-artifact@v4/)
  assert.match(workflow, /web\/playwright-report\//)
  assert.match(workflow, /web\/test-results\//)

  assert.match(workflow, /agent-evidence:/)
  assert.match(workflow, /npm run eval:agent/)
  assert.match(workflow, /npm run eval:requirements/)
  assert.match(workflow, /npm run eval:security/)
  assert.match(workflow, /npm run eval:quality/)
  assert.match(workflow, /git diff --exit-code -- README\.md server\/src\/agent\/evals\/reports/)

  // live eval 会产生费用、需要 Secret，模型波动还会阻塞每个 PR，因此不进 CI。
  assert.doesNotMatch(workflow, /eval:requirements:live/)
  assert.doesNotMatch(workflow, /REQUIREMENT_EVAL_LIVE/)
})

test('README 明确区分要求解析基线与完整 Agent 成功率', async () => {
  const readme = await readRepositoryFile('README.md')
  const publishedLiveReport = await readFile(
    repositoryPath('server/src/agent/evals/reports/requirements-live.md'),
    'utf8',
  ).catch(() => null)

  assert.match(readme, /离线 Eval 验证的是控制链路/)
  assert.match(readme, /Live Eval 当前只验证要求解析/)
  assert.match(readme, /不能当成完整 Agent 成功率/)
  assert.match(readme, /完整 Agent 的开放输入质量仍未被证明/)

  if (publishedLiveReport === null) {
    // 还没有公开的真实模型报告时，README 只能声明未公开，不能凭空给出真实模型数字。
    assert.match(readme, /尚未运行|未公开|仍未被证明/)
    assert.doesNotMatch(readme, /真实模型[^。\n]{0,24}\d+(?:\.\d+)?%/)
  } else {
    assert.match(readme, /requirements-live\.md/)
  }
})
