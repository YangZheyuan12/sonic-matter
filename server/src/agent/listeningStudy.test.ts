import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildListeningStudyReport,
  prepareListeningStudy,
  type ListeningPublicManifest,
  type ListeningPrivateKey,
  type ListeningResponse,
} from './listeningStudy.ts'

const definition = {
  schemaVersion: 1,
  studyId: 'indie-game-music-01',
  title: '独立游戏音乐盲听',
  instructions: '佩戴耳机，在不知道生成来源的情况下完整试听 A 与 B。',
  dimensions: [
    { id: 'scene_fit', label: '场景适配', description: '音乐与游戏 Brief 的匹配程度。' },
    { id: 'motif_identity', label: '旋律辨识度', description: '主题动机是否清晰且可辨认。' },
    { id: 'loopability', label: '循环耐听度', description: '重复播放时是否自然。' },
    { id: 'arrangement_clarity', label: '层次清晰度', description: '各声部关系是否清楚。' },
  ],
  trials: [{
    id: 'forest', title: '夜间森林', brief: '低照度探索，平静但略有不安。',
    candidates: [
      { candidateId: 'baseline-forest', condition: 'baseline', sourceAsset: 'private/baseline-forest.wav' },
      { candidateId: 'agent-forest', condition: 'agent', sourceAsset: 'private/agent-forest.wav' },
    ],
  }, {
    id: 'battle', title: '机械 Boss', brief: '高压战斗，节奏需要清楚。',
    candidates: [
      { candidateId: 'baseline-battle', condition: 'baseline', sourceAsset: 'private/baseline-battle.mp3' },
      { candidateId: 'agent-battle', condition: 'agent', sourceAsset: 'private/agent-battle.mp3' },
    ],
  }],
} as const

function prepared() {
  const result = prepareListeningStudy(definition, 'private-seed-2026-12-04')
  assert.equal('code' in result, false)
  if ('code' in result) throw new Error(result.message)
  return result
}

function responseOf(
  manifest: ListeningPublicManifest,
  evaluatorId: string,
  values: readonly [number, number],
  prefer: 'first' | 'second' | 'tie',
): ListeningResponse {
  return {
    schemaVersion: 1,
    studyId: manifest.studyId,
    evaluatorId,
    trials: manifest.trials.map(trial => ({
      trialId: trial.trialId,
      scores: trial.stimuli.map((stimulus, index) => ({
        stimulusId: stimulus.stimulusId,
        values: Object.fromEntries(manifest.dimensions.map(dimension => [
          dimension.id, values[index],
        ])),
      })),
      preference: prefer === 'tie'
        ? 'tie'
        : trial.stimuli[prefer === 'first' ? 0 : 1]!.stimulusId,
    })),
  }
}

test('相同私有种子生成稳定的盲化清单，公开文件不泄露条件和源路径', () => {
  const first = prepared()
  const second = prepared()
  assert.deepEqual(first, second)
  assert.equal(first.assetCopies.length, 4)
  const publicText = JSON.stringify(first.publicManifest)
  assert.doesNotMatch(publicText, /baseline|agent|private|seed|sourceAsset/)
  assert.match(publicText, /assets\/stim-[a-f0-9]{16}\.(wav|mp3)/)
  const privateText = JSON.stringify(first.privateKey)
  assert.match(privateText, /baseline/)
  assert.match(privateText, /agent/)
  assert.doesNotMatch(privateText, /sourceAsset|private\//)
})

test('评分必须完整覆盖清单、两个样本和全部维度', () => {
  const pack = prepared()
  const valid = responseOf(pack.publicManifest, 'listener-01', [3, 4], 'second')
  const incomplete = structuredClone(valid)
  incomplete.trials[0]!.scores[0]!.values = { scene_fit: 4 }
  const report = buildListeningStudyReport({
    manifest: pack.publicManifest,
    privateKey: pack.privateKey,
    responses: [incomplete],
  })
  assert.equal('code' in report, true)
  if ('code' in report) {
    assert.equal(report.code, 'invalid_listening_responses')
    assert.match(report.issues.join(' '), /评分维度必须完整/)
  }

  const duplicate = buildListeningStudyReport({
    manifest: pack.publicManifest,
    privateKey: pack.privateKey,
    responses: [valid, valid],
  })
  assert.equal('code' in duplicate, true)
  if ('code' in duplicate) assert.match(duplicate.issues.join(' '), /evaluatorId 重复/)
})

test('报告解盲后按条件汇总分布与偏好，样本不足时不宣称结论就绪', () => {
  const pack = prepared()
  const firstTrialKey = pack.privateKey.trials[0]!
  const firstPublic = pack.publicManifest.trials[0]!
  const agentStimulus = firstTrialKey.stimuli.find(item => item.condition === 'agent')!.stimulusId
  const agentIsFirst = firstPublic.stimuli[0]!.stimulusId === agentStimulus
  const responses = [
    responseOf(pack.publicManifest, 'listener-01', agentIsFirst ? [5, 2] : [2, 5], agentIsFirst ? 'first' : 'second'),
    responseOf(pack.publicManifest, 'listener-02', agentIsFirst ? [4, 3] : [3, 4], agentIsFirst ? 'first' : 'second'),
    responseOf(pack.publicManifest, 'listener-03', [3, 3], 'tie'),
  ]
  const report = buildListeningStudyReport({
    manifest: pack.publicManifest,
    privateKey: pack.privateKey,
    responses,
    minimumEvaluators: 5,
  })
  assert.equal('code' in report, false)
  if ('code' in report) return
  assert.equal(report.status, 'insufficient_data')
  assert.equal(report.evaluatorCount, 3)
  assert.equal(report.trialCount, 2)
  assert.equal(report.ties, 2)
  assert.equal(report.conditions.find(item => item.condition === 'agent')?.preferenceWins, 4)
  assert.equal(report.conditions.find(item => item.condition === 'baseline')?.preferenceWins, 0)
  assert.equal(report.conditions.find(item => item.condition === 'agent')?.dimensionScores.scene_fit?.count, 6)
  assert.match(report.limitations.join(' '), /不自动证明差异具有统计显著性/)
})

test('达到预注册最小人数后只标记 ready，不生成统计显著性结论', () => {
  const pack = prepared()
  const responses = Array.from({ length: 5 }, (_, index) =>
    responseOf(pack.publicManifest, `listener-${index + 1}`, [3, 4], 'second'))
  const report = buildListeningStudyReport({
    manifest: pack.publicManifest,
    privateKey: pack.privateKey,
    responses,
    minimumEvaluators: 5,
  })
  assert.equal('code' in report, false)
  if ('code' in report) return
  assert.equal(report.status, 'ready')
  assert.equal('significant' in report, false)

  const invalidMinimum = buildListeningStudyReport({
    manifest: pack.publicManifest,
    privateKey: pack.privateKey,
    responses,
    minimumEvaluators: Number.NaN,
  })
  assert.equal('code' in invalidMinimum, true)
  if ('code' in invalidMinimum) assert.match(invalidMinimum.message, /3–100 的整数/)
})
