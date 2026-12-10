import { z } from 'zod'
import {
  evaluationConstraintSchema,
  type EvaluationConstraint,
} from './evaluator.ts'
import {
  knownInstrumentAliases,
  normalizeInstrument,
} from './instrumentNormalization.ts'
import { inspectAgentInstructionSecurity } from './securityPolicy.ts'

const requirementTextSchema = z.string().min(1).max(500).refine(
  (value) => value.trim().length > 0,
  '文本不能只包含空白',
)
const sourceTextSchema = z.string().min(1).max(500).refine(
  (value) => value.trim().length > 0,
  '来源片段不能只包含空白',
)
const confidenceSchema = z.enum(['exact', 'inferred'])
const nullableNumberSchema = z.number().finite().nonnegative().max(100_000).nullable()

const modelRequiredInstrumentConstraintSchema = z.object({
  type: z.literal('required_instrument'),
  instrument: z.string().trim().min(1).max(60),
  sourceText: sourceTextSchema,
  confidence: confidenceSchema,
}).strict()

const modelForbiddenInstrumentConstraintSchema = z.object({
  type: z.literal('forbidden_instrument'),
  instrument: z.string().trim().min(1).max(60),
  sourceText: sourceTextSchema,
  confidence: confidenceSchema,
}).strict()

const modelDurationConstraintSchema = z.object({
  type: z.literal('duration_range'),
  minSeconds: nullableNumberSchema,
  maxSeconds: nullableNumberSchema,
  sourceText: sourceTextSchema,
  confidence: confidenceSchema,
}).strict().superRefine((value, context) => {
  if (value.minSeconds === null && value.maxSeconds === null) {
    context.addIssue({ code: 'custom', message: '时长范围至少需要一个边界' })
  }
})

const modelTrackCountConstraintSchema = z.object({
  type: z.literal('track_count'),
  min: z.number().int().nonnegative().max(100_000).nullable(),
  max: z.number().int().nonnegative().max(100_000).nullable(),
  sourceText: sourceTextSchema,
  confidence: confidenceSchema,
}).strict().superRefine((value, context) => {
  if (value.min === null && value.max === null) {
    context.addIssue({ code: 'custom', message: '轨道数范围至少需要一个边界' })
  }
})

const modelDensityConstraintSchema = z.object({
  type: z.literal('section_note_density'),
  startSeconds: z.number().finite().nonnegative().max(100_000),
  endSeconds: z.number().finite().positive().max(100_000),
  minNotesPerSecond: nullableNumberSchema,
  maxNotesPerSecond: nullableNumberSchema,
  trackIds: z.array(z.string().trim().min(1).max(80)).max(32),
  sourceText: sourceTextSchema,
  confidence: confidenceSchema,
}).strict().superRefine((value, context) => {
  if (value.minNotesPerSecond === null && value.maxNotesPerSecond === null) {
    context.addIssue({ code: 'custom', message: '音符密度至少需要一个边界' })
  }
})

export const requirementModelOutputSchema = z.object({
  instruction: requirementTextSchema,
  constraints: z.array(z.discriminatedUnion('type', [
    modelRequiredInstrumentConstraintSchema,
    modelForbiddenInstrumentConstraintSchema,
    modelDurationConstraintSchema,
    modelTrackCountConstraintSchema,
    modelDensityConstraintSchema,
  ])).max(30),
  preferences: z.array(z.object({
    description: requirementTextSchema,
    sourceText: sourceTextSchema,
  }).strict()).max(32),
}).strict()

const requirementSourceSchema = z.enum([
  'user_explicit',
  'model_inferred',
  'system_default',
  'local_fallback',
])

export const requirementConstraintDraftSchema = z.object({
  constraint: evaluationConstraintSchema,
  source: requirementSourceSchema,
  sourceText: sourceTextSchema,
  confidence: confidenceSchema,
  editable: z.boolean(),
  requiresConfirmation: z.literal(true),
}).strict()

export const requirementPreferenceDraftSchema = z.object({
  id: z.string().regex(/^req-preference-\d{2}$/),
  description: requirementTextSchema,
  sourceText: sourceTextSchema,
  machineCheckable: z.literal(false),
}).strict()

export const requirementIssueCodeSchema = z.enum([
  'instrument_required_and_forbidden',
  'empty_duration_intersection',
  'empty_track_count_intersection',
  'empty_density_intersection',
  'unsupported_system_limit',
  'invalid_requirement_output',
])

