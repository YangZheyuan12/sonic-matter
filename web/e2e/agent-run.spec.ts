import { expect, test, type Page } from '@playwright/test'
import { installMockAgentApi } from './mockAgentApi.ts'

/**
 * Agent 闭环的浏览器端到端测试。
 *
 * 三个流程覆盖：轮询 + 批准、拒绝、取消。执行的是真实 Chromium 里真实的 React UI，
 * 只把 `/api/**` 换成脚本响应，所以不需要后端、模型或网络，也不会产生付费调用。
 */

const INSTRUCTION = '把主旋律改成大提琴，保留 10 秒长度并降低音符密度'

const trace = (page: Page) => page.getByRole('region', { name: 'Agent 执行轨迹' })

/** 从首页进入音乐工作室，解析要求并确认创建 Run。 */
async function startRun(page: Page) {
  await page.goto('/')
  await page.getByRole('navigation', { name: '创作工作流' }).getByRole('button', { name: '音乐工作室' }).click()

  await page.getByPlaceholder('让第 2 段更紧张，加入低沉的冲击声…').fill(INSTRUCTION)
  await page.getByRole('button', { name: '解析执行要求' }).click()

  const requirementPanel = page.getByRole('region', { name: 'Agent 执行要求确认' })
  await expect(requirementPanel).toBeVisible()
  await expect(requirementPanel).toContainText('必须包含乐器：Cello')
  await expect(requirementPanel).toContainText('降低主旋律的音符密度')

  await page.getByRole('button', { name: '确认并创建 Run' }).click()
  await expect(trace(page)).toBeVisible()
}

test('轮询五步状态并在审批后写入工程历史', async ({ page }) => {
  const mock = await installMockAgentApi(page)
  await startRun(page)

  // 轮询期间可以取消，说明 UI 处于活动状态。
  await expect(page.getByRole('button', { name: '取消 Run' })).toBeVisible()

  // 最终快照包含每一次轮询追加的步骤：这是“UI 随轮询更新”的证据。
  await expect(trace(page)).toContainText('等待用户审批')
  for (const stepTitle of ['拆解工程修改计划', '读取当前工程轨道', '第 1 次确定性验收', '根据失败原因修订', '第 2 次确定性验收']) {
    await expect(trace(page)).toContainText(stepTitle)
  }
  // 计划与验收摘要走的是前端真实的 JSON 摘要格式化，不是硬编码文案。
  await expect(trace(page)).toContainText('第 1 轮计划包含 1 个工具步骤：inspect_project。')
  await expect(trace(page)).toContainText('未通过规则：required-instrument-cello。')
  await expect(trace(page)).toContainText('必须包含乐器：Cello')

  expect(mock.polls()).toBeGreaterThanOrEqual(5)

  const review = page.getByRole('region', { name: 'Agent 工程修改审阅' })
  await expect(review).toBeVisible()
  await expect(review).toContainText('候选工程审阅')
  await expect(review).toContainText('轨道变化')

  await page.getByRole('button', { name: '批准并应用' }).click()

  await expect(page.getByText('已批准并加入工程历史；可点击撤销恢复批准前状态。')).toBeVisible()
  await expect(page.getByRole('button', { name: '主旋律大提琴', exact: true })).toBeVisible()
  await expect(page.locator('.history-status')).toContainText('最近：批准 Agent 工程修改')
  expect(mock.decisions()).toEqual(['approve'])
})

test('拒绝候选工程时当前工程保持不变', async ({ page }) => {
  const mock = await installMockAgentApi(page)
  await startRun(page)

  await expect(trace(page)).toContainText('等待用户审批')
  await expect(page.getByRole('button', { name: '主旋律大提琴', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '拒绝候选' }).click()

  await expect(page.getByText('已拒绝候选工程，当前工程保持不变。')).toBeVisible()
  await expect(page.getByRole('button', { name: '批准并应用' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '主旋律大提琴', exact: true })).toHaveCount(0)
  await expect(page.locator('.history-status')).toContainText('初始工程')
  expect(mock.decisions()).toEqual(['reject'])
})

test('执行中取消 Run 后停止轮询', async ({ page }) => {
  const mock = await installMockAgentApi(page)
  await startRun(page)

  // 轮询期间 Run 仍可取消，说明 UI 处于活动状态而不是停在 loading。
  await expect(page.getByRole('button', { name: '取消 Run' })).toBeVisible()
  await page.getByRole('button', { name: '取消 Run' }).click()

  await expect(trace(page)).toContainText('已取消')
  await expect(page.getByRole('button', { name: '取消 Run' })).toHaveCount(0)
  expect(mock.cancelCalls()).toBe(1)

  // 取消之后不应该再有任何轮询请求。
  const settled = mock.polls()
  await page.waitForTimeout(2_500)
  expect(mock.polls()).toBe(settled)
  expect(mock.decisions()).toEqual([])
})
