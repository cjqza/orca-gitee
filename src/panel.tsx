// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  Field,
  Heading,
  IconButton,
  Input,
  KeyValue,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  type OrcaNode,
  type PanelContext,
  type Tone
} from 'orca'
import type {
  EnterpriseMember,
  GiteeError,
  GiteeErrorCode,
  GiteeIssue,
  IssueAssignee,
  IssueDetail,
  IssueStateValue,
  IssueView,
  StatusOutput
} from './protocol'

const TOKEN_PAGE = 'https://gitee.com/profile/personal_access_tokens'
const STATUS_TITLE = 'Gitee 工作台'
const MEMBER_RESULT_LIMIT = 50
const STATE_OPTIONS = [
  { value: 'open', label: '待处理 (open)' },
  { value: 'progressing', label: '进行中 (progressing)' },
  { value: 'closed', label: '已完成 (closed)' }
] as const

type Phase = 'loading' | 'ready' | 'empty' | 'error'

const status = atom<StatusOutput | null>(null)
const statusLoaded = atom(false)
const statusError = atom<GiteeError | null>(null)
const issues = atom<GiteeIssue[]>([])
const tab = atom<IssueView>('gitee.view', 'open', { persist: 'plugin' })
const phase = atom<Phase>('loading')
const error = atom<GiteeError | null>(null)
const viewerId = atom('')
const viewerLogin = atom('')
const truncated = atom(false)
const detailNumber = atom('gitee.detail', '', { persist: 'plugin' })
const detail = atom<IssueDetail | null>(null)
const detailPhase = atom<'idle' | 'loading' | 'ready' | 'error'>('idle')
const detailError = atom<GiteeError | null>(null)
const selectedState = atom<IssueStateValue>('open')
// Persisted so a check scenario can render the disabled "saving" state; a stale value is
// cleared whenever a detail is opened or the person goes back to the list.
const savingState = atom('gitee.saving', false, { persist: 'plugin' })
const stateSaveError = atom<string | null>(null)
const members = atom<EnterpriseMember[]>([])
const membersPhase = atom<'idle' | 'loading' | 'ready' | 'error'>('idle')
const membersError = atom<GiteeError | null>(null)
const membersTruncated = atom(false)
const memberQuery = atom('')
const pickerOpen = atom(false)
const assigning = atom(false)
const assignError = atom<string | null>(null)
const assignNotice = atom<string | null>(null)
const tokenDraft = atom('')
const saving = atom(false)
const saveError = atom<string | null>(null)
const editingToken = atom(false)
const actionError = atom<string | null>(null)

/** Bumped for each list request so a slow answer cannot overwrite a newer one. */
let requestCounter = 0
let detailRequestCounter = 0
let panelSignal: AbortSignal | undefined

function toGiteeError(failure: unknown): GiteeError {
  const candidate = failure as { code?: unknown; message?: unknown }
  const rawCode = typeof candidate?.code === 'string' ? candidate.code : ''
  const code: GiteeErrorCode =
    rawCode === 'timeout'
      ? 'network_error'
      : rawCode === 'unavailable'
        ? 'unavailable'
        : (rawCode as GiteeErrorCode) || 'action_failed'
  const message =
    typeof candidate?.message === 'string' && candidate.message.trim()
      ? candidate.message
      : '无法连接 Gitee 工作项服务。'
  return { code, message }
}

function errorTitle(code: GiteeErrorCode): string {
  switch (code) {
    case 'no_token':
    case 'invalid_token':
      return '令牌无效或已过期'
    case 'forbidden':
      return '没有访问权限'
    case 'not_found':
      return '找不到企业或工作项'
    case 'rate_limited':
      return '请求过于频繁'
    case 'network_error':
      return '网络连接失败'
    case 'secrets_unavailable':
      return '系统密钥环不可用'
    case 'unavailable':
      return 'Gitee 工作台服务未就绪'
    default:
      return '加载失败'
  }
}