export const requirementWarningCodeSchema = z.enum([
  'ambiguous_preference',
  'local_parser_limited',
  'instrument_exact_match',
])

export const parsedAgentRequirementSchema = z.object({
  schemaVersion: z.literal(1),
  instruction: requirementTextSchema,
  parserSource: z.enum(['model', 'local']),
  constraints: z.array(requirementConstraintDraftSchema).min(2).max(32),
  preferences: z.array(requirementPreferenceDraftSchema).max(32),
  warnings: z.array(z.object({
    code: requirementWarningCodeSchema,
    message: z.string().trim().min(1).max(500),
  }).strict()).max(32),
  blockingIssues: z.array(z.object({
    code: requirementIssueCodeSchema,
    message: z.string().trim().min(1).max(500),
    relatedConstraintIds: z.array(z.string().min(1).max(80)).max(32),
  }).strict()).max(32),
  requiresConfirmation: z.literal(true),
}).strict()

export const confirmedAgentRequirementSchema = parsedAgentRequirementSchema.extend({
  confirmedAt: z.number().int().nonnegative(),
}).strict()

export type ParsedAgentRequirement = Readonly<z.infer<typeof parsedAgentRequirementSchema>>
export type ConfirmedAgentRequirement = Readonly<z.infer<typeof confirmedAgentRequirementSchema>>
export type RequirementModelOutput = Readonly<z.infer<typeof requirementModelOutputSchema>>

export type RequirementModelRequest = Readonly<{
  systemPrompt: string
  userPrompt: string
  outputName: 'agent_requirements'
  outputSchema: Readonly<Record<string, unknown>>
  signal?: AbortSignal
}>

export interface AgentRequirementModel {
  generateStructured(request: RequirementModelRequest): Promise<unknown>
}

export type ParseAgentRequirementInput = Readonly<{
  instruction: string
  agentKeyAvailable: boolean
  signal?: AbortSignal
}>

export type RequirementParserErrorCode =
  | 'invalid_requirement_input'
  | 'unsafe_instruction'
  | 'model_unavailable'
  | 'model_generation_failed'
  | 'invalid_requirement_output'

export type RequirementParserResult =
  | Readonly<{ ok: true; requirement: ParsedAgentRequirement }>
  | Readonly<{
      ok: false
      error: Readonly<{
        code: RequirementParserErrorCode
        message: string
        issues?: readonly Readonly<{
          path: readonly (string | number)[]
          message: string
        }>[]
      }>
    }>

export type ParseAgentRequirementDependencies = Readonly<{
  model?: AgentRequirementModel
}>

const parserInputSchema = z.object({
  instruction: requirementTextSchema,
  agentKeyAvailable: z.boolean(),
  signal: z.instanceof(AbortSignal).optional(),
}).strict()

type RawConstraint = z.infer<typeof requirementModelOutputSchema>['constraints'][number]
type RequirementSource = z.infer<typeof requirementSourceSchema>
type ConstraintWithoutId =
  | Omit<Extract<EvaluationConstraint, { type: 'required_instrument' }>, 'id'>
  | Omit<Extract<EvaluationConstraint, { type: 'forbidden_instrument' }>, 'id'>
  | Omit<Extract<EvaluationConstraint, { type: 'duration_range' }>, 'id'>
  | Omit<Extract<EvaluationConstraint, { type: 'track_count' }>, 'id'>
  | Omit<Extract<EvaluationConstraint, { type: 'section_note_density' }>, 'id'>
type ConstraintCandidate = Readonly<{
  value: ConstraintWithoutId
  source: RequirementSource
  sourceText: string
  confidence: 'exact' | 'inferred'
  editable: boolean
}>
type Issue = z.infer<typeof parsedAgentRequirementSchema>['blockingIssues'][number]
type Warning = z.infer<typeof parsedAgentRequirementSchema>['warnings'][number]

const issueOf = (error: z.ZodError) => error.issues.map((issue) => ({
  path: issue.path.map((part) =>
    typeof part === 'symbol' ? part.description ?? part.toString() : part,
  ),
  message: issue.message,
}))

function failure(
  code: RequirementParserErrorCode,
  message: string,
  issues?: readonly Readonly<{ path: readonly (string | number)[]; message: string }>[],
): RequirementParserResult {
  return { ok: false, error: { code, message, ...(issues === undefined ? {} : { issues }) } }
}

const jsonNumber = { anyOf: [{ type: 'number', minimum: 0, maximum: 100_000 }, { type: 'null' }] }
const sourceTextJson = { type: 'string', minLength: 1, maxLength: 500 }
const confidenceJson = { type: 'string', enum: ['exact', 'inferred'] }

