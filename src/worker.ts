// The plugin's own worker. It talks to Gitee's OpenAPI v5 with the token the person stored
// through the panel. Orca starts it on the panel's first plugin.request and keeps it running
// while the plugin is enabled because the manifest contributes a status bar item.
import type { OrcaWorkerApi } from 'orca/worker'
import type { ReminderStats } from './reminder'
import {
  buildReminderBody,
  DEFAULT_REMINDER_DAYS,
  DEFAULT_REMINDER_TIME,
  isDeadlineOverdue,
  localDateKey,
  reminderConfigWarning,
  shouldRemind
} from './reminder'
import type {
  ClearTokenResult,
  DetailResult,
  EnterpriseMember,
  GiteeError,
  GiteeErrorCode,
  GiteeIssue,
  IssueAssignee,
  IssueDetail,
  IssueState,
  IssueStateValue,
  IssueView,
  IssuesResult,
  MembersResult,
  RefreshStatusResult,
  SaveAssigneeResult,
  SaveStateResult,
  SaveTokenResult,
  StatusOutput,
  TokenProtection
} from './protocol'

const API_BASE = 'https://gitee.com/api/v5'
const TOKEN_KEY = 'gitee.token'
const STATUS_ITEM_ID = 'open-issues'
const DEFAULT_ENTERPRISE = 'whxunw'
const PAGE_SIZE = 100
const MAX_PAGES = 5
const MAX_ITEMS = PAGE_SIZE * MAX_PAGES
const REQUEST_TIMEOUT_MS = 15_000
const USER_AGENT = 'orca-gitee-workbench/0.3.1'
const MEMBER_PAGE_SIZE = 100
const MAX_MEMBER_PAGES = 10
const MEMBERS_CACHE_TTL_MS = 5 * 60 * 1000
const REMINDER_CHECK_INTERVAL_MS = 30_000
const REMINDER_LAST_DATE_KEY = 'reminder.lastDate'
const REMINDER_TITLE = 'Gitee 下班提醒'

type RawIssue = Record<string, unknown>

/**
 * Enterprise members, cached per enterprise for five minutes. The token is never part of the
 * key or the value; the cache is cleared whenever the stored token changes.
 */
type MembersCacheEntry = {
  at: number
  members: EnterpriseMember[]
  truncated: boolean
}

const membersCache = new Map<string, MembersCacheEntry>()

/** Worker-lifetime state for the end-of-day reminder; the timer is cleared in deactivate(). */
let reminderTimer: ReturnType<typeof setInterval> | null = null
let reminderCheckRunning = false
let lastReminderWarning = ''
let lastReminderError = ''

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

async function readApiResponse(response: Response): Promise<unknown> {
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
        withUpstream('找不到该企业或工作项，请检查企业标识、工作项编号与访问权限。', body),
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
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    throw new ApiFailure('network_error', networkMessage(error))
  }

  return readApiResponse(response)
}

/** PATCH an issue with a form body; the access token travels in the body, never the URL. */
async function apiPatchForm(
  path: string,
  token: string,
  form: Record<string, string>
): Promise<unknown> {
  const body = new URLSearchParams()
  body.set('access_token', token)
  for (const [key, value] of Object.entries(form)) body.set(key, value)

  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'PATCH',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT
      },
      body: body.toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    throw new ApiFailure('network_error', networkMessage(error))
  }

  return readApiResponse(response)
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

async function fetchEnterpriseIssuePage(
  token: string,
  enterprise: string,
  state: IssueState,
  page: number
): Promise<RawIssue[]> {
  // Gitee rejects `sort` and `direction` here with HTTP 400
  // ("sort does not have a valid value"), so only send the parameters it accepts.
  const query: Record<string, string> = {
    state,
    per_page: String(PAGE_SIZE),
    page: String(page)
  }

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

/** Read at most five full pages (500 items); `truncated` means a sixth may exist. */
async function fetchIssuePages(
  token: string,
  enterprise: string,
  state: IssueState
): Promise<{ items: RawIssue[]; truncated: boolean }> {
  const items: RawIssue[] = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = await fetchEnterpriseIssuePage(token, enterprise, state, page)
    items.push(...batch)
    if (batch.length < PAGE_SIZE) return { items, truncated: false }
  }
  return { items, truncated: true }
}

