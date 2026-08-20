import { type MockBackendFixture, setupMockBackend, waitForAppReady } from './fixtures'
/**
 * E2E connector-loop：连接器中心（我的店铺）连接闭环。
 *
 * 覆盖任务卡 §9 E2E 主链路（页面级断言）：
 * 1. 进入连接器中心页面（左侧栏「连接器（mcp）」路由不变）
 * 2. 看到「我的店铺」场景卡（零术语呈现层，S13）
 * 3. 点「接入店铺」→ mock 授权 → 「✅ 已连接 店铺名」（S15）+ 「能干什么」列表（S16）
 * 4. 接入店铺后杀后端 → 断线徽标转换（S17：$gatewayState 真实信号源驱动）
 *
 * Prerequisite: `npm run build`（dist/ 存在）。
 * Run: npm exec playwright test e2e/connector-loop.spec.ts --reporter=list
 */
import { expect, test } from './test'

let fixture: MockBackendFixture | null = null

test.beforeAll(async () => {
  fixture = await setupMockBackend()
})

test.afterAll(async () => {
  await fixture?.cleanup()
  fixture = null
})

test.describe('connector-loop: 我的店铺 连接闭环', () => {
  test('进入页面 → 场景卡零术语 → 点接入店铺 → 已连接 → 工具列表', async () => {
    const page = fixture!.page

    await waitForAppReady(fixture!)

    // 通过 hash 路由进入连接器中心（左侧栏「连接器（mcp）」入口指向同路由）
    await page.evaluate(() => {
      window.location.hash = '#/bosimao/connectors'
    })

    // 零术语标题（S13：3 秒找到「连接我的店铺」）
    await page.waitForSelector('text=我的店铺', { state: 'visible', timeout: 30_000 })
    await expect(page.locator('text=连接我的店铺，AI 员工马上会干这家店的活。')).toBeVisible()

    // 4 平台场景卡渲染 + E2.1 跨境 amazon/shopify 卡
    await page.waitForSelector('text=拼多多', { state: 'visible', timeout: 10_000 })
    await expect(page.locator('text=淘宝')).toBeVisible()
    await expect(page.locator('text=钉钉')).toBeVisible()
    await expect(page.locator('text=企业微信')).toBeVisible()
    await expect(page.locator('text=亚马逊')).toBeVisible()
    await expect(page.locator('text=Shopify')).toBeVisible()
    // E2.2：P1 六平台场景卡点亮（TikTok Shop/eBay/阿里国际站/Google 广告/Stripe/PayPal）
    await expect(page.locator('text=TikTok Shop')).toBeVisible()
    await expect(page.locator('text=eBay')).toBeVisible()
    await expect(page.locator('text=阿里国际站')).toBeVisible()
    await expect(page.locator('text=Google 广告')).toBeVisible()
    await expect(page.locator('text=Stripe')).toBeVisible()
    await expect(page.locator('text=PayPal')).toBeVisible()

    // 权限话术（readonly/readwrite 人话化；E2.3 P0-3：钉钉/企微修正为 readwrite 后仅 Google Ads 为 readonly）
    await expect(page.locator('text=只查不改，放心')).toHaveCount(1)
    await expect(page.locator('text=可以查也可以改，每次重要操作你确认')).toHaveCount(11)

    // 点「接入店铺」→ mock 授权 → 「✅ 已连接 店铺名」（S15）+ 会干的活列表（S16）
    const connectButtons = page.locator('button:has-text("接入店铺")')
    await expect(connectButtons).toHaveCount(12)
    await connectButtons.first().click()

    await page.waitForSelector('text=✅ 已连接 我的拼多多店铺', { state: 'visible', timeout: 15_000 })
    await expect(page.locator('text=会干的活')).toBeVisible()
    await expect(page.locator('text=查看评价')).toBeVisible()
  })

  test('接入店铺 → 断线信号注入（setGatewayState）→ 断线徽标转换（$gatewayState 真实信号链驱动）', async () => {
    const page = fixture!.page

    await waitForAppReady(fixture!)

    await page.evaluate(() => {
      window.location.hash = '#/bosimao/connectors'
    })

    await page.waitForSelector('text=我的店铺', { state: 'visible', timeout: 30_000 })

    // 1) 先接入一家店铺（mock 授权立即 resolve）→ 徽标「连接正常」（避免默认徽标假阳性）
    const connectButtons = page.locator('button:has-text("接入店铺")')
    await expect(connectButtons).toHaveCount(12)
    await connectButtons.first().click()
    await page.waitForSelector('text=✅ 已连接 我的拼多多店铺', { state: 'visible', timeout: 15_000 })
    await expect(page.locator('text=连接正常').first()).toBeVisible()

    // 2) 断线信号注入（E2.3 F1 修复）：`fixture.mock.close()` 只关闭 mock LLM 的 HTTP server，
    //    不触发 gateway socket 断线（mock-server 无 WS 端点，QA P1 ③ 实锤）。
    //    改为经测试钩子 setGatewayState('closed') 驱动真实信号链：
    //    $gatewayState 值变更 → connectors.tsx 订阅 effect → 状态机 disconnected →
    //    徽标「正在恢复连接…」。信号仍经 $gatewayState 进入 UI（非 mock 直调），来源由测试钩子驱动。
    await page.evaluate(() => {
      const hooks = (window as Window & { __bosimaoGatewayTestHooks?: { setGatewayState: (next: string) => void } })
        .__bosimaoGatewayTestHooks

      if (!hooks) {
        throw new Error('__bosimaoGatewayTestHooks 未注入（connectors.tsx 测试钩子缺失）')
      }

      hooks.setGatewayState('closed')
    })

    // 3) 断言真实断线转换：「连接正常」消失 → 出现「正在恢复连接…」
    //    （F3 修复：断言「正在恢复连接…」优先——reconnecting 态在 disconnected 事件后立即 emit；
    //    「断了已自动恢复」需 3 次/10s=30s 判定窗口，超出 20s 断言窗口，不作首选断言。）
    await expect(page.locator('text=连接正常')).toHaveCount(0, { timeout: 20_000 })
    await expect(page.locator('text=正在恢复连接…').first()).toBeVisible({ timeout: 20_000 })

    // 4) 恢复：open → 徽标回「连接正常」
    await page.evaluate(() => {
      const hooks = (window as Window & { __bosimaoGatewayTestHooks?: { setGatewayState: (next: string) => void } })
        .__bosimaoGatewayTestHooks

      hooks?.setGatewayState('open')
    })
    await expect(page.locator('text=连接正常').first()).toBeVisible({ timeout: 20_000 })
  })

  test('跨境 amazon 场景卡：mock 授权 → 已连接徽标 → 工具列表（E2.1 E2E 跨境版）', async () => {
    const page = fixture!.page

    await waitForAppReady(fixture!)

    await page.evaluate(() => {
      window.location.hash = '#/bosimao/connectors'
    })

    await page.waitForSelector('text=我的店铺', { state: 'visible', timeout: 30_000 })

    // 跨境场景卡（amazon 品牌色图标 + 零术语）
    await page.waitForSelector('text=亚马逊', { state: 'visible', timeout: 10_000 })
    await expect(page.locator('text=店铺订单与库存')).toBeVisible()

    // 点 amazon 卡的「接入店铺」（第 5 个按钮）→ mock 授权 → ✅ 已连接 我的亚马逊店铺
    const connectButtons = page.locator('button:has-text("接入店铺")')
    await expect(connectButtons).toHaveCount(12)
    await connectButtons.nth(4).click()
    await page.waitForSelector('text=✅ 已连接 我的亚马逊店铺', { state: 'visible', timeout: 15_000 })

    // 会干的活列表（P0 工具：查看订单 / 查看 FBA 库存 / 查看商品）
    await expect(page.locator('text=会干的活')).toBeVisible()
    await expect(page.locator('text=查看订单')).toBeVisible()
    await expect(page.locator('text=查看 FBA 库存')).toBeVisible()
    await expect(page.locator('text=查看商品')).toBeVisible()

    // 数据不上传云端（安全卖点）
    await expect(page.locator('text=店铺数据不上传云端')).toBeVisible()
  })

  test('跨境 shopify 场景卡：mock 授权 → 已连接徽标 → 工具列表（E2.1 E2E 跨境版）', async () => {
    const page = fixture!.page

    await waitForAppReady(fixture!)

    await page.evaluate(() => {
      window.location.hash = '#/bosimao/connectors'
    })

    await page.waitForSelector('text=我的店铺', { state: 'visible', timeout: 30_000 })

    // 跨境场景卡（shopify 品牌色图标 + 零术语）
    await page.waitForSelector('text=Shopify', { state: 'visible', timeout: 10_000 })
    await expect(page.locator('text=独立站订单与商品')).toBeVisible()

    // 点 shopify 卡的「接入店铺」（第 6 个按钮）→ mock 授权 → ✅ 已连接 我的 Shopify 店铺
    const connectButtons = page.locator('button:has-text("接入店铺")')
    await expect(connectButtons).toHaveCount(12)
    await connectButtons.nth(5).click()
    await page.waitForSelector('text=✅ 已连接 我的 Shopify 店铺', { state: 'visible', timeout: 15_000 })

    // 会干的活列表（P0 工具：查看订单 / 查看商品 / 更新商品）
    await expect(page.locator('text=会干的活')).toBeVisible()
    await expect(page.locator('text=查看订单')).toBeVisible()
    await expect(page.locator('text=查看商品')).toBeVisible()
    await expect(page.locator('text=更新商品')).toBeVisible()

    // 数据不上传云端（安全卖点）
    await expect(page.locator('text=店铺数据不上传云端')).toBeVisible()
  })

  // ── E2.4（v0.5）：MCP 市场用例（浏览→搜索→一键安装 mock→已安装态→技能列表→自研场景卡零回归）──
  test('MCP 市场：25 项目录可见 + 官方/社区标注 + 来源链接（E2.4 §9 浏览）', async () => {
    const page = fixture!.page

    await waitForAppReady(fixture!)

    await page.evaluate(() => {
      window.location.hash = '#/bosimao/connectors'
    })

    await page.waitForSelector('text=我的店铺', { state: 'visible', timeout: 30_000 })

    // 市场区块标题（同页分区不混层）
    await expect(page.locator('text=应用市场')).toBeVisible()
    await expect(page.locator('text=/可安装 25 项/')).toBeVisible()

    // 25 项卡片可见（官方 22 徽标 + 社区 3 徽标）
    const cards = page.locator('.e2-mcp-market__card')
    await expect(cards).toHaveCount(25, { timeout: 15_000 })
    await expect(page.locator('.e2-mcp-market__badge--official')).toHaveCount(22)
    await expect(page.locator('.e2-mcp-market__badge--community')).toHaveCount(3)

    // 来源链接可回查（25 个「查看来源」链接 + 官方/社区关键项可见）
    await expect(page.locator('.e2-mcp-market__source')).toHaveCount(25)
    await expect(page.locator('text=Stripe').first()).toBeVisible()
    await expect(page.locator('text=Etsy').first()).toBeVisible()
  })

  test('MCP 市场：搜索过滤（stripe→1 项 / logistics→2 项 / 无命中→空态）（E2.4 §9 搜索）', async () => {
    const page = fixture!.page

    await waitForAppReady(fixture!)

    await page.evaluate(() => {
      window.location.hash = '#/bosimao/connectors'
    })

    await page.waitForSelector('text=我的店铺', { state: 'visible', timeout: 30_000 })

    const search = page.locator('.e2-mcp-market__search')
    const cards = page.locator('.e2-mcp-market__card')
    await expect(cards).toHaveCount(25, { timeout: 15_000 })

    // stripe → 1 项（Stripe 同名平台同时出现在自研场景卡，此处断言市场区块内卡片数）
    await search.fill('stripe')
    await expect(cards).toHaveCount(1)
    await expect(page.locator('.e2-mcp-market__card[data-id="stripe"]')).toBeVisible()

    // logistics 分类 → Shippo + Easyship 2 项
    await search.fill('logistics')
    await expect(cards).toHaveCount(2)

    // 无命中 → 空态文案
    await search.fill('不存在的工具xyz')
    await expect(cards).toHaveCount(0)
    await expect(page.locator('text=没有找到匹配的工具')).toBeVisible()

    // 清空恢复全量
    await search.fill('')
    await expect(cards).toHaveCount(25)
  })

  test('MCP 市场：一键安装（mock）→ 已安装态 → 技能列表出现（E2.4 §9 安装闭环）', async () => {
    const page = fixture!.page

    await waitForAppReady(fixture!)

    await page.evaluate(() => {
      window.location.hash = '#/bosimao/connectors'
    })

    await page.waitForSelector('text=我的店铺', { state: 'visible', timeout: 30_000 })

    // 初始：无「已安装工具」技能列表
    await expect(page.locator('.e2-mcp-market__card')).toHaveCount(25, { timeout: 15_000 })
    await expect(page.locator('text=已安装工具')).toHaveCount(0)

    // 点 Stripe 卡「安装」（mock 授权 300ms）→ 卡片「已安装」徽标 + 技能列表出现
    await page.locator('.e2-mcp-market__card[data-id="stripe"] button.e2-mcp-market__install').click()
    await expect(page.locator('.e2-mcp-market__card[data-id="stripe"] .e2-mcp-market__badge--installed')).toBeVisible({
      timeout: 15_000
    })

    // 已安装工具技能列表出现（Stripe 行 + 白名单工具可点）
    await expect(page.locator('text=已安装工具')).toBeVisible()
    await expect(page.locator('.e2-mcp-market__installed-row[data-id="stripe"]')).toBeVisible({
      timeout: 15_000
    })
    await expect(page.locator('.e2-mcp-market__installed-row[data-id="stripe"] button').first()).toBeVisible()

    // 自研场景卡零回归：市场操作后场景卡仍完整（12 平台 + 接入按钮）
    await expect(page.locator('button:has-text("接入店铺")')).toHaveCount(12)
    await expect(page.locator('text=拼多多').first()).toBeVisible()
    await expect(page.locator('text=Shopify').first()).toBeVisible()
  })

  test('MCP 市场：L2 社区项写工具需确认（E2.4 v0.4 安全分级 e2e）', async () => {
    const page = fixture!.page

    await waitForAppReady(fixture!)

    await page.evaluate(() => {
      window.location.hash = '#/bosimao/connectors'
    })

    await page.waitForSelector('text=我的店铺', { state: 'visible', timeout: 30_000 })

    // 安装 Etsy（L2 社区项）→ 写工具带「需确认」标注
    await page.locator('.e2-mcp-market__card[data-id="etsy"] button.e2-mcp-market__install').click()
    await expect(page.locator('.e2-mcp-market__card[data-id="etsy"] .e2-mcp-market__badge--installed')).toBeVisible({
      timeout: 15_000
    })
    await expect(page.locator('text=已安装工具')).toBeVisible()

    // 写工具按钮（data-write-confirm）存在 → 点击 → confirm 对话框 → 取消
    const writeButton = page.locator('.e2-mcp-market__installed-tool--write').first()
    await expect(writeButton).toBeVisible({ timeout: 15_000 })
    await writeButton.click()
    await expect(page.locator('[aria-label="写工具确认"]')).toBeVisible()
    await page.locator('text=取消').click()
    await expect(page.locator('[aria-label="写工具确认"]')).toHaveCount(0)

    // 确认 → 演示模式结果
    await writeButton.click()
    await page.locator('text=确认执行').click()
    await expect(page.locator('text=/演示模式：未接真实 API/')).toBeVisible({ timeout: 15_000 })
  })
})