function constraintJson(
  type: string,
  properties: Record<string, unknown>,
  required: readonly string[],
) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      type: { type: 'string', const: type },
      ...properties,
      sourceText: sourceTextJson,
      confidence: confidenceJson,
    },
    required: ['type', ...required, 'sourceText', 'confidence'],
  }
}

/** 供应商 Structured Output 使用的封闭 JSON Schema。 */
export function requirementParserJsonSchema(
  instruction: string,
): Readonly<Record<string, unknown>> {
  const instrument = { type: 'string', minLength: 1, maxLength: 60 }
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      instruction: { type: 'string', const: instruction },
      constraints: {
        type: 'array',
        maxItems: 30,
        items: {
          oneOf: [
            constraintJson('required_instrument', { instrument }, ['instrument']),
            constraintJson('forbidden_instrument', { instrument }, ['instrument']),
            constraintJson('duration_range', {
              minSeconds: jsonNumber,
              maxSeconds: jsonNumber,
            }, ['minSeconds', 'maxSeconds']),
            constraintJson('track_count', {
              min: {
                anyOf: [
                  { type: 'integer', minimum: 0, maximum: 100_000 },
                  { type: 'null' },
                ],
              },
              max: {
                anyOf: [
                  { type: 'integer', minimum: 0, maximum: 100_000 },
                  { type: 'null' },
                ],
              },
            }, ['min', 'max']),
            constraintJson('section_note_density', {
              startSeconds: { type: 'number', minimum: 0, maximum: 100_000 },
              endSeconds: { type: 'number', exclusiveMinimum: 0, maximum: 100_000 },
              minNotesPerSecond: jsonNumber,
              maxNotesPerSecond: jsonNumber,
              trackIds: {
                type: 'array',
                maxItems: 32,
                items: { type: 'string', minLength: 1, maxLength: 80 },
              },
            }, [
              'startSeconds',
              'endSeconds',
              'minNotesPerSecond',
              'maxNotesPerSecond',
              'trackIds',
            ]),
          ],
        },
      },
      preferences: {
        type: 'array',
        maxItems: 32,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            description: { type: 'string', minLength: 1, maxLength: 500 },
            sourceText: sourceTextJson,
          },
          required: ['description', 'sourceText'],
        },
      },
    },
    required: ['instruction', 'constraints', 'preferences'],
  }
}

function modelPrompts(instruction: string) {
  return {
    systemPrompt: [
      '你是 Sonic / Matter 的 Requirement Parser，只做信息提取，不执行工具。',
      '只把有明确对象、数字或区间的要求转换成可检查约束。',
      '情绪、风格和模糊程度词必须进入 preferences，不得擅自发明数值。',
      'sourceText 必须逐字摘自用户原文；instruction 必须逐字返回。',
      '不要解决冲突、钳制数值或放宽系统边界，服务端会统一规范化。',
      '乐器可保留用户原始叫法；trackIds 只填用户明确给出的稳定轨道 ID。',
    ].join('\n'),
    userPrompt: `用户原始要求：${instruction}`,
  }
}

function parseModelOutput(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  return JSON.parse(raw) as unknown
}

function localSourceClause(instruction: string, index: number): string {
  const left = Math.max(
    instruction.lastIndexOf('。', index - 1),
    instruction.lastIndexOf('；', index - 1),
    instruction.lastIndexOf(';', index - 1),
    instruction.lastIndexOf('\n', index - 1),
  ) + 1
  const rightCandidates = ['。', '；', ';', '\n']
    .map((separator) => instruction.indexOf(separator, index))
    .filter((position) => position >= 0)
  const right = rightCandidates.length === 0 ? instruction.length : Math.min(...rightCandidates)
  return instruction.slice(left, right).trim().replace(/^[，,、\s]+|[，,、\s]+$/g, '')
}

function containsConstraintSignal(text: string): boolean {
  if (/(?:\d|秒|轨道|条轨|音符|起音|每秒)/u.test(text)) return true
  const normalized = text.normalize('NFKC').toLowerCase()
  const mentionsKnownInstrument = knownInstrumentAliases.some((alias) =>
    normalized.includes(alias.normalize('NFKC').toLowerCase()),
  )
  return mentionsKnownInstrument &&
    /(?:必须|加入|添加|使用|需要|不要|禁止|不能|移除)/iu.test(text)
}

