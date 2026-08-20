// @ts-check

/** PM-Board W1 kanban manager + board renderer (15s polling, admin-token host). */

/** @typedef {import('./kanban-service.mjs').KanbanService} KanbanService */
/** @typedef {import('./kanban-projection.mjs').KanbanTask} KanbanTask */
/** @typedef {import('./kanban-projection.mjs').KanbanNextAction} KanbanNextAction */
/** @typedef {{ kind: 'unauthorized' | 'service', message: string }} KanbanManagerError */

const STATUS_LABELS = {
  triage: '待整理',
  todo: '待办',
  scheduled: '排期',
  ready: '就绪',
  running: '执行中',
  blocked: '阻塞',
  review: '待审计',
  done: '已通过',
  archived: '已归档'
}

/** @param {unknown} error @returns {KanbanManagerError} */
function toKanbanError(error) {
  const value = /** @type {{ kind?: unknown, message?: unknown } | null | undefined} */ (error)
  const kind = value?.kind === 'unauthorized' ? 'unauthorized' : 'service'
  const message = value && typeof value.message === 'string' && value.message.trim().length > 0
    ? value.message
    : 'Kanban service failed.'
  return { kind, message }
}

/**
 * @param {{ service: KanbanService | Pick<KanbanService, 'list' | 'nextAction'>, readOnly?: boolean, now?: () => Date }} options
 */
