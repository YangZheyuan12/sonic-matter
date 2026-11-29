import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Project } from '../project/model.ts'
import {
  canConfirmRequirements,
  confirmedConstraints,
  parseAgentRequirements,
  requirementSourceLabels,
  type ParsedAgentRequirement,
} from './requirements.ts'

const project = { title: '测试工程' } as Project
const requirement = (blocking = false): ParsedAgentRequirement => ({
  schemaVersion: 1,
  instruction: '加入大提琴',
  parserSource: 'local',
  constraints: [{
    constraint: { id: 'req-required-instrument-01', type: 'required_instrument', instrument: 'Cello' },
    source: 'local_fallback',
    sourceText: '加入大提琴',
    confidence: 'exact',
    editable: true,
    requiresConfirmation: true,
  }],
  preferences: [],
  warnings: [],
  blockingIssues: blocking ? [{
    code: 'instrument_required_and_forbidden',
    message: '同一乐器不能同时设为必需和禁止。',
    relatedConstraintIds: ['req-required-instrument-01'],
  }] : [],
  requiresConfirmation: true,
})

test('要求解析 API 通过统一客户端发送工程、配置和写保护头', async () => {
  const original = globalThis.fetch
  let call: { url: string; init: RequestInit } | undefined
  globalThis.fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    call = { url: String(url), init }
    return new Response(JSON.stringify(requirement()), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  try {
    const parsed = await parseAgentRequirements({
      instruction: '加入大提琴',
      project,
      agent: { model: 'test-model', protocol: 'responses' },
    })
    assert.equal(parsed.instruction, '加入大提琴')
    assert.equal(call?.url, '/api/agent/requirements/parse')
    assert.equal(call?.init.method, 'POST')
    assert.equal(new Headers(call?.init.headers).get('X-Sonic-Auth'), '1')
    const body = JSON.parse(String(call?.init.body)) as Record<string, unknown>
    assert.equal(body.instruction, '加入大提琴')
    assert.deepEqual(body.project, project)
    assert.deepEqual(body.agent, { model: 'test-model', protocol: 'responses' })
  } finally {
    globalThis.fetch = original
  }
})

test('只有无阻塞冲突的解析结果可以确认，确认时只提取硬约束', () => {
  const ready = requirement()
  assert.equal(canConfirmRequirements(ready), true)
  assert.equal(canConfirmRequirements(requirement(true)), false)
  assert.deepEqual(confirmedConstraints(ready), [
    { id: 'req-required-instrument-01', type: 'required_instrument', instrument: 'Cello' },
  ])
  assert.equal(requirementSourceLabels.model_inferred, '模型推断')
  assert.equal(requirementSourceLabels.system_default, '系统边界')
})