function updatedAtMs(value: string): number | null {
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function priorityTone(priority: string): Tone {
  const label = priority.toUpperCase()
  if (/P0|P1|紧急|最高/.test(label)) return 'danger'
  if (/P2|高/.test(label)) return 'warning'
  if (/P3|中/.test(label)) return 'accent'
  return 'neutral'
}

type Responsible = {
  label: string
  kind: 'me' | 'none' | 'other'
}

function responsibleFor(
  assignee: IssueAssignee | null,
  meId: string,
  meLogin: string
): Responsible {
  if (!assignee) return { label: '未指派', kind: 'none' }
  const isMe =
    (assignee.id !== '' && meId !== '' && assignee.id === meId) ||
    (assignee.login !== '' &&
      meLogin !== '' &&
      assignee.login.toLowerCase() === meLogin.toLowerCase())
  if (isMe) return { label: '我', kind: 'me' }
  const label = assignee.name || assignee.login || assignee.id
  return label ? { label, kind: 'other' } : { label: '未指派', kind: 'none' }
}

function stateLabel(state: string): string {
  if (state === 'open') return '待处理'
  if (state === 'progressing') return '进行中'
  if (state === 'closed') return '已完成'
  return state || '未知'
}

function stateTone(state: string): Tone {
  if (state === 'progressing') return 'accent'
  if (state === 'closed') return 'success'
  return 'neutral'
}

function selectableState(state: string): IssueStateValue {
  return state === 'progressing' || state === 'closed' ? state : 'open'
}

function shortDate(value: string | null): string {
  if (!value) return ''
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (match) return `${match[2]}-${match[3]}`
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime())) return ''
  return `${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`
}

function planLabel(startedAt: string | null, deadline: string | null): string {
  const start = shortDate(startedAt)
  const due = shortDate(deadline)
  if (start && due) return start === due ? start : `${start} ~ ${due}`
  if (due) return due
  if (start) return start
  return '未设计划'
}

function hasPlan(startedAt: string | null, deadline: string | null): boolean {
  return shortDate(startedAt) !== '' || shortDate(deadline) !== ''
}

function filterMembers(list: EnterpriseMember[], query: string): EnterpriseMember[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return list
  return list.filter(
    (member) =>
      member.login.toLowerCase().includes(needle) || member.name.toLowerCase().includes(needle)
  )
}

/** Clears the assignment picker whenever the detail view changes, like the state draft. */
function resetAssignmentUi(): void {
  set(pickerOpen, false)
  set(memberQuery, '')
  set(assigning, false)
  set(assignError, null)
  set(assignNotice, null)
}

function emptyStateTitle(view: IssueView): string {
  if (view === 'mine') return '没有分配给你的工作项'
  if (view === 'closed') return '没有已完成的工作项'
  return '没有未完成的工作项'
}

function emptyStateDescription(view: IssueView, enterprise: string, login: string): string {
  if (view === 'open') {
    return `企业 ${enterprise} 中没有未指派或由你负责的未完成工作项。`
  }
  return `用户 ${login || '—'} 在 ${view === 'mine' ? '未完成' : '已完成'}工作项中没有匹配项。`
}

async function loadStatus(): Promise<void> {
  set(statusLoaded, false)
  set(statusError, null)
  try {
    const next = await plugin.request('gitee.status', undefined, { signal: panelSignal })
    set(status, next)
    set(statusLoaded, true)
    if (next.configured) {
      const number = read(detailNumber)
      await Promise.all([
        loadIssues(read(tab)),
        number ? loadDetail(number) : Promise.resolve()
      ])
    } else {
      set(phase, 'empty')
    }
  } catch (failure) {
    set(statusError, toGiteeError(failure))
    set(statusLoaded, true)
  }
}

async function loadIssues(nextView: IssueView): Promise<void> {
  const request = ++requestCounter
  set(phase, 'loading')
  set(error, null)
  set(actionError, null)
  try {
    const result = await plugin.request(
      'gitee.issues',
      { view: nextView },
      { signal: panelSignal, timeoutMs: 60_000 }
    )
    if (request !== requestCounter) return
    if (!result.ok) {
      set(error, result.error)
      set(phase, 'error')
      if (result.error.code === 'no_token') set(editingToken, true)
      return
    }
    set(viewerId, result.viewerId)
    set(viewerLogin, result.viewerLogin)
    set(truncated, result.truncated)
    set(issues, result.items)
    set(phase, result.items.length > 0 ? 'ready' : 'empty')
  } catch (failure) {
    if (request !== requestCounter) return
    set(error, toGiteeError(failure))
    set(phase, 'error')
  }
}

function changeTab(value: string): void {
  const nextView: IssueView =
    value === 'mine' ? 'mine' : value === 'closed' ? 'closed' : 'open'
  set(tab, nextView)
  void loadIssues(nextView)
}

