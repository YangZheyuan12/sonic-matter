import { randomBytes } from 'node:crypto'
import { constants, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  buildListeningStudyReport,
  prepareListeningStudy,
  type ListeningStudyReport,
} from './listeningStudy.ts'

async function readJson(filePath: string): Promise<unknown> {
  return JSON.parse(await readFile(filePath, 'utf8'))
}

/** 输出目录必须是新目录；私有条件 key 与可公开托管的 public/ 严格分开。 */
export async function writeListeningStudyPack(input: Readonly<{
  definitionPath: string
  outputDir: string
  seed?: string
}>): Promise<Readonly<{
  publicManifestPath: string
  privateKeyPath: string
  copiedAssets: number
}>> {
  const definitionPath = path.resolve(input.definitionPath)
  const outputDir = path.resolve(input.outputDir)
  const definition = await readJson(definitionPath)
  const prepared = prepareListeningStudy(
    definition,
    input.seed ?? randomBytes(32).toString('base64url'),
  )
  if ('code' in prepared) throw new Error(`${prepared.message} ${prepared.issues.join('; ')}`)

  const publicDir = path.join(outputDir, 'public')
  const assetDir = path.join(publicDir, 'assets')
  const privateDir = path.join(outputDir, 'private')
  await Promise.all([
    mkdir(assetDir, { recursive: true }),
    mkdir(privateDir, { recursive: true }),
  ])
  for (const asset of prepared.assetCopies) {
    const source = path.resolve(path.dirname(definitionPath), asset.sourceAsset)
    const target = path.join(publicDir, ...asset.publicAsset.split('/'))
    await copyFile(source, target, constants.COPYFILE_EXCL)
  }
  const publicManifestPath = path.join(publicDir, 'manifest.json')
  const privateKeyPath = path.join(privateDir, 'condition-key.json')
  await Promise.all([
    writeFile(
      publicManifestPath,
      `${JSON.stringify(prepared.publicManifest, null, 2)}\n`,
      { encoding: 'utf8', flag: 'wx' },
    ),
    writeFile(
      privateKeyPath,
      `${JSON.stringify(prepared.privateKey, null, 2)}\n`,
      { encoding: 'utf8', flag: 'wx', mode: 0o600 },
    ),
  ])
  return {
    publicManifestPath,
    privateKeyPath,
    copiedAssets: prepared.assetCopies.length,
  }
}

function reportMarkdown(report: ListeningStudyReport): string {
  const dimensions = report.conditions[0] === undefined
    ? []
    : Object.keys(report.conditions[0].dimensionScores)
  return [
    '# 音乐盲听实验报告',
    '',
    `状态：\`${report.status}\`；匿名评审：${report.evaluatorCount}；试次：${report.trialCount}；预注册最小人数：${report.minimumEvaluators}。`,
    '',
    '| 条件 | 偏好胜出 | ' + dimensions.join(' | ') + ' |',
    '| --- | ---: | ' + dimensions.map(() => '---:').join(' | ') + ' |',
    ...report.conditions.map(condition =>
      `| ${condition.condition} | ${condition.preferenceWins} | ${dimensions.map(dimension =>
        condition.dimensionScores[dimension]?.mean.toFixed(2) ?? '—').join(' | ')} |`),
    '',
    `平局：${report.ties}；平均多数偏好占比：${report.meanPreferenceMajorityShare === null ? '—' : (report.meanPreferenceMajorityShare * 100).toFixed(2) + '%'}。`,
    '',
    '## 解释边界',
    '',
    ...report.limitations.map(item => `- ${item}`),
    '',
  ].join('\n')
}

export async function writeListeningStudyReport(input: Readonly<{
  manifestPath: string
  privateKeyPath: string
  responsesPath: string
  outputDir: string
  minimumEvaluators?: number
}>): Promise<Readonly<{
  report: ListeningStudyReport
  jsonPath: string
  markdownPath: string
}>> {
  const [manifest, privateKey, responses] = await Promise.all([
    readJson(path.resolve(input.manifestPath)),
    readJson(path.resolve(input.privateKeyPath)),
    readJson(path.resolve(input.responsesPath)),
  ])
  const report = buildListeningStudyReport({
    manifest,
    privateKey,
    responses,
    ...(input.minimumEvaluators === undefined
      ? {}
      : { minimumEvaluators: input.minimumEvaluators }),
  })
  if ('code' in report) throw new Error(`${report.message} ${report.issues.join('; ')}`)
  const outputDir = path.resolve(input.outputDir)
  await mkdir(outputDir, { recursive: true })
  const jsonPath = path.join(outputDir, 'listening-report.json')
  const markdownPath = path.join(outputDir, 'listening-report.md')
  await Promise.all([
    writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' }),
    writeFile(markdownPath, reportMarkdown(report), { encoding: 'utf8', flag: 'wx' }),
  ])
  return { report, jsonPath, markdownPath }
}
