import type { Page, Route } from '@playwright/test'

/**
 * 浏览器 E2E 用的 Mock API。
 *
 * 用 `page.route` 在浏览器的网络层截获 `/api/**`，所以：
 * - 真实部分是 React UI、Vite 产物、`useAgentRun` 的轮询/取消/审批逻辑；
 * - 脚本化的只有 HTTP 响应，因此同一轮测试既不需要启动后端，也不产生任何模型调用。
 *
 * 这里刻意不从 `src/` 里 import 类型：E2E 只依赖 HTTP 契约，不依赖应用内部实现，
 * 改动内部模块不应该让浏览器测试跟着失效。
 */

export const RUN_ID = 'run-e2e-0001'

type ExecutionStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'canceled'

type ToolCall = {
  id: string
  toolName: string
  status: ExecutionStatus
  inputSummary: string
  outputSummary?: string
  errorCode?: string
  errorMessage?: string
  startedAt?: number
  finishedAt?: number
}

type Step = {
  id: string
  kind: 'planning' | 'tool' | 'validation' | 'revision'
  status: ExecutionStatus
  title: string
  summary?: string
  toolCalls: ToolCall[]
  startedAt?: number
  finishedAt?: number
  errorCode?: string
  errorMessage?: string
}

type Run = {
  id: string
  status: 'planning' | 'executing' | 'validating' | 'revising' | 'awaiting_approval' | 'completed' | 'failed' | 'canceled'
  instruction: string
  createdAt: number
  updatedAt: number
  steps: Step[]
  summary?: string
  errorCode?: string
  errorMessage?: string
}

type Constraint =
  | { id: string; type: 'required_instrument'; instrument: string }
  | { id: string; type: 'duration_range'; minSeconds?: number; maxSeconds?: number }

type Resource = {
  run: Run
  constraints: Constraint[]
  recovery: { policy: 'automatic' | 'manual'; attempts: number }
  requirementContext?: Record<string, unknown>
  candidateProject?: unknown
  approvedProject?: unknown
  decision?: 'approved' | 'rejected'
  decidedAt?: number
  idempotent?: boolean
}

export type MockAgentApi = {
  /** 已响应过的 GET /api/agent/runs/:id 次数，用来证明 UI 确实在轮询。 */
  polls: () => number
  /** 依次记录 approve / reject 请求。 */
  decisions: () => Array<'approve' | 'reject'>
  cancelCalls: () => number
}

const AT = 1_700_000_000_000

const constraints: Constraint[] = [
  { id: 'required-instrument-cello', type: 'required_instrument', instrument: 'Cello' },
  { id: 'duration-max-10', type: 'duration_range', maxSeconds: 10 },
]

const planningStep: Step = {
  id: 'step-planning',
  kind: 'planning',
  status: 'succeeded',
  title: '拆解工程修改计划',
  summary: JSON.stringify({ round: 0, steps: [{ toolName: 'inspect_project' }] }),
  startedAt: AT,
  finishedAt: AT + 120,
  toolCalls: [],
}

const inspectStep: Step = {
  id: 'step-inspect',
  kind: 'tool',
  status: 'succeeded',
  title: '读取当前工程轨道',
  startedAt: AT + 130,
  finishedAt: AT + 260,
  toolCalls: [{
    id: 'call-inspect',
    toolName: 'inspect_project',
    status: 'succeeded',
    inputSummary: '{"projectId":"e2e"}',
    outputSummary: '3 条轨道，主旋律为 Piano',
    startedAt: AT + 130,
    finishedAt: AT + 250,
  }],
}

const failedValidationStep: Step = {
  id: 'step-validation-1',
  kind: 'validation',
  status: 'succeeded',
  title: '第 1 次确定性验收',
  summary: JSON.stringify({ passed: false, failedRuleIds: ['required-instrument-cello'] }),
  startedAt: AT + 270,
  finishedAt: AT + 320,
  toolCalls: [],
}

const revisionStep: Step = {
  id: 'step-revision',
  kind: 'revision',
  status: 'succeeded',
  title: '根据失败原因修订',
  startedAt: AT + 330,
  finishedAt: AT + 480,
  toolCalls: [{
    id: 'call-update',
    toolName: 'update_track',
    status: 'succeeded',
    inputSummary: '{"trackId":"lead","instrument":"Cello"}',
    outputSummary: 'instrument: Piano → Cello',
    startedAt: AT + 330,
    finishedAt: AT + 470,
  }],
}

const passedValidationStep: Step = {
  id: 'step-validation-2',
  kind: 'validation',
  status: 'succeeded',
  title: '第 2 次确定性验收',
  summary: JSON.stringify({ passed: true, failedRuleIds: [] }),
  startedAt: AT + 490,
  finishedAt: AT + 540,
  toolCalls: [],
}

/** 第 N 次轮询看到的快照：步骤只增不减，最终 DOM 里应当同时出现全部五步。 */
const STATUS_BY_POLL = ['planning', 'executing', 'validating', 'revising', 'awaiting_approval'] as const

function stepsForPoll(index: number): Step[] {
  const steps = [planningStep]
  if (index >= 1) steps.push(inspectStep)
  if (index >= 2) steps.push(failedValidationStep)
  if (index >= 3) steps.push(revisionStep)
  if (index >= 4) steps.push(passedValidationStep)
  return steps
}

