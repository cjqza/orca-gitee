// The plugin's own worker. It talks to Gitee's OpenAPI v5 with the token the person stored
// through the panel. Orca starts it on the panel's first plugin.request and keeps it running
// while the plugin is enabled because the manifest contributes a status bar item.
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  ClearTokenResult,
  GiteeError,
  GiteeErrorCode,
  GiteeIssue,
  IssueState,
  IssuesResult,
  SaveTokenResult,
  StatusOutput,
  TokenProtection
} from './protocol'

const API_BASE = 'https://gitee.com/api/v5'
const TOKEN_KEY = 'gitee.token'
const STATUS_ITEM_ID = 'open-issues'
const DEFAULT_ENTERPRISE = 'whxunw'
const PAGE_SIZE = 50
const REQUEST_TIMEOUT_MS = 15_000

type RawIssue = Record<string, unknown>

class ApiFailure extends Error {
  readonly code: GiteeErrorCode
  readonly httpStatus: number

  constructor(code: GiteeErrorCode, message: string, httpStatus = 0) {
    super(message)
    this.name = 'ApiFailure'
    this.code = code
    this.httpStatus = httpStatus
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Text fields only; numbers are handled separately where Gitee uses them for ids. */
function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asId(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return asString(value)
}

function upstreamMessage(body: unknown): string {
  if (!isRecord(body)) return ''
  const messages = body.messages
  if (Array.isArray(messages)) {
    const text = messages
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean)
      .join('；')
    if (text) return text
  }
  return asString(body.message) || asString(body.error)
}

function withUpstream(message: string, body: unknown): string {
  const upstream = upstreamMessage(body)
  return upstream ? `${message}（Gitee 返回：${upstream}）` : message
}

function toPublicError(error: unknown): GiteeError {
  if (error instanceof ApiFailure) return { code: error.code, message: error.message }
  const message = error instanceof Error && error.message ? error.message : '未知错误。'
  return { code: 'action_failed', message }
}

function networkMessage(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  if (name === 'TimeoutError' || name === 'AbortError') {
    return '请求 Gitee 超时，请检查网络后重试。'
  }
  return '无法连接 gitee.com，请检查网络后重试。'
}

/**
 * GET a JSON document from Gitee. A non-2xx answer becomes an ApiFailure with a code the panel
 * can present; the token never appears in a message or a log line.
 */
async function apiGet(
  path: string,
  token: string,
  query: Record<string, string> = {}
): Promise<unknown> {
  const url = new URL(`${API_BASE}${path}`)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  url.searchParams.set('access_token', token)

  let response: Response
  try {
    response = await fetch(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'orca-gitee-workbench/0.1.0' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    throw new ApiFailure('network_error', networkMessage(error))
  }

  let text = ''
  try {
    text = await response.text()
  } catch (error) {
    throw new ApiFailure('network_error', networkMessage(error))
  }

  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = null
    }
  }

  if (!response.ok) {
    const status = response.status
    if (status === 401) {
      throw new ApiFailure(
        'invalid_token',
        withUpstream('Gitee 令牌无效或已过期，请重新生成私人访问令牌。', body),
        status
      )
    }
    if (status === 403) {
      throw new ApiFailure(
        'forbidden',
        withUpstream('令牌缺少访问企业工作项的权限，或当前用户没有该企业的访问权限。', body),
        status
      )
    }
    if (status === 404) {
      throw new ApiFailure(
        'not_found',
        withUpstream('找不到该企业，请检查「企业标识」设置与当前用户的访问权限。', body),
        status
      )
    }
    if (status === 429) {
      throw new ApiFailure('rate_limited', 'Gitee 接口请求过于频繁，请稍后重试。', status)
    }
    if (status >= 500) {
      throw new ApiFailure('api_error', `Gitee 服务暂时不可用（HTTP ${status}）。`, status)
    }
    throw new ApiFailure(
      'api_error',
      withUpstream(`Gitee 接口返回 HTTP ${status}。`, body),
      status
    )
  }

  return body
}