function refresh(): void {
  void loadIssues(read(tab))
}

async function loadDetail(number: string): Promise<void> {
  const request = ++detailRequestCounter
  set(detailPhase, 'loading')
  set(detailError, null)
  try {
    const result = await plugin.request(
      'gitee.issueDetail',
      { number },
      { signal: panelSignal, timeoutMs: 30_000 }
    )
    if (request !== detailRequestCounter) return
    if (!result.ok) {
      set(detailError, result.error)
      set(detailPhase, 'error')
      return
    }
    set(detail, result.detail)
    set(detailNumber, result.detail.number || number)
    set(selectedState, selectableState(result.detail.state))
    set(detailPhase, 'ready')
  } catch (failure) {
    if (request !== detailRequestCounter) return
    set(detailError, toGiteeError(failure))
    set(detailPhase, 'error')
  }
}

function openDetail(number: string): void {
  if (!number) {
    set(actionError, '无法解析工作项编号，不能打开详情。')
    return
  }
  set(savingState, false)
  set(stateSaveError, null)
  resetAssignmentUi()
  set(detailNumber, number)
  set(detail, null)
  set(detailPhase, 'loading')
  void loadDetail(number)
}

function backToList(): void {
  detailRequestCounter++
  set(detailNumber, '')
  set(detail, null)
  set(detailPhase, 'idle')
  set(detailError, null)
  set(stateSaveError, null)
  set(savingState, false)
  resetAssignmentUi()
}

async function loadMembers(): Promise<void> {
  if (read(membersPhase) === 'loading') return
  set(membersPhase, 'loading')
  set(membersError, null)
  try {
    const result = await plugin.request('gitee.members', undefined, {
      signal: panelSignal,
      timeoutMs: 30_000
    })
    if (!result.ok) {
      set(membersError, result.error)
      set(membersPhase, 'error')
      return
    }
    set(members, result.members)
    set(membersTruncated, result.truncated)
    set(membersPhase, 'ready')
  } catch (failure) {
    set(membersError, toGiteeError(failure))
    set(membersPhase, 'error')
  }
}

function togglePicker(): void {
  if (read(assigning)) return
  if (read(pickerOpen)) {
    set(pickerOpen, false)
    return
  }
  set(pickerOpen, true)
  set(assignError, null)
  set(assignNotice, null)
  if (read(membersPhase) !== 'ready') void loadMembers()
}

/** An empty login means the worker assigns to the token user; a member sends their login. */
async function assignIssue(login: string, name?: string, id?: string): Promise<void> {
  const number = read(detailNumber)
  if (!number || read(assigning)) return
  set(assigning, true)
  set(assignError, null)
  set(assignNotice, null)
  // Omit the display hints when unknown: a request must stay plain JSON.
  const input: { number: string; login: string; name?: string; id?: string } = { number, login }
  if (name !== undefined) input.name = name
  if (id !== undefined) input.id = id
  try {
    const result = await plugin.request('gitee.setAssignee', input, {
      signal: panelSignal,
      timeoutMs: 30_000
    })
    if (!result.ok) {
      set(assignError, result.error.message)
      return
    }
    // The person may have returned to the list while the request was in flight.
    if (read(detailNumber) !== number) return
    set(assignNotice, `已指派给 ${result.assignee.name || result.assignee.login}。`)
    set(pickerOpen, false)
    set(memberQuery, '')
    await loadDetail(number)
    void loadIssues(read(tab))
    if (read(tab) !== 'open') {
      // The open view feeds the status bar; the mine/closed list reload does not touch it.
      void plugin
        .request('gitee.refreshStatus', undefined, { signal: panelSignal })
        .catch(() => undefined)
    }
  } catch (failure) {
    set(assignError, toGiteeError(failure).message)
  } finally {
    set(assigning, false)
  }
}

async function saveState(): Promise<void> {
  const number = read(detailNumber)
  if (!number || read(savingState)) return
  set(savingState, true)
  set(stateSaveError, null)
  try {
    const result = await plugin.request(
      'gitee.setIssueState',
      { number, state: read(selectedState) },
      { signal: panelSignal, timeoutMs: 30_000 }
    )
    if (!result.ok) {
      set(stateSaveError, result.error.message)
      return
    }
    // The person may have returned to the list while the request was in flight.
    if (read(detailNumber) !== number) return
    await loadDetail(number)
    void loadIssues(read(tab))
  } catch (failure) {
    set(stateSaveError, toGiteeError(failure).message)
  } finally {
    set(savingState, false)
  }
}

