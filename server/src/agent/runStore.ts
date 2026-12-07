import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { redact, redactText } from '../logger.ts'
import { projectSchema } from '../projectSchema.ts'
import {
  evaluationConstraintsSchema,
  type EvaluationConstraint,
} from './evaluator.ts'
import {
  confirmedAgentRequirementSchema,
  type ConfirmedAgentRequirement,
} from './requirementParser.ts'
import { transitionRun } from './stateMachine.ts'
import { prepareRunForRecovery, recoverableRunStatuses } from './runRecovery.ts'
import {
  agentRunSchema,
  type AgentRun,
  type AgentStep,
  type ToolCall,
} from './types.ts'

const SCHEMA = `
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS agent_runs (
    id            TEXT PRIMARY KEY,
    status        TEXT NOT NULL,
    instruction   TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    summary       TEXT,
    error_code    TEXT,
    error_message TEXT
  );

  CREATE TABLE IF NOT EXISTS agent_steps (
    run_id        TEXT NOT NULL,
    id            TEXT NOT NULL,
    position      INTEGER NOT NULL,
    kind          TEXT NOT NULL,
    status        TEXT NOT NULL,
    title         TEXT NOT NULL,
    summary       TEXT,
    started_at    INTEGER,
    finished_at   INTEGER,
    error_code    TEXT,
    error_message TEXT,
    PRIMARY KEY (run_id, id),
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS agent_tool_calls (
    run_id         TEXT NOT NULL,
    step_id        TEXT NOT NULL,
    id             TEXT NOT NULL,
    position       INTEGER NOT NULL,
    tool_name      TEXT NOT NULL,
    status         TEXT NOT NULL,
    input_summary  TEXT NOT NULL,
    output_summary TEXT,
    error_code     TEXT,
    error_message  TEXT,
    started_at     INTEGER,
    finished_at    INTEGER,
    PRIMARY KEY (run_id, step_id, id),
    FOREIGN KEY (run_id, step_id) REFERENCES agent_steps(run_id, id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_agent_steps_run
    ON agent_steps (run_id, position);
  CREATE INDEX IF NOT EXISTS idx_agent_tool_calls_step
    ON agent_tool_calls (run_id, step_id, position);

  CREATE TABLE IF NOT EXISTS agent_run_resources (
    run_id                 TEXT PRIMARY KEY,
    owner_id               TEXT NOT NULL,
    constraints_json       TEXT NOT NULL,
    requirement_context_json TEXT,
    source_project_json    TEXT NOT NULL,
    candidate_project_json TEXT,
    approved_project_json  TEXT,
    decision               TEXT CHECK (decision IN ('approved', 'rejected')),
    decided_at             INTEGER,
    recovery_policy        TEXT NOT NULL DEFAULT 'automatic'
                           CHECK (recovery_policy IN ('automatic', 'manual')),
    recovery_attempts      INTEGER NOT NULL DEFAULT 0,
    execution_owner        TEXT,
    lease_expires_at       INTEGER,
    recovery_connection_json TEXT,
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_agent_run_resources_owner
    ON agent_run_resources (owner_id, run_id);
`

type RunRow = {
  id: string
  status: AgentRun['status']
  instruction: string
  created_at: number
  updated_at: number
  summary: string | null
  error_code: string | null
  error_message: string | null
}

type StepRow = {
  id: string
  kind: AgentStep['kind']
  status: AgentStep['status']
  title: string
  summary: string | null
  started_at: number | null
  finished_at: number | null
  error_code: string | null
  error_message: string | null
}

type ToolCallRow = {
  id: string
  tool_name: string
  status: ToolCall['status']
  input_summary: string
  output_summary: string | null
  error_code: string | null
  error_message: string | null
  started_at: number | null
  finished_at: number | null
}

type Project = z.infer<typeof projectSchema>

type ResourceRow = {
  owner_id: string
  constraints_json: string
  requirement_context_json: string | null
  source_project_json: string
  candidate_project_json: string | null
  approved_project_json: string | null
  decision: AgentRunDecision | null
  decided_at: number | null
  recovery_policy: AgentRunRecoveryPolicy
  recovery_attempts: number
  execution_owner: string | null
  lease_expires_at: number | null
  recovery_connection_json: string | null
}

export type AgentRunDecision = 'approved' | 'rejected'
export type AgentRunRecoveryPolicy = 'automatic' | 'manual'