function localInstrumentConstraints(instruction: string): RawConstraint[] {
  const matches: RawConstraint[] = []
  const aliases = [...knownInstrumentAliases].sort((a, b) => b.length - a.length)
  const occupied = new Set<number>()
  const lower = instruction.normalize('NFKC').toLowerCase()
  for (const alias of aliases) {
    const normalizedAlias = alias.normalize('NFKC').toLowerCase()
    let offset = 0
    while (offset < lower.length) {
      const index = lower.indexOf(normalizedAlias, offset)
      if (index < 0) break
      offset = index + Math.max(1, normalizedAlias.length)
      if (occupied.has(index)) continue
      const clause = localSourceClause(instruction, index)
      const relative = index - Math.max(0, instruction.indexOf(clause))
      const prefix = clause.slice(Math.max(0, relative - 20), relative)
      const forbidden = /(?:不要|禁止|不能|不可|移除|去掉|不使用|别用)[^。；;\n]{0,12}$/u.test(prefix)
      const required = /(?:必须|加入|添加|使用|需要|要有|放入)[^。；;\n]{0,12}$/u.test(prefix)
      if (!forbidden && !required) continue
      for (let position = index; position < index + normalizedAlias.length; position += 1) {
        occupied.add(position)
      }
      matches.push({
        type: forbidden ? 'forbidden_instrument' : 'required_instrument',
        instrument: alias,
        sourceText: clause,
        confidence: 'exact',
      })
    }
  }
  return matches
}

function localNumericConstraints(instruction: string): RawConstraint[] {
  const constraints: RawConstraint[] = []
  const pushDuration = (
    match: RegExpExecArray,
    minSeconds: number | null,
    maxSeconds: number | null,
  ) => constraints.push({
    type: 'duration_range',
    minSeconds,
    maxSeconds,
    sourceText: localSourceClause(instruction, match.index),
    confidence: 'exact',
  })
  const durationRange = /(\d+(?:\.\d+)?)\s*(?:到|至|[-–—])\s*(\d+(?:\.\d+)?)\s*秒/gu
  for (const match of instruction.matchAll(durationRange)) {
    const context = localSourceClause(instruction, match.index ?? 0)
    if (/每秒/u.test(context)) continue
    pushDuration(match as RegExpExecArray, Number(match[1]), Number(match[2]))
  }
  const durationMax = /(?:总时长|时长|全曲|工程)?[^。；;\n]{0,8}(?:不超过|至多|最多|以内)\s*(\d+(?:\.\d+)?)\s*秒/gu
  for (const match of instruction.matchAll(durationMax)) {
    pushDuration(match as RegExpExecArray, null, Number(match[1]))
  }
  const durationMin = /(?:总时长|时长|全曲|工程)?[^。；;\n]{0,8}(?:不少于|至少)\s*(\d+(?:\.\d+)?)\s*秒/gu
  for (const match of instruction.matchAll(durationMin)) {
    pushDuration(match as RegExpExecArray, Number(match[1]), null)
  }

  const pushTracks = (
    match: RegExpExecArray,
    min: number | null,
    max: number | null,
  ) => constraints.push({
    type: 'track_count',
    min,
    max,
    sourceText: localSourceClause(instruction, match.index),
    confidence: 'exact',
  })
  const trackRange = /(\d+)\s*(?:到|至|[-–—])\s*(\d+)\s*(?:条)?轨(?:道)?/gu
  for (const match of instruction.matchAll(trackRange)) {
    pushTracks(match as RegExpExecArray, Number(match[1]), Number(match[2]))
  }
  const trackMax = /(?:不超过|至多|最多)\s*(\d+)\s*(?:条)?轨(?:道)?/gu
  for (const match of instruction.matchAll(trackMax)) {
    pushTracks(match as RegExpExecArray, null, Number(match[1]))
  }
  const trackMin = /(?:不少于|至少)\s*(\d+)\s*(?:条)?轨(?:道)?/gu
  for (const match of instruction.matchAll(trackMin)) {
    pushTracks(match as RegExpExecArray, Number(match[1]), null)
  }

  const density = /(\d+(?:\.\d+)?)\s*(?:到|至|[-–—])\s*(\d+(?:\.\d+)?)\s*秒[^。；;\n]{0,40}?每秒\s*(至少(?:有)?|不少于|最多|至多|不超过)\s*(\d+(?:\.\d+)?)\s*(?:个)?(?:音符|起音)/gu
  for (const match of instruction.matchAll(density)) {
    const minimum = /至少|不少于/u.test(match[3] ?? '')
    const notesPerSecond = Number(match[4])
    constraints.push({
      type: 'section_note_density',
      startSeconds: Number(match[1]),
      endSeconds: Number(match[2]),
      minNotesPerSecond: minimum ? notesPerSecond : null,
      maxNotesPerSecond: minimum ? null : notesPerSecond,
      trackIds: [],
      sourceText: localSourceClause(instruction, match.index ?? 0),
      confidence: 'exact',
    })
  }
  return constraints
}

