import { defineConfig, devices } from '@playwright/test'

const useSystemChrome = process.env.PLAYWRIGHT_USE_SYSTEM_CHROME === '1'

/**
 * 浏览器端到端测试配置。
 *
 * 跑的是真实 Chromium 里的真实 React 应用；`e2e/mockAgentApi.ts` 用 `page.route`
 * 把 `/api/**` 换成脚本响应，因此不需要后端、模型 Key 或网络，也不会产生付费调用。
 * CI 里失败时会上传 `web/playwright-report/` 与 `web/test-results/`，先看 trace 再改代码。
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
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // CI 默认使用 Playwright 锁定版 Chromium；受限网络下可显式复用本机 Chrome。
        ...(useSystemChrome ? { channel: 'chrome' as const } : {}),
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: {
    // 直接运行项目内 Vite，避免机器级 npm shim / prefix 配置影响 E2E 启动。
    command: 'node ./node_modules/vite/bin/vite.js --host 127.0.0.1',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})
