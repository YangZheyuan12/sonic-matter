import OpenAI from 'openai'
import { inspectClientAgentBaseUrl } from '../securityPolicy.ts'
import type {
  AgentRequirementModel,
  RequirementModelRequest,
} from '../requirementParser.ts'
import type {
  MeteredAgentRequirementModel,
  RequirementComparisonConfig,
  RequirementComparisonProtocol,
  RequirementModelPricing,
  RequirementModelUsage,
} from './requirementComparison.ts'

export type LiveRequirementEvalConfig = Readonly<{
  apiKey: string
  baseUrl: string
  model: string
  protocol: RequirementComparisonProtocol
  rounds: number
  timeoutMs: number
  pricing: RequirementModelPricing | null
}>

const OFFICIAL_GPT_4_1_MINI_PRICING: RequirementModelPricing = {
  currency: 'USD',
  unit: 'per-million-tokens',
  inputUsd: 0.4,
  cachedInputUsd: 0.1,
  outputUsd: 1.6,
  source: 'OpenAI API 官方模型页',
  sourceUrl: 'https://developers.openai.com/api/docs/models/gpt-4.1-mini',
  capturedAt: '2026-12-09',
}

function boundedInteger(raw: string | undefined, fallback: number, min: number, max: number) {
  const value = raw === undefined || raw.trim() === '' ? fallback : Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`数值必须是 ${min}–${max} 的整数。`)
  }
  return value
}

