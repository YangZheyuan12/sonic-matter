import express, { type RequestHandler } from 'express'
import { z } from 'zod'
import { AppError, badRequest, providerNotConfigured, zodDetail } from './errors.ts'
import { asyncHandler } from './http.ts'
import { agentRunConnectionSchema, type AgentRunConnection } from './agentRuns.ts'
import { projectSchema } from './projectSchema.ts'
import {
  parseAgentRequirement,
  type AgentRequirementModel,
} from './agent/requirementParser.ts'
import { inspectClientAgentBaseUrl } from './agent/securityPolicy.ts'

const parseRequirementSchema = z.object({
  instruction: z.string().trim().min(1).max(500),
  project: projectSchema,
  agent: agentRunConnectionSchema.optional(),
}).strict()

type AgentRequirementAuth = Readonly<{
  requireAccount: RequestHandler
  protectMutation: RequestHandler
}>

export type AgentRequirementAccess = Readonly<{
  agentKeyAvailable: boolean
  model?: AgentRequirementModel
}>

export type AgentRequirementsRouterDependencies = Readonly<{
  auth: AgentRequirementAuth
  resolveParser?: (connection?: AgentRunConnection) => AgentRequirementAccess
  parse?: typeof parseAgentRequirement
}>

function parserError(code: string, message: string, detail?: string): AppError {
  if (code === 'model_unavailable') return providerNotConfigured(message, detail)
  if (code === 'model_generation_failed') {
    return new AppError(message, {
      code: 'provider_unavailable',
      status: 502,
      retryable: true,
      detail,
    })
  }
  if (code === 'invalid_requirement_output') {
    return new AppError(message, {
      code: 'provider_bad_response',
      status: 502,
      retryable: true,
      detail,
    })
  }
  return badRequest(message, detail)
}

export function agentRequirementsRouter(
  dependencies: AgentRequirementsRouterDependencies,
) {
  const router = express.Router()
  const parse = dependencies.parse ?? parseAgentRequirement

  router.use(dependencies.auth.requireAccount)
  router.post('/', dependencies.auth.protectMutation, asyncHandler(async (req, res) => {
    const parsed = parseRequirementSchema.safeParse(req.body)
    if (!parsed.success) {
      throw badRequest('Agent 要求或工程数据格式不正确。', zodDetail(parsed.error))
    }
    const endpointSecurity = inspectClientAgentBaseUrl(parsed.data.agent?.baseUrl)
    if (!endpointSecurity.safe) throw badRequest(endpointSecurity.message)

    const access = dependencies.resolveParser?.(parsed.data.agent) ?? {
      agentKeyAvailable: false,
    }
    const result = await parse({
      instruction: parsed.data.instruction,
      agentKeyAvailable: access.agentKeyAvailable,
      signal: req.abortSignal,
    }, { model: access.model })
    if (!result.ok) {
      const detail = result.error.issues
        ?.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ')
      throw parserError(result.error.code, result.error.message, detail)
    }
    return res.json(result.requirement)
  }))

  return router
}
