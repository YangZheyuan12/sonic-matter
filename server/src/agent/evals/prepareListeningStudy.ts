import { writeListeningStudyPack } from '../listeningStudyFiles.ts'

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index < 0 ? undefined : process.argv[index + 1]
}

const definitionPath = option('--definition')
const outputDir = option('--output')
if (definitionPath === undefined || outputDir === undefined) {
  console.error('用法：npm run study:listening:prepare -- --definition <definition.json> --output <新目录>')
  process.exitCode = 1
} else {
  try {
    const result = await writeListeningStudyPack({ definitionPath, outputDir })
    console.log(`盲听包已生成：${result.copiedAssets} 个匿名素材；公开清单 ${result.publicManifestPath}；私有 key ${result.privateKeyPath}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : '盲听包生成失败。')
    process.exitCode = 1
  }
}