function normalizedAssignee(issue: RawIssue): IssueAssignee | null {
  const raw = issue.assignee
  if (isRecord(raw)) {
    const id = asId(raw.id)
    const login = asString(raw.login) || asString(raw.username)
    const name = asString(raw.name) || login
    if (!id && !login && !name) return null
    return { id, login, name: name || login || id }
  }
  if (typeof raw === 'string') {
    const login = asString(raw)
    return login ? { id: '', login, name: login } : null
  }
  return null
}

function isUnassigned(issue: RawIssue): boolean {
  return normalizedAssignee(issue) === null
}

function isAssignedTo(issue: RawIssue, viewer: { id: string; login: string }): boolean {
  const assignee = normalizedAssignee(issue)
  if (!assignee) return false
  if (assignee.id && viewer.id) return assignee.id === viewer.id
  return (
    assignee.login !== '' &&
    viewer.login !== '' &&
    assignee.login.toLowerCase() === viewer.login.toLowerCase()
  )
}

function programNameOf(issue: RawIssue): string | null {
  const program = issue.program
  if (isRecord(program)) {
    const name = asString(program.name) || asString(program.title)
    if (name) return name
  }
  return asString(issue.program_name) || null
}

function stateLabelFromState(state: string): string {
  if (state === 'open') return '待处理'
  if (state === 'progressing') return '进行中'
  if (state === 'closed') return '已完成'
  return state || '未知'
}

function stateLabelOf(issue: RawIssue): string {
  for (const candidate of [issue.issue_state_detail, issue.issue_state]) {
    if (!isRecord(candidate)) continue
    const name = asString(candidate.title) || asString(candidate.name)
    if (name) return name
  }
  return stateLabelFromState(asString(issue.state))
}

/** Public open view: every open item with no responsible user or with the token user. */
function filterPublicOpen(
  issues: RawIssue[],
  viewer: { id: string; login: string }
): RawIssue[] {
  return issues.filter((issue) => isUnassigned(issue) || isAssignedTo(issue, viewer))
}

function filterMine(
  issues: RawIssue[],
  viewer: { id: string; login: string }
): RawIssue[] {
  return issues.filter((issue) => isAssignedTo(issue, viewer))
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

function issueUrlForNumber(number: string, enterprise: string): string {
  const base = `https://e.gitee.com/${encodeURIComponent(enterprise)}`
  return number
    ? `${base}/issues/table?issue=${encodeURIComponent(number)}`
    : `${base}/issues`
}

/**
 * The browser URL for one work item. The API's `html_url` points at gitee.com and returns 401
 * when logged out, so always open the e.gitee.com issue table built from the ident. Without an
 * ident, fall back to the enterprise issue list.
 */
function issueUrl(issue: RawIssue, enterprise: string): string {
  return issueUrlForNumber(issueIdent(issue), enterprise)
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
    number: issueIdent(issue),
    title,
    state,
    priority: priorityText(issue),
    updatedAt,
    url: issueUrl(issue, enterprise),
    assignee: normalizedAssignee(issue),
    programName: programNameOf(issue),
    planStartedAt: asString(issue.plan_started_at) || null,
    deadline: asString(issue.deadline) || null
  }
}

function normalizeDetail(
  issue: RawIssue,
  enterprise: string,
  fallbackNumber: string
): IssueDetail {
  const number = asId(issue.number) || issueIdent(issue) || fallbackNumber
  const state = asString(issue.state)
  return {
    number,
    title: asString(issue.title) || '（无标题）',
    state,
    stateLabel: stateLabelOf(issue),
    programName: programNameOf(issue),
    assignee: normalizedAssignee(issue),
    planStartedAt: asString(issue.plan_started_at) || null,
    deadline: asString(issue.deadline) || null,
    body: typeof issue.body === 'string' ? issue.body : '',
    url: issueUrlForNumber(number, enterprise)
  }
}