/** 候选工程 = 源工程 + 一条 Cello 轨，保证 Project Diff 有真实变化可展示。 */
function candidateFrom(source: unknown) {
  const project = (source && typeof source === 'object' ? source : {}) as Record<string, unknown>
  const tracks = Array.isArray(project.tracks) ? project.tracks : []
  return {
    ...project,
    title: typeof project.title === 'string' && project.title.trim() ? project.title : 'E2E 工程',
    tracks: [
      ...tracks,
      {
        id: 'e2e-cello',
        name: '主旋律大提琴',
        kind: 'midi',
        instrument: 'Cello',
        color: '#a78bfa',
        gain: 0.8,
        pan: 0,
        muted: false,
        solo: false,
        start: 0,
        notes: [
          { id: 'e2e-cello-1', pitch: 48, start: 0, duration: 1.2, velocity: 82 },
          { id: 'e2e-cello-2', pitch: 51, start: 2, duration: 1.4, velocity: 78 },
        ],
      },
    ],
  }
}

const fulfillJson = (route: Route, body: unknown, status = 200) => route.fulfill({
  status,
  contentType: 'application/json',
  headers: { 'cache-control': 'no-store' },
  body: JSON.stringify(body),
})

export async function installMockAgentApi(page: Page): Promise<MockAgentApi> {
  let polls = 0
  let sourceProject: unknown = null
  let requirementContext: Record<string, unknown> | null = null
  let instruction = ''
  let cancelCalls = 0
  const decisions: Array<'approve' | 'reject'> = []

  const runFor = (index: number): Run => ({
    id: RUN_ID,
    status: STATUS_BY_POLL[Math.min(index, STATUS_BY_POLL.length - 1)],
    instruction,
    createdAt: AT,
    updatedAt: AT + index * 1_000,
    steps: stepsForPoll(index),
  })

  const resourceFor = (index: number): Resource => {
    const base: Resource = {
      run: runFor(index),
      constraints,
      recovery: { policy: 'manual', attempts: 0 },
      requirementContext: requirementContext ?? undefined,
    }
    return index >= 4 ? { ...base, candidateProject: candidateFrom(sourceProject) } : base
  }

  // 只拦真正的接口调用：`**/api/**` 这种 glob 会把 Vite 的源码模块 `/src/api/client.ts` 一起拦掉。
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    const method = request.method()

    if (method === 'POST' && pathname === '/api/agent/requirements/parse') {
      const body = request.postDataJSON() as { instruction?: string; project?: unknown }
      instruction = (body.instruction ?? '').trim()
      sourceProject = body.project ?? null
      requirementContext = {
        schemaVersion: 1,
        instruction,
        parserSource: 'local',
        constraints: [
          {
            constraint: constraints[0],
            source: 'user_explicit',
            sourceText: '把主旋律改成大提琴',
            confidence: 'exact',
            editable: true,
            requiresConfirmation: true,
          },
          {
            constraint: constraints[1],
            source: 'user_explicit',
            sourceText: '保留 10 秒长度',
            confidence: 'exact',
            editable: true,
            requiresConfirmation: true,
          },
        ],
        preferences: [{
          id: 'pref-density',
          description: '降低主旋律的音符密度',
          sourceText: '降低音符密度',
          machineCheckable: false,
        }],
        warnings: [],
        blockingIssues: [],
        requiresConfirmation: true,
      }
      await fulfillJson(route, requirementContext)
      return
    }

    if (method === 'POST' && pathname === '/api/agent/runs') {
      const body = request.postDataJSON() as { instruction?: string; project?: unknown; requirementContext?: Record<string, unknown> }
      instruction = (body.instruction ?? instruction).trim()
      sourceProject = body.project ?? sourceProject
      if (body.requirementContext) requirementContext = { ...body.requirementContext, confirmedAt: AT }
      await fulfillJson(route, resourceFor(0))
      return
    }

    if (pathname.startsWith('/api/agent/runs/')) {
      const [, , , , id, action] = pathname.split('/')
      if (id !== RUN_ID) {
        await fulfillJson(route, { error: '未知的 Run。', code: 'run_not_found' }, 404)
        return
      }
      if (method === 'GET' && !action) {
        const index = polls
        polls += 1
        await fulfillJson(route, resourceFor(index))
        return
      }
      if (method === 'POST' && action === 'cancel') {
        cancelCalls += 1
        await fulfillJson(route, {
          run: { ...runFor(Math.max(0, polls - 1)), status: 'canceled', summary: '用户取消了这次 Run。' },
          constraints,
          recovery: { policy: 'manual', attempts: 0 },
          requirementContext: requirementContext ?? undefined,
        })
        return
      }
      if (method === 'POST' && (action === 'approve' || action === 'reject')) {
        const candidate = candidateFrom(sourceProject)
        decisions.push(action)
        await fulfillJson(route, {
          run: action === 'approve'
            ? { ...runFor(4), status: 'completed', summary: '候选工程已批准。' }
            : { ...runFor(4), status: 'canceled', summary: '候选工程已拒绝。' },
          constraints,
          recovery: { policy: 'manual', attempts: 0 },
          requirementContext: requirementContext ?? undefined,
          candidateProject: candidate,
          approvedProject: action === 'approve' ? candidate : undefined,
          decision: action === 'approve' ? 'approved' : 'rejected',
          decidedAt: AT + 6_000,
        })
        return
      }
    }

    if (method === 'GET' && pathname === '/api/projects') {
      await fulfillJson(route, { projects: [], owned: 0, total: 0, perOwnerLimit: 20, listLimit: 50 })
      return
    }

    await fulfillJson(route, { error: `E2E Mock 未实现：${method} ${pathname}`, code: 'e2e_unmocked' }, 404)
  })

  return {
    polls: () => polls,
    decisions: () => [...decisions],
    cancelCalls: () => cancelCalls,
  }
}