export function createKanbanController({ service, readOnly = false, now = () => new Date() }) {
  // 只读服务（Pick<...list|nextAction>）在 readOnly 分支下不会有写调用；此处断言为完整服务。
  const writeService = /** @type {KanbanService} */ (service)
  /** @type {KanbanTask[]} */
  let tasks = []
  /** @type {KanbanNextAction | null} */
  let nextAction = null
  /** @type {KanbanManagerError | null} */
  let lastError = null
  /** @type {string | null} */
  let busyId = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null
  /** @type {Set<(view: ReturnType<typeof buildKanbanViewModel>) => void>} */
  const listeners = new Set()

  const viewModel = () => buildKanbanViewModel({ tasks, nextAction, lastError, busyId, readOnly }, now().toISOString())

  function emit() {
    const next = viewModel()
    for (const listener of [...listeners]) listener(next)
  }

  /** @param {unknown} error */
  function fail(error) {
    lastError = toKanbanError(error)
    emit()
  }

  function commit() {
    lastError = null
    emit()
  }

  async function refresh() {
    try {
      const [board, next] = await Promise.all([service.list(), service.nextAction()])
      tasks = board.tasks
      nextAction = next ?? null
      commit()
      return true
    } catch (error) {
      fail(error)
      return false
    }
  }

  /** @param {(id: string) => Promise<unknown>} run @param {string} id */
  async function runWrite(run, id) {
    busyId = id
    emit()
    try {
      await run(id)
      busyId = null
      commit()
      return true
    } catch (error) {
      busyId = null
      fail(error)
      return false
    }
  }

  return {
    /** @param {(view: ReturnType<typeof buildKanbanViewModel>) => void} listener */
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    viewModel,
    refresh,
    /** @param {{ title: string, body?: string, assignee?: string }} input */
    async createTask(input) {
      if (readOnly) return false
      try {
        await writeService.create(input)
        await refresh()
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },
    /** @param {string} id */
    async completeTask(id) {
      return runWrite(serviceId => writeService.complete({ id: serviceId }), id)
    },
    /** @param {string} id @param {'pass' | 'fail'} verdict */
    async auditTask(id, verdict) {
      return runWrite(serviceId => writeService.audit({ id: serviceId, verdict }), id)
    },
    /** @param {string} id */
    async archiveTask(id) {
      return runWrite(serviceId => writeService.archive({ id: serviceId }), id)
    },
    /** @param {string} id @param {string} assignee */
    async assignTask(id, assignee) {
      return runWrite(serviceId => writeService.assign({ id: serviceId, assignee }), id)
    },
    /** @param {string} id */
    async copyTask(id) {
      try {
        const copied = await writeService.copy({ id })
        return copied.text
      } catch (error) {
        fail(error)
        return null
      }
    },
    /** @param {number} pollMs */
    startPolling(pollMs) {
      if (timer !== null) return
      timer = setInterval(() => { void refresh() }, pollMs)
    },
    stopPolling() {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }
  }
}

/**
 * @param {{ tasks: KanbanTask[], nextAction: KanbanNextAction | null, lastError: KanbanManagerError | null, busyId: string | null, readOnly?: boolean }} state
 * @param {string} nowIso
 */
export function buildKanbanViewModel(state, nowIso) {
  return {
    error: state.lastError,
    busyId: state.busyId,
    readOnly: state.readOnly === true,
    nextAction: state.nextAction,
    tasks: state.tasks.map(task => ({
      id: task.id,
      title: task.title,
      body: task.body ?? '',
      status: task.status,
      statusLabel: STATUS_LABELS[task.status] ?? task.status,
      assignee: task.assignee ?? '待指派',
      priority: task.priority,
      createdAt: task.createdAt
    }))
  }
}

/**
 * Render the PM-Board kanban into #control-center-root and wire the add /
 * copy / complete / audit / archive / assign actions plus 15s polling.
 * Copy text is rendered as selectable text (no clipboard dependency); the
 * clipboard is best-effort only.
 * @param {Document} document
 * @param {ReturnType<typeof createKanbanController>} controller
 * @param {{ pollMs?: number }} [options]
 */
export function mountKanbanBoard(document, controller, options = {}) {
  const pollMs = options.pollMs ?? 15000
  const rootElement = document.getElementById('control-center-root')
  if (!rootElement) return { dispose: () => {} }
  /** @type {HTMLElement} */
  const root = rootElement
  root.dataset.surface = 'control-center-kanban'
  root.dataset.viewState = 'list'
  /** @type {Map<string, string>} */
  const copied = new Map()

  function render() {
    const view = controller.viewModel()
    root.replaceChildren()

    const heading = document.createElement('h1')
    heading.textContent = 'PM-Board 看板（客户端内嵌）'
    root.append(heading)

    if (view.error) {
      const banner = document.createElement('p')
      banner.setAttribute('role', 'alert')
      banner.dataset.kanbanError = view.error.message
      banner.dataset.errorKind = view.error.kind
      banner.textContent = view.error.message
      root.append(banner)
    }

    if (view.readOnly) {
      const notice = document.createElement('p')
      notice.dataset.kanbanReadOnly = 'true'
      notice.textContent = '只读模式（standalone 宿主无写入授权）：请使用桌面管理页进行加需求/流转/归档。'
      root.append(notice)
    }

    if (view.nextAction) {
      const next = document.createElement('section')
      next.dataset.kanbanNext = 'true'
      const windowLine = document.createElement('p')
      windowLine.textContent = `当前窗口：${view.nextAction.window ?? '-'}`
      const nextLine = document.createElement('p')
      nextLine.textContent = `下一步：${view.nextAction.next ?? '-'}`
      const progressLine = document.createElement('p')
      progressLine.textContent = `进展：${view.nextAction.progress ?? '-'}`
      const updatedLine = document.createElement('p')
      updatedLine.textContent = `更新：${view.nextAction.updated ?? '-'}`
      next.append(windowLine, nextLine, progressLine, updatedLine)
      root.append(next)
    }

    if (!view.readOnly) {
    const form = document.createElement('form')
    form.dataset.kanbanCreate = 'true'
    const title = document.createElement('input')
    title.name = 'title'
    title.setAttribute('aria-label', '需求标题')
    title.placeholder = '需求标题'
    const assignee = document.createElement('input')
    assignee.name = 'assignee'
    assignee.setAttribute('aria-label', '跟进人')
    assignee.placeholder = '跟进人（短名）'
    const body = document.createElement('textarea')
    body.name = 'body'
    body.setAttribute('aria-label', '派工指令/验收')
    body.placeholder = '派工指令/验收（复制内容）'
    const submit = document.createElement('button')
    submit.type = 'submit'
    submit.textContent = '加入需求'
    form.append(title, assignee, body, submit)
    root.append(form)
    }

    const list = document.createElement('ul')
    for (const task of view.tasks) {
      const item = document.createElement('li')
      item.dataset.kanbanId = task.id
      item.dataset.kanbanStatus = task.status
      const status = document.createElement('span')
      status.dataset.kanbanStatusLabel = task.status
      status.textContent = `[${task.statusLabel}]`
      const titleEl = document.createElement('strong')
      titleEl.textContent = task.title
      item.append(status, ' ', titleEl, ' ')

      const assigneeEl = document.createElement('span')
      assigneeEl.dataset.kanbanAssignee = task.assignee
      assigneeEl.textContent = `跟进人：${task.assignee}`
      item.append(assigneeEl)

      const bodyEl = document.createElement('div')
      bodyEl.dataset.kanbanBody = task.body
      bodyEl.textContent = task.body
      item.append(bodyEl)

      if (!view.readOnly) {
      const actions = document.createElement('div')
      actions.dataset.kanbanActions = 'true'
      const copy = document.createElement('button')
      copy.type = 'button'
      copy.dataset.action = 'copy'
      copy.dataset.kanbanId = task.id
      copy.textContent = '复制卡内容'
      actions.append(copy)
      if (task.status === 'ready' || task.status === 'running' || task.status === 'todo') {
        const complete = document.createElement('button')
        complete.type = 'button'
        complete.dataset.action = 'complete'
        complete.dataset.kanbanId = task.id
        complete.textContent = '完成（待审计）'
        actions.append(complete)
      }
      if (task.status === 'review') {
        const pass = document.createElement('button')
        pass.type = 'button'
        pass.dataset.action = 'audit-pass'
        pass.dataset.kanbanId = task.id
        pass.textContent = '审计通过'
        const fail = document.createElement('button')
        fail.type = 'button'
        fail.dataset.action = 'audit-fail'
        fail.dataset.kanbanId = task.id
        fail.textContent = '审计打回'
        actions.append(pass, fail)
      }
      if (task.status !== 'archived') {
        const archive = document.createElement('button')
        archive.type = 'button'
        archive.dataset.action = 'archive'
        archive.dataset.kanbanId = task.id
        archive.textContent = '归档'
        actions.append(archive)
      }
      if (view.busyId === task.id) {
        const busy = document.createElement('span')
        busy.dataset.kanbanBusy = 'true'
        busy.textContent = '处理中…'
        actions.append(busy)
      }

      const assignForm = document.createElement('form')
      assignForm.dataset.kanbanAssign = 'true'
      const assignInput = document.createElement('input')
      assignInput.name = 'assignee'
      assignInput.setAttribute('aria-label', `指派 ${task.title}`)
      assignInput.value = task.assignee === '待指派' ? '' : task.assignee
      assignInput.placeholder = '跟进人短名'
      const assignSubmit = document.createElement('button')
      assignSubmit.type = 'submit'
      assignSubmit.textContent = '指派'
      assignForm.append(assignInput, assignSubmit)
      actions.append(assignForm)

      const copiedText = copied.get(task.id)
      if (copiedText !== undefined) {
        const pre = document.createElement('pre')
        pre.dataset.kanbanCopyText = task.id
        pre.textContent = copiedText
        item.append(pre)
      }
      item.append(actions)
      }
      list.append(item)
    }
    root.append(list)

    if (view.tasks.length === 0) {
      const empty = document.createElement('p')
      empty.dataset.kanbanState = 'empty'
      empty.textContent = '暂无活动需求。'
      root.append(empty)
    }

    for (const button of root.querySelectorAll('button[data-action]')) {
      button.addEventListener('click', () => { void runAction(/** @type {HTMLElement} */ (button)) })
    }
  }

  /** @param {HTMLElement} button */
  async function runAction(button) {
    const id = button.dataset.kanbanId ?? ''
    const action = button.dataset.action ?? ''
    if (!id) return
    if (action === 'copy') {
      const text = await controller.copyTask(id)
      if (text !== null) {
        copied.set(id, text)
        render()
        if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
          try { await navigator.clipboard.writeText(text) } catch { /* best-effort */ }
        }
      }
      return
    }
    if (action === 'complete') await controller.completeTask(id)
    else if (action === 'audit-pass') await controller.auditTask(id, 'pass')
    else if (action === 'audit-fail') await controller.auditTask(id, 'fail')
    else if (action === 'archive') await controller.archiveTask(id)
    render()
  }

  /** @param {SubmitEvent} event */
  async function onSubmit(event) {
    const target = /** @type {Element | null} */ (event.target)
    const form = target && typeof target.closest === 'function'
      ? /** @type {HTMLElement | null} */ (target.closest('form[data-kanban-create], form[data-kanban-assign]'))
      : null
    if (!form) return
    event.preventDefault()
    if (form.dataset.kanbanAssign === 'true') {
      const row = /** @type {HTMLElement | null} */ (form.closest('li[data-kanban-id]'))
      const id = row?.dataset.kanbanId ?? ''
      const assignee = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="assignee"]')))?.value.trim() ?? ''
      if (!id || !assignee) return
      await controller.assignTask(id, assignee)
      render()
      return
    }
    const title = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="title"]')))?.value.trim() ?? ''
    const assignee = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="assignee"]')))?.value.trim() ?? ''
    const body = (/** @type {HTMLTextAreaElement | null} */ (form.querySelector('textarea[name="body"]')))?.value.trim() ?? ''
    if (!title) return
    const created = await controller.createTask({ title, body, assignee })
    if (created) {
      const formElement = /** @type {HTMLFormElement | null} */ (form)
      formElement?.reset()
    }
    render()
  }

  root.addEventListener('submit', onSubmit)
  controller.subscribe(render)
  void controller.refresh()
  controller.startPolling(pollMs)

  return {
    dispose() {
      controller.stopPolling()
      root.removeEventListener('submit', onSubmit)
    }
  }
}