export type AgentRunExecutionLease = Readonly<{
  owner: string
  expiresAt: number
}>

export type AgentRunRecoveryConnection = Readonly<{
  baseUrl?: string
  model?: string
  protocol?: 'responses' | 'chat-completions'
}>

export type AgentRunResource = Readonly<{
  run: AgentRun
  ownerId: string
  constraints: readonly EvaluationConstraint[]
  requirementContext?: ConfirmedAgentRequirement
  sourceProject: Project
  candidateProject?: Project
  approvedProject?: Project
  decision?: AgentRunDecision
  decidedAt?: number
  recoveryPolicy: AgentRunRecoveryPolicy
  recoveryAttempts: number
  recoveryConnection?: AgentRunRecoveryConnection
}>

export type AgentRunResourceMutation =
  | Readonly<{ kind: 'updated' | 'idempotent'; resource: AgentRunResource }>
  | Readonly<{ kind: 'missing' }>
  | Readonly<{
      kind: 'conflict'
      resource: AgentRunResource
      message: string
    }>

const ownedRunInputSchema = z.object({
  run: agentRunSchema,
  ownerId: z.string().trim().min(1).max(120),
  constraints: evaluationConstraintsSchema,
  requirementContext: confirmedAgentRequirementSchema.optional(),
  sourceProject: projectSchema,
  recoveryPolicy: z.enum(['automatic', 'manual']).default('automatic'),
  executionLease: z.object({
    owner: z.string().trim().min(1).max(120),
    expiresAt: z.number().int().nonnegative(),
  }).strict().optional(),
  recoveryConnection: z.object({
    baseUrl: z.string().trim().url().optional(),
    model: z.string().trim().min(1).max(120).optional(),
    protocol: z.enum(['responses', 'chat-completions']).optional(),
  }).strict().optional(),
}).strict()

const PLAIN_SECRET_ASSIGNMENT = /(\b(?:api[-_ ]?key|authorization|access[-_ ]?token|refresh[-_ ]?token|token|secret|password|cookie)\b\s*[:=]\s*)([^\r\n,;]+)/gi

function sanitizeText(value: string): string {
  try {
    const parsed = JSON.parse(value) as unknown
    return JSON.stringify(redact(parsed))
  } catch {
    return redactText(value).replace(PLAIN_SECRET_ASSIGNMENT, '$1***')
  }
}

/**
 * Trace 只保留可审计摘要。写入和读取都会脱敏，避免旧数据或手工写入的数据
 * 通过查询响应泄露 API Key、Authorization、Token 等凭据。
 */
function sanitizeRun(run: AgentRun): AgentRun {
  return agentRunSchema.parse({
    ...run,
    instruction: sanitizeText(run.instruction),
    ...(run.summary === undefined ? {} : { summary: sanitizeText(run.summary) }),
    ...(run.errorMessage === undefined
      ? {}
      : { errorMessage: sanitizeText(run.errorMessage) }),
    steps: run.steps.map((step) => ({
      ...step,
      title: sanitizeText(step.title),
      ...(step.summary === undefined ? {} : { summary: sanitizeText(step.summary) }),
      ...(step.errorMessage === undefined
        ? {}
        : { errorMessage: sanitizeText(step.errorMessage) }),
      toolCalls: step.toolCalls.map((call) => ({
        ...call,
        inputSummary: sanitizeText(call.inputSummary),
        ...('outputSummary' in call
          ? { outputSummary: sanitizeText(call.outputSummary) }
          : {}),
        ...('errorMessage' in call && call.errorMessage !== undefined
          ? { errorMessage: sanitizeText(call.errorMessage) }
          : {}),
      })),
    })),
  })
}

function sanitizeRequirementContext(
  context: ConfirmedAgentRequirement,
): ConfirmedAgentRequirement {
  return confirmedAgentRequirementSchema.parse({
    ...context,
    instruction: sanitizeText(context.instruction),
    constraints: context.constraints.map(draft => ({
      ...draft,
      sourceText: sanitizeText(draft.sourceText),
    })),
    preferences: context.preferences.map(preference => ({
      ...preference,
      description: sanitizeText(preference.description),
      sourceText: sanitizeText(preference.sourceText),
    })),
    warnings: context.warnings.map(warning => ({
      ...warning,
      message: sanitizeText(warning.message),
    })),
    blockingIssues: context.blockingIssues.map(issue => ({
      ...issue,
      message: sanitizeText(issue.message),
    })),
  })
}

