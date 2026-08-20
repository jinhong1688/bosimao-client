/**
 * C-1 project room: room list + room detail (board / members / evidence /
 * release placeholder tabs).  The board Tab reads the REAL kanban ledger via
 * the reused kanban service (验收 D: 不 mock); member status comes from the
 * real employee RPC (验收 E: 不伪造).  Owner-only: rendering is plain DOM in
 * the admin control center; the RPC layer enforces the admin_token gate.
 */
import { ROOM_STATUS_LABELS } from './project-room-projection.mjs'
import { mountMessageTab } from './project-room-messages.mjs'

/**
 * Pure controller: holds room state + actions (unit-testable, no DOM).
 * @param {{ service: import('./project-room-service.mjs').ProjectRoomService, now?: () => Date }} deps
 */
export function createProjectRoomController({ service, now = () => new Date() }) {
  const state = {
    tasks: /** @type {Array<import('./project-room-projection.mjs').TaskMessage & {id: string, title: string, status: string, assignee: string|null}>} */ ([]),
    members: /** @type {Array<{ id: string, status: string }>} */ ([]),
    selected: /** @type {string|null} */ (null),
    busyId: null,
    lastError: null
  }
  const listeners = new Set()
  const emit = () => listeners.forEach((fn) => fn())

  return {
    state,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async refresh() {
      state.lastError = null
      try {
        const [board, members] = await Promise.all([service.board.list(), service.listMembers()])
        state.tasks = board.tasks.map((t) => ({
          ...t,
          kind: 'decision',
          from: 'owner',
          to: null,
          taskId: t.id,
          body: t.body ?? '',
          evidenceRef: [],
          sentAt: 0
        }))
        state.members = members.members
      } catch (err) {
        state.lastError = String(err && typeof err === 'object' && 'message' in err ? err.message : err)
      }
      emit()
    },
    select(id) {
      state.selected = id
      emit()
    },
    async runAction(id, fn) {
      state.busyId = id
      state.lastError = null
      emit()
      try {
        await fn()
      } catch (err) {
        state.lastError = String(err && typeof err === 'object' && 'message' in err ? err.message : err)
      } finally {
        state.busyId = null
        emit()
      }
    }
  }
}

/** @param {Document} document @param {{ service: import('./project-room-service.mjs').ProjectRoomService, controller?: ReturnType<typeof createProjectRoomController>, pollMs?: number }} options */
export function mountProjectRooms(document, options) {
  const service = options.service
  const controller = options.controller ?? createProjectRoomController({ service })
  const pollMs = options.pollMs ?? 15000
  const root = document.getElementById('control-center-root')
  if (!root) return { dispose: () => {} }

  const header = document.createElement('div')
  header.className = 'room-header'
  header.dataset.roomView = 'list'
  root.replaceChildren(header)

  const render = () => {
    const sel = controller.state.selected
    if (sel) renderDetail(root, controller, service, sel, () => controller.select(null))
    else renderList(root, header, controller, service)
  }

  controller.subscribe(render)
  void controller.refresh()
  const timer = setInterval(() => void controller.refresh(), pollMs)
  return { dispose: () => clearInterval(timer) }
}

function renderList(root, header, controller, service) {
  root.dataset.roomView = 'list'
  header.textContent = '项目协作房间'
  const { state } = controller

  const statusLine = document.createElement('div')
  statusLine.className = 'room-status'
  statusLine.textContent = `成员：${state.members.map((m) => `${m.id}(${m.status})`).join('、') || '无'}`

  const table = document.createElement('table')
  table.className = 'room-board'
  table.innerHTML = '<thead><tr><th>任务</th><th>状态</th><th>指派</th><th>操作</th></tr></thead>'
  const tbody = document.createElement('tbody')
  for (const task of state.tasks) {
    const tr = document.createElement('tr')
    tr.dataset.taskId = task.id
    const title = document.createElement('td')
    title.textContent = task.title
    const st = document.createElement('td')
    st.textContent = ROOM_STATUS_LABELS[task.status] ?? task.status
    const asg = document.createElement('td')
    asg.textContent = task.assignee ?? '待指派'
    const ops = document.createElement('td')
    const open = document.createElement('button')
    open.textContent = '打开'
    open.addEventListener('click', () => controller.select(task.id))
    ops.append(open)
    tr.append(title, st, asg, ops)
    tbody.append(tr)
  }
  if (state.tasks.length === 0) {
    const tr = document.createElement('tr')
    const td = document.createElement('td')
    td.colSpan = 4
    td.textContent = state.lastError ? `看板加载失败：${state.lastError}` : '暂无任务'
    tr.append(td)
    tbody.append(tr)
  }
  table.append(tbody)
  header.replaceChildren(statusLine)
  root.replaceChildren(header, table)
}

