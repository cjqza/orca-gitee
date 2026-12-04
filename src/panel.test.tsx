// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type {
  GiteeIssue,
  IssueAssignee,
  IssueDetail,
  IssueStateValue,
  IssueView,
  IssuesResult
} from './protocol'

const ALICE = { id: '17474504', login: 'alice', name: 'Alice' }
const BOB = { id: '900001', login: 'bob', name: 'Bob' }

const OPEN_ISSUES: GiteeIssue[] = [
  {
    id: 'I1',
    number: 'I1',
    title: '未指派的工作项',
    state: 'open',
    priority: 'P0',
    updatedAt: '2026-12-03T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I1',
    assignee: null,
    programName: '内容平台',
    planStartedAt: '2026-12-22',
    deadline: '2026-12-22'
  },
  {
    id: 'I2',
    number: 'I2',
    title: '我的工作项',
    state: 'progressing',
    priority: 'P2',
    updatedAt: '2026-12-02T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I2',
    assignee: ALICE,
    programName: null,
    planStartedAt: null,
    deadline: null
  },
  {
    id: 'I3',
    number: 'I3',
    title: '其他人的工作项',
    state: 'open',
    priority: 'P3',
    updatedAt: '2026-12-01T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I3',
    assignee: BOB,
    programName: '基础设施',
    planStartedAt: null,
    deadline: '2026-12-30'
  }
]

const MINE_ISSUES: GiteeIssue[] = [OPEN_ISSUES[1]]

const CLOSED_ISSUES: GiteeIssue[] = [
  {
    id: 'I4',
    number: 'I4',
    title: '已完成的工作项',
    state: 'closed',
    priority: 'P3',
    updatedAt: '2026-11-30T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I4',
    assignee: ALICE,
    programName: '工作台',
    planStartedAt: '2026-11-20',
    deadline: '2026-11-28'
  }
]

function configuredStatus() {
  return {
    configured: true,
    enterprise: 'whxunw',
    protection: 'os-keyring' as const
  }
}

function listFor(view: IssueView, overrides: Partial<IssuesResult> = {}): IssuesResult {
  const items =
    view === 'mine' ? MINE_ISSUES : view === 'closed' ? CLOSED_ISSUES : OPEN_ISSUES
  return {
    ok: true,
    items,
    fetchedAt: 1_765_000_000_000,
    enterprise: 'whxunw',
    viewerId: ALICE.id,
    viewerLogin: ALICE.login,
    truncated: false,
    filteredLocally: true,
    ...overrides
  } as IssuesResult
}

function stateLabel(state: IssueStateValue): string {
  if (state === 'progressing') return '进行中'
  if (state === 'closed') return '已完成'
  return '待处理'
}

function detailFor(
  number: string,
  state: IssueStateValue = 'open',
  overrides: Partial<IssueDetail> = {}
): IssueDetail {
  return {
    number,
    title: '未指派的工作项',
    state,
    stateLabel: stateLabel(state),
    programName: '内容平台',
    assignee: null,
    planStartedAt: '2026-12-22',
    deadline: '2026-12-22',
    body: '第一行\n第二行\n\n第四行',
    url: `https://e.gitee.com/whxunw/issues/table?issue=${number}`,
    ...overrides
  }
}