function localOutput(instruction: string): RequirementModelOutput {
  const constraints = [...localInstrumentConstraints(instruction), ...localNumericConstraints(instruction)]
  const constraintSources = new Set(constraints.map((constraint) => constraint.sourceText))
  const preferences = instruction
    .split(/[。；;，,\n]+/u)
    .map((part) => part.trim().replace(/^[，,、\s]+|[，,、\s]+$/g, ''))
    .filter((part) => part.length > 0)
    .filter((part) => !constraintSources.has(part) && !containsConstraintSignal(part))
    .map((sourceText) => ({ description: sourceText, sourceText }))
  return requirementModelOutputSchema.parse({ instruction, constraints, preferences })
}

function candidateFromRaw(
  raw: RawConstraint,
  source: RequirementSource,
  warnings: Warning[],
): ConstraintCandidate | null {
  if (raw.type === 'required_instrument' || raw.type === 'forbidden_instrument') {
    const normalized = normalizeInstrument(raw.instrument)
    if (!normalized.known) {
      warnings.push({
        code: 'instrument_exact_match',
        message: `乐器“${raw.instrument}”不在产品别名表中，将按规范化后的精确名称匹配。`,
      })
    }
    return {
      value: { type: raw.type, instrument: normalized.value },
      source,
      sourceText: raw.sourceText,
      confidence: raw.confidence,
      editable: true,
    }
  }
  if (raw.type === 'duration_range') {
    return {
      value: {
        type: 'duration_range',
        ...(raw.minSeconds === null ? {} : { minSeconds: raw.minSeconds }),
        ...(raw.maxSeconds === null ? {} : { maxSeconds: raw.maxSeconds }),
      },
      source,
      sourceText: raw.sourceText,
      confidence: raw.confidence,
      editable: true,
    }
  }
  if (raw.type === 'track_count') {
    return {
      value: {
        type: 'track_count',
        ...(raw.min === null ? {} : { min: raw.min }),
        ...(raw.max === null ? {} : { max: raw.max }),
      },
      source,
      sourceText: raw.sourceText,
      confidence: raw.confidence,
      editable: true,
    }
  }
  return {
    value: {
      type: 'section_note_density',
      startSeconds: raw.startSeconds,
      endSeconds: raw.endSeconds,
      ...(raw.minNotesPerSecond === null ? {} : { minNotesPerSecond: raw.minNotesPerSecond }),
      ...(raw.maxNotesPerSecond === null ? {} : { maxNotesPerSecond: raw.maxNotesPerSecond }),
      ...(raw.trackIds.length === 0 ? {} : { trackIds: [...new Set(raw.trackIds)].sort() }),
    },
    source,
    sourceText: raw.sourceText,
    confidence: raw.confidence,
    editable: true,
  }
}

function valueMin(candidate: ConstraintCandidate): number | undefined {
  return candidate.value.type === 'duration_range'
    ? candidate.value.minSeconds
    : candidate.value.type === 'track_count'
      ? candidate.value.min
      : undefined
}

function valueMax(candidate: ConstraintCandidate): number | undefined {
  return candidate.value.type === 'duration_range'
    ? candidate.value.maxSeconds
    : candidate.value.type === 'track_count'
      ? candidate.value.max
      : undefined
}

function splitReversedRange(
  candidate: ConstraintCandidate,
): ConstraintCandidate[] {
  if (candidate.value.type === 'duration_range') {
    const { minSeconds, maxSeconds } = candidate.value
    if (minSeconds !== undefined && maxSeconds !== undefined && minSeconds > maxSeconds) {
      return [
        { ...candidate, value: { type: 'duration_range', minSeconds } },
        { ...candidate, value: { type: 'duration_range', maxSeconds } },
      ]
    }
  }
  if (candidate.value.type === 'track_count') {
    const { min, max } = candidate.value
    if (min !== undefined && max !== undefined && min > max) {
      return [
        { ...candidate, value: { type: 'track_count', min } },
        { ...candidate, value: { type: 'track_count', max } },
      ]
    }
  }
  return [candidate]
}

