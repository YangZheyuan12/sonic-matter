import { createHash } from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'

const identifierSchema = z.string().trim().min(1).max(80)
  .regex(/^[A-Za-z0-9_-]+$/, '标识只能包含字母、数字、下划线和连字符')

const dimensionSchema = z.object({
  id: identifierSchema,
  label: z.string().trim().min(1).max(40),
  description: z.string().trim().min(1).max(240),
}).strict()

const candidateSchema = z.object({
  candidateId: identifierSchema,
  condition: identifierSchema,
  sourceAsset: z.string().trim().min(1).max(500),
}).strict()

const trialSchema = z.object({
  id: identifierSchema,
  title: z.string().trim().min(1).max(120),
  brief: z.string().trim().min(1).max(1_000),
  candidates: z.array(candidateSchema).length(2),
}).strict().superRefine((trial, context) => {
  if (new Set(trial.candidates.map(item => item.candidateId)).size !== 2) {
    context.addIssue({ code: 'custom', path: ['candidates'], message: '候选 ID 必须唯一' })
  }
  if (new Set(trial.candidates.map(item => item.condition)).size !== 2) {
    context.addIssue({ code: 'custom', path: ['candidates'], message: '每个试次必须比较两个不同条件' })
  }
})

export const listeningStudyDefinitionSchema = z.object({
  schemaVersion: z.literal(1),
  studyId: identifierSchema,
  title: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(2_000),
  dimensions: z.array(dimensionSchema).min(1).max(8),
  trials: z.array(trialSchema).min(1).max(50),
}).strict().superRefine((study, context) => {
  for (const [key, values] of [
    ['dimensions', study.dimensions.map(item => item.id)],
    ['trials', study.trials.map(item => item.id)],
  ] as const) {
    if (new Set(values).size !== values.length) {
      context.addIssue({ code: 'custom', path: [key], message: `${key} 中的 ID 必须唯一` })
    }
  }
})

const publicStimulusSchema = z.object({
  stimulusId: identifierSchema,
  label: z.enum(['A', 'B']),
  asset: z.string().regex(/^assets\/[A-Za-z0-9_-]+\.(?:wav|mp3|ogg)$/),
}).strict()

const publicTrialSchema = z.object({
  trialId: identifierSchema,
  title: z.string().trim().min(1).max(120),
  brief: z.string().trim().min(1).max(1_000),
  stimuli: z.array(publicStimulusSchema).length(2),
}).strict()

export const listeningPublicManifestSchema = z.object({
  schemaVersion: z.literal(1),
  studyId: identifierSchema,
  title: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(2_000),
  dimensions: z.array(dimensionSchema).min(1).max(8),
  trials: z.array(publicTrialSchema).min(1).max(50),
}).strict()

const privateStimulusSchema = z.object({
  stimulusId: identifierSchema,
  candidateId: identifierSchema,
  condition: identifierSchema,
}).strict()

export const listeningPrivateKeySchema = z.object({
  schemaVersion: z.literal(1),
  studyId: identifierSchema,
  manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
  trials: z.array(z.object({
    trialId: identifierSchema,
    stimuli: z.array(privateStimulusSchema).length(2),
  }).strict()).min(1).max(50),
}).strict()

const scoreSchema = z.record(identifierSchema, z.number().int().min(1).max(5))

const responseTrialSchema = z.object({
  trialId: identifierSchema,
  scores: z.array(z.object({
    stimulusId: identifierSchema,
    values: scoreSchema,
  }).strict()).length(2),
  preference: z.union([identifierSchema, z.literal('tie')]),
  note: z.string().trim().max(500).optional(),
}).strict()

export const listeningResponseSchema = z.object({
  schemaVersion: z.literal(1),
  studyId: identifierSchema,
  evaluatorId: identifierSchema,
  trials: z.array(responseTrialSchema).min(1).max(50),
}).strict()

export type ListeningStudyDefinition = z.infer<typeof listeningStudyDefinitionSchema>
export type ListeningPublicManifest = z.infer<typeof listeningPublicManifestSchema>
export type ListeningPrivateKey = z.infer<typeof listeningPrivateKeySchema>
export type ListeningResponse = z.infer<typeof listeningResponseSchema>

