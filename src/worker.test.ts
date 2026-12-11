// Runs src/worker.ts's activate(orca) with the orca object Orca passes, over a mock host.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import * as main from './worker'
import type {
  DetailResult,
  IssuesResult,
  MembersResult,
  SaveAssigneeResult,
  SaveStateResult,
  SaveTokenResult
} from './protocol'

const ALICE = { id: 17474504, login: 'alice', name: 'Alice' }
const BOB = { id: 900001, login: 'bob', name: 'Bob' }

type PluginManifest = {
  version: string
  capabilities: { kind: string }[]
  contributes: {
    panels?: { id: string }[]
    statusBarItems?: { id: string }[]
    settings?: { key: string }[]
  }
}

/** The real manifest, so a host API call the test exercises must stay declared there too. */
function readManifest(): PluginManifest {
  const path = fileURLToPath(new URL('../orca-plugin.json', import.meta.url))
  return JSON.parse(readFileSync(path, 'utf8')) as PluginManifest
}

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

function rawMember(id: number, login: string, name: string): Record<string, unknown> {
  return { id, login, name, avatar_url: `https://gitee.com/assets/${login}.png` }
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

test('pages enterprise members, normalizes them and caches the list', async () => {
  const memberPages: number[] = []
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/enterprises/whxunw/members') {
      const page = Number(url.searchParams.get('page') ?? '1')
      memberPages.push(page)
      assert.equal(url.searchParams.get('per_page'), '100')
      if (page === 1) {
        return jsonResponse(
          Array.from({ length: 100 }, (_, index) =>
            rawMember(1000 + index, `member${index}`, `成员 ${index}`)
          )
        )
      }
      if (page === 2) {
        return jsonResponse([rawMember(2000, 'bob', 'Bob'), rawMember(2001, 'carol', '')])
      }
      return jsonResponse([])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'test-token' }
  })
  const worker = await mountWorker(main, { host })
  try {
    const first = (await worker.request('gitee.members')) as MembersResult
    assert.equal(first.ok, true)
    if (!first.ok) return
    assert.deepEqual(memberPages, [1, 2])
    assert.equal(first.cached, false)
    assert.equal(first.truncated, false)
    assert.equal(first.members.length, 102)
    assert.deepEqual(first.members[0], {
      id: '1000',
      login: 'member0',
      name: '成员 0',
      avatarUrl: 'https://gitee.com/assets/member0.png'
    })
    // A missing name falls back to the login.
    assert.deepEqual(first.members[101], {
      id: '2001',
      login: 'carol',
      name: 'carol',
      avatarUrl: 'https://gitee.com/assets/carol.png'
    })

    const second = (await worker.request('gitee.members')) as MembersResult
    assert.equal(second.ok, true)
    if (!second.ok) return
    assert.equal(second.cached, true)
    assert.equal(second.members.length, 102)
    // The cache answered the second request: no extra member pages were fetched.
    assert.deepEqual(memberPages, [1, 2])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('normalizes every member shape behind the members envelope', async () => {
  const rawMembers: Record<string, unknown>[] = [
    { id: 1, login: 'flat', name: 'Flat', avatar_url: 'https://gitee.com/assets/flat.png' },
    {
      id: 20,
      user: {
        id: 2,
        login: 'nested',
        name: 'Nested',
        avatar_url: 'https://gitee.com/assets/nested.png'
      },
      enterprise_role: { name: '成员' }
    },
    {
      user: {
        id: 3,
        login: 'nested-only',
        name: 'Nested Only',
        avatar_url: 'https://gitee.com/assets/nested-only.png'
      }
    },
    { user: 'stringy', name: 'Stringy', avatar: 'https://gitee.com/assets/stringy.png' },
    { username: 'legacy', nickname: 'Legacy Nick', avatar: 'https://gitee.com/assets/legacy.png' },
    {
      user: { id: 6, login: 'nickonly' },
      nickname: 'Nick Only',
      avatar_url: 'https://gitee.com/assets/nickonly.png'
    },
    { user: { id: 7, login: 'namefallback' } },
    { id: 99, name: 'No Login' },
    { user: { name: 'No Login User' }, username: 'fallback-login' }
  ]

  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/enterprises/whxunw-member-shapes/members') {
      assert.equal(url.searchParams.get('per_page'), '100')
      assert.equal(url.searchParams.get('page'), '1')
      return jsonResponse({ members: rawMembers })
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({
    settings: { enterprise: 'whxunw-member-shapes' },
    secrets: { 'gitee.token': 'test-token' }
  })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.members')) as MembersResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.members, [
      { id: '1', login: 'flat', name: 'Flat', avatarUrl: 'https://gitee.com/assets/flat.png' },
      {
        // A flat id wins over the nested user id.
        id: '20',
        login: 'nested',
        name: 'Nested',
        avatarUrl: 'https://gitee.com/assets/nested.png'
      },
      {
        id: '3',
        login: 'nested-only',
        name: 'Nested Only',
        avatarUrl: 'https://gitee.com/assets/nested-only.png'
      },
      // `user` as a string is the login; the id falls back to it.
      {
        id: 'stringy',
        login: 'stringy',
        name: 'Stringy',
        avatarUrl: 'https://gitee.com/assets/stringy.png'
      },
      // A legacy `username` works and `nickname` supplies the name.
      {
        id: 'legacy',
        login: 'legacy',
        name: 'Legacy Nick',
        avatarUrl: 'https://gitee.com/assets/legacy.png'
      },
      {
        id: '6',
        login: 'nickonly',
        name: 'Nick Only',
        avatarUrl: 'https://gitee.com/assets/nickonly.png'
      },
      // No name anywhere: use the login. No avatar: null.
      { id: '7', login: 'namefallback', name: 'namefallback', avatarUrl: null },
      // A nested name is used when the flat entry has none.
      {
        id: 'fallback-login',
        login: 'fallback-login',
        name: 'No Login User',
        avatarUrl: null
      }
    ])
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('reads the total_count/data envelope and pages until a short page', async () => {
  const memberPages: number[] = []
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/enterprises/whxunw-data-envelope/members') {
      const page = Number(url.searchParams.get('page') ?? '1')
      memberPages.push(page)
      assert.equal(url.searchParams.get('per_page'), '100')
      if (page === 1) {
        return jsonResponse({
          total_count: 102,
          data: Array.from({ length: 100 }, (_, index) =>
            rawMember(3000 + index, `data${index}`, `数据 ${index}`)
          )
        })
      }
      if (page === 2) {
        return jsonResponse({
          total_count: 102,
          data: [
            rawMember(4000, 'dave', 'Dave'),
            { user: { id: 4001, login: 'erin' } }
          ]
        })
      }
      return jsonResponse({ total_count: 102, data: [] })
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({
    settings: { enterprise: 'whxunw-data-envelope' },
    secrets: { 'gitee.token': 'test-token' }
  })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.members')) as MembersResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(memberPages, [1, 2])
    assert.equal(result.members.length, 102)
    assert.equal(result.truncated, false)
    assert.deepEqual(result.members[0], {
      id: '3000',
      login: 'data0',
      name: '数据 0',
      avatarUrl: 'https://gitee.com/assets/data0.png'
    })
    assert.deepEqual(result.members[101], {
      id: '4001',
      login: 'erin',
      name: 'erin',
      avatarUrl: null
    })
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('reads the items envelope', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/enterprises/whxunw-items-envelope/members') {
      return jsonResponse({ items: [rawMember(5000, 'frank', 'Frank')] })
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({
    settings: { enterprise: 'whxunw-items-envelope' },
    secrets: { 'gitee.token': 'test-token' }
  })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.members')) as MembersResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.members, [
      {
        id: '5000',
        login: 'frank',
        name: 'Frank',
        avatarUrl: 'https://gitee.com/assets/frank.png'
      }
    ])
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('assigns an issue to a member with a form PATCH that only sends assignee', async () => {
  const fetchMock = installFetch((url, init) => {
    if (
      url.pathname === '/api/v5/enterprises/whxunw/issues/IL0571' &&
      init?.method === 'PATCH'
    ) {
      return jsonResponse({})
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'test-token' }
  })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.setAssignee', {
      number: 'IL0571',
      login: 'bob',
      name: 'Bob',
      id: '900001'
    })) as SaveAssigneeResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.assignee, { id: '900001', login: 'bob', name: 'Bob' })

    const patch = fetchMock.requests.find((request) => request.method === 'PATCH')
    assert.ok(patch)
    if (!patch) return
    assert.equal(patch.url.searchParams.get('access_token'), null)
    assert.match(patch.headers['content-type'] ?? '', /application\/x-www-form-urlencoded/)
    const form = new URLSearchParams(patch.body ?? '')
    assert.equal(form.get('access_token'), 'test-token')
    assert.equal(form.get('assignee'), 'bob')
    // The reported title-clearing bug comes from empty fields, so only assignee is sent.
    assert.equal(form.get('title'), null)
    assert.equal(form.get('repo'), null)
    assert.equal(form.get('state'), null)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('assigns an issue to the token user when the login is empty', async () => {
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

  const host = mockHost({
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'test-token' }
  })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.setAssignee', {
      number: 'IL0571',
      login: ''
    })) as SaveAssigneeResult
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.assignee, { id: '17474504', login: 'alice', name: 'Alice' })

    const patch = fetchMock.requests.find((request) => request.method === 'PATCH')
    assert.ok(patch)
    if (!patch) return
    const form = new URLSearchParams(patch.body ?? '')
    assert.equal(form.get('assignee'), 'alice')
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('reports an invalid token when assigning', async () => {
  const fetchMock = installFetch((url, init) => {
    if (
      url.pathname === '/api/v5/enterprises/whxunw/issues/IL0571' &&
      init?.method === 'PATCH'
    ) {
      return jsonResponse({ messages: ['令牌已失效，请重新授权'] }, 401)
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const host = mockHost({
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'bad-token' }
  })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.setAssignee', {
      number: 'IL0571',
      login: 'bob'
    })) as SaveAssigneeResult
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error.code, 'invalid_token')
    assert.match(result.error.message, /令牌已失效，请重新授权/)
  } finally {
    await worker.deactivate()
    fetchMock.restore()
  }
})

