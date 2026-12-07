import {
  canConfirmRequirements,
  requirementSourceLabels,
  type ParsedAgentRequirement,
} from './requirements'
import { constraintText } from './run'

type AgentRequirementPanelProps = {
  requirement: ParsedAgentRequirement
  running: boolean
  onConfirm: () => void
  onBack: () => void
}

export default function AgentRequirementPanel({
  requirement,
  running,
  onConfirm,
  onBack,
}: AgentRequirementPanelProps) {
  const confirmable = canConfirmRequirements(requirement)
  return <section className="requirement-review" aria-label="Agent 执行要求确认">
    <header>
      <div>
        <small>执行前确认</small>
        <strong>检查 Agent 理解是否正确</strong>
      </div>
      <span>{requirement.parserSource === 'model' ? '模型解析' : '本地保守解析'}</span>
    </header>
    <div className="requirement-group">
      <small>可验收约束 · {requirement.constraints.length}</small>
      <ul className="requirement-list">
        {requirement.constraints.map(draft => <li key={draft.constraint.id}>
          <div><strong>{constraintText(draft.constraint)}</strong><span>{requirementSourceLabels[draft.source]}{draft.confidence === 'inferred' ? ' · 需重点确认' : ''}</span></div>
          <p>来源：“{draft.sourceText}”</p>
        </li>)}
      </ul>
    </div>
    {requirement.preferences.length > 0 && <div className="requirement-group">
      <small>创作偏好 · 不计入硬性验收</small>
      <ul className="requirement-preferences">
        {requirement.preferences.map(preference => <li key={preference.id}>{preference.description}</li>)}
      </ul>
    </div>}
    {requirement.warnings.length > 0 && <div className="requirement-messages warnings">
      {requirement.warnings.map(warning => <p key={`${warning.code}:${warning.message}`}>{warning.message}</p>)}
    </div>}
    {requirement.blockingIssues.length > 0 && <div className="requirement-messages blocking" role="alert">
      <strong>需要先修改以下冲突</strong>
      {requirement.blockingIssues.map(issue => <p key={`${issue.code}:${issue.message}`}>{issue.message}</p>)}
    </div>}
    <div className="requirement-actions">
      <button className="secondary" onClick={onBack} disabled={running}>返回修改</button>
      <button className="primary" onClick={onConfirm} disabled={!confirmable || running}>
        {running ? '正在创建 Run…' : '确认并创建 Run'}
      </button>
    </div>
  </section>
}
