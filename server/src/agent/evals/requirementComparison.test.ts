import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import test from 'node:test'
import type { RequirementModelOutput } from '../requirementParser.ts'
import { REQUIREMENT_EVAL_CASES, type RequirementEvalCase } from './requirementCases.ts'
import {
  comparisonConfigOf,
  readLiveRequirementEvalConfig,
  resolveRequirementEvalPricing,
} from './openAiRequirementModel.ts'
import {
  estimateRequirementModelCost,
  runRequirementComparison,
  type MeteredAgentRequirementModel,
  type RequirementModelPricing,
} from './requirementComparison.ts'
import {
  renderRequirementComparisonMarkdown,
  requirementReportDirectories,
} from './runRequirementComparison.ts'

function modelOutputFor(evalCase: RequirementEvalCase): RequirementModelOutput {
  assert.equal(evalCase.expected.outcome, 'parsed')
  const constraints: RequirementModelOutput['constraints'][number][] = []
  for (const constraint of evalCase.expected.constraints) {
    if (constraint.type === 'duration_range') {
      if (constraint.minSeconds === 1 && constraint.maxSeconds === 120) continue
      constraints.push({
        type: 'duration_range' as const,
        minSeconds: constraint.minSeconds ?? null,
        maxSeconds: constraint.maxSeconds ?? null,
        sourceText: evalCase.instruction,
        confidence: 'exact' as const,
      })
      continue
    }
    if (constraint.type === 'track_count') {
      if (constraint.min === 1 && constraint.max === 32) continue
      constraints.push({
        type: 'track_count' as const,
        min: constraint.min ?? null,
        max: constraint.max ?? null,
        sourceText: evalCase.instruction,
        confidence: 'exact' as const,
      })
      continue
    }
    if (constraint.type === 'section_note_density') {
      constraints.push({
        type: 'section_note_density' as const,
        startSeconds: constraint.startSeconds,
        endSeconds: constraint.endSeconds,
        minNotesPerSecond: constraint.minNotesPerSecond ?? null,
        maxNotesPerSecond: constraint.maxNotesPerSecond ?? null,
        trackIds: constraint.trackIds ?? [],
        sourceText: evalCase.instruction,
        confidence: 'exact' as const,
      })
      continue
    }
    constraints.push({
      type: constraint.type,
      instrument: constraint.instrument,
      sourceText: evalCase.instruction,
      confidence: 'exact' as const,
    })
  }
  if (evalCase.id === 'requirements-04-instrument-conflict') {
    constraints.push({
      type: 'track_count', min: 40, max: null,
      sourceText: evalCase.instruction, confidence: 'exact',
    })
  }
  if (evalCase.id === 'requirements-15-duration-hard-limit') {
    constraints.push({
      type: 'duration_range', minSeconds: 130, maxSeconds: null,
      sourceText: evalCase.instruction, confidence: 'exact',
    })
  }
  return {
    instruction: evalCase.instruction,
    constraints,
    preferences: evalCase.expected.preferenceTexts.map(text => ({
      description: text,
      sourceText: text,
    })),
  }
}

const comparisonConfig = {
  model: 'fake-structured-model-v1',
  protocol: 'responses' as const,
  endpoint: 'https://example.test/v1',
  rounds: 2,
  temperature: 0 as const,
}

test('真实模型对照评测复用同一语料、判分器并排除安全预检请求', async () => {
  const parsedCases = new Map(REQUIREMENT_EVAL_CASES
    .filter(item => item.expected.outcome === 'parsed')
    .map(item => [item.instruction, item]))
  const pricing: RequirementModelPricing = {
    currency: 'USD',
    unit: 'per-million-tokens',
    inputUsd: 0.4,
    cachedInputUsd: 0.1,
    outputUsd: 1.6,
    source: 'test',
    sourceUrl: 'https://example.test/pricing',
    capturedAt: '2026-11-30',
  }
  const meteredModel: MeteredAgentRequirementModel = {
    pricing,
    readUsage: () => ({
      measuredRequests: 22,
      inputTokens: 2_200,
      cachedInputTokens: 200,
      outputTokens: 440,
      totalTokens: 2_640,
    }),
    async generateStructured(request) {
      const instruction = (request.outputSchema.properties as {
        instruction: { const: string }
      }).instruction.const
      const evalCase = parsedCases.get(instruction)
      assert.ok(evalCase)
      return modelOutputFor(evalCase)
    },
  }
  const report = await runRequirementComparison(comparisonConfig, meteredModel,
    '2026-11-30T00:00:00.000Z', (() => {
    let now = 0
    return () => {
      now += 10
      return now
    }
  })())

  assert.equal(report.local.successRate, 1)
  assert.equal(report.model.successRate, 1)
  assert.equal(report.model.totalCases, 30)
  assert.equal(report.model.modelRequestCount, 22)
  assert.deepEqual(report.failureDistribution, {})
  assert.equal(report.model.estimatedCostUsd, 0.001524)
  assert.equal(report.model.costCoverage, 'complete')
  assert.equal(report.model.requestLatencyMs.average, 10)
  assert.equal(report.model.requestLatencyMs.p95, 10)
  assert.equal(report.rounds[0]?.cases.filter(item => item.modelRequestMade).length, 11)
  assert.equal(report.rounds[0]?.cases.filter(item => !item.modelRequestMade).length, 4)
  assert.equal(report.delta.successRate, 0)
  const markdown = renderRequirementComparisonMarkdown(report)
  assert.match(markdown, /fake-structured-model-v1/)
  assert.match(markdown, /实际模型请求：22/)
  assert.match(markdown, /输入 2200（缓存 200）、输出 440/)
  assert.match(markdown, /\$0\.00152400/)
  assert.match(markdown, /无。/)
})