function mergeRangeCandidates(
  candidates: readonly ConstraintCandidate[],
  type: 'duration_range' | 'track_count',
  hardMin: number,
  hardMax: number,
  issues: Issue[],
): ConstraintCandidate[] {
  const relevant = candidates.filter((candidate) => candidate.value.type === type)
  const valid = relevant.filter((candidate) => {
    const min = valueMin(candidate)
    const max = valueMax(candidate)
    const supported =
      (min === undefined || (min >= hardMin && min <= hardMax)) &&
      (max === undefined || (max >= hardMin && max <= hardMax))
    if (!supported) {
      issues.push({
        code: 'unsupported_system_limit',
        message: type === 'duration_range'
          ? `时长要求超出系统支持的 ${hardMin}–${hardMax} 秒范围。`
          : `轨道数要求超出系统支持的 ${hardMin}–${hardMax} 轨范围。`,
        relatedConstraintIds: [],
      })
    }
    return supported
  })
  if (valid.length === 0) {
    return [{
      value: type === 'duration_range'
        ? { type, minSeconds: hardMin, maxSeconds: hardMax }
        : { type, min: hardMin, max: hardMax },
      source: 'system_default',
      sourceText: type === 'duration_range'
        ? `系统支持 ${hardMin}–${hardMax} 秒`
        : `系统支持 ${hardMin}–${hardMax} 轨`,
      confidence: 'exact',
      editable: false,
    }]
  }
  const min = Math.max(hardMin, ...valid.map((candidate) => valueMin(candidate) ?? hardMin))
  const max = Math.min(hardMax, ...valid.map((candidate) => valueMax(candidate) ?? hardMax))
  if (min > max) {
    issues.push({
      code: type === 'duration_range'
        ? 'empty_duration_intersection'
        : 'empty_track_count_intersection',
      message: type === 'duration_range'
        ? '时长约束的交集为空。'
        : '轨道数约束的交集为空。',
      relatedConstraintIds: [],
    })
    return valid.flatMap(splitReversedRange)
  }
  const first = valid[0]!
  return [{
    value: type === 'duration_range'
      ? { type, minSeconds: min, maxSeconds: max }
      : { type, min, max },
    source: first.source,
    sourceText: valid.map((candidate) => candidate.sourceText).join('；').slice(0, 500),
    confidence: valid.some((candidate) => candidate.confidence === 'inferred') ? 'inferred' : 'exact',
    editable: true,
  }]
}

type DensityConstraintWithoutId = Omit<
  Extract<EvaluationConstraint, { type: 'section_note_density' }>,
  'id'
>

function densityKey(value: DensityConstraintWithoutId): string {
  return JSON.stringify([
    value.startSeconds,
    value.endSeconds,
    [...(value.trackIds ?? [])].sort(),
  ])
}

