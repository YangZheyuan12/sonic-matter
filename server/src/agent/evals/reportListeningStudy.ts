import { writeListeningStudyReport } from '../listeningStudyFiles.ts'

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index < 0 ? undefined : process.argv[index + 1]
}

const manifestPath = option('--manifest')
const privateKeyPath = option('--key')
const responsesPath = option('--responses')
const outputDir = option('--output')
const minimumRaw = option('--minimum')
if ([manifestPath, privateKeyPath, responsesPath, outputDir].some(value => value === undefined)) {
  console.error('用法：npm run study:listening:report -- --manifest <manifest.json> --key <condition-key.json> --responses <responses.json> --output <新目录> [--minimum 5]')
  process.exitCode = 1
} else {
  const minimumEvaluators = minimumRaw === undefined ? undefined : Number(minimumRaw)
  if (minimumEvaluators !== undefined && !Number.isSafeInteger(minimumEvaluators)) {
    console.error('--minimum 必须是整数。')
    process.exitCode = 1
  } else {
    try {
      const result = await writeListeningStudyReport({
        manifestPath: manifestPath!,
        privateKeyPath: privateKeyPath!,
        responsesPath: responsesPath!,
        outputDir: outputDir!,
        ...(minimumEvaluators === undefined ? {} : { minimumEvaluators }),
      })
      console.log(`盲听报告状态：${result.report.status}；匿名评审 ${result.report.evaluatorCount} 人；报告 ${result.markdownPath}`)
    } catch (error) {
      console.error(error instanceof Error ? error.message : '盲听报告生成失败。')
      process.exitCode = 1
    }
  }
}