export class AgentRunStore {
  readonly databasePath: string
  #db: DatabaseSync | null = null

  constructor(dir: string) {
    this.databasePath = path.join(dir, 'agent-runs.db')
  }

  /** 恢复轮询用只读探针；没有历史 Run 时保持 Store 惰性，不创建空数据库。 */
  hasDatabase(): boolean {
    return this.#db !== null || existsSync(this.databasePath)
  }

  #open(): DatabaseSync {
    if (this.#db) return this.#db
    mkdirSync(path.dirname(this.databasePath), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(this.databasePath)
    if (process.platform !== 'win32') chmodSync(this.databasePath, 0o600)
    db.exec('PRAGMA journal_mode = WAL;')
    db.exec('PRAGMA busy_timeout = 3000;')
    db.exec(SCHEMA)
    const columns = db.prepare('PRAGMA table_info(agent_run_resources)').all() as Array<{
      name: string
    }>
    if (!columns.some(column => column.name === 'requirement_context_json')) {
      db.exec('ALTER TABLE agent_run_resources ADD COLUMN requirement_context_json TEXT')
    }
    if (!columns.some(column => column.name === 'recovery_policy')) {
      db.exec("ALTER TABLE agent_run_resources ADD COLUMN recovery_policy TEXT NOT NULL DEFAULT 'automatic'")
    }
    if (!columns.some(column => column.name === 'recovery_attempts')) {
      db.exec('ALTER TABLE agent_run_resources ADD COLUMN recovery_attempts INTEGER NOT NULL DEFAULT 0')
    }
    if (!columns.some(column => column.name === 'execution_owner')) {
      db.exec('ALTER TABLE agent_run_resources ADD COLUMN execution_owner TEXT')
    }
    if (!columns.some(column => column.name === 'lease_expires_at')) {
      db.exec('ALTER TABLE agent_run_resources ADD COLUMN lease_expires_at INTEGER')
    }
    if (!columns.some(column => column.name === 'recovery_connection_json')) {
      db.exec('ALTER TABLE agent_run_resources ADD COLUMN recovery_connection_json TEXT')
    }
    this.#db = db
    return db
  }

  #transaction<T>(operation: (db: DatabaseSync) => T): T {
    const db = this.#open()
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation(db)
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  #insertRun(db: DatabaseSync, run: AgentRun): void {
    db.prepare(`
      INSERT INTO agent_runs (
        id, status, instruction, created_at, updated_at, summary, error_code, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      run.id,
      run.status,
      run.instruction,
      run.createdAt,
      run.updatedAt,
      run.summary ?? null,
      run.errorCode ?? null,
      run.errorMessage ?? null,
    )
  }

  #updateRun(db: DatabaseSync, run: AgentRun): void {
    db.prepare(`
      UPDATE agent_runs SET
        status = ?, instruction = ?, created_at = ?, updated_at = ?,
        summary = ?, error_code = ?, error_message = ?
      WHERE id = ?
    `).run(
      run.status,
      run.instruction,
      run.createdAt,
      run.updatedAt,
      run.summary ?? null,
      run.errorCode ?? null,
      run.errorMessage ?? null,
      run.id,
    )
    this.#replaceTrace(db, run)
  }

  #replaceTrace(db: DatabaseSync, run: AgentRun): void {
    db.prepare('DELETE FROM agent_steps WHERE run_id = ?').run(run.id)
    const insertStep = db.prepare(`
      INSERT INTO agent_steps (
        run_id, id, position, kind, status, title, summary,
        started_at, finished_at, error_code, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const insertCall = db.prepare(`
      INSERT INTO agent_tool_calls (
        run_id, step_id, id, position, tool_name, status, input_summary,
        output_summary, error_code, error_message, started_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)

    run.steps.forEach((step, stepIndex) => {
      insertStep.run(
        run.id,
        step.id,
        stepIndex,
        step.kind,
        step.status,
        step.title,
        step.summary ?? null,
        step.startedAt ?? null,
        step.finishedAt ?? null,
        step.errorCode ?? null,
        step.errorMessage ?? null,
      )
      step.toolCalls.forEach((call, callIndex) => {
        insertCall.run(
          run.id,
          step.id,
          call.id,
          callIndex,
          call.toolName,
          call.status,
          call.inputSummary,
          'outputSummary' in call ? call.outputSummary : null,
          'errorCode' in call ? call.errorCode : null,
          'errorMessage' in call ? call.errorMessage ?? null : null,
          'startedAt' in call ? call.startedAt ?? null : null,
          'finishedAt' in call ? call.finishedAt : null,
        )
      })
    })
  }

  create(input: AgentRun): AgentRun {
    const run = sanitizeRun(agentRunSchema.parse(input))
    return this.#transaction((db) => {
      this.#insertRun(db, run)
      this.#replaceTrace(db, run)
      return run
    })
  }

  /** Run 的账号、约束与工程快照和 Trace 在同一事务中创建。 */
  createOwned(input: Readonly<{
    run: AgentRun
    ownerId: string
    constraints: readonly EvaluationConstraint[]
    requirementContext?: ConfirmedAgentRequirement
    sourceProject: Project
    recoveryPolicy?: AgentRunRecoveryPolicy
    executionLease?: AgentRunExecutionLease
    recoveryConnection?: AgentRunRecoveryConnection
  }>): AgentRunResource {
    const parsed = ownedRunInputSchema.parse(input)
    const run = sanitizeRun(parsed.run)
    const requirementContext = parsed.requirementContext === undefined
      ? undefined
      : sanitizeRequirementContext(parsed.requirementContext)
    return this.#transaction((db) => {
      this.#insertRun(db, run)
      this.#replaceTrace(db, run)
      db.prepare(`
        INSERT INTO agent_run_resources (
          run_id, owner_id, constraints_json, requirement_context_json, source_project_json,
          recovery_policy, recovery_attempts, execution_owner, lease_expires_at
          , recovery_connection_json
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
      `).run(
        run.id,
        parsed.ownerId,
        JSON.stringify(parsed.constraints),
        requirementContext === undefined ? null : JSON.stringify(requirementContext),
        JSON.stringify(parsed.sourceProject),
        parsed.recoveryPolicy,
        parsed.executionLease?.owner ?? null,
        parsed.executionLease?.expiresAt ?? null,
        parsed.recoveryConnection === undefined
          ? null
          : JSON.stringify(parsed.recoveryConnection),
      )
      return {
        run,
        ownerId: parsed.ownerId,
        constraints: parsed.constraints,
        ...(requirementContext === undefined ? {} : { requirementContext }),
        sourceProject: parsed.sourceProject,
        recoveryPolicy: parsed.recoveryPolicy,
        recoveryAttempts: 0,
        ...(parsed.recoveryConnection === undefined
          ? {}
          : { recoveryConnection: parsed.recoveryConnection }),
      }
    })
  }

  /** 更新的是完整 Trace 快照；事务内替换子记录，重复更新不会追加 Tool Call。 */
  update(input: AgentRun): AgentRun | null {
    const run = sanitizeRun(agentRunSchema.parse(input))
    return this.#transaction((db) => {
      const exists = db.prepare('SELECT 1 FROM agent_runs WHERE id = ?').get(run.id)
      if (exists === undefined) return null
      this.#updateRun(db, run)
      return run
    })
  }

  #readRun(db: DatabaseSync, id: string): AgentRun | null {
    const row = db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(id) as RunRow | undefined
    if (row === undefined) return null
    const stepRows = db.prepare(`
      SELECT id, kind, status, title, summary, started_at, finished_at, error_code, error_message
      FROM agent_steps WHERE run_id = ? ORDER BY position ASC
    `).all(id) as StepRow[]
    const selectCalls = db.prepare(`
      SELECT id, tool_name, status, input_summary, output_summary,
             error_code, error_message, started_at, finished_at
      FROM agent_tool_calls
      WHERE run_id = ? AND step_id = ?
      ORDER BY position ASC
    `)

    const steps = stepRows.map((step) => ({
      id: step.id,
      kind: step.kind,
      status: step.status,
      title: step.title,
      toolCalls: (selectCalls.all(id, step.id) as ToolCallRow[]).map((call) => ({
        id: call.id,
        toolName: call.tool_name,
        status: call.status,
        inputSummary: call.input_summary,
        ...(call.output_summary === null ? {} : { outputSummary: call.output_summary }),
        ...(call.error_code === null ? {} : { errorCode: call.error_code }),
        ...(call.error_message === null ? {} : { errorMessage: call.error_message }),
        ...(call.started_at === null ? {} : { startedAt: call.started_at }),
        ...(call.finished_at === null ? {} : { finishedAt: call.finished_at }),
      })),
      ...(step.summary === null ? {} : { summary: step.summary }),
      ...(step.started_at === null ? {} : { startedAt: step.started_at }),
      ...(step.finished_at === null ? {} : { finishedAt: step.finished_at }),
      ...(step.error_code === null ? {} : { errorCode: step.error_code }),
      ...(step.error_message === null ? {} : { errorMessage: step.error_message }),
    }))

    return sanitizeRun(agentRunSchema.parse({
      id: row.id,
      status: row.status,
      instruction: row.instruction,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      steps,
      ...(row.summary === null ? {} : { summary: row.summary }),
      ...(row.error_code === null ? {} : { errorCode: row.error_code }),
      ...(row.error_message === null ? {} : { errorMessage: row.error_message }),
    }))
  }

  get(id: string): AgentRun | null {
    return this.#readRun(this.#open(), id)
  }

  #readOwned(db: DatabaseSync, id: string, ownerId: string): AgentRunResource | null {
    const row = db.prepare(`
      SELECT owner_id, constraints_json, source_project_json,
             requirement_context_json, candidate_project_json,
             approved_project_json, decision, decided_at,
             recovery_policy, recovery_attempts, execution_owner, lease_expires_at,
             recovery_connection_json
      FROM agent_run_resources
      WHERE run_id = ? AND owner_id = ?
    `).get(id, ownerId) as ResourceRow | undefined
    if (row === undefined) return null
    const run = this.#readRun(db, id)
    if (run === null) return null
    const constraints = evaluationConstraintsSchema.parse(JSON.parse(row.constraints_json))
    const requirementContext = row.requirement_context_json === null
      ? undefined
      : sanitizeRequirementContext(confirmedAgentRequirementSchema.parse(
        JSON.parse(row.requirement_context_json),
      ))
    const sourceProject = projectSchema.parse(JSON.parse(row.source_project_json))
    const candidateProject = row.candidate_project_json === null
      ? undefined
      : projectSchema.parse(JSON.parse(row.candidate_project_json))
    const approvedProject = row.approved_project_json === null
      ? undefined
      : projectSchema.parse(JSON.parse(row.approved_project_json))
    const recoveryConnection = row.recovery_connection_json === null
      ? undefined
      : ownedRunInputSchema.shape.recoveryConnection.unwrap().parse(
          JSON.parse(row.recovery_connection_json),
        )
    return {
      run,
      ownerId: row.owner_id,
      constraints,
      ...(requirementContext === undefined ? {} : { requirementContext }),
      sourceProject,
      ...(candidateProject === undefined ? {} : { candidateProject }),
      ...(approvedProject === undefined ? {} : { approvedProject }),
      ...(row.decision === null ? {} : { decision: row.decision }),
      ...(row.decided_at === null ? {} : { decidedAt: Number(row.decided_at) }),
      recoveryPolicy: row.recovery_policy,
      recoveryAttempts: Number(row.recovery_attempts),
      ...(recoveryConnection === undefined ? {} : { recoveryConnection }),
    }
  }

  getOwned(id: string, ownerId: string): AgentRunResource | null {
    return this.#readOwned(this.#open(), id, ownerId)
  }

  /** 活动执行定期续租；只有当前持有者可以延长，避免旧进程覆盖新持有者。 */
  renewExecutionLease(
    id: string,
    leaseOwner: string,
    leaseExpiresAt: number,
  ): boolean {
    if (!Number.isSafeInteger(leaseExpiresAt) || leaseExpiresAt < 0) return false
    const result = this.#open().prepare(`
      UPDATE agent_run_resources SET lease_expires_at = ?
      WHERE run_id = ? AND execution_owner = ?
        AND run_id IN (
          SELECT id FROM agent_runs
          WHERE status IN ('planning', 'executing', 'validating', 'revising')
        )
    `).run(leaseExpiresAt, id, leaseOwner)
    return Number(result.changes) === 1
  }

  releaseExecutionLease(id: string, leaseOwner: string): boolean {
    const result = this.#open().prepare(`
      UPDATE agent_run_resources
      SET execution_owner = NULL, lease_expires_at = NULL
      WHERE run_id = ? AND execution_owner = ?
    `).run(id, leaseOwner)
    return Number(result.changes) === 1
  }

  /**
   * 原子接管租约已过期的自动恢复 Run。恢复次数在同一事务内递增，候选工程清空，
   * 保证多个进程竞争时只有一个持有者拿到可执行资源。
   */
  claimRecoverableRuns(input: Readonly<{
    leaseOwner: string
    now: number
    leaseExpiresAt: number
    maxAttempts: number
  }>): readonly AgentRunResource[] {
    const now = Math.max(0, Math.floor(input.now))
    const leaseExpiresAt = Math.max(now + 1, Math.floor(input.leaseExpiresAt))
    const maxAttempts = Math.max(1, Math.floor(input.maxAttempts))
    return this.#transaction((db) => {
      const rows = db.prepare(`
        SELECT resources.run_id AS run_id, resources.owner_id AS owner_id
        FROM agent_run_resources AS resources
        JOIN agent_runs AS runs ON runs.id = resources.run_id
        WHERE runs.status IN ('planning', 'executing', 'validating', 'revising')
          AND resources.decision IS NULL
          AND resources.recovery_policy = 'automatic'
          AND resources.recovery_attempts < ?
          AND (resources.lease_expires_at IS NULL OR resources.lease_expires_at <= ?)
        ORDER BY runs.created_at ASC, resources.run_id ASC
      `).all(maxAttempts, now) as Array<{ run_id: string; owner_id: string }>
      const claimed: AgentRunResource[] = []
      for (const row of rows) {
        const resource = this.#readOwned(db, row.run_id, row.owner_id)
        if (resource === null || !recoverableRunStatuses.includes(
          resource.run.status as (typeof recoverableRunStatuses)[number],
        )) continue
        const recoveryAttempts = resource.recoveryAttempts + 1
        const recoveredRun = prepareRunForRecovery(resource.run, recoveryAttempts, now)
        this.#updateRun(db, recoveredRun)
        db.prepare(`
          UPDATE agent_run_resources SET
            recovery_attempts = ?, execution_owner = ?, lease_expires_at = ?,
            candidate_project_json = NULL
          WHERE run_id = ? AND owner_id = ?
        `).run(
          recoveryAttempts,
          input.leaseOwner,
          leaseExpiresAt,
          row.run_id,
          row.owner_id,
        )
        const loaded = this.#readOwned(db, row.run_id, row.owner_id)
        if (loaded !== null) claimed.push(loaded)
      }
      return claimed
    })
  }

  /** 临时客户端凭据无法持久化，或自动恢复已用尽时，明确结束而不是永久卡住。 */
  failUnrecoverableRuns(input: Readonly<{
    now: number
    maxAttempts: number
  }>): readonly AgentRunResource[] {
    const now = Math.max(0, Math.floor(input.now))
    const maxAttempts = Math.max(1, Math.floor(input.maxAttempts))
    return this.#transaction((db) => {
      const rows = db.prepare(`
        SELECT resources.run_id AS run_id, resources.owner_id AS owner_id,
               resources.recovery_policy AS recovery_policy
        FROM agent_run_resources AS resources
        JOIN agent_runs AS runs ON runs.id = resources.run_id
        WHERE runs.status IN ('planning', 'executing', 'validating', 'revising')
          AND resources.decision IS NULL
          AND (resources.lease_expires_at IS NULL OR resources.lease_expires_at <= ?)
          AND (
            resources.recovery_policy = 'manual'
            OR resources.recovery_attempts >= ?
          )
        ORDER BY runs.created_at ASC, resources.run_id ASC
      `).all(now, maxAttempts) as Array<{
        run_id: string
        owner_id: string
        recovery_policy: AgentRunRecoveryPolicy
      }>
      const failed: AgentRunResource[] = []
      for (const row of rows) {
        const resource = this.#readOwned(db, row.run_id, row.owner_id)
        if (resource === null) continue
        const manual = row.recovery_policy === 'manual'
        const transitioned = transitionRun(resource.run, {
          type: 'run_failed',
          occurredAt: Math.max(now, resource.run.updatedAt),
          errorCode: manual
            ? 'recovery_credentials_unavailable'
            : 'recovery_limit_reached',
          errorMessage: manual
            ? '服务重启后无法恢复客户端临时 Agent 凭据，请重新发起 Run。'
            : 'Agent Run 自动恢复次数已用尽，请重新发起 Run。',
        })
        if (!transitioned.ok) continue
        this.#updateRun(db, transitioned.run)
        db.prepare(`
          UPDATE agent_run_resources
          SET execution_owner = NULL, lease_expires_at = NULL
          WHERE run_id = ? AND owner_id = ?
        `).run(row.run_id, row.owner_id)
        const loaded = this.#readOwned(db, row.run_id, row.owner_id)
        if (loaded !== null) failed.push(loaded)
      }
      return failed
    })
  }

  setCandidateProject(id: string, ownerId: string, project: Project): AgentRunResource | null {
    const candidate = projectSchema.parse(project)
    return this.#transaction((db) => {
      const resource = this.#readOwned(db, id, ownerId)
      if (resource === null) return null
      db.prepare(`
        UPDATE agent_run_resources SET candidate_project_json = ?
        WHERE run_id = ? AND owner_id = ?
      `).run(JSON.stringify(candidate), id, ownerId)
      return this.#readOwned(db, id, ownerId)
    })
  }

  cancelOwned(id: string, ownerId: string, occurredAt: number): AgentRunResourceMutation {
    return this.#transaction((db) => {
      const resource = this.#readOwned(db, id, ownerId)
      if (resource === null) return { kind: 'missing' }
      if (
        resource.run.status === 'canceled' &&
        resource.decision === undefined &&
        resource.run.errorCode === 'run_canceled'
      ) {
        return { kind: 'idempotent', resource }
      }
      if (['completed', 'failed', 'canceled'].includes(resource.run.status)) {
        return {
          kind: 'conflict',
          resource,
          message: `Run 已处于终态 ${resource.run.status}，不能取消。`,
        }
      }
      const transitioned = transitionRun(resource.run, {
        type: 'run_canceled',
        occurredAt: Math.max(Math.floor(occurredAt), resource.run.updatedAt),
        reason: '用户通过 Run API 取消了执行。',
      })
      if (!transitioned.ok) {
        return { kind: 'conflict', resource, message: transitioned.message }
      }
      this.#updateRun(db, transitioned.run)
      return {
        kind: 'updated',
        resource: this.#readOwned(db, id, ownerId)!,
      }
    })
  }

  decideOwned(
    id: string,
    ownerId: string,
    decision: AgentRunDecision,
    occurredAt: number,
  ): AgentRunResourceMutation {
    return this.#transaction((db) => {
      const resource = this.#readOwned(db, id, ownerId)
      if (resource === null) return { kind: 'missing' }
      if (resource.decision === decision) return { kind: 'idempotent', resource }
      if (resource.decision !== undefined) {
        return {
          kind: 'conflict',
          resource,
          message: `Run 已经${resource.decision === 'approved' ? '批准' : '拒绝'}，不能改为${decision === 'approved' ? '批准' : '拒绝'}。`,
        }
      }
      if (resource.run.status !== 'awaiting_approval') {
        return {
          kind: 'conflict',
          resource,
          message: `Run 当前状态为 ${resource.run.status}，不能${decision === 'approved' ? '批准' : '拒绝'}。`,
        }
      }
      if (decision === 'approved' && resource.candidateProject === undefined) {
        return {
          kind: 'conflict',
          resource,
          message: 'Run 尚未保存候选工程，不能批准。',
        }
      }
      const decidedAt = Math.max(Math.floor(occurredAt), resource.run.updatedAt)
      const transitioned = transitionRun(resource.run, decision === 'approved'
        ? { type: 'approval_granted', occurredAt: decidedAt }
        : { type: 'approval_rejected', occurredAt: decidedAt, reason: '用户拒绝了候选工程。' })
      if (!transitioned.ok) {
        return { kind: 'conflict', resource, message: transitioned.message }
      }
      this.#updateRun(db, transitioned.run)
      db.prepare(`
        UPDATE agent_run_resources SET
          decision = ?, decided_at = ?, approved_project_json = ?
        WHERE run_id = ? AND owner_id = ?
      `).run(
        decision,
        decidedAt,
        decision === 'approved' ? JSON.stringify(resource.candidateProject) : null,
        id,
        ownerId,
      )
      return {
        kind: 'updated',
        resource: this.#readOwned(db, id, ownerId)!,
      }
    })
  }

  close(): void {
    this.#db?.close()
    this.#db = null
  }
}

export { AgentRunStore as RunStore }