async function getCurrentUser(
  token: string
): Promise<{ id: string; login: string; name: string }> {
  const body = await apiGet('/user', token)
  if (!isRecord(body)) {
    throw new ApiFailure('api_error', 'Gitee 未返回当前用户信息。')
  }
  const login = asString(body.login)
  if (!login) {
    throw new ApiFailure('api_error', 'Gitee 返回的用户信息中没有 login 字段。')
  }
  const id = asId(body.id)
  if (!id) {
    throw new ApiFailure('api_error', 'Gitee 返回的用户信息中没有 id 字段，无法按用户查询工作项。')
  }
  return { id, login, name: asString(body.name) || login }
}

async function fetchEnterpriseIssues(
  token: string,
  enterprise: string,
  state: IssueState,
  assignee?: string
): Promise<RawIssue[]> {
  // Gitee rejects `sort` and `direction` here with HTTP 400
  // ("sort does not have a valid value"), so only send the parameters it accepts.
  const query: Record<string, string> = {
    state,
    per_page: String(PAGE_SIZE)
  }
  if (assignee) query.assignee = assignee

  const body = await apiGet(`/enterprises/${encodeURIComponent(enterprise)}/issues`, token, query)

  if (Array.isArray(body)) return body.filter(isRecord)
  if (isRecord(body)) {
    const listed = body.issues ?? body.items
    if (Array.isArray(listed)) return listed.filter(isRecord)
    const message = upstreamMessage(body)
    if (message) throw new ApiFailure('api_error', `Gitee 接口返回错误：${message}`)
  }
  return []
}

function assigneeLogin(issue: RawIssue): string {
  const assignee = issue.assignee
  if (isRecord(assignee)) {
    return (
      asString(assignee.login) ||
      asString(assignee.username) ||
      asString(assignee.name)
    )
  }
  return asString(assignee)
}

/** Only filter when the payload actually carries assignee information. */
function filterByAssignee(issues: RawIssue[], assignee: string): RawIssue[] {
  const wanted = assignee.toLowerCase()
  const hasAssigneeData = issues.some((issue) => assigneeLogin(issue) !== '')
  if (!hasAssigneeData) return issues
  return issues.filter((issue) => assigneeLogin(issue).toLowerCase() === wanted)
}

function priorityText(issue: RawIssue): string {
  const human = asString(issue.priority_human)
  if (human) return human

  const detail = issue.issue_priority_detail
  if (isRecord(detail)) {
    const name = asString(detail.name) || asString(detail.title)
    if (name) return name
  }

  const raw = issue.priority
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 0 && raw <= 4 ? `P${raw}` : '—'
  }
  return asString(raw) || '—'
}

/** The ident in a dashboard `issue_id` query, a table `issue` query, or the URL's last segment. */
function identFromUrl(value: string): string {
  const text = asString(value)
  if (!text) return ''
  try {
    const parsed = new URL(text)
    const queryIdent =
      asString(parsed.searchParams.get('issue_id')) || asString(parsed.searchParams.get('issue'))
    if (queryIdent) return queryIdent
    const segments = parsed.pathname.split('/').filter(Boolean)
    const last = segments[segments.length - 1]
    return last ? decodeURIComponent(last) : ''
  } catch {
    return ''
  }
}

/**
 * Enterprise work items have no `ident` field in v5. It is carried in the `issue_id` of
 * `html_url` (a gitee.com dashboard URL) or at the end of `url`.
 */
function issueIdent(issue: RawIssue): string {
  return (
    asId(issue.ident) ||
    asId(issue.issue_ident) ||
    identFromUrl(asString(issue.html_url)) ||
    identFromUrl(asString(issue.url)) ||
    asId(issue.number) ||
    asId(issue.issue_number)
  )
}

/**
 * The browser URL for one work item. The API's `html_url` points at gitee.com and returns 401
 * when logged out, so always open the e.gitee.com issue table built from the ident. Without an
 * ident, fall back to the enterprise issue list.
 */