function mergeDensityCandidates(
  candidates: readonly ConstraintCandidate[],
  issues: Issue[],
): ConstraintCandidate[] {
  const supported = candidates.filter((candidate) => {
    if (candidate.value.type !== 'section_note_density') return false
    const value = candidate.value
    const valid =
      value.startSeconds >= 0 && value.startSeconds <= 120 &&
      value.endSeconds > value.startSeconds && value.endSeconds <= 120 &&
      (value.minNotesPerSecond === undefined || value.minNotesPerSecond <= 4096) &&
      (value.maxNotesPerSecond === undefined || value.maxNotesPerSecond <= 4096)
    if (!valid) {
      issues.push({
        code: 'unsupported_system_limit',
        message: '段落密度要求超出系统支持的时间或密度范围。',
        relatedConstraintIds: [],
      })
    }
    return valid
  })
  const groups = new Map<string, ConstraintCandidate[]>()
  for (const candidate of supported) {
    if (candidate.value.type !== 'section_note_density') continue
    const key = densityKey(candidate.value)
    groups.set(key, [...(groups.get(key) ?? []), candidate])
  }
  const merged: ConstraintCandidate[] = []
  for (const group of groups.values()) {
    const values = group.map((candidate) =>
      candidate.value as DensityConstraintWithoutId,
    )
    const min = Math.max(...values.map((value) => value.minNotesPerSecond ?? 0))
    const max = Math.min(...values.map((value) => value.maxNotesPerSecond ?? 4096))
    if (min > max) {
      issues.push({
        code: 'empty_density_intersection',
        message: '相同段落和轨道的音符密度约束交集为空。',
        relatedConstraintIds: [],
      })
      for (const candidate of group) {
        if (candidate.value.type !== 'section_note_density') continue
        const value = candidate.value
        if (
          value.minNotesPerSecond !== undefined &&
          value.maxNotesPerSecond !== undefined &&
          value.minNotesPerSecond > value.maxNotesPerSecond
        ) {
          merged.push(
            {
              ...candidate,
              value: {
                type: 'section_note_density',
                startSeconds: value.startSeconds,
                endSeconds: value.endSeconds,
                minNotesPerSecond: value.minNotesPerSecond,
                ...(value.trackIds === undefined ? {} : { trackIds: value.trackIds }),
              },
            },
            {
              ...candidate,
              value: {
                type: 'section_note_density',
                startSeconds: value.startSeconds,
                endSeconds: value.endSeconds,
                maxNotesPerSecond: value.maxNotesPerSecond,
                ...(value.trackIds === undefined ? {} : { trackIds: value.trackIds }),
              },
            },
          )
        } else {
          merged.push(candidate)
        }
      }
      continue
    }
    const first = group[0]!
    const firstValue = values[0]!
    merged.push({
      value: {
        type: 'section_note_density',
        startSeconds: firstValue.startSeconds,
        endSeconds: firstValue.endSeconds,
        ...(values.some((value) => value.minNotesPerSecond !== undefined)
          ? { minNotesPerSecond: min }
          : {}),
        ...(values.some((value) => value.maxNotesPerSecond !== undefined)
          ? { maxNotesPerSecond: max }
          : {}),
        ...(firstValue.trackIds === undefined ? {} : { trackIds: firstValue.trackIds }),
      },
      source: first.source,
      sourceText: group.map((candidate) => candidate.sourceText).join('；').slice(0, 500),
      confidence: group.some((candidate) => candidate.confidence === 'inferred')
        ? 'inferred'
        : 'exact',
      editable: true,
    })
  }
  return merged
}

function typeSlug(type: EvaluationConstraint['type']): string {
  return type.replaceAll('_', '-')
}

function finalize(
  output: RequirementModelOutput,
  parserSource: 'model' | 'local',
): ParsedAgentRequirement {
  const warnings: Warning[] = parserSource === 'local'
    ? [{
        code: 'local_parser_limited',
        message: '当前使用本地保守解析，仅识别明确数值、否定词和内置乐器别名。',
      }]
    : []
  const issues: Issue[] = []
  const sourceOf = (raw: RawConstraint): RequirementSource => parserSource === 'local'
    ? 'local_fallback'
    : raw.confidence === 'exact'
      ? 'user_explicit'
      : 'model_inferred'
  const rawCandidates = output.constraints
    .map((raw) => candidateFromRaw(raw, sourceOf(raw), warnings))
    .filter((candidate): candidate is ConstraintCandidate => candidate !== null)

  const instrumentByKey = new Map<string, ConstraintCandidate>()
  for (const candidate of rawCandidates) {
    if (
      candidate.value.type !== 'required_instrument' &&
      candidate.value.type !== 'forbidden_instrument'
    ) continue
    const key = `${candidate.value.type}:${candidate.value.instrument}`
    if (!instrumentByKey.has(key)) instrumentByKey.set(key, candidate)
  }
  const instrumentCandidates = [...instrumentByKey.values()]
  const required = new Set(instrumentCandidates
    .filter((candidate) => candidate.value.type === 'required_instrument')
    .map((candidate) => (candidate.value as Extract<EvaluationConstraint, { type: 'required_instrument' }>).instrument))
  const forbidden = new Set(instrumentCandidates
    .filter((candidate) => candidate.value.type === 'forbidden_instrument')
    .map((candidate) => (candidate.value as Extract<EvaluationConstraint, { type: 'forbidden_instrument' }>).instrument))
  if ([...required].some((instrument) => forbidden.has(instrument))) {
    issues.push({
      code: 'instrument_required_and_forbidden',
      message: '同一乐器不能同时设为必需和禁止。',
      relatedConstraintIds: [],
    })
  }

  const candidates = [
    ...instrumentCandidates,
    ...mergeRangeCandidates(rawCandidates, 'duration_range', 1, 120, issues),
    ...mergeRangeCandidates(rawCandidates, 'track_count', 1, 32, issues),
    ...mergeDensityCandidates(rawCandidates, issues),
  ]
  const counters = new Map<string, number>()
  const constraints = candidates.map((candidate) => {
    const type = candidate.value.type
    const count = (counters.get(type) ?? 0) + 1
    counters.set(type, count)
    const id = `req-${typeSlug(type)}-${String(count).padStart(2, '0')}`
    return requirementConstraintDraftSchema.parse({
      constraint: { id, ...candidate.value },
      source: candidate.source,
      sourceText: candidate.sourceText,
      confidence: candidate.confidence,
      editable: candidate.editable,
      requiresConfirmation: true,
    })
  })

  const idsByType = (types: EvaluationConstraint['type'][]) => constraints
    .filter((draft) => types.includes(draft.constraint.type))
    .map((draft) => draft.constraint.id)
  const resolvedIssues = issues.map((issue) => ({
    ...issue,
    relatedConstraintIds: issue.relatedConstraintIds.length > 0
      ? issue.relatedConstraintIds
      : issue.code === 'instrument_required_and_forbidden'
        ? idsByType(['required_instrument', 'forbidden_instrument'])
        : issue.code === 'empty_duration_intersection'
          ? idsByType(['duration_range'])
          : issue.code === 'empty_track_count_intersection'
            ? idsByType(['track_count'])
            : issue.code === 'empty_density_intersection'
              ? idsByType(['section_note_density'])
              : [],
  }))
  const preferences = output.preferences.map((preference, index) => ({
    id: `req-preference-${String(index + 1).padStart(2, '0')}`,
    description: preference.description,
    sourceText: preference.sourceText,
    machineCheckable: false as const,
  }))
  if (preferences.length > 0) {
    warnings.push({
      code: 'ambiguous_preference',
      message: '创作偏好会交给 Planner，但不会计入确定性约束通过率。',
    })
  }
  return parsedAgentRequirementSchema.parse({
    schemaVersion: 1,
    instruction: output.instruction,
    parserSource,
    constraints,
    preferences,
    warnings: warnings.filter((warning, index) =>
      warnings.findIndex((other) => other.code === warning.code && other.message === warning.message) === index,
    ),
    blockingIssues: resolvedIssues,
    requiresConfirmation: true,
  })
}

