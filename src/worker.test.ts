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
      return jsonResponse({ login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      assert.equal(url.searchParams.get('state'), 'open')
      assert.equal(url.searchParams.get('assignee'), 'alice')
      assert.equal(url.searchParams.get('per_page'), '50')
      return jsonResponse([
        rawIssue({
          id: 11,
          ident: 'I1',
          title: '升级 Gitee 工作台',
          priority_human: 'P0',
          html_url: 'https://gitee.com/whxunw/dashboard?issue_id=I1'
        }),
        rawIssue({
          id: 12,
          ident: 'I2',
          title: '补充接口错误提示',
          priority: 3,
          priority_human: undefined,
          updated_at: '2026-12-02T08:00:00Z'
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
      url: 'https://e.gitee.com/whxunw/issues/table?issue=I1'
    })
    assert.equal(result.items[1].priority, 'P3')
    assert.equal(lastStatusBar(host).text, 'Gitee 2')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('falls back to an unfiltered query and filters by assignee locally', async () => {
  let enterpriseCalls = 0
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      enterpriseCalls++
      if (url.searchParams.get('assignee')) {
        // The deployment refuses the assignee parameter.
        return jsonResponse({ message: 'assignee is not supported' }, 422)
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

test('rejects an invalid token and keeps the previous token', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ message: '登录失效，无权限访问该资源', code: 40001 }, 401)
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
    assert.deepEqual(host.data().secrets, { 'gitee.token': 'old-token' })

    const result = (await worker.request('gitee.issues', {
      state: 'open'
    })) as IssuesResult
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error.code, 'invalid_token')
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
