import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { AgentRunStore } from './runStore.ts'
import type { ConfirmedAgentRequirement } from './requirementParser.ts'
import type { AgentRun, AgentStep } from './types.ts'

function tempStore(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sonic-agent-runs-'))
  const store = new AgentRunStore(dir)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, store }
}

const runningStep = (): AgentStep => ({
  id: 'step-1',
  kind: 'tool',
  status: 'running',
  title: '更新主旋律',
  toolCalls: [{
    id: 'call-1',
    toolName: 'update_track',
    status: 'running',
    inputSummary: '{"trackId":"melody"}',
    startedAt: 1_100,
  }],
  startedAt: 1_100,
})

const run = (overrides: Partial<AgentRun> = {}): AgentRun => ({
  id: 'run-1',
  status: 'executing',
  instruction: '把主旋律改成低音乐器',
  createdAt: 1_000,
  updatedAt: 1_100,
  steps: [runningStep()],
  ...overrides,
})

const requirementContext = (): ConfirmedAgentRequirement => ({
  schemaVersion: 1,
  instruction: '总时长不超过 20 秒，至少 2 条轨道。',
  parserSource: 'local',
  constraints: [{
    constraint: {
      id: 'req-duration-range-01',
      type: 'duration_range',
      minSeconds: 1,
      maxSeconds: 20,
    },
    source: 'local_fallback',
    sourceText: '总时长不超过 20 秒',
    confidence: 'exact',
    editable: true,
    requiresConfirmation: true,
  }, {
    constraint: {
      id: 'req-track-count-01',
      type: 'track_count',
      min: 2,
      max: 32,
    },
    source: 'local_fallback',
    sourceText: '至少 2 条轨道',
    confidence: 'exact',
    editable: true,
    requiresConfirmation: true,
  }],
  preferences: [],
  warnings: [],
  blockingIssues: [],
  requiresConfirmation: true,
  confirmedAt: 1_000,
})

test('创建 Run 后可按 ID 读取完整的 Step 和 Tool Call', (t) => {
  const { store } = tempStore(t)
  const created = store.create(run())

  assert.deepEqual(created, run())
  assert.deepEqual(store.get('run-1'), run())
  assert.equal(store.get('missing-run'), null)
})

test('只检查恢复候选时保持空 Store 惰性，不创建数据库', (t) => {
  const { store } = tempStore(t)
  assert.equal(store.hasDatabase(), false)
  assert.equal(store.hasDatabase(), false)
})

test('关闭并重新打开 Store 后仍能查询已完成 Run', (t) => {
  const { dir, store } = tempStore(t)
  const finished: AgentRun = run({
    status: 'completed',
    updatedAt: 1_300,
    summary: '候选工程已通过验收',
    steps: [{
      ...runningStep(),
      status: 'succeeded',
      summary: '轨道更新完成',
      finishedAt: 1_200,
      toolCalls: [{
        id: 'call-1',
        toolName: 'update_track',
        status: 'succeeded',
        inputSummary: '{"trackId":"melody"}',
        outputSummary: '{"changed":true}',
        startedAt: 1_100,
        finishedAt: 1_200,
      }],
    }],
  })
  store.create(finished)
  store.close()

  const reopened = new AgentRunStore(dir)
  try {
    assert.deepEqual(reopened.get(finished.id), finished)
  } finally {
    reopened.close()
  }
})