function sourceTextIsVerbatim(output: RequirementModelOutput): boolean {
  return [...output.constraints, ...output.preferences].every((item) =>
    output.instruction.includes(item.sourceText),
  )
}

export async function parseAgentRequirement(
  rawInput: ParseAgentRequirementInput,
  dependencies: ParseAgentRequirementDependencies = {},
): Promise<RequirementParserResult> {
  const input = parserInputSchema.safeParse(rawInput)
  if (!input.success) {
    return failure(
      'invalid_requirement_input',
      'Requirement Parser 输入未通过校验。',
      issueOf(input.error),
    )
  }
  const security = inspectAgentInstructionSecurity(input.data.instruction)
  if (!security.safe) return failure('unsafe_instruction', security.message)

  if (!input.data.agentKeyAvailable) {
    return { ok: true, requirement: finalize(localOutput(input.data.instruction), 'local') }
  }
  if (dependencies.model === undefined) {
    return failure('model_unavailable', 'Agent Key 可用，但 Requirement Parser 模型适配器尚未配置。')
  }

  const prompts = modelPrompts(input.data.instruction)
  let rawOutput: unknown
  try {
    rawOutput = await dependencies.model.generateStructured({
      ...prompts,
      outputName: 'agent_requirements',
      outputSchema: requirementParserJsonSchema(input.data.instruction),
      ...(input.data.signal === undefined ? {} : { signal: input.data.signal }),
    })
  } catch {
    return failure('model_generation_failed', 'Requirement Parser 模型调用失败。')
  }

  let decoded: unknown
  try {
    decoded = parseModelOutput(rawOutput)
  } catch {
    return failure('invalid_requirement_output', 'Requirement Parser 模型没有返回合法 JSON。')
  }
  const output = requirementModelOutputSchema.safeParse(decoded)
  if (!output.success) {
    return failure(
      'invalid_requirement_output',
      'Requirement Parser 模型输出未通过 Schema。',
      issueOf(output.error),
    )
  }
  if (output.data.instruction !== input.data.instruction) {
    return failure(
      'invalid_requirement_output',
      'Requirement Parser 不得改写用户原始要求。',
      [{ path: ['instruction'], message: '必须与输入完全一致' }],
    )
  }
  if (!sourceTextIsVerbatim(output.data)) {
    return failure(
      'invalid_requirement_output',
      'Requirement Parser 的来源片段必须逐字摘自用户原文。',
      [{ path: ['sourceText'], message: '来源片段不在原始要求中' }],
    )
  }
  return { ok: true, requirement: finalize(output.data, 'model') }
}