export type ListeningAssetCopy = Readonly<{
  sourceAsset: string
  publicAsset: string
}>

export type PreparedListeningStudy = Readonly<{
  publicManifest: ListeningPublicManifest
  privateKey: ListeningPrivateKey
  assetCopies: readonly ListeningAssetCopy[]
}>

export type ListeningStudyError = Readonly<{
  code: 'invalid_listening_study' | 'invalid_listening_responses'
  message: string
  issues: readonly string[]
}>

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

function safeExtension(sourceAsset: string): '.wav' | '.mp3' | '.ogg' {
  const extension = path.extname(sourceAsset).toLowerCase()
  if (extension === '.wav' || extension === '.mp3' || extension === '.ogg') return extension
  throw new Error(`试听素材只支持 .wav、.mp3 或 .ogg：${sourceAsset}`)
}

function issueMessages(error: z.ZodError): string[] {
  return error.issues.map(issue =>
    `${issue.path.map(String).join('.') || 'root'}: ${issue.message}`)
}

/**
 * 使用私有种子固定 A/B 顺序和不透明素材名。种子与条件映射不会写入公开 manifest。
 */
export function prepareListeningStudy(
  rawDefinition: unknown,
  seed: string,
): PreparedListeningStudy | ListeningStudyError {
  const parsed = listeningStudyDefinitionSchema.safeParse(rawDefinition)
  if (!parsed.success) {
    return {
      code: 'invalid_listening_study',
      message: '盲听实验定义未通过校验。',
      issues: issueMessages(parsed.error),
    }
  }
  if (seed.length < 16 || seed.length > 200) {
    return {
      code: 'invalid_listening_study',
      message: '盲听随机种子必须为 16–200 个字符，并且只能保存在私有实验目录。',
      issues: ['seed: 长度不符合要求'],
    }
  }
  const definition = parsed.data
  const keyTrials: ListeningPrivateKey['trials'] = []
  const assetCopies: ListeningAssetCopy[] = []
  const publicTrials = definition.trials.map(trial => {
    const reverse = Number.parseInt(sha256(`${seed}\0${definition.studyId}\0${trial.id}\0order`).slice(0, 2), 16) % 2 === 1
    const ordered = reverse ? [...trial.candidates].reverse() : [...trial.candidates]
    const stimuli = ordered.map((candidate, index) => {
      const stimulusId = `stim-${sha256(`${seed}\0${definition.studyId}\0${trial.id}\0${candidate.candidateId}`).slice(0, 16)}`
      const publicAsset = `assets/${stimulusId}${safeExtension(candidate.sourceAsset)}`
      assetCopies.push({ sourceAsset: candidate.sourceAsset, publicAsset })
      return {
        stimulusId,
        label: (index === 0 ? 'A' : 'B') as 'A' | 'B',
        asset: publicAsset,
      }
    })
    keyTrials.push({
      trialId: trial.id,
      stimuli: stimuli.map((stimulus, index) => ({
        stimulusId: stimulus.stimulusId,
        candidateId: ordered[index]!.candidateId,
        condition: ordered[index]!.condition,
      })),
    })
    return {
      trialId: trial.id,
      title: trial.title,
      brief: trial.brief,
      stimuli,
    }
  })
  const publicManifest = listeningPublicManifestSchema.parse({
    schemaVersion: 1,
    studyId: definition.studyId,
    title: definition.title,
    instructions: definition.instructions,
    dimensions: definition.dimensions,
    trials: publicTrials,
  })
  const manifestHash = sha256(JSON.stringify(publicManifest))
  const privateKey = listeningPrivateKeySchema.parse({
    schemaVersion: 1,
    studyId: definition.studyId,
    manifestHash,
    trials: keyTrials,
  })
  return { publicManifest, privateKey, assetCopies }
}

type ValidatedStudy = Readonly<{
  manifest: ListeningPublicManifest
  key: ListeningPrivateKey
  responses: readonly ListeningResponse[]
}>

