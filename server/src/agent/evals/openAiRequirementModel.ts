import OpenAI from 'openai'
import { inspectClientAgentBaseUrl } from '../securityPolicy.ts'
import type {
  AgentRequirementModel,
  RequirementModelRequest,
} from '../requirementParser.ts'
import type {
  RequirementComparisonConfig,
  RequirementComparisonProtocol,
} from './requirementComparison.ts'

export type LiveRequirementEvalConfig = Readonly<{
  apiKey: string
  baseUrl: string
  model: string
  protocol: RequirementComparisonProtocol
  rounds: number
  timeoutMs: number
}>

function boundedInteger(raw: string | undefined, fallback: number, min: number, max: number) {
  const value = raw === undefined || raw.trim() === '' ? fallback : Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`数值必须是 ${min}–${max} 的整数。`)
  }
  return value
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
  return { apiKey, baseUrl, model, protocol: rawProtocol, rounds, timeoutMs }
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
): Promise<string> {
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
    return text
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
  return response.output_text
}

/** maxRetries 固定为 0，确保一条案例至多产生一次供应商请求。 */
export function createOpenAiRequirementModel(
  config: LiveRequirementEvalConfig,
): AgentRequirementModel {
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
    timeout: config.timeoutMs,
    maxRetries: 0,
  })
  return {
    generateStructured: request => generateStructured(client, config, request),
  }
}
