// `orca plugin check` renders the panel once per scenario, with the plugin's worker on a fresh
// host. Check runs on this machine, so keep the worker offline with a stand-in Gitee API.
import { defineCheck } from 'orca/testing'

const now = Date.now()
const alice = { id: 17474504, login: 'alice', name: 'Alice' }
const bob = { id: 900001, login: 'bob', name: 'Bob' }

const openIssues = [
  {
    id: 101,
    state: 'open',
    title: '梳理企业工作项权限范围',
    priority: 0,
    priority_human: 'P0',
    updated_at: new Date(now - 32 * 60 * 1000).toISOString(),
    assignee: null,
    html_url: 'https://gitee.com/whxunw/dashboard?issue_id=I101'
  },
  {
    id: 102,
    state: 'open',
    title: '面板增加已完成切换',
    priority: 2,
    priority_human: 'P2',
    updated_at: new Date(now - 5 * 60 * 60 * 1000).toISOString(),
    assignee: alice,
    url: 'https://gitee.com/api/v5/enterprises/whxunw/issues/I102'
  },
  {
    id: 103,
    state: 'open',
    title: '这条属于其他人，不应出现在公开视图',
    priority: 3,
    updated_at: new Date(now - 26 * 60 * 60 * 1000).toISOString(),
    assignee: bob,
    number: 'I103'
  },
  {
    id: 104,
    state: 'open',
    title: '补充工作项分页说明',
    priority: 1,
    priority_human: 'P1',
    updated_at: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
    assignee: alice,
    html_url: 'https://gitee.com/whxunw/dashboard?issue_id=I104'
  }
]

const closedIssues = [
  {
    id: 201,
    state: 'closed',
    title: '初始化插件骨架',
    priority: 3,
    priority_human: 'P3',
    updated_at: new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString(),
    assignee: alice,
    html_url: 'https://gitee.com/whxunw/dashboard?issue_id=I201'
  }
]

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

globalThis.fetch = (async (input: string | URL | Request) => {
  const raw =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const url = new URL(raw)
  const token = url.searchParams.get('access_token')
  if (token === 'bad-token') {
    return json({ messages: ['登录失效，无权限访问该资源'] }, 401)
  }
  if (token === 'empty-token' && url.pathname !== '/api/v5/user') return json([])
  if (url.pathname === '/api/v5/user') {
    return json(alice)
  }
  if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
    const state = url.searchParams.get('state')
    const assignee = url.searchParams.get('assignee')
    const page = Number(url.searchParams.get('page') ?? '1')
    if (page > 1) return json([])

    const source = state === 'closed' ? closedIssues : state === 'open' ? openIssues : []
    let items = source
    if (assignee === '17474504') {
      items = source.filter((item) => item.assignee?.id === alice.id)
    } else if (assignee) {
      // Includes assignee=0, which the API uses for "no assignee".
      items = source.filter((item) => String(item.assignee?.id ?? '') === assignee)
    }
    return json(items)
  }
  return json({ messages: ['not found'] }, 404)
}) as typeof fetch

export default defineCheck({
  fresh: {},
  ready: {
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'check-token' }
  },
  mine: {
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'check-token' },
    persisted: { plugin: { 'gitee.view': 'mine' } }
  },
  closed: {
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'check-token' },
    persisted: { plugin: { 'gitee.view': 'closed' } }
  },
  empty: {
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'empty-token' }
  },
  invalid: {
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'bad-token' }
  }
})