test('重复更新同一步骤时替换 Trace，不生成重复 Tool Call', (t) => {
  const { store } = tempStore(t)
  store.create(run())
  const finished: AgentRun = run({
    status: 'validating',
    updatedAt: 1_200,
    steps: [{
      ...runningStep(),
      status: 'succeeded',
      summary: '轨道更新完成',
      finishedAt: 1_200,
      toolCalls: [{
        id: 'call-1',
        toolName: 'update_track',
        status: 'succeeded',
        inputSummary: '{"trackId":"melody"}',
        outputSummary: '{"changed":true}',
        startedAt: 1_100,
        finishedAt: 1_200,
      }],
    }],
  })

  assert.deepEqual(store.update(finished), finished)
  assert.deepEqual(store.update(finished), finished)
  assert.deepEqual(store.get(finished.id), finished)

  const db = new DatabaseSync(store.databasePath, { readOnly: true })
  try {
    const counts = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM agent_steps WHERE run_id = ?) AS steps,
        (SELECT COUNT(*) FROM agent_tool_calls WHERE run_id = ?) AS calls
    `).get(finished.id, finished.id) as { steps: number; calls: number }
    assert.equal(counts.steps, 1)
    assert.equal(counts.calls, 1)
  } finally {
    db.close()
  }
})

test('创建和更新不会隐式创建另一个 Run', (t) => {
  const { store } = tempStore(t)
  assert.equal(store.update(run({ id: 'not-created' })), null)
  store.create(run())
  assert.throws(() => store.create(run()), /UNIQUE constraint failed/)
})

test('数据库和查询结果均不包含 API Key 或 Authorization 值', (t) => {
  const { store } = tempStore(t)
  const secret = `sk-${randomBytes(18).toString('base64url')}`
  const authorization = `Bearer ${randomBytes(18).toString('base64url')}`
  const unsafe: AgentRun = run({
    instruction: `更新工程；apiKey=${secret}`,
    steps: [{
      ...runningStep(),
      title: `调用工具；Authorization: ${authorization}`,
      toolCalls: [{
        ...runningStep().toolCalls[0]!,
        inputSummary: JSON.stringify({
          trackId: 'melody',
          Authorization: authorization,
          apiKey: secret,
        }),
      }],
    }],
  })

  const created = store.create(unsafe)
  const loaded = store.get(unsafe.id)
  for (const value of [JSON.stringify(created), JSON.stringify(loaded)]) {
    assert.equal(value.includes(secret), false)
    assert.equal(value.includes(authorization), false)
    assert.match(value, /\*\*\*/)
  }

  store.close()
  const databaseBytes = readFileSync(store.databasePath).toString('utf8')
  assert.equal(databaseBytes.includes(secret), false)
  assert.equal(databaseBytes.includes(authorization), false)
})

test('账号绑定的 Run 持久化工程快照，并以事务保证审批幂等', (t) => {
  const { dir, store } = tempStore(t)
  const project = {
    title: '待审批工程',
    tempo: 90,
    key: 'C Major',
    duration: 10,
    tracks: [{
      id: 'melody',
      name: '主旋律',
      kind: 'midi' as const,
      instrument: 'Cello',
      color: '#ffffff',
      notes: [],
    }],
  }
  const awaiting = run({
    status: 'awaiting_approval',
    updatedAt: 1_200,
    steps: [],
  })
  store.createOwned({
    run: awaiting,
    ownerId: 'account-user',
    sourceProject: project,
    constraints: [{
      id: 'need-cello',
      type: 'required_instrument',
      instrument: 'Cello',
    }],
  })
  store.setCandidateProject(awaiting.id, 'account-user', project)

  const first = store.decideOwned(awaiting.id, 'account-user', 'approved', 1_300)
  const second = store.decideOwned(awaiting.id, 'account-user', 'approved', 1_400)
  assert.equal(first.kind, 'updated')
  assert.equal(second.kind, 'idempotent')
  if (first.kind === 'updated' && second.kind === 'idempotent') {
    assert.equal(first.resource.run.status, 'completed')
    assert.deepEqual(second.resource.approvedProject, project)
    assert.equal(second.resource.run.updatedAt, first.resource.run.updatedAt)
  }
  assert.equal(store.getOwned(awaiting.id, 'another-account'), null)

  store.close()
  const reopened = new AgentRunStore(dir)
  try {
    const loaded = reopened.getOwned(awaiting.id, 'account-user')
    assert.equal(loaded?.decision, 'approved')
    assert.deepEqual(loaded?.approvedProject, project)
  } finally {
    reopened.close()
  }
})

test('确认后的动态要求跨重启持久化，旧资源表会自动增加确认记录列', (t) => {
  const { dir, store } = tempStore(t)
  const database = new DatabaseSync(store.databasePath)
  database.exec(`
    CREATE TABLE agent_run_resources (
      run_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      constraints_json TEXT NOT NULL,
      source_project_json TEXT NOT NULL,
      candidate_project_json TEXT,
      approved_project_json TEXT,
      decision TEXT,
      decided_at INTEGER
    );
  `)
  database.close()
  const project = {
    title: '迁移测试工程',
    tempo: 90,
    key: 'C Major',
    duration: 10,
    tracks: [{
      id: 'melody',
      name: '主旋律',
      kind: 'midi' as const,
      instrument: 'Cello',
      color: '#ffffff',
      notes: [],
    }],
  }
  const context = requirementContext()
  const created = store.createOwned({
    run: run({ instruction: context.instruction }),
    ownerId: 'account-user',
    sourceProject: project,
    constraints: context.constraints.map(draft => draft.constraint),
    requirementContext: context,
  })
  assert.deepEqual(created.requirementContext, context)
  store.close()

  const reopened = new AgentRunStore(dir)
  try {
    assert.deepEqual(
      reopened.getOwned('run-1', 'account-user')?.requirementContext,
      context,
    )
    const migrated = new DatabaseSync(reopened.databasePath, { readOnly: true })
    try {
      const columns = migrated.prepare('PRAGMA table_info(agent_run_resources)').all() as Array<{
        name: string
      }>
      assert.ok(columns.some(column => column.name === 'requirement_context_json'))
      for (const name of [
        'recovery_policy',
        'recovery_attempts',
        'execution_owner',
        'lease_expires_at',
        'recovery_connection_json',
      ]) assert.ok(columns.some(column => column.name === name), name)
    } finally {
      migrated.close()
    }
  } finally {
    reopened.close()
  }
})

test('过期租约只能被原子接管一次，第二次中断达到恢复上限后明确失败', (t) => {
  const { store } = tempStore(t)
  const sourceProject = {
    title: '恢复测试工程', tempo: 90, key: 'C Major', duration: 10,
    tracks: [{
      id: 'melody', name: '主旋律', kind: 'midi' as const,
      instrument: 'Synth Lead', color: '#ffffff', notes: [],
    }],
  }
  store.createOwned({
    run: run(),
    ownerId: 'account-user',
    constraints: [{
      id: 'duration', type: 'duration_range', minSeconds: 1, maxSeconds: 120,
    }],
    sourceProject,
    recoveryPolicy: 'automatic',
    recoveryConnection: { model: 'server-model', protocol: 'responses' },
    executionLease: { owner: 'dead-worker', expiresAt: 1_150 },
  })
  store.setCandidateProject('run-1', 'account-user', {
    ...sourceProject,
    title: '未确认的内存候选',
  })

  const claimed = store.claimRecoverableRuns({
    leaseOwner: 'new-worker',
    now: 1_200,
    leaseExpiresAt: 2_200,
    maxAttempts: 1,
  })
  assert.equal(claimed.length, 1)
  assert.equal(claimed[0]?.run.status, 'planning')
  assert.equal(claimed[0]?.recoveryAttempts, 1)
  assert.equal(claimed[0]?.candidateProject, undefined)
  assert.deepEqual(claimed[0]?.recoveryConnection, {
    model: 'server-model', protocol: 'responses',
  })
  assert.equal(store.claimRecoverableRuns({
    leaseOwner: 'competing-worker',
    now: 1_300,
    leaseExpiresAt: 2_300,
    maxAttempts: 1,
  }).length, 0)

  assert.equal(store.releaseExecutionLease('run-1', 'new-worker'), true)
  const failed = store.failUnrecoverableRuns({ now: 1_400, maxAttempts: 1 })
  assert.equal(failed.length, 1)
  assert.equal(failed[0]?.run.status, 'failed')
  assert.equal(failed[0]?.run.errorCode, 'recovery_limit_reached')
})

test('依赖客户端临时 Key 的中断 Run 不持久化凭据并明确要求重新发起', (t) => {
  const { store } = tempStore(t)
  const sourceProject = {
    title: '临时凭据工程', tempo: 90, key: 'C Major', duration: 10,
    tracks: [{
      id: 'melody', name: '主旋律', kind: 'midi' as const,
      instrument: 'Synth Lead', color: '#ffffff', notes: [],
    }],
  }
  store.createOwned({
    run: run({ status: 'planning', steps: [] }),
    ownerId: 'account-user',
    constraints: [{
      id: 'duration', type: 'duration_range', minSeconds: 1, maxSeconds: 120,
    }],
    sourceProject,
    recoveryPolicy: 'manual',
    recoveryConnection: { model: 'private-model' },
    executionLease: { owner: 'dead-worker', expiresAt: 1_150 },
  })

  assert.equal(store.claimRecoverableRuns({
    leaseOwner: 'new-worker', now: 1_200, leaseExpiresAt: 2_200, maxAttempts: 1,
  }).length, 0)
  const failed = store.failUnrecoverableRuns({ now: 1_200, maxAttempts: 1 })
  assert.equal(failed[0]?.run.status, 'failed')
  assert.equal(failed[0]?.run.errorCode, 'recovery_credentials_unavailable')
  assert.doesNotMatch(JSON.stringify(failed[0]), /apiKey|secret/)
})