function issueUrl(issue: RawIssue, enterprise: string): string {
  const ident = issueIdent(issue)
  const base = `https://e.gitee.com/${encodeURIComponent(enterprise)}`
  return ident
    ? `${base}/issues/table?issue=${encodeURIComponent(ident)}`
    : `${base}/issues`
}

function normalizeIssue(issue: RawIssue, enterprise: string, index: number): GiteeIssue {
  const id = asId(issue.id) || issueIdent(issue) || `issue-${index}`
  const title = asString(issue.title) || '（无标题）'
  const state = asString(issue.state) || asString(issue.issue_state)
  const updatedRaw = asString(issue.updated_at) || asString(issue.updatedAt)
  const updatedMs = updatedRaw ? Date.parse(updatedRaw) : Number.NaN
  const updatedAt = Number.isFinite(updatedMs)
    ? new Date(updatedMs).toISOString()
    : updatedRaw

  return {
    id,
    title,
    state,
    priority: priorityText(issue),
    updatedAt,
    url: issueUrl(issue, enterprise)
  }
}

function settingString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

async function readToken(orca: OrcaWorkerApi): Promise<string> {
  try {
    const value = await orca.secrets.get(TOKEN_KEY)
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    throw new ApiFailure('secrets_unavailable', '无法读取 Orca 的加密令牌存储。')
  }
}

async function readProtection(orca: OrcaWorkerApi): Promise<TokenProtection> {
  if (!orca.host.has('secrets.protection')) return 'unavailable'
  try {
    const result = await orca.host.call('secrets.protection')
    return result.status
  } catch {
    return 'unavailable'
  }
}

async function buildStatus(orca: OrcaWorkerApi): Promise<StatusOutput> {
  const [token, settings, protection] = await Promise.all([
    readToken(orca),
    orca.settings.get(),
    readProtection(orca)
  ])
  return {
    configured: token !== '',
    username: settingString(settings.username) || null,
    enterprise: settingString(settings.enterprise) || DEFAULT_ENTERPRISE,
    protection
  }
}

async function updateStatusBar(
  orca: OrcaWorkerApi,
  count: number | null,
  error?: GiteeError
): Promise<void> {
  if (!orca.host.has('statusBar.update')) {
    orca.log('当前 Orca 不支持 statusBar.update，跳过状态栏更新。')
    return
  }

  const hasTokenError = error?.code === 'no_token'
  const text = count === null ? 'Gitee —' : `Gitee ${count}`
  const tooltip =
    count === null
      ? `Gitee 未完成工作项：${error?.message ?? '尚未加载'}`
      : `Gitee 未完成工作项：${count} 个（最多统计前 ${PAGE_SIZE} 条）`
  const tone = count === null ? (hasTokenError ? 'neutral' : 'warning') : count > 0 ? 'accent' : 'neutral'

  try {
    await orca.host.call('statusBar.update', {
      id: STATUS_ITEM_ID,
      text,
      tone,
      tooltip,
      visible: true
    })
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure)
    orca.log(`更新状态栏失败：${message}`)
  }
}

