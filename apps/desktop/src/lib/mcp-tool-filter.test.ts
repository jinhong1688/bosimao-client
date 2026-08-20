import { describe, expect, it } from 'vitest'

import {
  countEnabledTools,
  countFilteredWriteTools,
  filterToolsByAuthMode,
  isToolEnabled,
  isWriteTool,
  readToolsFilter,
  toggleToolInServer
} from './mcp-tool-filter'

describe('readToolsFilter', () => {
  it('returns empty when no tools object', () => {
    expect(readToolsFilter({ command: 'x' })).toEqual({ exclude: undefined, include: undefined })
  })

  it('reads include/exclude and ignores non-string entries', () => {
    expect(readToolsFilter({ tools: { exclude: ['c', 2], include: ['a', 'b', null] } })).toEqual({
      exclude: ['c'],
      include: ['a', 'b']
    })
  })
})

describe('isToolEnabled', () => {
  it('enables everything with no filter', () => {
    expect(isToolEnabled({ command: 'x' }, 'anything')).toBe(true)
  })

  it('include wins over exclude', () => {
    const server = { tools: { exclude: ['a'], include: ['a'] } }
    expect(isToolEnabled(server, 'a')).toBe(true)
    expect(isToolEnabled(server, 'b')).toBe(false)
  })

  it('exclude disables listed tools', () => {
    const server = { tools: { exclude: ['b'] } }
    expect(isToolEnabled(server, 'a')).toBe(true)
    expect(isToolEnabled(server, 'b')).toBe(false)
  })
})

describe('toggleToolInServer', () => {
  it('adds a fresh tool to a new exclude denylist when disabled', () => {
    const next = toggleToolInServer({ command: 'x' }, 'a')
    expect(next.tools).toEqual({ exclude: ['a'] })
  })

  it('re-enabling removes the tool and drops the empty exclude/tools', () => {
    const next = toggleToolInServer({ command: 'x', tools: { exclude: ['a'] } }, 'a')
    expect(next.tools).toBeUndefined()
  })

  it('respects include mode: toggling removes from include', () => {
    const next = toggleToolInServer({ tools: { include: ['a', 'b'] } }, 'a')
    expect(next.tools).toEqual({ include: ['b'] })
  })

  it('respects include mode: re-enabling adds back to include', () => {
    const next = toggleToolInServer({ tools: { include: ['b'] } }, 'a')
    expect(next.tools).toEqual({ include: ['b', 'a'] })
  })

  it('preserves sibling tools keys like resources/prompts', () => {
    const next = toggleToolInServer({ tools: { resources: false } }, 'a')
    expect(next.tools).toEqual({ exclude: ['a'], resources: false })
  })

  it('does not mutate the input server', () => {
    const server = { tools: { exclude: ['a'] } }
    toggleToolInServer(server, 'b')
    expect(server.tools.exclude).toEqual(['a'])
  })
})

describe('countEnabledTools', () => {
  it('counts enabled tools out of a discovered list', () => {
    const server = { tools: { exclude: ['b'] } }
    expect(countEnabledTools(server, ['a', 'b', 'c'])).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// E2 权限分级（任务卡 §4 E：readonly 下写工具被过滤，大小写/前缀变体）
// ---------------------------------------------------------------------------
describe('isWriteTool（写工具判定：大小写/前缀）', () => {
  it('识别常见写前缀', () => {
    expect(isWriteTool('set_config')).toBe(true)
    expect(isWriteTool('update_item')).toBe(true)
    expect(isWriteTool('delete_order')).toBe(true)
    expect(isWriteTool('send_message')).toBe(true)
    expect(isWriteTool('reply_review')).toBe(true)
    expect(isWriteTool('create_shop')).toBe(true)
  })

  it('大小写不敏感', () => {
    expect(isWriteTool('SET_CONFIG')).toBe(true)
    expect(isWriteTool('UpdateItem')).toBe(true)
    expect(isWriteTool('sEt_CoNfIg')).toBe(true)
  })

  it('读工具不被误判为写工具', () => {
    expect(isWriteTool('get_reviews')).toBe(false)
    expect(isWriteTool('list_items')).toBe(false)
    expect(isWriteTool('read_message')).toBe(false)
    expect(isWriteTool('search_products')).toBe(false)
  })
})

describe('filterToolsByAuthMode（readonly 过滤写工具 + 叠加 include/exclude）', () => {
  it('readonly 过滤写工具、保留读工具', () => {
    const names = ['get_reviews', 'list_items', 'update_item', 'send_message']
    const filtered = filterToolsByAuthMode(null, names, 'read')
    expect(filtered).toEqual(['get_reviews', 'list_items'])
  })

  it('readwrite 保留全部工具', () => {
    const names = ['get_reviews', 'update_item', 'send_message']
    const filtered = filterToolsByAuthMode(null, names, 'readwrite')
    expect(filtered).toHaveLength(3)
  })

  it('readonly 下大小写变体写工具也被过滤', () => {
    const names = ['get_reviews', 'UpdateItem', 'SEND_MESSAGE']
    const filtered = filterToolsByAuthMode(null, names, 'read')
    expect(filtered).toEqual(['get_reviews'])
  })

  it('与既有 include/exclude 过滤叠加', () => {
    const server = { tools: { exclude: ['get_reviews'] } }
    const names = ['get_reviews', 'list_items', 'update_item']
    const filtered = filterToolsByAuthMode(server, names, 'read')
    expect(filtered).toEqual(['list_items'])
  })
})

describe('countFilteredWriteTools', () => {
  it('readonly 统计被过滤的写工具数', () => {
    const names = ['get_reviews', 'update_item', 'send_message']
    expect(countFilteredWriteTools(names, 'read')).toBe(2)
  })

  it('readwrite 无过滤', () => {
    const names = ['get_reviews', 'update_item']
    expect(countFilteredWriteTools(names, 'readwrite')).toBe(0)
  })
})