test('reports a network failure while loading members', async () => {
  const fetchMock = installFetch(() => {
    throw new TypeError('fetch failed')
  })

  // A separate enterprise avoids the module-level member cache warmed by earlier tests.
  const host = mockHost({
    settings: { enterprise: 'whxunw-network-test' },
    secrets: { 'gitee.token': 'test-token' }
  })
  const worker = await mountWorker(main, { host })
  try {
    const result = (await worker.request('gitee.members')) as MembersResult
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error.code, 'network_error')
    assert.match(result.error.message, /无法连接 gitee\.com/)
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

test('sends one end-of-day reminder with counts and records the local date', async () => {
  const fetchMock = installFetch((url) => {
    if (url.pathname === '/api/v5/user') {
      return jsonResponse({ id: 17474504, login: 'alice', name: 'Alice' })
    }
    if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
      assert.equal(url.searchParams.get('state'), 'open')
      return jsonResponse([
        rawIssue({ id: 61, number: 'I61', assignee: ALICE, deadline: '2026-12-04' }),
        rawIssue({ id: 62, number: 'I62', assignee: ALICE, deadline: '2026-12-20' }),
        rawIssue({ id: 63, number: 'I63', assignee: BOB, deadline: '2026-12-04' })
      ])
    }
    throw new Error(`unexpected URL: ${url.toString()}`)
  })

  const storage = new Map<string, unknown>()
  const notifications: { title?: string; body?: string }[] = []
  // A minimal stand-in for the worker API: only the members the reminder reads or writes.
  const api = {
    settings: {
      get: async () => ({
        enterprise: 'whxunw',
        reminderEnabled: true,
        reminderTime: '17:30',
        reminderDays: '1,2,3,4,5'
      })
    },
    storage: {
      get: async (key: string) => (storage.has(key) ? storage.get(key) : null),
      set: async (key: string, value: unknown) => {
        storage.set(key, value)
      }
    },
    secrets: { get: async () => 'test-token' },
    host: {
      has: (method: string) => method === 'notifications.show',
      call: async (_method: string, params: { title?: string; body?: string }) => {
        notifications.push(params)
        return { delivered: true }
      }
    },
    log: () => {}
  } as unknown as OrcaWorkerApi

  try {
    // Monday 2026-12-07, inside the default window.
    await main.checkEndOfDayReminder(api, new Date(2026, 11, 7, 17, 30, 0, 0))
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0]?.title, 'Gitee 下班提醒')
    assert.match(notifications[0]?.body ?? '', /还有 2 项未完成，其中 1 项已逾期/)
    assert.equal(storage.get('reminder.lastDate'), '2026-12-07')

    // The same local day must not remind twice, even after a settings change.
    await main.checkEndOfDayReminder(api, new Date(2026, 11, 7, 18, 0, 0, 0))
    assert.equal(notifications.length, 1)

    // The next day is a fresh reminder.
    await main.checkEndOfDayReminder(api, new Date(2026, 11, 8, 17, 30, 0, 0))
    assert.equal(notifications.length, 2)
    assert.equal(storage.get('reminder.lastDate'), '2026-12-08')
  } finally {
    fetchMock.restore()
  }
})