function renderDetail(root, controller, service, taskId, onBack) {
  root.dataset.roomView = 'detail'
  const task = controller.state.tasks.find((t) => t.id === taskId)

  const top = document.createElement('div')
  top.className = 'room-detail-top'
  const back = document.createElement('button')
  back.textContent = '← 返回房间'
  back.addEventListener('click', onBack)
  const title = document.createElement('h2')
  title.textContent = task ? task.title : taskId
  top.append(back, title)

  const tabs = document.createElement('div')
  tabs.className = 'room-tabs'
  const panes = new Map()
  const addTab = (key, label, element) => {
    const btn = document.createElement('button')
    btn.textContent = label
    btn.dataset.tab = key
    btn.addEventListener('click', () => {
      for (const [k, el] of panes) el.hidden = k !== key
      for (const b of tabs.querySelectorAll('button')) b.classList.toggle('active', b.dataset.tab === key)
    })
    tabs.append(btn)
    panes.set(key, element)
  }

  // 看板 Tab：真实状态 + 指派/完成/审计（真实 kanban RPC）
  const boardPane = document.createElement('div')
  boardPane.className = 'room-tab'
  const boardBody = document.createElement('pre')
  boardBody.className = 'room-task-body'
  boardBody.textContent = task ? `${task.body}\n\n状态: ${task.status}\n指派: ${task.assignee ?? '待指派'}` : '任务不存在'
  const assignInput = document.createElement('input')
  assignInput.placeholder = '指派给（员工 id）'
  const assignBtn = document.createElement('button')
  assignBtn.textContent = '指派'
  assignBtn.addEventListener('click', async () => {
    const assignee = assignInput.value.trim()
    if (!assignee) return
    await controller.runAction(taskId, async () => {
      await service.board.assign({ id: taskId, assignee })
      await controller.refresh()
    })
  })
  const doneBtn = document.createElement('button')
  doneBtn.textContent = '标记完成'
  doneBtn.addEventListener('click', () =>
    controller.runAction(taskId, async () => {
      await service.board.complete({ id: taskId })
      await controller.refresh()
    })
  )
  boardPane.append(boardBody, assignInput, assignBtn, doneBtn)

  // 消息 Tab：TaskMessage + @转交
  const messagesCtx = {
    service,
    taskId,
    from: 'owner',
    onError: (msg) => {
      const errEl = document.createElement('div')
      errEl.className = 'room-error'
      errEl.textContent = msg
      boardPane.parentElement?.append(errEl)
    }
  }
  const msgPane = mountMessageTab(document, messagesCtx).element

  // 成员 Tab：真实员工状态（不伪造）
  const membersPane = document.createElement('div')
  membersPane.className = 'room-tab'
  for (const m of controller.state.members) {
    const row = document.createElement('div')
    row.textContent = `${m.id} — ${m.status}`
    membersPane.append(row)
  }

  // 证据 Tab：纯只读展示（B1 修复：不调用 audit/set_status——旧版 audit({verdict:'view'})
  // 会被后端映射为 audit_fail 并把 review 任务静默打回 running，违反验收 F 只读；
  // 审计事件读取（只读）待 C-2 流水线接线）
  const evidencePane = document.createElement('div')
  evidencePane.className = 'room-tab'
  const evBody = document.createElement('pre')
  evBody.className = 'room-task-body'
  evBody.textContent = task
    ? `任务: ${task.title}\n状态: ${task.status}\n指派: ${task.assignee ?? '待指派'}\n\n描述/证据字段:\n${task.body || '（无）'}`
    : '任务不存在'
  const evNote = document.createElement('div')
  evNote.className = 'room-evidence-note'
  evNote.textContent = '审计事件读取（只读）待 C-2 流水线接线——本视图不改变任务状态'
  evidencePane.append(evBody, evNote)

  // 发布候选 Tab：C-2 流水线占位
  const releasePane = document.createElement('div')
  releasePane.className = 'room-tab room-release-placeholder'
  releasePane.textContent = '发布候选：等待 C-2 自动构建流水线接线（v1 只读台账）'

  addTab('board', '看板', boardPane)
  addTab('messages', '消息', msgPane)
  addTab('members', '成员', membersPane)
  addTab('evidence', '证据', evidencePane)
  addTab('release', '发布候选', releasePane)
  for (const [key, el] of panes) el.hidden = key !== 'board'

  root.replaceChildren(top, tabs, ...panes.values())
}
