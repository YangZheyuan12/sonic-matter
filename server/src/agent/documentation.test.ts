import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  AGENT_EVAL_README_END,
  AGENT_EVAL_README_START,
} from './evals/report.ts'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
const repositoryRoot = path.resolve(currentDir, '../../..')

async function readRepositoryFile(relativePath: string): Promise<string> {
  return readFile(path.join(repositoryRoot, relativePath), 'utf8')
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
