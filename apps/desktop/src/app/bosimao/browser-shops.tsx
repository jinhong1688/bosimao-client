import { useCallback, useEffect, useState } from 'react'
import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { $gateway } from '@/store/gateway'

interface ShopSession {
  shop_id: string
  name: string
  tab_id: string
  created_at: string
}

interface SnapshotResult {
  url: string
  snapshot: string
  refs_count: number
}

/**
 * 店铺指纹浏览器会话：每个店铺一个独立 Camoufox 会话（登录态/指纹完全隔离）。
 * AI 员工通过指纹浏览器操作客户店铺（拼多多/淘宝/1688 商家后台），防关联防封号。
 */
export function BosimaoBrowserShopsPage() {
  const gateway = useStore($gateway)
  const [shops, setShops] = useState<ShopSession[]>([])
  const [adding, setAdding] = useState(false)
  const [shopName, setShopName] = useState('')
  const [initialUrl, setInitialUrl] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  // selected shop detail
  const [active, setActive] = useState<ShopSession | null>(null)
  const [navUrl, setNavUrl] = useState('')
  const [snapshot, setSnapshot] = useState<SnapshotResult | null>(null)
  const [screenshotBase64, setScreenshotBase64] = useState<string | null>(null)
  const [cookieText, setCookieText] = useState('')
  const [detailStatus, setDetailStatus] = useState('')

  const call = useCallback(
    async (method: string, params: Record<string, unknown> = {}) => {
      return gateway?.request(method, params)
    },
    [gateway]
  )

  const load = useCallback(async () => {
    if (!gateway) return
    try {
      const info = (await call('bosimao.browser.session.list')) as { shops?: ShopSession[] }
      setShops(info.shops ?? [])
    } catch (error) {
      setStatus(`读取店铺会话失败：${String(error)}`)
    }
  }, [gateway, call])

  useEffect(() => {
    void load()
  }, [load])

  async function createShop() {
    if (!gateway || !shopName.trim()) {
      setStatus('请填写店铺名称')
      return
    }
    setBusy(true)
    setStatus('')
    try {
      await call('bosimao.browser.session.create', { name: shopName.trim(), url: initialUrl.trim() || undefined })
      setStatus(`✅ 店铺「${shopName.trim()}」指纹浏览器会话已创建`)
      setAdding(false)
      setShopName('')
      setInitialUrl('')
      void load()
    } catch (error) {
      setStatus(`创建失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  async function removeShop(s: ShopSession) {
    if (!gateway) return
    setBusy(true)
    try {
      await call('bosimao.browser.session.remove', { shop_id: s.shop_id })
      setStatus(`🗑️ 店铺「${s.name}」会话已删除`)
      if (active?.shop_id === s.shop_id) {
        setActive(null)
        setSnapshot(null)
        setScreenshotBase64(null)
      }
      void load()
    } catch (error) {
      setStatus(`删除失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  async function navigate(s: ShopSession) {
    if (!gateway || !navUrl.trim()) {
      setDetailStatus('请填写网址')
      return
    }
    setDetailStatus('')
    try {
      await call('bosimao.browser.navigate', { shop_id: s.shop_id, url: navUrl.trim() })
      setDetailStatus(`✅ 已导航到 ${navUrl.trim()}`)
    } catch (error) {
      setDetailStatus(`导航失败：${String(error)}`)
    }
  }

  async function refreshSnapshot(s: ShopSession) {
    if (!gateway) return
    setDetailStatus('读取页面快照…')
    try {
      const r = (await call('bosimao.browser.snapshot', { shop_id: s.shop_id })) as SnapshotResult
      setSnapshot(r)
      setDetailStatus(`✅ 快照：${r.refs_count} 个可操作元素`)
    } catch (error) {
      setDetailStatus(`快照失败：${String(error)}`)
    }
  }

  async function refreshScreenshot(s: ShopSession) {
    if (!gateway) return
    setDetailStatus('截取真实画面…')
    try {
      const r = (await call('bosimao.browser.screenshot', { shop_id: s.shop_id })) as {
        screenshot_base64?: string
      }
      setScreenshotBase64(r.screenshot_base64 ?? null)
      setDetailStatus(r.screenshot_base64 ? '✅ 已获取真实画面' : '截图失败：无画面')
    } catch (error) {
      setDetailStatus(`截图失败：${String(error)}`)
    }
  }

  async function importCookies(s: ShopSession) {
    if (!gateway || !cookieText.trim()) {
      setDetailStatus('请粘贴 cookie（JSON 数组，[{name,value,domain}]）')
      return
    }
    try {
      const cookies = JSON.parse(cookieText.trim())
      const r = (await call('bosimao.browser.cookies.import', { shop_id: s.shop_id, cookies })) as {
        imported?: number
      }
      setDetailStatus(`✅ 已导入 ${r.imported ?? 0} 条 cookie（店铺登录态已注入）`)
      setCookieText('')
    } catch (error) {
      setDetailStatus(`cookie 导入失败：${String(error)}`)
    }
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-4 overflow-y-auto p-6">
      <div className="flex items-center gap-2">
        <Codicon name="globe" />
        <h1 className="text-lg font-semibold">店铺浏览器会话</h1>
      </div>
      <p className="text-xs text-muted-foreground">
        每个店铺一个独立指纹浏览器（Camoufox）——登录态、Cookie、浏览器指纹完全隔离，AI 员工用它操作您的店铺（防关联防封号）。
      </p>

      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">店铺会话（{shops.length}）</h2>
        {!adding && (
          <Button onClick={() => setAdding(true)} size="sm" type="button">
            新建店铺会话
          </Button>
        )}
      </div>

      {adding && (
        <div className="rounded-md border p-4">
          <h3 className="mb-3 text-sm font-semibold">新建店铺会话</h3>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-muted-foreground">店铺名称</label>
              <Input value={shopName} onChange={e => setShopName(e.target.value)} placeholder="如 拼多多旗舰店" />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-muted-foreground">初始网址（可选，如商家后台）</label>
              <Input value={initialUrl} onChange={e => setInitialUrl(e.target.value)} placeholder="https://seller.taobao.com" />
            </div>
            <div className="flex items-center gap-2">
              <Button onClick={() => void createShop()} disabled={busy} size="sm" type="button">
                创建
              </Button>
              <Button onClick={() => setAdding(false)} size="sm" type="button" variant="outline" disabled={busy}>
                取消
              </Button>
            </div>
          </div>
        </div>
      )}

      {shops.length === 0 && !adding && (
        <div className="rounded-md bg-accent/30 px-3 py-2 text-xs text-muted-foreground">
          还没有店铺会话。点“新建店铺会话”为每个店铺创建独立浏览器环境。
        </div>
      )}

      {shops.map(s => (
        <div key={s.shop_id} className="rounded-md border px-3 py-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">{s.name}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">隔离会话</span>
            </div>
            <div className="flex items-center gap-2">
              <Button onClick={() => setActive(active?.shop_id === s.shop_id ? null : s)} size="sm" type="button" variant="outline">
                {active?.shop_id === s.shop_id ? '收起' : '打开'}
              </Button>
              <Button onClick={() => void removeShop(s)} size="sm" type="button" variant="outline">
                删除
              </Button>
            </div>
          </div>
          <div className="mt-1 font-mono text-[11px] text-muted-foreground">会话 {s.tab_id.slice(0, 8)}… · 创建于 {s.created_at?.slice(0, 19).replace('T', ' ')}</div>

          {active?.shop_id === s.shop_id && (
            <div className="mt-3 flex flex-col gap-3 border-t pt-3">
              <div className="flex items-center gap-2">
                <Input value={navUrl} onChange={e => setNavUrl(e.target.value)} placeholder="输入网址（商家后台等）" className="h-7 flex-1 text-xs" />
                <Button onClick={() => void navigate(s)} size="sm" type="button">
                  导航
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void refreshSnapshot(s)} size="sm" type="button" variant="outline">
                  读取快照
                </Button>
                <Button onClick={() => void refreshScreenshot(s)} size="sm" type="button" variant="outline">
                  截取画面
                </Button>
              </div>

              {screenshotBase64 && (
                <div>
                  <div className="mb-1 text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">真实画面</div>
                  <img alt={`${s.name} 店铺浏览器画面`} className="w-full rounded-md border" src={`data:image/png;base64,${screenshotBase64}`} />
                </div>
              )}

              {snapshot && (
                <div>
                  <div className="mb-1 text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">页面快照（AI 视角）</div>
                  <Textarea readOnly className="min-h-32 font-mono text-xs" value={snapshot.snapshot} />
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-muted-foreground">注入店铺登录 Cookie（从您已登录的浏览器导出）</label>
                <Textarea value={cookieText} onChange={e => setCookieText(e.target.value)} className="min-h-16 font-mono text-xs" placeholder='[{"name":"sid","value":"xxx","domain":".taobao.com"}]' />
                <div>
                  <Button onClick={() => void importCookies(s)} size="sm" type="button" variant="outline">
                    导入 Cookie
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      ))}

      {(status || detailStatus) && (
        <div className={cn('rounded-md px-3 py-2 text-xs', (status || detailStatus).startsWith('✅') || (status || detailStatus).startsWith('🗑️') ? 'bg-accent/40' : 'bg-destructive/10')}>
          {status || detailStatus}
        </div>
      )}
    </div>
  )
}