test('the end-of-day reminder only uses host APIs the manifest declares', async () => {
  const manifest = readManifest()
  const capabilities = manifest.capabilities.map((capability) => capability.kind)

  // Every capability this path relies on must be declared: storage:own keeps the last reminder
  // date, and the real Orca host refuses orca.storage.* without it (v0.3.0 shipped without it).
  for (const kind of ['settings:own', 'secrets:own', 'notifications:show', 'storage:own']) {
    assert.ok(capabilities.includes(kind), `orca-plugin.json must declare ${kind}`)
  }
  assert.ok(manifest.contributes.panels?.some((panel) => panel.id === 'gitee-workbench'))
  assert.ok(
    manifest.contributes.statusBarItems?.some((item) => item.id === 'open-issues'),
    'statusBar.update needs the open-issues contribution'
  )
  for (const key of ['enterprise', 'reminderEnabled', 'reminderTime', 'reminderDays']) {
    assert.ok(
      manifest.contributes.settings?.some((setting) => setting.key === key),
      `orca-plugin.json must declare the ${key} setting`
    )
  }

  // mockHost enforces these capabilities exactly as Orca does, so a call the manifest does not
  // declare is refused here — unlike a hand-written stand-in that answers anything.
  const host = mockHost({
    capabilities,
    settings: {
      enterprise: 'whxunw',
      reminderEnabled: true,
      reminderTime: '17:30',
      reminderDays: '1,2,3,4,5'
    }
  })

  // Capture the OrcaWorkerApi activate() receives, so the timer's entry point can run at a
  // chosen local time. No token is stored, so the reminder skips the Gitee request.
  let api: OrcaWorkerApi | undefined
  const module = {
    default: (orca: OrcaWorkerApi) => {
      api = orca
      return main.default(orca)
    },
    deactivate: main.deactivate
  }
  const worker = await mountWorker(module, { host })
  try {
    if (!api) assert.fail('activate(orca) did not receive the worker API')
    // Monday 2026-12-07 17:30 local time is inside the default reminder window.
    await main.checkEndOfDayReminder(api, new Date(2026, 11, 7, 17, 30, 0, 0))

    const notifications = host.callsOf('notifications.show')
    assert.equal(notifications.length, 1)
    assert.deepEqual(notifications[0], {
      title: 'Gitee 下班提醒',
      body: '要下班了，记得确认今天的 Gitee 工作项进度，避免逾期。'
    })
    // The dedup key was written through the declared storage:own capability.
    assert.equal(host.data().storage['reminder.lastDate'], '2026-12-07')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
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