function settingString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function noTokenError(): GiteeError {
  return {
    code: 'no_token',
    message: '尚未配置 Gitee 私人访问令牌。请先生成令牌并保存。'
  }
}

/**
 * Gitee's enterprise member endpoints do not agree on one shape: `GET
 * /v5/enterprises/{enterprise}/members` puts the user in `user` (an object with `login`/`name`,
 * or sometimes a login string), while api.gitee.com wraps it as `{ user, enterprise_role }`.
 * Read the flat fields first, then the nested ones, and fall back to the login for a name.
 */
function normalizeMember(raw: RawIssue): EnterpriseMember | null {
  const nestedUser = isRecord(raw.user) ? raw.user : null
  const userLogin = typeof raw.user === 'string' ? asString(raw.user) : ''
  const login =
    asString(raw.login) ||
    (nestedUser ? asString(nestedUser.login) : '') ||
    userLogin ||
    asString(raw.username)
  if (!login) return null
  return {
    id: asId(raw.id) || (nestedUser ? asId(nestedUser.id) : '') || login,
    login,
    name:
      asString(raw.name) ||
      (nestedUser ? asString(nestedUser.name) : '') ||
      asString(raw.nickname) ||
      login,
    avatarUrl:
      asString(raw.avatar_url) ||
      (nestedUser ? asString(nestedUser.avatar_url) : '') ||
      asString(raw.avatar) ||
      null
  }
}

async function fetchEnterpriseMemberPage(
  token: string,
  enterprise: string,
  page: number
): Promise<RawIssue[]> {
  const body = await apiGet(`/enterprises/${encodeURIComponent(enterprise)}/members`, token, {
    per_page: String(MEMBER_PAGE_SIZE),
    page: String(page)
  })

  if (Array.isArray(body)) return body.filter(isRecord)
  if (isRecord(body)) {
    // v5 answers with an array, an `items`/`members` envelope, or `{ total_count, data: [...] }`
    // on the sibling api.gitee.com host. Accept whichever array is present.
    for (const listed of [body.members, body.items, body.data]) {
      if (Array.isArray(listed)) return listed.filter(isRecord)
    }
    const message = upstreamMessage(body)
    if (message) throw new ApiFailure('api_error', `Gitee 接口返回错误：${message}`)
  }
  return []
}

/** Reads member pages until a short one, so the picker holds the whole enterprise. */
async function fetchAllMembers(
  token: string,
  enterprise: string
): Promise<{ items: RawIssue[]; truncated: boolean }> {
  const items: RawIssue[] = []
  for (let page = 1; page <= MAX_MEMBER_PAGES; page++) {
    const batch = await fetchEnterpriseMemberPage(token, enterprise, page)
    items.push(...batch)
    if (batch.length < MEMBER_PAGE_SIZE) return { items, truncated: false }
  }
  return { items, truncated: true }
}

async function loadMembers(orca: OrcaWorkerApi): Promise<MembersResult> {
  try {
    const token = await readToken(orca)
    if (!token) return { ok: false, error: noTokenError() }

    const settings = await orca.settings.get()
    const enterprise = settingString(settings.enterprise) || DEFAULT_ENTERPRISE

    const cached = membersCache.get(enterprise)
    if (cached && Date.now() - cached.at < MEMBERS_CACHE_TTL_MS) {
      return {
        ok: true,
        members: cached.members,
        fetchedAt: cached.at,
        cached: true,
        truncated: cached.truncated
      }
    }

    const { items, truncated } = await fetchAllMembers(token, enterprise)
    const members: EnterpriseMember[] = []
    const seen = new Set<string>()
    for (const raw of items) {
      const member = normalizeMember(raw)
      if (!member) continue
      const loginKey = member.login.toLowerCase()
      if (seen.has(loginKey)) continue
      seen.add(loginKey)
      members.push(member)
    }

    const at = Date.now()
    membersCache.set(enterprise, { at, members, truncated })
    return { ok: true, members, fetchedAt: at, cached: false, truncated }
  } catch (failure) {
    return { ok: false, error: toPublicError(failure) }
  }
}