async function loadIssueList(orca: OrcaWorkerApi, state: IssueState): Promise<IssuesResult> {
  try {
    const token = await readToken(orca)
    if (!token) {
      const error: GiteeError = {
        code: 'no_token',
        message: '尚未配置 Gitee 私人访问令牌。请先生成令牌并保存。'
      }
      if (state === 'open') await updateStatusBar(orca, null, error)
      return { ok: false, error }
    }

    const settings = await orca.settings.get()
    const enterprise = settingString(settings.enterprise) || DEFAULT_ENTERPRISE
    const configuredUser = settingString(settings.username)
    const user = await getCurrentUser(token)
    const filterLogin = configuredUser || user.login
    const queryOwnUser = filterLogin.toLowerCase() === user.login.toLowerCase()

    let raw: RawIssue[]
    let filteredLocally = false
    if (queryOwnUser) {
      try {
        // Gitee's assignee parameter takes the numeric user id from GET /user; a login is
        // accepted with HTTP 200 but silently filters everything out.
        raw = await fetchEnterpriseIssues(token, enterprise, state, user.id)
      } catch (failure) {
        const parameterRefused =
          failure instanceof ApiFailure &&
          (failure.httpStatus === 400 || failure.httpStatus === 422)
        if (!parameterRefused) throw failure

        // Some enterprise deployments reject assignee as a query parameter. Fetch the page
        // without it, then filter locally by the login.
        raw = await fetchEnterpriseIssues(token, enterprise, state)
        filteredLocally = true
        raw = filterByAssignee(raw, filterLogin)
      }
    } else {
      // The numeric assignee filter only names the token's own user. For a different configured
      // login, fetch without it and filter the page locally.
      raw = await fetchEnterpriseIssues(token, enterprise, state)
      filteredLocally = true
      raw = filterByAssignee(raw, filterLogin)
    }

    const items = raw.map((issue, index) => normalizeIssue(issue, enterprise, index))
    if (state === 'open') await updateStatusBar(orca, items.length)

    return {
      ok: true,
      items,
      fetchedAt: Date.now(),
      enterprise,
      assignee: filterLogin,
      filteredLocally
    }
  } catch (failure) {
    const error = toPublicError(failure)
    if (state === 'open') await updateStatusBar(orca, null, error)
    return { ok: false, error }
  }
}

async function saveToken(orca: OrcaWorkerApi, rawToken: string): Promise<SaveTokenResult> {
  const token = rawToken.trim()
  if (!token) {
    return {
      ok: false,
      error: { code: 'invalid_params', message: '请输入 Gitee 私人访问令牌。' }
    }
  }

  let previous: string | null = null
  try {
    const protection = await readProtection(orca)
    if (protection !== 'os-keyring') {
      return {
        ok: false,
        error: {
          code: 'secrets_unavailable',
          message: '系统密钥环不可用，Orca 无法安全保存令牌。请先在系统中启用密钥存储。'
        }
      }
    }

    previous = await orca.secrets.get(TOKEN_KEY)
    await orca.secrets.set(TOKEN_KEY, token)
    try {
      // Validate immediately, so an invalid token is never kept.
      await getCurrentUser(token)
    } catch (failure) {
      if (previous) {
        await orca.secrets.set(TOKEN_KEY, previous).catch(() => undefined)
      } else {
        await orca.secrets.delete(TOKEN_KEY).catch(() => undefined)
      }
      throw failure
    }

    return { ok: true, status: await buildStatus(orca) }
  } catch (failure) {
    return { ok: false, error: toPublicError(failure) }
  }
}

async function clearToken(orca: OrcaWorkerApi): Promise<ClearTokenResult> {
  try {
    await orca.secrets.delete(TOKEN_KEY)
    await updateStatusBar(orca, null, { code: 'no_token', message: '尚未配置 Gitee 私人访问令牌。' })
    return { ok: true, status: await buildStatus(orca) }
  } catch (failure) {
    return { ok: false, error: toPublicError(failure) }
  }
}

async function refreshStatusBar(orca: OrcaWorkerApi): Promise<void> {
  try {
    const token = await readToken(orca)
    if (!token) {
      await updateStatusBar(orca, null, {
        code: 'no_token',
        message: '尚未配置 Gitee 私人访问令牌。'
      })
      return
    }
    await loadIssueList(orca, 'open')
  } catch (failure) {
    const error = toPublicError(failure)
    await updateStatusBar(orca, null, error)
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('gitee.status', () => buildStatus(orca))
  orca.panels.handle('gitee.saveToken', ({ token }) => saveToken(orca, token))
  orca.panels.handle('gitee.clearToken', () => clearToken(orca))
  orca.panels.handle('gitee.issues', (input) => {
    const state: IssueState = input?.state === 'closed' ? 'closed' : 'open'
    return loadIssueList(orca, state)
  })

  // The worker is kept running because of the status bar item; refresh its count on start.
  void refreshStatusBar(orca).catch((failure: unknown) => {
    const message = failure instanceof Error ? failure.message : String(failure)
    orca.log(`刷新 Gitee 状态栏失败：${message}`)
  })
}
