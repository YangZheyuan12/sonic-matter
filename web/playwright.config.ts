import { defineConfig, devices } from '@playwright/test'

/**
 * 浏览器端到端测试配置。
 *
 * 跑的是真实 Chromium 里的真实 React 应用；`e2e/mockAgentApi.ts` 用 `page.route`
 * 把 `/api/**` 换成脚本响应，因此不需要后端、模型 Key 或网络，也不会产生付费调用。
 * CI 里失败时会上传 `web/playwright-report/`，先看 trace 再改代码。
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})
