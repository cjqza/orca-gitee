// Runs src/worker.ts's activate(orca) with the orca object Orca passes, over a mock host.
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import * as main from './worker'
import type { DetailResult, IssuesResult, SaveStateResult, SaveTokenResult } from './protocol'

const ALICE = { id: 17474504, login: 'alice', name: 'Alice' }
const BOB = { id: 900001, login: 'bob', name: 'Bob' }

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

type CapturedRequest = {
  url: URL
  method: string
  body: string | null
  headers: Record<string, string>
}

function installFetch(handler: (url: URL, init?: RequestInit) => Response): {
  calls: URL[]
  requests: CapturedRequest[]
  restore: () => void
} {
  const original = globalThis.fetch
  const calls: URL[] = []
  const requests: CapturedRequest[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const raw =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw)
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const headers: Record<string, string> = {}
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })
    }
    calls.push(url)
    requests.push({
      url,
      method,
      body: typeof init?.body === 'string' ? init.body : null,
      headers
    })
    return handler(url, init)
  }) as typeof fetch
  return {
    calls,
    requests,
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
    program: null,
    plan_started_at: null,
    deadline: null,
    ...overrides
  }
}

function makeIssues(count: number, start: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) =>
    rawIssue({
      id: start + index,
      number: `I${start + index}`,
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
      assert.equal(url.searchParams.get('sort'), null)
      assert.equal(url.searchParams.get('direction'), null)
      return jsonResponse([
        rawIssue({
          id: 11,
          title: '未指派的公开工作项',
          priority_human: 'P0',
          assignee: null,
          program: { id: 1, name: '内容平台' },
          plan_started_at: '2026-12-22',
          deadline: '2026-12-22',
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
      number: 'IL0571',
      title: '未指派的公开工作项',
      state: 'open',
      priority: 'P0',
      updatedAt: '2026-12-03T08:00:00.000Z',
      url: 'https://e.gitee.com/whxunw/issues/table?issue=IL0571',
      assignee: null,
      programName: '内容平台',
      planStartedAt: '2026-12-22',
      deadline: '2026-12-22'
    })
    assert.deepEqual(result.items[1].assignee, {
      id: '17474504',
      login: 'alice',
      name: 'Alice'
    })
    assert.equal(result.items[1].priority, 'P3')
    assert.equal(result.items[1].number, 'IL0572')
    assert.equal(result.items[1].url, 'https://e.gitee.com/whxunw/issues/table?issue=IL0572')
    assert.equal(result.items[1].programName, null)
    assert.equal(result.items[1].planStartedAt, null)
    assert.equal(lastStatusBar(host).text, 'Gitee 2')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('mine view filters locally and never includes unassigned items', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      assert.equal(url.searchParams.get('state'), 'open')
      // The broken server-side assignee filter is no longer used at all.
      assert.equal(url.searchParams.get('assignee'), null)
      return jsonResponse([
        rawIssue({ id: 20, number: 'I20', title: '未指派任务', assignee: null }),
        rawIssue({ id: 21, number: 'I21', title: '我的任务一', assignee: ALICE }),
        rawIssue({ id: 22, number: 'I22', title: '别人的任务', assignee: BOB })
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
    assert.equal(result.filteredLocally, true)
    assert.equal(result.viewerId, '17474504')
    assert.deepEqual(
      result.items.map((item) => item.title),
      ['我的任务一']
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

test('closed view filters locally to my closed items', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      assert.equal(url.searchParams.get('state'), 'closed')
      assert.equal(url.searchParams.get('assignee'), null)
      return jsonResponse([
        rawIssue({ id: 30, number: 'I30', state: 'closed', title: '未指派已完成', assignee: null }),
        rawIssue({ id: 31, number: 'I31', state: 'closed', title: '我的已完成', assignee: ALICE }),
        rawIssue({ id: 32, number: 'I32', state: 'closed', title: '别人的已完成', assignee: BOB })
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
    assert.equal(result.filteredLocally, true)
    assert.deepEqual(
      result.items.map((item) => item.title),
      ['我的已完成']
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

test('parses work item detail, program and plan fields', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues/IL0571') {
      return jsonResponse({
        id: 51,
        number: 'IL0571',
        state: 'progressing',
        issue_state_detail: { title: '进行中' },
        title: '详情标题',
        body: '第一行\n第二行\n\n第四行',
        program: { id: 7, name: '内容平台' },
        assignee: ALICE,
        plan_started_at: '2026-12-22T00:00:00+08:00',
        deadline: '2026-12-24T00:00:00+08:00'
      })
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

    const result = (await worker.request('gitee.issueDetail', {
      number: 'IL0571'
    })) as DetailResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.detail, {
      number: 'IL0571',
      title: '详情标题',
      state: 'progressing',
      stateLabel: '进行中',
      programName: '内容平台',
      assignee: { id: '17474504', login: 'alice', name: 'Alice' },
      planStartedAt: '2026-12-22T00:00:00+08:00',
      deadline: '2026-12-24T00:00:00+08:00',
      body: '第一行\n第二行\n\n第四行',
      url: 'https://e.gitee.com/whxunw/issues/table?issue=IL0571'
    })
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('updates a state with a form-encoded PATCH and token in the body', async () => {
  const fetchMock = installFetch((url, init) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (
      url.pathname === '/api/v5/enterprises/whxunw/issues/IL0571' &&
      init?.method === 'PATCH'
    ) {
      return jsonResponse({})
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

    const result = (await worker.request('gitee.setIssueState', {
      number: 'IL0571',
      state: 'progressing'
    })) as SaveStateResult
    assert.equal(result.ok, true)

    const patch = fetchMock.requests.find((request) => request.method === 'PATCH')
    assert.ok(patch)
    if (!patch) return
    assert.equal(patch.url.searchParams.get('access_token'), null)
    assert.match(patch.headers['content-type'] ?? '', /application\/x-www-form-urlencoded/)
    const form = new URLSearchParams(patch.body ?? '')
    assert.equal(form.get('access_token'), 'test-token')
    assert.equal(form.get('state'), 'progressing')
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('rejects an unsupported state without fetching', async () => {
  const fetchMock = installFetch(() => {
    throw new Error('invalid state must not reach the network')
  })

  const host = mockHost({ settings: { enterprise: 'whxunw' } })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.setIssueState', {
      number: 'IL0571',
      state: 'progress' as never
    })) as SaveStateResult
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error.code, 'invalid_params')
    assert.equal(fetchMock.calls.length, 0)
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