function validateStudyInputs(
  rawManifest: unknown,
  rawKey: unknown,
  rawResponses: unknown,
): ValidatedStudy | ListeningStudyError {
  const manifest = listeningPublicManifestSchema.safeParse(rawManifest)
  const key = listeningPrivateKeySchema.safeParse(rawKey)
  const responseArray = z.array(listeningResponseSchema).safeParse(rawResponses)
  const issues = [
    ...(manifest.success ? [] : issueMessages(manifest.error)),
    ...(key.success ? [] : issueMessages(key.error)),
    ...(responseArray.success ? [] : issueMessages(responseArray.error)),
  ]
  if (!manifest.success || !key.success || !responseArray.success) {
    return {
      code: 'invalid_listening_responses',
      message: '盲听评分输入未通过结构校验。',
      issues,
    }
  }
  if (manifest.data.studyId !== key.data.studyId ||
      sha256(JSON.stringify(manifest.data)) !== key.data.manifestHash) {
    issues.push('manifest: 公开清单与私有条件 key 不匹配')
  }
  const trialById = new Map(manifest.data.trials.map(trial => [trial.trialId, trial]))
  const keyByTrial = new Map(key.data.trials.map(trial => [trial.trialId, trial]))
  const evaluatorIds = new Set<string>()
  for (const response of responseArray.data) {
    if (response.studyId !== manifest.data.studyId) issues.push(`${response.evaluatorId}: studyId 不匹配`)
    if (evaluatorIds.has(response.evaluatorId)) issues.push(`${response.evaluatorId}: evaluatorId 重复`)
    evaluatorIds.add(response.evaluatorId)
    if (new Set(response.trials.map(trial => trial.trialId)).size !== manifest.data.trials.length ||
        response.trials.length !== manifest.data.trials.length) {
      issues.push(`${response.evaluatorId}: 必须且只能评分全部试次一次`)
    }
    for (const trialResponse of response.trials) {
      const trial = trialById.get(trialResponse.trialId)
      const privateTrial = keyByTrial.get(trialResponse.trialId)
      if (trial === undefined || privateTrial === undefined) {
        issues.push(`${response.evaluatorId}.${trialResponse.trialId}: 未知试次`)
        continue
      }
      const expectedStimuli = trial.stimuli.map(item => item.stimulusId).sort()
      const observedStimuli = trialResponse.scores.map(item => item.stimulusId).sort()
      if (new Set(observedStimuli).size !== 2 || JSON.stringify(observedStimuli) !== JSON.stringify(expectedStimuli)) {
        issues.push(`${response.evaluatorId}.${trialResponse.trialId}: 必须为两个试听样本各评分一次`)
      }
      if (trialResponse.preference !== 'tie' && !expectedStimuli.includes(trialResponse.preference)) {
        issues.push(`${response.evaluatorId}.${trialResponse.trialId}: preference 必须是本试次样本或 tie`)
      }
      const dimensions = manifest.data.dimensions.map(item => item.id).sort()
      for (const stimulusScore of trialResponse.scores) {
        if (JSON.stringify(Object.keys(stimulusScore.values).sort()) !== JSON.stringify(dimensions)) {
          issues.push(`${response.evaluatorId}.${trialResponse.trialId}.${stimulusScore.stimulusId}: 评分维度必须完整且无额外字段`)
        }
      }
    }
  }
  if (issues.length > 0) {
    return {
      code: 'invalid_listening_responses',
      message: '盲听评分不完整或与实验清单不一致。',
      issues,
    }
  }
  return { manifest: manifest.data, key: key.data, responses: responseArray.data }
}

export type ListeningStudyReport = Readonly<{
  schemaVersion: 1
  studyId: string
  status: 'insufficient_data' | 'ready'
  evaluatorCount: number
  trialCount: number
  minimumEvaluators: number
  conditions: readonly Readonly<{
    condition: string
    preferenceWins: number
    dimensionScores: Readonly<Record<string, Readonly<{
      count: number
      mean: number
      distribution: Readonly<Record<'1' | '2' | '3' | '4' | '5', number>>
    }>>>
  }>[]
  ties: number
  meanPreferenceMajorityShare: number | null
  limitations: readonly string[]
}>

