import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { writeListeningStudyPack, writeListeningStudyReport } from './listeningStudyFiles.ts'

const definition = {
  schemaVersion: 1,
  studyId: 'file-study',
  title: '文件盲听实验',
  instructions: '完整试听两个匿名样本。',
  dimensions: [
    { id: 'scene_fit', label: '场景适配', description: '与场景的匹配程度。' },
  ],
  trials: [{
    id: 'forest', title: '森林', brief: '安静探索。',
    candidates: [
      { candidateId: 'base', condition: 'baseline', sourceAsset: 'assets/base.wav' },
      { candidateId: 'new', condition: 'agent', sourceAsset: 'assets/new.wav' },
    ],
  }],
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sonic-listening-'))
  const assets = path.join(root, 'assets')
  await mkdir(assets)
  await Promise.all([
    writeFile(path.join(assets, 'base.wav'), 'baseline-audio'),
    writeFile(path.join(assets, 'new.wav'), 'agent-audio'),
    writeFile(path.join(root, 'definition.json'), JSON.stringify(definition)),
  ])
  const pack = await writeListeningStudyPack({
    definitionPath: path.join(root, 'definition.json'),
    outputDir: path.join(root, 'pack'),
    seed: 'private-file-seed-2026',
  })
  return { root, pack }
}

test('文件准备器复制为不透明素材名并隔离公开清单与私有 key', async () => {
  const { pack } = await fixture()
  assert.equal(pack.copiedAssets, 2)
  const [manifestText, keyText] = await Promise.all([
    readFile(pack.publicManifestPath, 'utf8'),
    readFile(pack.privateKeyPath, 'utf8'),
  ])
  assert.doesNotMatch(manifestText, /baseline|agent|base\.wav|new\.wav/)
  assert.match(keyText, /baseline/)
  assert.match(keyText, /agent/)
  const manifest = JSON.parse(manifestText) as { trials: Array<{ stimuli: Array<{ asset: string }> }> }
  for (const stimulus of manifest.trials[0]!.stimuli) {
    const copied = path.join(path.dirname(pack.publicManifestPath), ...stimulus.asset.split('/'))
    assert.ok((await readFile(copied)).length > 0)
  }
})

test('文件报告器写出不足样本状态而不伪造结论', async () => {
  const { root, pack } = await fixture()
  const manifest = JSON.parse(await readFile(pack.publicManifestPath, 'utf8')) as {
    studyId: string
    dimensions: Array<{ id: string }>
    trials: Array<{ trialId: string; stimuli: Array<{ stimulusId: string }> }>
  }
  const trial = manifest.trials[0]!
  const response = {
    schemaVersion: 1,
    studyId: manifest.studyId,
    evaluatorId: 'listener-01',
    trials: [{
      trialId: trial.trialId,
      scores: trial.stimuli.map(stimulus => ({
        stimulusId: stimulus.stimulusId,
        values: { scene_fit: 4 },
      })),
      preference: 'tie',
    }],
  }
  const responsesPath = path.join(root, 'responses.json')
  await writeFile(responsesPath, JSON.stringify([response]))
  const output = await writeListeningStudyReport({
    manifestPath: pack.publicManifestPath,
    privateKeyPath: pack.privateKeyPath,
    responsesPath,
    outputDir: path.join(root, 'report'),
    minimumEvaluators: 5,
  })
  assert.equal(output.report.status, 'insufficient_data')
  const markdown = await readFile(output.markdownPath, 'utf8')
  assert.match(markdown, /insufficient_data/)
  assert.match(markdown, /不自动证明差异具有统计显著性/)
})
