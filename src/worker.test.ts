// Runs src/worker.ts's activate(orca) with the orca object Orca passes, over a mock host.
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import * as main from './worker'
import type { IssuesResult, SaveTokenResult } from './protocol'

const ALICE = { id: 17474504, login: 'alice', name: 'Alice' }
const BOB = { id: 900001, login: 'bob', name: 'Bob' }

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

type FetchHandler = (url: URL) => Response

function installFetch(handler: FetchHandler): { calls: URL[]; restore: () => void } {
  const original = globalThis.fetch
  const calls: URL[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    const raw =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw)
    calls.push(url)
    return handler(url)
  }) as typeof fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    }
  }
}

function rawIssue(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 1,
    number: '1',
    state: 'open',
    title: '示例工作项',
    priority: 2,
    priority_human: 'P2',
    updated_at: '2026-12-03T08:00:00Z',
    assignee: null,
    ...overrides
  }
}

function makeIssues(count: number, start: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) =>
    rawIssue({
      id: start + index,
      title: `工作项 ${start + index}`,
      assignee: null,
      html_url: `https://gitee.com/whxunw/dashboard?issue_id=I${start + index}`
    })
  )
}

function lastStatusBar(host: ReturnType<typeof mockHost>): { text?: string; tooltip?: string } {
  const calls = host.callsOf('statusBar.update')
  return (calls[calls.length - 1] ?? {}) as { text?: string; tooltip?: string }
}

