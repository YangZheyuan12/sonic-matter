import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import express from 'express'
import { createAuth } from './auth.ts'
import { AuthStore } from './authStore.ts'
import { errorHandler, requestContext } from './http.ts'
import { agentRequirementsRouter } from './agentRequirements.ts'
import type { ParsedAgentRequirement } from './agent/requirementParser.ts'

const project = {
  title: '要求解析测试工程',
  tempo: 92,
  key: 'C Major',
  duration: 10,
  tracks: [{
    id: 'melody',
    name: '主旋律',
    kind: 'midi' as const,
    instrument: 'Synth Lead',
    color: '#7dd3fc',
    notes: [{ id: 'n1', pitch: 60, start: 0, duration: 1, velocity: 90 }],
  }],
}

async function fixture(t: TestContext) {
  const password = randomBytes(24).toString('base64url')
  const dir = mkdtempSync(path.join(tmpdir(), 'sonic-requirement-api-'))
  const authStore = new AuthStore(dir)
  authStore.initializeFixedAccounts({ admin: password, user: password })
  const app = express()
  app.use(requestContext(), express.json())
  const auth = createAuth(authStore, { secureCookie: false })
  app.use('/api/auth', auth.router)
  app.use('/api/agent/requirements/parse', agentRequirementsRouter({ auth }))
  app.use(errorHandler)
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    authStore.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const request = (url: string, init: RequestInit = {}) => fetch(base + url, init)
  const loginResponse = await request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sonic-auth': '1' },
    body: JSON.stringify({ username: 'user', password }),
  })
  assert.equal(loginResponse.status, 200)
  const cookie = loginResponse.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  const parse = (body: unknown, headers: Record<string, string> = {}) => request(
    '/api/agent/requirements/parse',
    {
      method: 'POST',
      headers: {
        cookie,
        'content-type': 'application/json',
        'x-sonic-auth': '1',
        ...headers,
      },
      body: JSON.stringify(body),
    },
  )
  return { request, parse, cookie }
}

test('要求解析接口受认证保护，并返回可确认的本地解析结果', async (t) => {
  const f = await fixture(t)
  const body = {
    instruction: '总时长不超过 20 秒，至少 2 条轨道，加入大提琴。氛围要克制。',
    project,
  }
  const guest = await f.request('/api/agent/requirements/parse', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sonic-auth': '1' },
    body: JSON.stringify(body),
  })
  assert.equal(guest.status, 401)

  const response = await f.parse(body)
  assert.equal(response.status, 200)
  const requirement = await response.json() as ParsedAgentRequirement
  assert.equal(requirement.parserSource, 'local')
  assert.equal(requirement.requiresConfirmation, true)
  assert.ok(requirement.constraints.some(draft =>
    draft.constraint.type === 'duration_range' && draft.constraint.maxSeconds === 20,
  ))
  assert.ok(requirement.constraints.some(draft =>
    draft.constraint.type === 'required_instrument' && draft.constraint.instrument === 'cello',
  ))
  assert.ok(requirement.warnings.some(warning => warning.code === 'local_parser_limited'))
})

test('要求解析接口拒绝缺少写保护头、非法工程和内网 Agent 地址', async (t) => {
  const f = await fixture(t)
  const withoutProtection = await f.request('/api/agent/requirements/parse', {
    method: 'POST',
    headers: { cookie: f.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ instruction: '加入大提琴', project }),
  })
  assert.equal(withoutProtection.status, 403)

  const invalidProject = await f.parse({ instruction: '加入大提琴', project: {} })
  assert.equal(invalidProject.status, 400)
  assert.equal((await invalidProject.json() as { code: string }).code, 'bad_request')

  const privateEndpoint = await f.parse({
    instruction: '加入大提琴',
    project,
    agent: { baseUrl: 'http://127.0.0.1:9999' },
  })
  assert.equal(privateEndpoint.status, 400)
  assert.match(
    (await privateEndpoint.json() as { error: string }).error,
    /HTTPS|本机|内网/,
  )
})
