// `orca plugin check` renders the panel once per scenario, with the plugin's worker on a fresh
// host. Check runs on this machine, so keep the worker offline with a stand-in Gitee API.
import { defineCheck } from 'orca/testing'

const now = Date.now()
const alice = { id: 17474504, login: 'alice', name: 'Alice' }
const bob = { id: 900001, login: 'bob', name: 'Bob' }

const openIssues = [
  {
    id: 101,
    number: 'I101',
    state: 'open',
    title: '梳理企业工作项权限范围',
    priority: 0,
    priority_human: 'P0',
    updated_at: new Date(now - 32 * 60 * 1000).toISOString(),
    assignee: null,
    program: { id: 1, name: '内容平台' },
    plan_started_at: '2026-12-22',
    deadline: '2026-12-22',
    html_url: 'https://gitee.com/whxunw/dashboard?issue_id=I101'
  },
  {
    id: 102,
    number: 'I102',
    state: 'open',
    title: '面板增加已完成切换',
    priority: 2,
    priority_human: 'P2',
    updated_at: new Date(now - 5 * 60 * 60 * 1000).toISOString(),
    assignee: alice,
    program: null,
    plan_started_at: null,
    deadline: null,
    url: 'https://gitee.com/api/v5/enterprises/whxunw/issues/I102'
  },
  {
    id: 103,
    number: 'I103',
    state: 'open',
    title: '这条属于其他人，不应出现在公开视图',
    priority: 3,
    updated_at: new Date(now - 26 * 60 * 60 * 1000).toISOString(),
    assignee: bob,
    program: { id: 2, name: '基础设施' },
    plan_started_at: null,
    deadline: '2026-12-30'
  },
  {
    id: 104,
    number: 'I104',
    state: 'open',
    title: '补充工作项分页说明',
    priority: 1,
    priority_human: 'P1',
    updated_at: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
    assignee: alice,
    program: { id: 3, name: '工作台' },
    plan_started_at: '2026-12-20',
    deadline: '2026-12-24',
    html_url: 'https://gitee.com/whxunw/dashboard?issue_id=I104'
  }
]

const closedIssues = [
  {
    id: 201,
    number: 'I201',
    state: 'closed',
    title: '初始化插件骨架',
    priority: 3,
    priority_human: 'P3',
    updated_at: new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString(),
    assignee: alice,
    program: { id: 3, name: '工作台' },
    plan_started_at: '2026-11-20',
    deadline: '2026-11-28',
    html_url: 'https://gitee.com/whxunw/dashboard?issue_id=I201'
  }
]

const details: Record<string, Record<string, unknown>> = {
  I101: {
    id: 101,
    number: 'I101',
    state: 'open',
    issue_state_detail: { title: '待处理' },
    title: '梳理企业工作项权限范围',
    body: '确认令牌需要哪些企业权限。\n\n记录接口参数与返回字段。\n补充错误码说明。',
    program: { id: 1, name: '内容平台' },
    assignee: null,
    plan_started_at: '2026-12-22',
    deadline: '2026-12-22'
  },
  I102: {
    id: 102,
    number: 'I102',
    state: 'open',
    issue_state_detail: { title: '待处理' },
    title: '面板增加已完成切换',
    body: null,
    program: null,
    assignee: alice,
    plan_started_at: null,
    deadline: null
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const raw =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
  const url = new URL(raw)
  const token = url.searchParams.get('access_token')
  if (token === 'bad-token') {
    return json({ messages: ['登录失效，无权限访问该资源'] }, 401)
  }
  if (token === 'empty-token' && url.pathname !== '/api/v5/user') return json([])
  if (url.pathname === '/api/v5/user') {
    return json(alice)
  }

  const detailPrefix = '/api/v5/enterprises/whxunw/issues/'
  if (url.pathname.startsWith(detailPrefix)) {
    const number = decodeURIComponent(url.pathname.slice(detailPrefix.length))
    if (method === 'PATCH') return json({})
    const detail = details[number]
    if (detail) return json(detail)
    return json({ messages: ['not found'] }, 404)
  }

  if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
    const state = url.searchParams.get('state')
    const page = Number(url.searchParams.get('page') ?? '1')
    if (page > 1) return json([])
    return json(state === 'closed' ? closedIssues : state === 'open' ? openIssues : [])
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
  detail: {
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'check-token' },
    persisted: { plugin: { 'gitee.detail': 'I101' } }
  },
  detailError: {
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'check-token' },
    persisted: { plugin: { 'gitee.detail': 'IMISSING' } }
  },
  saving: {
    settings: { enterprise: 'whxunw' },
    secrets: { 'gitee.token': 'check-token' },
    persisted: { plugin: { 'gitee.detail': 'I101', 'gitee.saving': true } }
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
