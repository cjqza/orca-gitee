// `orca plugin check` renders the panel once per scenario, with the plugin's worker on a fresh
// host. Check runs on this machine, so keep the worker offline with a stand-in Gitee API.
import { defineCheck } from 'orca/testing'

const now = Date.now()
const openIssues = [
  {
    id: 101,
    ident: 'I101',
    state: 'open',
    title: '梳理企业工作项权限范围',
    priority: 0,
    priority_human: 'P0',
    updated_at: new Date(now - 32 * 60 * 1000).toISOString(),
    assignee: { login: 'alice' },
    html_url: 'https://gitee.com/whxunw/dashboard?issue_id=I101'
  },
  {
    id: 102,
    ident: 'I102',
    state: 'open',
    title: '面板增加已完成切换',
    priority: 2,
    priority_human: 'P2',
    updated_at: new Date(now - 5 * 60 * 60 * 1000).toISOString(),
    assignee: { login: 'alice' },
    html_url: 'https://e.gitee.com/whxunw/issues/table?issue=I102'
  },
  {
    id: 103,
    ident: 'I103',
    state: 'open',
    title: '整理接口错误码与重试提示',
    priority: 3,
    updated_at: new Date(now - 26 * 60 * 60 * 1000).toISOString(),
    assignee: { login: 'alice' }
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
    return json({ message: '登录失效，无权限访问该资源', code: 40001 }, 401)
  }
  if (url.pathname === '/api/v5/user') {
    return json({ login: 'alice', name: 'Alice' })
  }
  if (url.pathname === '/api/v5/enterprises/whxunw/issues') {
    const assignee = url.searchParams.get('assignee')
    if (assignee && assignee !== 'alice') return json([])
    return json(openIssues)
  }
  return json({ message: 'not found' }, 404)
}) as typeof fetch

export default defineCheck({
  fresh: {},
  ready: {
    settings: { enterprise: 'whxunw', username: '' },
    secrets: { 'gitee.token': 'check-token' }
  },
  empty: {
    settings: { enterprise: 'whxunw', username: 'nobody' },
    secrets: { 'gitee.token': 'check-token' }
  },
  invalid: {
    settings: { enterprise: 'whxunw', username: '' },
    secrets: { 'gitee.token': 'bad-token' }
  }
})