test('public open view keeps unassigned and my items and normalizes them', async () => {
  let enterpriseCalls = 0
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      enterpriseCalls++
      assert.equal(url.searchParams.get('state'), 'open')
      assert.equal(url.searchParams.get('assignee'), null)
      assert.equal(url.searchParams.get('per_page'), '100')
      assert.equal(url.searchParams.get('page'), '1')
      // Gitee rejects these with HTTP 400, so they must not be sent.
      assert.equal(url.searchParams.get('sort'), null)
      assert.equal(url.searchParams.get('direction'), null)
      return jsonResponse([
        rawIssue({
          id: 11,
          title: '未指派的公开工作项',
          priority_human: 'P0',
          assignee: null,
          html_url: 'https://gitee.com/whxunw/dashboard?issue_id=IL0571'
        }),
        rawIssue({
          id: 12,
          title: '指派给我的工作项',
          priority: 3,
          priority_human: undefined,
          updated_at: '2026-12-02T08:00:00Z',
          assignee: ALICE,
          url: 'https://gitee.com/api/v5/enterprises/whxunw/issues/IL0572'
        }),
        rawIssue({
          id: 13,
          title: '指派给其他人的工作项',
          assignee: BOB,
          html_url: 'https://gitee.com/whxunw/dashboard?issue_id=IL0573'
        })
      ])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({
    settings: { enterprise: 'whxunw' },
    secrets: {}
  })
  const worker: TestWorker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'test-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, true)
    assert.deepEqual(host.data().secrets, { 'gitee.token': 'test-token' })

    const result = (await worker.request('gitee.issues', {
      view: 'open'
    })) as IssuesResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(enterpriseCalls, 1)
    assert.equal(result.viewerId, '17474504')
    assert.equal(result.viewerLogin, 'alice')
    assert.equal(result.enterprise, 'whxunw')
    assert.equal(result.filteredLocally, true)
    assert.equal(result.truncated, false)
    assert.equal(result.items.length, 2)
    assert.deepEqual(result.items[0], {
      id: '11',
      title: '未指派的公开工作项',
      state: 'open',
      priority: 'P0',
      updatedAt: '2026-12-03T08:00:00.000Z',
      url: 'https://e.gitee.com/whxunw/issues/table?issue=IL0571',
      assignee: null
    })
    assert.deepEqual(result.items[1].assignee, {
      id: '17474504',
      login: 'alice',
      name: 'Alice'
    })
    assert.equal(result.items[1].priority, 'P3')
    assert.equal(result.items[1].url, 'https://e.gitee.com/whxunw/issues/table?issue=IL0572')
    assert.equal(lastStatusBar(host).text, 'Gitee 2')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('mine view asks for open items assigned to my numeric id', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      assert.equal(url.searchParams.get('state'), 'open')
      assert.equal(url.searchParams.get('assignee'), '17474504')
      assert.equal(url.searchParams.get('page'), '1')
      return jsonResponse([
        rawIssue({ id: 21, title: '我的任务一', assignee: ALICE }),
        rawIssue({ id: 22, title: '我的任务二', assignee: ALICE })
      ])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({ settings: { enterprise: 'whxunw' } })
  const worker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'test-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, true)

    const result = (await worker.request('gitee.issues', {
      view: 'mine'
    })) as IssuesResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.filteredLocally, false)
    assert.equal(result.viewerId, '17474504')
    assert.deepEqual(
      result.items.map((item) => item.title),
      ['我的任务一', '我的任务二']
    )
    assert.deepEqual(result.items[0].assignee, {
      id: '17474504',
      login: 'alice',
      name: 'Alice'
    })
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('closed view asks for closed items assigned to my numeric id', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      assert.equal(url.searchParams.get('state'), 'closed')
      assert.equal(url.searchParams.get('assignee'), '17474504')
      return jsonResponse([
        rawIssue({ id: 31, state: 'closed', title: '已完成任务', assignee: ALICE })
      ])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({ settings: { enterprise: 'whxunw' } })
  const worker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'test-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, true)

    const result = (await worker.request('gitee.issues', {
      view: 'closed'
    })) as IssuesResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.filteredLocally, false)
    assert.deepEqual(
      result.items.map((item) => item.title),
      ['已完成任务']
    )
    assert.equal(result.items[0].state, 'closed')
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('public open view pages until a short page', async () => {
  const pageCalls: number[] = []
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      const page = Number(url.searchParams.get('page') ?? '1')
      pageCalls.push(page)
      assert.equal(url.searchParams.get('per_page'), '100')
      if (page === 1) return jsonResponse(makeIssues(100, 1000))
      if (page === 2) return jsonResponse(makeIssues(2, 2000))
      return jsonResponse([])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({ settings: { enterprise: 'whxunw' } })
  const worker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'test-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, true)

    const result = (await worker.request('gitee.issues', {
      view: 'open'
    })) as IssuesResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(pageCalls, [1, 2])
    assert.equal(result.items.length, 102)
    assert.equal(result.truncated, false)
    assert.equal(lastStatusBar(host).text, 'Gitee 102')
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('public open view stops at five full pages and marks truncation', async () => {
  const pageCalls: number[] = []
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      const page = Number(url.searchParams.get('page') ?? '1')
      pageCalls.push(page)
      return jsonResponse(makeIssues(100, page * 10_000))
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({ settings: { enterprise: 'whxunw' } })
  const worker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'test-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, true)

    const result = (await worker.request('gitee.issues', {
      view: 'open'
    })) as IssuesResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(pageCalls, [1, 2, 3, 4, 5])
    assert.equal(result.items.length, 500)
    assert.equal(result.truncated, true)
    assert.equal(lastStatusBar(host).text, 'Gitee 500')
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('mine view falls back to local filtering when assignee is refused', async () => {
  let enterpriseCalls = 0
  const assigneeParams: (string | null)[] = []
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      enterpriseCalls++
      assigneeParams.push(url.searchParams.get('assignee'))
      if (url.searchParams.get('assignee')) {
        return jsonResponse({ messages: ['assignee is not supported'] }, 422)
      }
      return jsonResponse([
        rawIssue({ id: 41, title: '指派给 Alice', assignee: ALICE }),
        rawIssue({ id: 42, title: '指派给 Bob', assignee: BOB })
      ])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({ settings: { enterprise: 'whxunw' } })
  const worker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'test-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, true)
    enterpriseCalls = 0

    const result = (await worker.request('gitee.issues', {
      view: 'mine'
    })) as IssuesResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(enterpriseCalls, 2)
    assert.deepEqual(assigneeParams, ['17474504', null])
    assert.equal(result.filteredLocally, true)
    assert.deepEqual(
      result.items.map((item) => item.title),
      ['指派给 Alice']
    )
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('rejects an invalid token and keeps the previous token', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ messages: ['令牌已失效，请重新授权'] }, 401)
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'old-token' }
  })
  const worker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'bad-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, false)
    if (saved.ok) return
    assert.equal(saved.error.code, 'invalid_token')
    assert.match(saved.error.message, /令牌已失效，请重新授权/)
    assert.deepEqual(host.data().secrets, { 'gitee.token': 'old-token' })

    const result = (await worker.request('gitee.issues', {
      view: 'open'
    })) as IssuesResult
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error.code, 'invalid_token')
    assert.match(result.error.message, /令牌已失效，请重新授权/)
    assert.match(lastStatusBar(host).tooltip ?? '', /令牌无效|令牌/)
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('reports network failures as structured errors and stores no token', async () => {
  const fetchMock = installFetch(() => {
    throw new TypeError('fetch failed')
  })

  const host = mockHost({ settings: { enterprise: 'whxunw' } })
  const worker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'test-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, false)
    if (saved.ok) return
    assert.equal(saved.error.code, 'network_error')
    assert.deepEqual(host.data().secrets, {})
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('answers no_token without touching the network', async () => {
  const fetchMock = installFetch(() => {
    throw new Error('the worker must not fetch without a token')
  })

  const host = mockHost({ settings: { enterprise: 'whxunw' } })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.issues', {
      view: 'open'
    })) as IssuesResult
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error.code, 'no_token')
    assert.equal(fetchMock.calls.length, 0)
    assert.equal(lastStatusBar(host).text, 'Gitee —')
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})