test('guides an unconfigured user, saves a token, then shows assignee, project and plan', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': {
        configured: false,
        enterprise: 'whxunw',
        protection: 'os-keyring'
      },
      'gitee.saveToken': ({ token }) =>
        token === 'test-token'
          ? { ok: true, status: configuredStatus() }
          : {
              ok: false,
              error: { code: 'invalid_token', message: '令牌无效或已过期。' }
            },
      'gitee.issues': ({ view }) => listFor(view)
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ label: '连接 Gitee 企业工作项' }))
  assert.ok(view.find({ text: '打开 Gitee 令牌设置' }))

  await view.type({ label: '私人访问令牌' }, 'test-token')
  await view.press({ text: '保存并连接' })

  assert.ok(view.find({ text: /未指派的工作项/ }))
  assert.ok(view.find({ text: /我的工作项/ }))
  assert.ok(view.find({ text: /其他人的工作项/ }))
  assert.ok(view.find({ text: '未指派' }))
  assert.ok(view.find({ text: '我' }))
  assert.ok(view.find({ text: 'Bob' }))
  assert.ok(view.find({ text: '待处理' }))
  assert.ok(view.find({ text: '进行中' }))
  assert.ok(view.find({ text: /项目 内容平台/ }))
  assert.ok(view.find({ text: /项目 未关联项目/ }))
  assert.ok(view.find({ text: /计划 12-22/ }))
  assert.ok(view.find({ text: /计划 未设计划/ }))
  assert.ok(view.find({ text: /计划 12-30/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('opens a detail view from the row and opens the browser only on press', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view),
      'gitee.issueDetail': ({ number }) => ({ ok: true, detail: detailFor(number) })
    },
    results: {
      'shell.openExternal': { opened: true }
    }
  })

  const view = await mount(panel, { host })
  // Loading alone must not open anything: shell.openExternal needs a user gesture.
  assert.deepEqual(host.callsOf('shell.openExternal'), [])

  await view.press({ text: /未指派的工作项/ })
  assert.ok(view.find({ text: /第一行/ }))
  assert.ok(view.find({ text: /第四行/ }))
  assert.ok(view.find({ text: '在浏览器打开' }))
  assert.ok(view.find({ text: '返回列表' }))

  await view.press({ text: '在浏览器打开' })
  assert.deepEqual(host.callsOf('shell.openExternal'), [
    { url: 'https://e.gitee.com/whxunw/issues/table?issue=I1' }
  ])

  await view.press({ text: '返回列表' })
  assert.ok(view.find({ text: /我的工作项/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('saves a new state, refreshes the detail and reloads the list', async () => {
  let currentState: IssueStateValue = 'open'
  let patchedState: string | null = null
  let listRequests = 0
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => {
        listRequests++
        return listFor(view)
      },
      'gitee.issueDetail': ({ number }) => ({
        ok: true,
        detail: detailFor(number, currentState, { body: '' })
      }),
      'gitee.setIssueState': ({ state }) => {
        patchedState = state
        currentState = state
        return { ok: true }
      }
    }
  })

  const view = await mount(panel, { host })
  await view.press({ text: /未指派的工作项/ })
  assert.ok(view.find({ text: '暂无描述' }))
  const before = listRequests

  await view.select({ label: '状态' }, 'closed')
  await view.press({ text: '保存状态' })

  assert.equal(patchedState, 'closed')
  assert.equal(view.valueOf({ label: '状态' }), 'closed')
  const infoItems = view.find({ type: 'KeyValue' })?.props.items as
    | readonly { label: string; value: unknown }[]
    | undefined
  assert.equal(infoItems?.find((item) => item.label === '状态')?.value, '已完成')
  assert.ok(listRequests > before)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a readable error when saving a state fails', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view),
      'gitee.issueDetail': ({ number }) => ({ ok: true, detail: detailFor(number) }),
      'gitee.setIssueState': {
        ok: false,
        error: { code: 'forbidden', message: '没有权限修改该工作项。' }
      }
    }
  })

  const view = await mount(panel, { host })
  await view.press({ text: /未指派的工作项/ })
  await view.press({ text: '保存状态' })

  assert.equal(view.find({ type: 'Callout' })?.props.title, '状态保存失败')
  assert.ok(view.find({ text: /没有权限修改该工作项/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a readable error when detail loading fails', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view),
      'gitee.issueDetail': {
        ok: false,
        error: { code: 'not_found', message: '找不到该企业或工作项。' }
      }
    }
  })

  const view = await mount(panel, { host })
  await view.press({ text: /未指派的工作项/ })

  assert.equal(view.find({ type: 'Callout' })?.props.title, '找不到企业或工作项')
  assert.ok(view.find({ text: '返回列表' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('renders the disabled saving state from persisted panel state', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view),
      'gitee.issueDetail': ({ number }) => ({ ok: true, detail: detailFor(number) })
    }
  })

  const view = await mount(panel, {
    host,
    persisted: { plugin: { 'gitee.detail': 'I1', 'gitee.saving': true } }
  })
  const savingButton = view.find({ text: '正在保存…' })
  assert.ok(savingButton)
  assert.equal(savingButton?.disabled, true)
  assert.equal(view.find({ label: '状态' })?.disabled, true)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('switches between the three views', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view)
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /未指派的工作项/ }))

  await view.select({ label: '工作项状态' }, 'mine')
  assert.ok(view.find({ text: /我的工作项/ }))
  assert.equal(view.find({ text: /未指派的工作项/ }), null)

  await view.select({ label: '工作项状态' }, 'closed')
  assert.ok(view.find({ text: /已完成的工作项/ }))
  assert.equal(view.find({ text: /我的工作项/ }), null)

  await view.select({ label: '工作项状态' }, 'open')
  assert.ok(view.find({ text: /未指派的工作项/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a view-specific empty state', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view, { items: [] })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ label: '没有未完成的工作项' }))

  await view.select({ label: '工作项状态' }, 'mine')
  assert.ok(view.find({ label: '没有分配给你的工作项' }))

  await view.select({ label: '工作项状态' }, 'closed')
  assert.ok(view.find({ label: '没有已完成的工作项' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the 500-item cap when the worker reports truncation', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view, { truncated: true })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /仅显示前 500 条/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('assigns the detail work item to me and refreshes detail and list', async () => {
  let currentAssignee: IssueAssignee | null = null
  let detailRequests = 0
  let listRequests = 0
  const assigned: { number: string; login: string }[] = []
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => {
        listRequests++
        return listFor(view)
      },
      'gitee.issueDetail': ({ number }) => {
        detailRequests++
        return {
          ok: true,
          detail: detailFor(number, 'open', { assignee: currentAssignee })
        }
      },
      'gitee.setAssignee': ({ number, login }) => {
        assigned.push({ number, login })
        currentAssignee = ALICE
        return { ok: true, assignee: ALICE }
      }
    }
  })

  const view = await mount(panel, { host })
  await view.press({ text: /未指派的工作项/ })
  const listsBefore = listRequests
  const detailsBefore = detailRequests

  await view.press({ text: '指派给我' })

  assert.deepEqual(assigned, [{ number: 'I1', login: '' }])
  assert.ok(view.find({ text: '已指派给 Alice。' }))
  const infoItems = view.find({ type: 'KeyValue' })?.props.items as
    | readonly { label: string; value: unknown }[]
    | undefined
  assert.equal(infoItems?.find((item) => item.label === '责任人')?.value, '我')
  assert.ok(listRequests > listsBefore)
  assert.ok(detailRequests > detailsBefore)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('opens the member picker, filters members and assigns to the chosen one', async () => {
  let currentAssignee: IssueAssignee | null = null
  const assigned: { number: string; login: string; name?: string; id?: string }[] = []
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view),
      'gitee.issueDetail': ({ number }) => ({
        ok: true,
        detail: detailFor(number, 'open', { assignee: currentAssignee })
      }),
      'gitee.members': {
        ok: true,
        members: [
          { id: ALICE.id, login: ALICE.login, name: ALICE.name, avatarUrl: null },
          { id: BOB.id, login: BOB.login, name: BOB.name, avatarUrl: null }
        ],
        fetchedAt: 1_765_000_000_000,
        cached: false,
        truncated: false
      },
      'gitee.setAssignee': (input) => {
        assigned.push(input)
        currentAssignee = BOB
        return { ok: true, assignee: BOB }
      }
    }
  })

  const view = await mount(panel, { host })
  await view.press({ text: /未指派的工作项/ })
  await view.press({ text: '指派给成员' })

  assert.ok(view.find({ text: /Alice/ }))
  assert.ok(view.find({ text: /Bob/ }))

  await view.type({ label: '搜索成员' }, 'bo')
  assert.ok(view.find({ text: /Bob/ }))
  assert.equal(view.find({ text: /Alice/ }), null)

  await view.press({ text: /Bob/ })

  assert.deepEqual(assigned, [
    { number: 'I1', login: 'bob', name: 'Bob', id: '900001' }
  ])
  assert.ok(view.find({ text: '已指派给 Bob。' }))
  const infoItems = view.find({ type: 'KeyValue' })?.props.items as
    | readonly { label: string; value: unknown }[]
    | undefined
  assert.equal(infoItems?.find((item) => item.label === '责任人')?.value, 'Bob')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows a readable error when assigning fails', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view),
      'gitee.issueDetail': ({ number }) => ({ ok: true, detail: detailFor(number) }),
      'gitee.setAssignee': {
        ok: false,
        error: { code: 'invalid_token', message: 'Gitee 令牌无效或已过期。' }
      }
    }
  })

  const view = await mount(panel, { host })
  await view.press({ text: /未指派的工作项/ })
  await view.press({ text: '指派给我' })

  assert.equal(view.find({ type: 'Callout' })?.props.title, '指派失败')
  assert.ok(view.find({ text: /Gitee 令牌无效或已过期/ }))
  // The failed assignment must not stay in a pending state.
  assert.equal(view.find({ text: '指派给我' })?.disabled, false)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a readable token failure and offers to replace the token', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': {
        ok: false,
        error: { code: 'invalid_token', message: 'Gitee 令牌无效或已过期。' }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.equal(view.find({ type: 'Callout' })?.props.title, '令牌无效或已过期')
  assert.ok(view.find({ text: /Gitee 令牌无效或已过期/ }))
  assert.ok(view.find({ text: '更换令牌' }))

  await view.press({ text: '更换令牌' })
  assert.ok(view.find({ label: '连接 Gitee 企业工作项' }))
  assert.ok(view.find({ text: '清除令牌' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
