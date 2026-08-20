/**
 * C-1 project room: message tab (TaskMessage thread + @转交).
 *
 * Renders the real message ledger (bosimao.task_message.list) with a send
 * form; @转交 (transfer) picks a target employee and posts a handoff.
 * Honest error states — no fabricated messages (验收 E spirit).
 */

/** @param {Document} document @param {{ service: import('./project-room-service.mjs').ProjectRoomService, taskId?: string|null, from: string, onTransfer?: () => void, onError?: (msg: string) => void }} ctx */
export function mountMessageTab(document, ctx) {
  const container = document.createElement('section')
  container.className = 'room-tab room-tab-messages'
  container.dataset.roomTab = 'messages'

  const listEl = document.createElement('div')
  listEl.className = 'room-message-list'
  const form = document.createElement('form')
  form.className = 'room-message-form'

  const kindSel = document.createElement('select')
  for (const k of ['request', 'evidence', 'decision']) {
    const opt = document.createElement('option')
    opt.value = k
    opt.textContent = k
    kindSel.append(opt)
  }
  const toInput = document.createElement('input')
  toInput.placeholder = '收件人（留空=全员广播；@转交 需填写）'
  const bodyInput = document.createElement('input')
  bodyInput.placeholder = '消息内容…'
  const sendBtn = document.createElement('button')
  sendBtn.type = 'submit'
  sendBtn.textContent = '发送'
  const transferBtn = document.createElement('button')
  transferBtn.type = 'submit'
  transferBtn.dataset.action = 'transfer'
  transferBtn.textContent = '@转交'
  form.append(kindSel, toInput, bodyInput, sendBtn, transferBtn)

  container.append(listEl, form)

  const render = async () => {
    listEl.textContent = ''
    try {
      const { messages } = await ctx.service.listMessages({ inbox: ctx.from, taskId: ctx.taskId ?? null, limit: 50 })
      if (messages.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'room-empty'
        empty.textContent = '暂无消息'
        listEl.append(empty)
        return
      }
      for (const msg of messages) {
        const row = document.createElement('div')
        row.className = `room-msg room-msg-${msg.kind}`
        const head = document.createElement('div')
        head.className = 'room-msg-head'
        head.textContent = `${msg.kind} · ${msg.from}${msg.to ? ' → ' + msg.to : ' → 全员'} · ${new Date(msg.sentAt * 1000).toLocaleString()}`
        const body = document.createElement('div')
        body.className = 'room-msg-body'
        body.textContent = msg.body
        row.append(head, body)
        if (msg.taskId) row.dataset.taskId = msg.taskId
        listEl.append(row)
      }
    } catch (err) {
      const errEl = document.createElement('div')
      errEl.className = 'room-error'
      errEl.textContent = `消息加载失败：${err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err)}`
      listEl.append(errEl)
    }
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const body = bodyInput.value.trim()
    if (!body) return
    const isTransfer = /** @type {HTMLButtonElement} */ (ev.submitter)?.dataset.action === 'transfer'
    const to = toInput.value.trim() || null
    if (isTransfer && !to) {
      ctx.onError?.('@转交 必须填写收件人')
      return
    }
    try {
      if (isTransfer) {
        await ctx.service.transfer({ from: ctx.from, to, taskId: ctx.taskId ?? null, kind: 'handoff', body })
      } else {
        await ctx.service.send({ from: ctx.from, to, taskId: ctx.taskId ?? null, kind: kindSel.value, body })
      }
      bodyInput.value = ''
      toInput.value = ''
      ctx.onTransfer?.()
      await render()
    } catch (err) {
      ctx.onError?.(`发送失败：${err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err)}`)
    }
  })

  void render()
  return { element: container, refresh: render }
}