test('对照评测按错误码汇总失败且模型异常不会中断整套语料', async () => {
  const report = await runRequirementComparison({ ...comparisonConfig, rounds: 1 }, {
    async generateStructured() {
      throw new Error('simulated provider failure')
    },
  }, '2026-11-30T00:00:00.000Z')
  assert.equal(report.model.modelRequestCount, 11)
  assert.equal(report.model.passedCases, 4)
  assert.equal(report.failureDistribution['error:model_generation_failed'], 11)
  assert.equal(report.model.costCoverage, 'unavailable')
  assert.equal(report.model.requestLatencyMs.total >= 0, true)
  assert.match(renderRequirementComparisonMarkdown(report), /## 失败案例/)
  assert.match(renderRequirementComparisonMarkdown(report), /simulated provider failure|model_generation_failed/)
  assert.ok(report.delta.successRate < 0)
})

test('成本估算区分缓存输入 token 并按一百万 token 单价计算', () => {
  const pricing = resolveRequirementEvalPricing(
    {},
    'https://api.openai.com/v1',
    'gpt-4.1-mini',
  )
  assert.ok(pricing)
  assert.equal(estimateRequirementModelCost({
    measuredRequests: 1,
    inputTokens: 1_000_000,
    cachedInputTokens: 250_000,
    outputTokens: 100_000,
    totalTokens: 1_100_000,
  }, pricing), 0.485)
  assert.throws(() => resolveRequirementEvalPricing({
    OPENAI_INPUT_USD_PER_MILLION: '1',
  }, 'https://api.example.test/v1', 'custom-model'), /同时配置/)
})

test('真实评测只在显式发布时增加可提交报告目录', () => {
  assert.deepEqual(
    requirementReportDirectories('/evals', false).map(item => path.basename(item)),
    ['live-reports'],
  )
  assert.deepEqual(
    requirementReportDirectories('/evals', true).map(item => path.basename(item)),
    ['live-reports', 'reports'],
  )
})

test('真实评测必须显式开启并且不会把 Key 写入报告配置', () => {
  const apiKey = `sk-${randomBytes(18).toString('base64url')}`
  assert.throws(
    () => readLiveRequirementEvalConfig({ OPENAI_API_KEY: apiKey }),
    /默认关闭/,
  )
  const live = readLiveRequirementEvalConfig({
    REQUIREMENT_EVAL_LIVE: '1',
    OPENAI_API_KEY: apiKey,
    OPENAI_BASE_URL: 'https://api.example.test/v1/',
    OPENAI_MODEL: 'model-2026-11',
    OPENAI_PROTOCOL: 'chat-completions',
    REQUIREMENT_EVAL_ROUNDS: '4',
  })
  assert.equal(live.rounds, 4)
  assert.equal(live.timeoutMs, 60_000)
  assert.equal(live.pricing, null)
  assert.deepEqual(comparisonConfigOf(live), {
    model: 'model-2026-11',
    protocol: 'chat-completions',
    endpoint: 'https://api.example.test/v1',
    rounds: 4,
    temperature: 0,
  })
  assert.equal(JSON.stringify(comparisonConfigOf(live)).includes(apiKey), false)
  assert.throws(
    () => readLiveRequirementEvalConfig({
      REQUIREMENT_EVAL_LIVE: '1',
      OPENAI_API_KEY: apiKey,
      OPENAI_BASE_URL: 'http://127.0.0.1:9000/v1',
    }),
    /HTTPS/,
  )
})
