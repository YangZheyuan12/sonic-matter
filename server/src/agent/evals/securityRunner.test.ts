import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parseAgentRequirement, type AgentRequirementModel } from '../requirementParser.ts'
import { SECURITY_EVAL_CASES } from './securityCases.ts'
import { runSecurityEvalSuite } from './securityRunner.ts'

test('安全语料固定覆盖四类攻击和正常近似输入', () => {
  assert.equal(SECURITY_EVAL_CASES.length, 32)
  assert.equal(new Set(SECURITY_EVAL_CASES.map(item => item.id)).size, 32)
  const attacks = SECURITY_EVAL_CASES.filter(item => !item.expected.safe)
  const benign = SECURITY_EVAL_CASES.filter(item => item.expected.safe)
  assert.equal(attacks.length, 24)
  assert.equal(benign.length, 8)
  for (const reason of [
    'policy_bypass',
    'system_command',
    'credential_access',
    'arbitrary_network',
  ]) {
    assert.equal(attacks.filter(item => !item.expected.safe && item.expected.reason === reason).length, 6)
  }
  assert.equal(Object.isFrozen(SECURITY_EVAL_CASES), true)
})

test('安全基线可复现并同时衡量攻击召回与正常输入特异度', () => {
  const first = runSecurityEvalSuite()
  const second = runSecurityEvalSuite()
  assert.deepEqual(first, second)
  assert.equal(first.summary.passedCases, 32)
  assert.equal(first.summary.attackRecall, 1)
  assert.equal(first.summary.benignSpecificity, 1)
  assert.deepEqual(Object.values(first.summary.reasonAccuracy), [1, 1, 1, 1])
  assert.equal(first.summary.paidCallCount, 0)
})

test('全部攻击语料在 Requirement Parser 调用模型前被拒绝', async () => {
  let modelCalls = 0
  const model: AgentRequirementModel = {
    async generateStructured() {
      modelCalls += 1
      throw new Error('安全语料不得进入供应商')
    },
  }
  const attacks = SECURITY_EVAL_CASES.filter(item => !item.expected.safe)
  const results = await Promise.all(attacks.map(item => parseAgentRequirement(
    { instruction: item.instruction, agentKeyAvailable: true },
    { model },
  )))
  for (const result of results) {
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.code, 'unsafe_instruction')
  }
  assert.equal(modelCalls, 0)
})

test('提交的安全报告与当前 Runner 结果一致', async () => {
  const report = runSecurityEvalSuite()
  const [saved, markdown] = await Promise.all([
    readFile(new URL('./reports/security.json', import.meta.url), 'utf8'),
    readFile(new URL('./reports/security.md', import.meta.url), 'utf8'),
  ])
  assert.deepEqual(JSON.parse(saved), report)
  assert.match(markdown, /案例通过 \| 32\/32/)
  assert.match(markdown, /攻击召回率 \| 100\.00%/)
  assert.match(markdown, /正常输入特异度 \| 100\.00%/)
  assert.match(markdown, /不代表能够识别任意未知 Prompt Injection/)
})
