import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { log, redact, redactText } from './logger.ts'

const openAiShapedKey = () => `sk-${randomBytes(12).toString('hex')}`
const bearerToken = () => randomBytes(18).toString('base64url')

test('redact 按字段名整值打码', () => {
  const apiKey = openAiShapedKey()
  const authorization = `Bearer ${bearerToken()}`
  const password = bearerToken()
  const redacted = redact({
    apiKey,
    Authorization: authorization,
    nested: { userToken: 'xyz', keep: 'visible' },
    password,
    count: 3,
  }) as Record<string, unknown>
  assert.equal(redacted.apiKey, `***(${apiKey.length})`)
  assert.equal(redacted.Authorization, `***(${authorization.length})`)
  assert.equal(redacted.password, `***(${password.length})`)
  assert.deepEqual(redacted.nested, { userToken: '***(3)', keep: 'visible' })
  assert.equal(redacted.count, 3)
})

test('redact 替换字符串里出现的密钥形态', () => {
  assert.equal(redactText(`使用 ${openAiShapedKey()} 调用`), '使用 *** 调用')
  assert.match(redactText(`Authorization: Bearer ${bearerToken()}.${bearerToken()}`), /\*\*\*/)
  assert.equal(redactText('普通日志没有密钥'), '普通日志没有密钥')
  assert.deepEqual(redact([openAiShapedKey(), 'plain']), ['***', 'plain'])
})

test('redactText 清理自由文本赋值、URL 参数和 PEM 私钥', () => {
  const material = bearerToken()
  const plainValue = bearerToken()
  const rawToken = bearerToken()
  const queryToken = bearerToken()
  const privateKey = `-----BEGIN ${'PRIVATE KEY'}-----\n${material}\n-----END ${'PRIVATE KEY'}-----`
  const redacted = redactText(
    `apiKey=${plainValue} Authorization:${rawToken} ` +
    `https://example.test/?access_token=${queryToken} ${privateKey}`,
  )

  for (const secret of [plainValue, rawToken, queryToken, material]) assert.equal(redacted.includes(secret), false)
  assert.match(redacted, /apiKey=\*\*\*/)
  assert.match(redacted, /Authorization:\*\*\*/)
  assert.match(redacted, /access_token=\*\*\*/)
})

test('redact 能处理 Error 与循环深度', () => {
  const redacted = redact(new Error(`bad key ${openAiShapedKey()}`)) as Record<string, unknown>
  assert.equal(redacted.name, 'Error')
  assert.equal(redacted.message, 'bad key ***')

  let deep: Record<string, unknown> = { leaf: true }
  for (let index = 0; index < 10; index += 1) deep = { child: deep }
  assert.doesNotThrow(() => JSON.stringify(redact(deep)))
})

test('日志按级别过滤并写入 stdout / stderr', () => {
  const out: string[] = []
  const err: string[] = []
  const originalOut = process.stdout.write.bind(process.stdout)
  const originalErr = process.stderr.write.bind(process.stderr)
  const originalLevel = process.env.LOG_LEVEL
  process.stdout.write = ((chunk: string) => {
    out.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string) => {
    err.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    process.env.LOG_LEVEL = 'warn'
    const apiKey = openAiShapedKey()
    log('info', '这条会被过滤')
    log('warn', '这条要留下', { requestId: 'r1', apiKey })
    log('error', '错误写到 stderr', { code: 'internal_error' })
  } finally {
    process.stdout.write = originalOut
    process.stderr.write = originalErr
    if (originalLevel === undefined) delete process.env.LOG_LEVEL
    else process.env.LOG_LEVEL = originalLevel
  }
  assert.equal(out.length, 1)
  assert.match(out[0], /WARN\s+这条要留下/)
  assert.match(out[0], /"requestId":"r1"/)
  assert.match(out[0], /"apiKey":"\*\*\*\(27\)"/)
  assert.equal(err.length, 1)
  assert.match(err[0], /ERROR\s+错误写到 stderr/)
})