function optionalNonNegativeNumber(raw: string | undefined, name: string): number | null {
  if (raw === undefined || raw.trim() === '') return null
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} 必须是非负数字。`)
  return value
}

export function resolveRequirementEvalPricing(
  env: NodeJS.ProcessEnv,
  baseUrl: string,
  model: string,
): RequirementModelPricing | null {
  const endpoint = new URL(baseUrl)
  if (endpoint.origin === 'https://api.openai.com' &&
    (model === 'gpt-4.1-mini' || model === 'gpt-4.1-mini-2025-04-14')) {
    return OFFICIAL_GPT_4_1_MINI_PRICING
  }
  const inputUsd = optionalNonNegativeNumber(
    env.OPENAI_INPUT_USD_PER_MILLION,
    'OPENAI_INPUT_USD_PER_MILLION',
  )
  const cachedInputUsd = optionalNonNegativeNumber(
    env.OPENAI_CACHED_INPUT_USD_PER_MILLION,
    'OPENAI_CACHED_INPUT_USD_PER_MILLION',
  )
  const outputUsd = optionalNonNegativeNumber(
    env.OPENAI_OUTPUT_USD_PER_MILLION,
    'OPENAI_OUTPUT_USD_PER_MILLION',
  )
  if (inputUsd === null && cachedInputUsd === null && outputUsd === null) return null
  if (inputUsd === null || cachedInputUsd === null || outputUsd === null) {
    throw new Error('自定义模型成本需要同时配置输入、缓存输入和输出三个百万 token 单价。')
  }
  return {
    currency: 'USD',
    unit: 'per-million-tokens',
    inputUsd,
    cachedInputUsd,
    outputUsd,
    source: '运行时环境变量（请按供应商账单核对）',
    sourceUrl: `${endpoint.origin}${endpoint.pathname}`.replace(/\/$/, ''),
    capturedAt: new Date().toISOString().slice(0, 10),
  }
}

/** 只有显式开关、有效 Key 和安全 HTTPS 端点同时满足时才允许真实调用。 */
export function readLiveRequirementEvalConfig(
  env: NodeJS.ProcessEnv,
): LiveRequirementEvalConfig {
  if (env.REQUIREMENT_EVAL_LIVE !== '1') {
    throw new Error('真实模型评测默认关闭；确认费用后设置 REQUIREMENT_EVAL_LIVE=1。')
  }
  const apiKey = env.OPENAI_API_KEY?.trim() ?? ''
  if (apiKey === '') throw new Error('真实模型评测需要 OPENAI_API_KEY。')
  const model = env.OPENAI_MODEL?.trim() || 'gpt-4.1-mini'
  const baseUrl = env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1'
  const endpointSecurity = inspectClientAgentBaseUrl(baseUrl)
  if (!endpointSecurity.safe) throw new Error(endpointSecurity.message)
  const parsedBaseUrl = new URL(baseUrl)
  if (parsedBaseUrl.search !== '' || parsedBaseUrl.hash !== '') {
    throw new Error('真实模型评测地址不能包含查询参数或片段。')
  }
  const rawProtocol = env.OPENAI_PROTOCOL?.trim() || 'responses'
  if (rawProtocol !== 'responses' && rawProtocol !== 'chat-completions') {
    throw new Error('OPENAI_PROTOCOL 只能是 responses 或 chat-completions。')
  }
  let rounds: number
  let timeoutMs: number
  try {
    rounds = boundedInteger(env.REQUIREMENT_EVAL_ROUNDS, 3, 1, 10)
  } catch {
    throw new Error('REQUIREMENT_EVAL_ROUNDS 必须是 1–10 的整数。')
  }
  try {
    timeoutMs = boundedInteger(env.AGENT_TIMEOUT_MS, 60_000, 1_000, 900_000)
  } catch {
    throw new Error('AGENT_TIMEOUT_MS 必须是 1000–900000 的整数。')
  }
  const pricing = resolveRequirementEvalPricing(env, baseUrl, model)
  return { apiKey, baseUrl, model, protocol: rawProtocol, rounds, timeoutMs, pricing }
}

export function comparisonConfigOf(
  config: LiveRequirementEvalConfig,
): RequirementComparisonConfig {
  const endpoint = new URL(config.baseUrl)
  return {
    model: config.model,
    protocol: config.protocol,
    endpoint: `${endpoint.origin}${endpoint.pathname}`.replace(/\/$/, ''),
    rounds: config.rounds,
    temperature: 0,
  }
}

async function generateStructured(
  client: OpenAI,
  config: LiveRequirementEvalConfig,
  request: RequirementModelRequest,
): Promise<Readonly<{ text: string; usage: RequirementModelUsage | null }>> {
  const options = {
    ...(request.signal === undefined ? {} : { signal: request.signal }),
    timeout: config.timeoutMs,
  }
  if (config.protocol === 'chat-completions') {
    const completion = await client.chat.completions.create({
      model: config.model,
      temperature: 0,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: request.outputName,
          strict: true,
          schema: request.outputSchema,
        },
      },
    }, options)
    const text = completion.choices[0]?.message?.content
    if (!text) throw new Error('OPENAI_EMPTY_OUTPUT')
    const usage = completion.usage
    return {
      text,
      usage: usage === undefined
        ? null
        : {
            measuredRequests: 1,
            inputTokens: usage.prompt_tokens,
            cachedInputTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
            outputTokens: usage.completion_tokens,
            totalTokens: usage.total_tokens,
          },
    }
  }
  const response = await client.responses.create({
    model: config.model,
    temperature: 0,
    input: [
      { role: 'system', content: request.systemPrompt },
      { role: 'user', content: request.userPrompt },
    ],
    text: {
      format: {
        type: 'json_schema',
        name: request.outputName,
        strict: true,
        schema: request.outputSchema,
      },
    },
  }, options)
  if (response.status === 'incomplete') {
    throw new Error(`OPENAI_INCOMPLETE_${response.incomplete_details?.reason ?? 'unknown'}`)
  }
  if (!response.output_text) throw new Error('OPENAI_EMPTY_OUTPUT')
  const responseUsage = response.usage
  return {
    text: response.output_text,
    usage: responseUsage == null
      ? null
      : {
          measuredRequests: 1,
          inputTokens: responseUsage.input_tokens,
          cachedInputTokens: responseUsage.input_tokens_details.cached_tokens,
          outputTokens: responseUsage.output_tokens,
          totalTokens: responseUsage.total_tokens,
        },
  }
}

/** maxRetries 固定为 0，确保一条案例至多产生一次供应商请求。 */
export function createOpenAiRequirementModel(
  config: LiveRequirementEvalConfig,
): MeteredAgentRequirementModel {
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
    timeout: config.timeoutMs,
    maxRetries: 0,
  })
  const usage = {
    measuredRequests: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  }
  return {
    pricing: config.pricing,
    readUsage: () => usage.measuredRequests === 0 ? null : { ...usage },
    async generateStructured(request) {
      const result = await generateStructured(client, config, request)
      if (result.usage !== null) {
        usage.measuredRequests += result.usage.measuredRequests
        usage.inputTokens += result.usage.inputTokens
        usage.cachedInputTokens += result.usage.cachedInputTokens
        usage.outputTokens += result.usage.outputTokens
        usage.totalTokens += result.usage.totalTokens
      }
      return result.text
    },
  }
}