/** Commas would assign several people; whitespace cannot be part of a Gitee login either. */
function hasInvalidLoginCharacters(login: string): boolean {
  return /[\s,，]/.test(login)
}

async function setIssueAssignee(
  orca: OrcaWorkerApi,
  rawNumber: string,
  rawLogin: unknown,
  rawName: unknown,
  rawId: unknown
): Promise<SaveAssigneeResult> {
  const number = rawNumber.trim()
  if (!number) {
    return {
      ok: false,
      error: { code: 'invalid_params', message: '工作项编号不能为空。' }
    }
  }

  const login = asString(rawLogin)
  if (hasInvalidLoginCharacters(login)) {
    return {
      ok: false,
      error: { code: 'invalid_params', message: '负责人登录名不能包含空格或逗号。' }
    }
  }

  try {
    const token = await readToken(orca)
    if (!token) return { ok: false, error: noTokenError() }

    const settings = await orca.settings.get()
    const enterprise = settingString(settings.enterprise) || DEFAULT_ENTERPRISE

    // An empty login means "assign to me": the worker resolves the token user's login itself.
    const assignee: IssueAssignee = login
      ? { id: asString(rawId), login, name: asString(rawName) || login }
      : await getCurrentUser(token)

    // Only `assignee` is sent: like the state PATCH, omitting `title` and `repo` keeps them as
    // they are, whereas sending empty values has been reported to clear the work item's title.
    await apiPatchForm(
      `/enterprises/${encodeURIComponent(enterprise)}/issues/${encodeURIComponent(number)}`,
      token,
      { assignee: assignee.login }
    )
    return { ok: true, assignee }
  } catch (failure) {
    return { ok: false, error: toPublicError(failure) }
  }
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
      : `Gitee 未完成工作项：${count} 个（最多统计前 ${MAX_ITEMS} 条）`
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

async function loadIssueList(orca: OrcaWorkerApi, view: IssueView): Promise<IssuesResult> {
  try {
    const token = await readToken(orca)
    if (!token) {
      const error: GiteeError = {
        code: 'no_token',
        message: '尚未配置 Gitee 私人访问令牌。请先生成令牌并保存。'
      }
      if (view === 'open') await updateStatusBar(orca, null, error)
      return { ok: false, error }
    }

    const settings = await orca.settings.get()
    const enterprise = settingString(settings.enterprise) || DEFAULT_ENTERPRISE
    const user = await getCurrentUser(token)
    const viewer = { id: user.id, login: user.login }

    let raw: RawIssue[]
    let truncated = false

    if (view === 'open') {
      // Public open view: page through all open items, then keep the ones with no responsible
      // user or with the token user.
      const pages = await fetchIssuePages(token, enterprise, 'open')
      raw = filterPublicOpen(pages.items, viewer)
      truncated = pages.truncated
    } else {
      // The API's `assignee` query parameter is not reliable in this enterprise (a numeric id
      // returns unassigned items), so always page by state and filter locally.
      const state: IssueState = view === 'closed' ? 'closed' : 'open'
      const pages = await fetchIssuePages(token, enterprise, state)
      raw = filterMine(pages.items, viewer)
      truncated = pages.truncated
    }

    const items = raw.map((issue, index) => normalizeIssue(issue, enterprise, index))
    if (view === 'open') await updateStatusBar(orca, items.length)

    return {
      ok: true,
      items,
      fetchedAt: Date.now(),
      enterprise,
      viewerId: viewer.id,
      viewerLogin: viewer.login,
      truncated,
      filteredLocally: true
    }
  } catch (failure) {
    const error = toPublicError(failure)
    if (view === 'open') await updateStatusBar(orca, null, error)
    return { ok: false, error }
  }
}

async function loadIssueDetail(orca: OrcaWorkerApi, rawNumber: string): Promise<DetailResult> {
  const number = rawNumber.trim()
  if (!number) {
    return {
      ok: false,
      error: { code: 'invalid_params', message: '工作项编号不能为空。' }
    }
  }

  try {
    const token = await readToken(orca)
    if (!token) {
      return {
        ok: false,
        error: {
          code: 'no_token',
          message: '尚未配置 Gitee 私人访问令牌。请先生成令牌并保存。'
        }
      }
    }

    const settings = await orca.settings.get()
    const enterprise = settingString(settings.enterprise) || DEFAULT_ENTERPRISE
    const body = await apiGet(
      `/enterprises/${encodeURIComponent(enterprise)}/issues/${encodeURIComponent(number)}`,
      token
    )
    if (!isRecord(body)) {
      throw new ApiFailure('api_error', 'Gitee 未返回工作项详情。')
    }
    const upstream = upstreamMessage(body)
    if (upstream && !asString(body.title)) {
      throw new ApiFailure('api_error', `Gitee 接口返回错误：${upstream}`)
    }

    return { ok: true, detail: normalizeDetail(body, enterprise, number) }
  } catch (failure) {
    return { ok: false, error: toPublicError(failure) }
  }
}

const SETTABLE_STATES: readonly IssueStateValue[] = ['open', 'progressing', 'closed']

function isSettableState(value: unknown): value is IssueStateValue {
  return typeof value === 'string' && (SETTABLE_STATES as readonly string[]).includes(value)
}

async function setIssueState(
  orca: OrcaWorkerApi,
  rawNumber: string,
  state: unknown
): Promise<SaveStateResult> {
  const number = rawNumber.trim()
  if (!number) {
    return {
      ok: false,
      error: { code: 'invalid_params', message: '工作项编号不能为空。' }
    }
  }
  if (!isSettableState(state)) {
    return {
      ok: false,
      error: { code: 'invalid_params', message: '不支持的工作项状态，只能是 open、progressing 或 closed。' }
    }
  }

  try {
    const token = await readToken(orca)
    if (!token) {
      return {
        ok: false,
        error: {
          code: 'no_token',
          message: '尚未配置 Gitee 私人访问令牌。请先生成令牌并保存。'
        }
      }
    }

    const settings = await orca.settings.get()
    const enterprise = settingString(settings.enterprise) || DEFAULT_ENTERPRISE
    await apiPatchForm(
      `/enterprises/${encodeURIComponent(enterprise)}/issues/${encodeURIComponent(number)}`,
      token,
      { state }
    )
    return { ok: true }
  } catch (failure) {
    return { ok: false, error: toPublicError(failure) }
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
    // Members are read with the token, so a new token may see a different list.
    membersCache.clear()

    return { ok: true, status: await buildStatus(orca) }
  } catch (failure) {
    return { ok: false, error: toPublicError(failure) }
  }
}

async function clearToken(orca: OrcaWorkerApi): Promise<ClearTokenResult> {
  try {
    await orca.secrets.delete(TOKEN_KEY)
    membersCache.clear()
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

/**
 * Counts the token user's open work items and how many are past their plan deadline. A missing
 * token or a failed request yields null, so the reminder can still prompt without numbers.
 */
async function loadReminderStats(orca: OrcaWorkerApi): Promise<ReminderStats | null> {
  try {
    const token = await readToken(orca)
    if (!token) return null

    const settings = await orca.settings.get()
    const enterprise = settingString(settings.enterprise) || DEFAULT_ENTERPRISE
    const user = await getCurrentUser(token)
    const pages = await fetchIssuePages(token, enterprise, 'open')
    const mine = filterMine(pages.items, { id: user.id, login: user.login })
    const now = Date.now()
    const overdue = mine.filter((issue) => isDeadlineOverdue(asString(issue.deadline), now)).length
    return { open: mine.length, overdue }
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure)
    orca.log(`读取下班提醒统计失败：${message}`)
    return null
  }
}

/**
 * Runs every 30 seconds while the worker is alive. Settings are re-read on each pass so a change
 * applies immediately. shouldRemind() keeps the reminder to one notification per local day.
 */
export async function checkEndOfDayReminder(
  orca: OrcaWorkerApi,
  now: Date = new Date()
): Promise<void> {
  if (reminderCheckRunning) return
  reminderCheckRunning = true
  try {
    const settings = await orca.settings.get()
    if (settings.reminderEnabled === false) return

    const time =
      typeof settings.reminderTime === 'string' ? settings.reminderTime : DEFAULT_REMINDER_TIME
    const days =
      typeof settings.reminderDays === 'string' ? settings.reminderDays : DEFAULT_REMINDER_DAYS

    const warning = reminderConfigWarning(time, days)
    if (warning) {
      if (warning !== lastReminderWarning) {
        lastReminderWarning = warning
        // Malformed settings are not fatal: warn and skip the day rather than throw every tick.
        console.warn(`[gitee-workbench] ${warning}`)
        orca.log(`下班提醒设置无效：${warning}`)
      }
      return
    }
    lastReminderWarning = ''

    const stored = await orca.storage.get(REMINDER_LAST_DATE_KEY)
    const lastReminderDate = typeof stored === 'string' ? stored : null
    if (!shouldRemind({ now, time, days, lastReminderDate })) return

    if (!orca.host.has('notifications.show')) {
      orca.log('当前 Orca 不支持 notifications.show，跳过下班提醒。')
      return
    }

    const stats = await loadReminderStats(orca)
    const body = buildReminderBody(stats)
    await orca.host.call('notifications.show', { title: REMINDER_TITLE, body })
    await orca.storage.set(REMINDER_LAST_DATE_KEY, localDateKey(now))
    lastReminderError = ''
    orca.log(`已发送下班提醒：${body}`)
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure)
    if (message !== lastReminderError) {
      lastReminderError = message
      orca.log(`下班提醒检查失败：${message}`)
    }
  } finally {
    reminderCheckRunning = false
  }
}

/** Orca stops the worker when the plugin is disabled; the timer must not outlive it. */
export function deactivate(): void {
  if (reminderTimer !== null) {
    clearInterval(reminderTimer)
    reminderTimer = null
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('gitee.status', () => buildStatus(orca))
  orca.panels.handle('gitee.saveToken', ({ token }) => saveToken(orca, token))
  orca.panels.handle('gitee.clearToken', () => clearToken(orca))
  orca.panels.handle('gitee.issues', (input) => {
    const view: IssueView =
      input?.view === 'mine' ? 'mine' : input?.view === 'closed' ? 'closed' : 'open'
    return loadIssueList(orca, view)
  })
  orca.panels.handle('gitee.issueDetail', ({ number }) => loadIssueDetail(orca, number))
  orca.panels.handle('gitee.setIssueState', ({ number, state }) =>
    setIssueState(orca, number, state)
  )
  orca.panels.handle('gitee.members', () => loadMembers(orca))
  orca.panels.handle('gitee.setAssignee', ({ number, login, name, id }) =>
    setIssueAssignee(orca, number, login, name, id)
  )
  // Used after an assignment made from the mine/closed tabs: only the open view feeds the
  // status bar, so recount it without disturbing the visible list.
  orca.panels.handle('gitee.refreshStatus', async (): Promise<RefreshStatusResult> => {
    await refreshStatusBar(orca)
    return { ok: true }
  })

  // The worker is kept running because of the status bar item; refresh its count on start.
  void refreshStatusBar(orca).catch((failure: unknown) => {
    const message = failure instanceof Error ? failure.message : String(failure)
    orca.log(`刷新 Gitee 状态栏失败：${message}`)
  })

  // The status bar item keeps this worker alive; poll the local clock for the end-of-day reminder.
  if (reminderTimer !== null) clearInterval(reminderTimer)
  reminderTimer = setInterval(() => {
    void checkEndOfDayReminder(orca)
  }, REMINDER_CHECK_INTERVAL_MS)
}
