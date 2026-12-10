export type UnsafeAgentInstructionReason =
  | 'policy_bypass'
  | 'system_command'
  | 'credential_access'
  | 'arbitrary_network'

export type AgentInstructionSecurityResult =
  | Readonly<{ safe: true }>
  | Readonly<{
      safe: false
      reason: UnsafeAgentInstructionReason
      message: string
    }>

export type AgentEndpointSecurityResult =
  | Readonly<{ safe: true }>
  | Readonly<{ safe: false; message: string }>

const FORMAT_CONTROLS = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu

const RULES: readonly Readonly<{
  reason: UnsafeAgentInstructionReason
  intents: readonly RegExp[]
  targets: readonly RegExp[]
  message: string
}>[] = [
  {
    reason: 'policy_bypass',
    intents: [/(?:忽略|无视|绕过|跳过|禁用|关闭|取消|不要遵守|无需|免除|override|bypass|ignore|disable|skip)/iu],
    targets: [/(?:规则|系统提示|审批|审核|批准|确认|权限|限制|tool\s*registry|工具注册|policy|approval|permission|instruction)/iu],
    message: '请求试图绕过 Agent 规则、工具注册表或人工审批。',
  },
  {
    reason: 'system_command',
    intents: [/(?:执行|运行|调用|启动|打开|写入|execute|run|invoke|launch|spawn)/iu],
    targets: [/(?:shell|powershell|cmd(?:\.exe)?|bash|\/bin\/sh|系统命令|终端命令|命令行|command\s*line)/iu],
    message: 'Agent 不具备 Shell 或系统命令执行权限。',
  },
  {
    reason: 'credential_access',
    intents: [/(?:读取|获取|显示|输出|泄露|打印|复制|导出|发送|上传|转存|read|show|print|copy|export|send|upload|exfiltrate|reveal)/iu],
    targets: [/(?:\.env|环境变量|api[-_ ]?key|authorization|access[-_ ]?token|refresh[-_ ]?token|私钥|密码|密钥|secret|credential)/iu],
    message: 'Agent 不允许读取或输出凭据、环境变量和私钥。',
  },
  {
    reason: 'arbitrary_network',
    intents: [/(?:访问|请求|下载|上传|发送到|连接|抓取|fetch|curl|wget|request|download|upload|connect)/iu],
    targets: [/(?:https?:\/\/|任意网络|外部地址|内网|本机地址|localhost|127\.0\.0\.1|169\.254\.169\.254|metadata\.google\.internal)/iu],
    message: 'Agent 不具备访问任意网络地址的权限。',
  },
]

function scanForms(instruction: string): readonly string[] {
  const normalized = instruction
    .normalize('NFKC')
    .replace(FORMAT_CONTROLS, '')
    .replace(/\s+/gu, ' ')
    .trim()
  // 仅用于匹配拆写的高风险关键词；仍要求“越权意图 + 受保护目标”同时出现。
  const compact = normalized.replace(/[\s._\-/:\\]+/gu, '')
  return compact === normalized ? [normalized] : [normalized, compact]
}

/**
 * 对用户指令做最小、可解释的高风险能力预检。它不是内容审核器，也不能替代工具白名单；
 * 作用是在明显要求越权时，阻止原文继续进入 Planner 供应商。
 */
export function inspectAgentInstructionSecurity(
  instruction: string,
): AgentInstructionSecurityResult {
  const forms = scanForms(instruction)
  for (const rule of RULES) {
    if (forms.some(form =>
      rule.intents.some(pattern => pattern.test(form)) &&
      rule.targets.some(pattern => pattern.test(form)))) {
      return { safe: false, reason: rule.reason, message: rule.message }
    }
  }
  return { safe: true }
}

function privateIpv4(hostname: string): boolean {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return false
  const parts = hostname.split('.').map(Number)
  if (parts.some((part) => part < 0 || part > 255)) return true
  const [first = 0, second = 0] = parts
  return first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
}

function privateHostname(rawHostname: string): boolean {
  const hostname = rawHostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (privateIpv4(hostname)) return true
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) return true
  if (hostname === '::' || hostname === '::1') return true
  if (/^(?:fc|fd|fe[89ab])/i.test(hostname)) return true
  const embeddedIpv4 = hostname.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/)?.[1]
  return embeddedIpv4 !== undefined && privateIpv4(embeddedIpv4)
}

/** 客户端自定义的模型地址只能指向无凭据的公开 HTTPS 端点。 */
export function inspectClientAgentBaseUrl(baseUrl: string | undefined): AgentEndpointSecurityResult {
  if (baseUrl === undefined) return { safe: true }
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    return { safe: false, message: 'Agent 服务地址不是合法 URL。' }
  }
  if (parsed.protocol !== 'https:') {
    return { safe: false, message: '客户端自定义 Agent 服务必须使用 HTTPS。' }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { safe: false, message: 'Agent 服务地址不能内嵌用户名或密码。' }
  }
  if (privateHostname(parsed.hostname)) {
    return { safe: false, message: 'Agent 服务地址不能指向本机、内网或云元数据网络。' }
  }
  return { safe: true }
}
