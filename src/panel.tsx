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
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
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
  GiteeError,
  GiteeErrorCode,
  GiteeIssue,
  IssueView,
  StatusOutput
} from './protocol'

const TOKEN_PAGE = 'https://gitee.com/profile/personal_access_tokens'
const STATUS_TITLE = 'Gitee 工作台'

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
const tokenDraft = atom('')
const saving = atom(false)
const saveError = atom<string | null>(null)
const editingToken = atom(false)
const actionError = atom<string | null>(null)

/** Bumped for each list request so a slow answer cannot overwrite a newer one. */
let requestCounter = 0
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
      return '找不到企业'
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

function responsibleFor(issue: GiteeIssue, meId: string, meLogin: string): Responsible {
  const assignee = issue.assignee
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
      await loadIssues(read(tab))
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
            const responsible = responsibleFor(issue, meId, meLogin)
            return (
              <ListItem
                key={issue.id}
                title={issue.title}
                icon={issue.state === 'closed' ? 'check' : 'file-text'}
                onPress={() => {
                  void openExternal(issue.url)
                }}
              >
                <Row gap="sm" align="center" wrap>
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
              </ListItem>
            )
          })}
        </List>
        <Text
          size="xs"
          tone={isTruncated ? 'warning' : undefined}
          muted={!isTruncated}
        >
          {isTruncated ? '仅显示前 500 条 · ' : ''}点击工作项在浏览器中打开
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
        <Callout tone="danger" icon="error" title="无法打开链接">
          <Text size="sm">{actionMessage}</Text>
        </Callout>
      ) : null}
      {content}
    </Stack>
  )
}