async function openExternal(url: string): Promise<void> {
  set(actionError, null)
  try {
    const result = await shell.openExternal(url)
    if (!result.opened && result.reason !== 'cancelled') {
      set(actionError, '无法在浏览器中打开链接，请检查系统默认浏览器设置。')
    }
  } catch {
    set(actionError, '无法在浏览器中打开链接。')
  }
}

async function saveToken(): Promise<void> {
  const token = read(tokenDraft).trim()
  if (!token || read(saving)) return
  set(saving, true)
  set(saveError, null)
  try {
    const result = await plugin.request(
      'gitee.saveToken',
      { token },
      { signal: panelSignal }
    )
    if (!result.ok) {
      set(saveError, result.error.message)
      return
    }
    set(status, result.status)
    set(statusLoaded, true)
    set(editingToken, false)
    set(tokenDraft, '')
    await loadIssues(read(tab))
  } catch (failure) {
    set(saveError, toGiteeError(failure).message)
  } finally {
    set(saving, false)
  }
}

async function clearToken(): Promise<void> {
  if (read(saving)) return
  set(saving, true)
  set(saveError, null)
  try {
    const result = await plugin.request('gitee.clearToken', undefined, {
      signal: panelSignal
    })
    if (!result.ok) {
      set(saveError, result.error.message)
      return
    }
    set(status, result.status)
    set(issues, [])
    set(viewerId, '')
    set(viewerLogin, '')
    set(truncated, false)
    set(phase, 'empty')
    set(editingToken, false)
    set(tab, 'open')
    detailRequestCounter++
    set(detailNumber, '')
    set(detail, null)
    set(detailPhase, 'idle')
    set(detailError, null)
    set(stateSaveError, null)
    set(savingState, false)
    resetAssignmentUi()
  } catch (failure) {
    set(saveError, toGiteeError(failure).message)
  } finally {
    set(saving, false)
  }
}

/** Runs once before the first render. */
export function setup(ctx: PanelContext): void {
  panelSignal = ctx.signal
  ctx.subscriptions.push({
    dispose: () => {
      requestCounter++
      panelSignal = undefined
    }
  })
  void loadStatus()
}

function ErrorBlock(props: {
  error: GiteeError
  onRetry: () => void
  onToken?: () => void
}): OrcaNode {
  return (
    <Stack gap="sm">
      <Callout tone="danger" icon="warning" title={errorTitle(props.error.code)}>
        <Text size="sm">{props.error.message}</Text>
      </Callout>
      <Row gap="xs">
        <Button icon="refresh" onPress={props.onRetry}>
          重试
        </Button>
        {props.onToken ? (
          <Button variant="ghost" onPress={props.onToken}>
            更换令牌
          </Button>
        ) : null}
      </Row>
    </Stack>
  )
}

function LoadingBlock(props: { text: string }): OrcaNode {
  return (
    <Row gap="sm" align="center">
      <Spinner label={props.text} labelHidden />
      <Text muted size="sm">
        {props.text}
      </Text>
    </Row>
  )
}

