// Runs src/worker.ts's activate(orca) with the orca object Orca passes, over a mock host.
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import * as main from './worker'
import type { IssuesResult, SaveTokenResult } from './protocol'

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
    ident: 'I1',
    number: '1',
    state: 'open',
    title: '示例工作项',
    priority: 2,
    priority_human: 'P2',
    updated_at: '2026-12-03T08:00:00Z',
    assignee: { login: 'alice' },
    ...overrides
  }
}

function lastStatusBar(host: ReturnType<typeof mockHost>): { text?: string; tooltip?: string } {
  const calls = host.callsOf('statusBar.update')
  return (calls[calls.length - 1] ?? {}) as { text?: string; tooltip?: string }
}

test('validates and stores a token, then lists and normalizes assigned issues', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      assert.equal(url.searchParams.get('state'), 'open')
      assert.equal(url.searchParams.get('assignee'), '17474504')
      assert.equal(url.searchParams.get('per_page'), '50')
      // Gitee rejects these with HTTP 400, so they must not be sent.
      assert.equal(url.searchParams.get('sort'), null)
      assert.equal(url.searchParams.get('direction'), null)
      return jsonResponse([
        rawIssue({
          id: 11,
          ident: undefined,
          title: '升级 Gitee 工作台',
          priority_human: 'P0',
          html_url: 'https://gitee.com/whxunw/dashboard?issue_id=IL0571'
        }),
        rawIssue({
          id: 12,
          ident: undefined,
          title: '补充接口错误提示',
          priority: 3,
          priority_human: undefined,
          updated_at: '2026-12-02T08:00:00Z',
          html_url: undefined,
          url: 'https://gitee.com/api/v5/enterprises/whxunw/issues/IL0572'
        })
      ])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({
    settings: { enterprise: 'whxunw', username: '' },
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
      state: 'open'
    })) as IssuesResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.assignee, 'alice')
    assert.equal(result.enterprise, 'whxunw')
    assert.equal(result.filteredLocally, false)
    assert.equal(result.items.length, 2)
    assert.deepEqual(result.items[0], {
      id: '11',
      title: '升级 Gitee 工作台',
      state: 'open',
      priority: 'P0',
      updatedAt: '2026-12-03T08:00:00.000Z',
      url: 'https://e.gitee.com/whxunw/issues/table?issue=IL0571'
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

test('falls back to an unfiltered query and filters by assignee locally', async () => {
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
        // The deployment refuses the assignee parameter.
        return jsonResponse({ messages: ['assignee is not supported'] }, 422)
      }
      return jsonResponse([
        rawIssue({ id: 21, ident: 'I21', title: '指派给 Alice' }),
        rawIssue({
          id: 22,
          ident: 'I22',
          title: '指派给 Bob',
          assignee: { login: 'bob' }
        })
      ])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({ settings: { enterprise: 'whxunw', username: '' } })
  const worker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'test-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, true)
    enterpriseCalls = 0

    const result = (await worker.request('gitee.issues', {
      state: 'open'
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
    assert.equal(lastStatusBar(host).text, 'Gitee 1')
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('filters locally when the configured login is not the token user', async () => {
  const assigneeParams: (string | null)[] = []
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      assigneeParams.push(url.searchParams.get('assignee'))
      return jsonResponse([
        rawIssue({ id: 31, ident: 'I31', title: 'Alice 的工作项' }),
        rawIssue({
          id: 32,
          ident: 'I32',
          title: 'Bob 的工作项',
          assignee: { login: 'bob' }
        })
      ])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({ settings: { enterprise: 'whxunw', username: 'bob' } })
  const worker = await mountWorker(main, { host })
  try {
    const saved = (await worker.request('gitee.saveToken', {
      token: 'test-token'
    })) as SaveTokenResult
    assert.equal(saved.ok, true)

    const result = (await worker.request('gitee.issues', {
      state: 'open'
    })) as IssuesResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(assigneeParams, [null])
    assert.equal(result.assignee, 'bob')
    assert.equal(result.filteredLocally, true)
    assert.deepEqual(
      result.items.map((item) => item.title),
      ['Bob 的工作项']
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
    settings: { enterprise: 'whxunw', username: '' },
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
      state: 'open'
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

  const host = mockHost({ settings: { enterprise: 'whxunw', username: '' } })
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

  const host = mockHost({ settings: { enterprise: 'whxunw', username: '' } })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.issues', {
      state: 'open'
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