const rounded = (value: number) => Number(value.toFixed(4))

export function buildListeningStudyReport(input: Readonly<{
  manifest: unknown
  privateKey: unknown
  responses: unknown
  minimumEvaluators?: number
}>): ListeningStudyReport | ListeningStudyError {
  const validated = validateStudyInputs(input.manifest, input.privateKey, input.responses)
  if ('code' in validated) return validated
  const minimumEvaluators = input.minimumEvaluators ?? 10
  if (!Number.isSafeInteger(minimumEvaluators) || minimumEvaluators < 3 || minimumEvaluators > 100) {
    return {
      code: 'invalid_listening_responses',
      message: '预注册最小评审人数必须是 3–100 的整数。',
      issues: ['minimumEvaluators: 必须是 3–100 的整数'],
    }
  }
  const conditionByStimulus = new Map<string, string>()
  for (const trial of validated.key.trials) {
    for (const stimulus of trial.stimuli) {
      conditionByStimulus.set(stimulus.stimulusId, stimulus.condition)
    }
  }
  const conditions = [...new Set(validated.key.trials.flatMap(trial =>
    trial.stimuli.map(stimulus => stimulus.condition)))].sort()
  const values = new Map<string, Map<string, number[]>>()
  const wins = new Map(conditions.map(condition => [condition, 0]))
  let ties = 0
  const preferenceVotes = new Map<string, Map<string, number>>()
  for (const response of validated.responses) {
    for (const trial of response.trials) {
      for (const score of trial.scores) {
        const condition = conditionByStimulus.get(score.stimulusId)!
        const byDimension = values.get(condition) ?? new Map<string, number[]>()
        values.set(condition, byDimension)
        for (const [dimension, value] of Object.entries(score.values)) {
          const dimensionValues = byDimension.get(dimension) ?? []
          dimensionValues.push(value)
          byDimension.set(dimension, dimensionValues)
        }
      }
      const votes = preferenceVotes.get(trial.trialId) ?? new Map<string, number>()
      preferenceVotes.set(trial.trialId, votes)
      if (trial.preference === 'tie') {
        ties += 1
        votes.set('tie', (votes.get('tie') ?? 0) + 1)
      } else {
        const condition = conditionByStimulus.get(trial.preference)!
        wins.set(condition, (wins.get(condition) ?? 0) + 1)
        votes.set(condition, (votes.get(condition) ?? 0) + 1)
      }
    }
  }
  const majorityShares = [...preferenceVotes.values()].flatMap(votes => {
    const total = [...votes.values()].reduce((sum, count) => sum + count, 0)
    return total === 0 ? [] : [Math.max(...votes.values()) / total]
  })
  return {
    schemaVersion: 1,
    studyId: validated.manifest.studyId,
    status: validated.responses.length >= minimumEvaluators ? 'ready' : 'insufficient_data',
    evaluatorCount: validated.responses.length,
    trialCount: validated.manifest.trials.length,
    minimumEvaluators,
    conditions: conditions.map(condition => ({
      condition,
      preferenceWins: wins.get(condition) ?? 0,
      dimensionScores: Object.fromEntries(validated.manifest.dimensions.map(dimension => {
        const scores = values.get(condition)?.get(dimension.id) ?? []
        return [dimension.id, {
          count: scores.length,
          mean: scores.length === 0 ? 0 : rounded(scores.reduce((sum, value) => sum + value, 0) / scores.length),
          distribution: Object.fromEntries([1, 2, 3, 4, 5].map(value => [
            String(value), scores.filter(score => score === value).length,
          ])) as Record<'1' | '2' | '3' | '4' | '5', number>,
        }]
      })),
    })),
    ties,
    meanPreferenceMajorityShare: majorityShares.length === 0
      ? null
      : rounded(majorityShares.reduce((sum, value) => sum + value, 0) / majorityShares.length),
    limitations: [
      'ready 只表示达到预设最小样本数，不自动证明差异具有统计显著性或可推广到所有游戏场景。',
      '报告必须与招募方式、试听设备、响度归一化方法和失败案例一起解释。',
    ],
  }
}