export default function Panel(): OrcaNode {
  const statusValue = read(status)
  const loaded = read(statusLoaded)
  const statusFailure = read(statusError)
  const currentPhase = read(phase)
  const currentError = read(error)
  const items = read(issues)
  const activeTab = read(tab)
  const meId = read(viewerId)
  const meLogin = read(viewerLogin)
  const isTruncated = read(truncated)
  const activeDetailNumber = read(detailNumber)
  const currentDetail = read(detail)
  const currentDetailPhase = read(detailPhase)
  const currentDetailError = read(detailError)
  const draftState = read(selectedState)
  const isSavingState = read(savingState)
  const saveStateMessage = read(stateSaveError)
  const memberList = read(members)
  const memberListPhase = read(membersPhase)
  const memberListError = read(membersError)
  const memberListTruncated = read(membersTruncated)
  const memberSearch = read(memberQuery)
  const isPickerOpen = read(pickerOpen)
  const isAssigning = read(assigning)
  const assignMessage = read(assignError)
  const assignInfo = read(assignNotice)
  const draft = read(tokenDraft)
  const isSaving = read(saving)
  const saveMessage = read(saveError)
  const editing = read(editingToken)
  const actionMessage = read(actionError)

  if (!loaded) {
    return (
      <Stack gap="md">
        <Heading level={2}>{STATUS_TITLE}</Heading>
        <LoadingBlock text="正在读取令牌状态…" />
      </Stack>
    )
  }

  if (statusFailure) {
    return (
      <Stack gap="md">
        <Heading level={2}>{STATUS_TITLE}</Heading>
        <ErrorBlock
          error={statusFailure}
          onRetry={() => {
            void loadStatus()
          }}
        />
      </Stack>
    )
  }

  if (!statusValue || !statusValue.configured || editing) {
    const protectionNote =
      statusValue?.protection === 'unavailable' ? (
        <Callout tone="warning" icon="warning" title="系统密钥环不可用">
          <Text size="sm">
            当前系统没有可用的加密密钥存储，Orca 无法保存令牌。请先启用系统密钥环后再试。
          </Text>
        </Callout>
      ) : null

    return (
      <Stack gap="md">
        <Heading level={2}>{STATUS_TITLE}</Heading>
        <EmptyState
          icon="layers"
          title="连接 Gitee 企业工作项"
          description="使用 Gitee 私人访问令牌，在本机读取指派给你的企业工作项。"
        />
        <Stack gap="xs">
          <Text weight="semibold" size="sm">
            获取令牌
          </Text>
          <Text muted size="xs">
            1. 打开 gitee.com，进入「设置 → 私人令牌」。
          </Text>
          <Text muted size="xs">
            2. 新建令牌，勾选 enterprises（企业）以及读取用户、工作项所需的权限。
          </Text>
          <Text muted size="xs">
            3. 复制令牌，粘贴到下方并保存。
          </Text>
          <Row>
            <Button
              variant="outline"
              size="sm"
              icon="open-external"
              onPress={() => {
                void openExternal(TOKEN_PAGE)
              }}
            >
              打开 Gitee 令牌设置
            </Button>
          </Row>
        </Stack>
        <Separator />
        <Field
          label="私人访问令牌"
          description="令牌只保存在 Orca 的加密密钥存储中，不会写入普通设置。"
        >
          <Input
            label="私人访问令牌"
            labelHidden
            type="password"
            placeholder="粘贴 Gitee 私人访问令牌"
            value={draft}
            disabled={isSaving}
            onChange={(value) => set(tokenDraft, value)}
            onSubmit={() => {
              void saveToken()
            }}
          />
        </Field>
        <Row gap="xs" wrap>
          <Button
            icon="check"
            disabled={!draft.trim() || isSaving}
            onPress={() => {
              void saveToken()
            }}
          >
            {isSaving ? '正在验证…' : '保存并连接'}
          </Button>
          {statusValue?.configured || editing ? (
            <Button
              variant="ghost"
              disabled={isSaving}
              onPress={() => {
                void clearToken()
              }}
            >
              清除令牌
            </Button>
          ) : null}
          {editing ? (
            <Button variant="ghost" disabled={isSaving} onPress={() => set(editingToken, false)}>
              取消
            </Button>
          ) : null}
        </Row>
        {saveMessage ? (
          <Callout tone="danger" icon="error" title="令牌保存失败">
            <Text size="sm">{saveMessage}</Text>
          </Callout>
        ) : null}
        {protectionNote}
        {actionMessage ? (
          <Text tone="danger" size="xs">
            {actionMessage}
          </Text>
        ) : null}
      </Stack>
    )
  }

  if (activeDetailNumber) {
    let detailContent: OrcaNode
    if (currentDetailPhase === 'loading' && !currentDetail) {
      detailContent = <LoadingBlock text="正在加载工作项详情…" />
    } else if (currentDetailPhase === 'error' && currentDetailError) {
      detailContent = (
        <ErrorBlock
          error={currentDetailError}
          onRetry={() => {
            void loadDetail(activeDetailNumber)
          }}
        />
      )
    } else if (currentDetail) {
      const responsible = responsibleFor(currentDetail.assignee, meId, meLogin)
      const lines = currentDetail.body.length > 0 ? currentDetail.body.split(/\r?\n/) : []
      const memberMatches = filterMembers(memberList, memberSearch)
      const currentAssigneeLogin = (currentDetail.assignee?.login ?? '').toLowerCase()
      detailContent = (
        <Stack gap="md">
          <Stack gap="xs">
            <Text muted size="xs">
              {currentDetail.number}
            </Text>
            <Heading level={2}>{currentDetail.title}</Heading>
          </Stack>
          <KeyValue
            label="工作项信息"
            items={[
              { label: '编号', value: currentDetail.number, code: true },
              { label: '项目', value: currentDetail.programName ?? '未关联项目' },
              { label: '责任人', value: responsible.label },
              {
                label: '计划时间',
                value: planLabel(currentDetail.planStartedAt, currentDetail.deadline)
              },
              { label: '状态', value: currentDetail.stateLabel }
            ]}
          />
          <Separator />
          <Stack gap="xs">
            <Text weight="semibold" size="sm">
              指派
            </Text>
            <Row gap="xs" wrap>
              <Button
                icon="agent"
                disabled={isAssigning}
                onPress={() => {
                  void assignIssue('')
                }}
              >
                {isAssigning ? '正在指派…' : '指派给我'}
              </Button>
              <Button
                variant="outline"
                icon="search"
                disabled={isAssigning}
                onPress={togglePicker}
              >
                {isPickerOpen ? '收起成员列表' : '指派给成员'}
              </Button>
            </Row>
            {assignInfo ? (
              <Text size="xs" tone="success">
                {assignInfo}
              </Text>
            ) : null}
            {isPickerOpen ? (
              <Stack gap="xs">
                <Input
                  label="搜索成员"
                  labelHidden
                  type="search"
                  placeholder="搜索成员姓名或登录名"
                  value={memberSearch}
                  disabled={isAssigning}
                  onChange={(value) => set(memberQuery, value)}
                />
                {memberListPhase === 'loading' ? (
                  <LoadingBlock text="正在加载企业成员…" />
                ) : memberListPhase === 'error' && memberListError ? (
                  <ErrorBlock
                    error={memberListError}
                    onRetry={() => {
                      void loadMembers()
                    }}
                  />
                ) : memberMatches.length === 0 ? (
                  <Text muted size="sm">
                    {memberList.length === 0 ? '企业没有可指派的成员。' : '没有匹配的成员。'}
                  </Text>
                ) : (
                  <Stack gap="xs">
                    <List label="企业成员">
                      {memberMatches.slice(0, MEMBER_RESULT_LIMIT).map((member) => (
                        <ListItem
                          key={member.login}
                          title={member.name}
                          description={member.login}
                          icon="agent"
                          current={member.login.toLowerCase() === currentAssigneeLogin}
                          disabled={isAssigning}
                          onPress={() => {
                            void assignIssue(member.login, member.name, member.id)
                          }}
                        />
                      ))}
                    </List>
                    {memberMatches.length > MEMBER_RESULT_LIMIT ? (
                      <Text muted size="xs">
                        仅显示前 {MEMBER_RESULT_LIMIT} 名匹配成员，请继续输入缩小范围。
                      </Text>
                    ) : null}
                    {memberListTruncated ? (
                      <Text muted size="xs">
                        企业成员过多，已加载的列表可能不完整。
                      </Text>
                    ) : null}
                  </Stack>
                )}
              </Stack>
            ) : null}
            {assignMessage ? (
              <Callout tone="danger" icon="error" title="指派失败">
                <Text size="sm">{assignMessage}</Text>
              </Callout>
            ) : null}
          </Stack>
          <Separator />
          <Stack gap="xs">
            <Text weight="semibold" size="sm">
              修改状态
            </Text>
            <Select
              label="状态"
              value={draftState}
              options={STATE_OPTIONS}
              disabled={isSavingState}
              onChange={(value) => set(selectedState, selectableState(value))}
            />
            <Row>
              <Button
                icon="check"
                disabled={isSavingState}
                onPress={() => {
                  void saveState()
                }}
              >
                {isSavingState ? '正在保存…' : '保存状态'}
              </Button>
            </Row>
            {saveStateMessage ? (
              <Callout tone="danger" icon="error" title="状态保存失败">
                <Text size="sm">{saveStateMessage}</Text>
              </Callout>
            ) : null}
          </Stack>
          <Separator />
          <Stack gap="xs">
            <Text weight="semibold" size="sm">
              描述
            </Text>
            {lines.length === 0 ? (
              <Text muted size="sm">
                暂无描述
              </Text>
            ) : (
              <Stack gap="none">
                {lines.map((line, index) => (
                  <Text key={index} size="sm">
                    {line || ' '}
                  </Text>
                ))}
              </Stack>
            )}
          </Stack>
        </Stack>
      )
    } else {
      detailContent = <LoadingBlock text="正在加载工作项详情…" />
    }

    return (
      <Stack gap="md">
        <Row justify="between" align="center">
          <Button variant="ghost" onPress={backToList}>
            返回列表
          </Button>
          <Button
            variant="outline"
            size="sm"
            icon="open-external"
            disabled={!currentDetail}
            onPress={() => {
              if (currentDetail) void openExternal(currentDetail.url)
            }}
          >
            在浏览器打开
          </Button>
        </Row>
        {detailContent}
      </Stack>
    )
  }

  let content: OrcaNode
  if (currentPhase === 'loading') {
    content = <LoadingBlock text="正在加载工作项…" />
  } else if (currentPhase === 'error' && currentError) {
    content = (
      <ErrorBlock
        error={currentError}
        onRetry={refresh}
        onToken={() => set(editingToken, true)}
      />
    )
  } else if (currentPhase === 'empty') {
    content = (
      <Stack gap="sm">
        <EmptyState
          icon={activeTab === 'closed' ? 'layers' : 'check'}
          title={emptyStateTitle(activeTab)}
          description={emptyStateDescription(activeTab, statusValue.enterprise, meLogin)}
        />
        <Row>
          <Button variant="outline" icon="refresh" onPress={refresh}>
            刷新
          </Button>
        </Row>
      </Stack>
    )
  } else {
    content = (
      <Stack gap="sm">
        <List label="Gitee 工作项">
          {items.map((issue) => {
            const updated = updatedAtMs(issue.updatedAt)
            const responsible = responsibleFor(issue.assignee, meId, meLogin)
            const planned = hasPlan(issue.planStartedAt, issue.deadline)
            return (
              <ListItem
                key={issue.id}
                title={issue.title}
                icon={issue.state === 'closed' ? 'check' : 'file-text'}
                onPress={() => openDetail(issue.number)}
              >
                <Stack gap="xs">
                  <Row gap="sm" align="center" wrap>
                    <Badge tone={stateTone(issue.state)}>{stateLabel(issue.state)}</Badge>
                    <Badge tone={priorityTone(issue.priority)}>{issue.priority || '—'}</Badge>
                    <Text muted size="xs">
                      {updated === null ? '更新时间未知' : '更新于 '}
                      {updated === null ? null : <RelativeTime at={updated} format="short" />}
                    </Text>
                    <Text
                      size="xs"
                      weight={responsible.kind === 'me' ? 'medium' : undefined}
                      tone={responsible.kind === 'me' ? 'accent' : undefined}
                      muted={responsible.kind === 'none'}
                    >
                      {responsible.label}
                    </Text>
                  </Row>
                  <Row gap="sm" align="center" wrap>
                    <Text muted={!issue.programName} size="xs">
                      项目 {issue.programName ?? '未关联项目'}
                    </Text>
                    <Text muted={!planned} size="xs">
                      计划 {planLabel(issue.planStartedAt, issue.deadline)}
                    </Text>
                  </Row>
                </Stack>
              </ListItem>
            )
          })}
        </List>
        <Text
          size="xs"
          tone={isTruncated ? 'warning' : undefined}
          muted={!isTruncated}
        >
          {isTruncated ? '仅显示前 500 条 · ' : ''}点击工作项查看详情
        </Text>
      </Stack>
    )
  }

  return (
    <Stack gap="md">
      <Row justify="between" align="start">
        <Stack gap="xs">
          <Heading level={2}>{STATUS_TITLE}</Heading>
          <Text muted size="xs">
            企业 {statusValue.enterprise}
            {meLogin ? ` · 用户 ${meLogin}` : ''}
          </Text>
        </Stack>
        <IconButton
          icon="refresh"
          label="刷新工作项"
          disabled={currentPhase === 'loading'}
          onPress={refresh}
        />
      </Row>
      <Tabs label="工作项状态" value={activeTab} onChange={changeTab}>
        <Tab value="open" label="未完成" icon="activity" />
        <Tab value="mine" label="我的任务" icon="agent" />
        <Tab value="closed" label="已完成" icon="check" />
      </Tabs>
      {actionMessage ? (
        <Callout tone="danger" icon="error" title="操作失败">
          <Text size="sm">{actionMessage}</Text>
        </Callout>
      ) : null}
      {content}
    </Stack>
  )
}
