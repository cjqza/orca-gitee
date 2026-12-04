// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { GiteeIssue, IssueView, IssuesResult } from './protocol'

const ALICE = { id: '17474504', login: 'alice', name: 'Alice' }
const BOB = { id: '900001', login: 'bob', name: 'Bob' }

const OPEN_ISSUES: GiteeIssue[] = [
  {
    id: 'I1',
    title: '未指派的工作项',
    state: 'open',
    priority: 'P0',
    updatedAt: '2026-12-03T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I1',
    assignee: null
  },
  {
    id: 'I2',
    title: '我的工作项',
    state: 'open',
    priority: 'P2',
    updatedAt: '2026-12-02T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I2',
    assignee: ALICE
  },
  {
    id: 'I3',
    title: '其他人的工作项',
    state: 'open',
    priority: 'P3',
    updatedAt: '2026-12-01T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I3',
    assignee: BOB
  }
]

const MINE_ISSUES: GiteeIssue[] = [
  {
    id: 'I2',
    title: '我的工作项',
    state: 'open',
    priority: 'P2',
    updatedAt: '2026-12-02T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I2',
    assignee: ALICE
  }
]

const CLOSED_ISSUES: GiteeIssue[] = [
  {
    id: 'I4',
    title: '已完成的工作项',
    state: 'closed',
    priority: 'P3',
    updatedAt: '2026-11-30T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I4',
    assignee: ALICE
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
    filteredLocally: view === 'open',
    ...overrides
  } as IssuesResult
}

test('guides an unconfigured user, saves a token, then shows assignees', async () => {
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
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('opens a work item in the browser only when pressed', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ view }) => listFor(view)
    },
    results: {
      'shell.openExternal': { opened: true }
    }
  })

  const view = await mount(panel, { host })
  // Loading alone must not open anything: shell.openExternal needs a user gesture.
  assert.deepEqual(host.callsOf('shell.openExternal'), [])

  await view.press({ text: /未指派的工作项/ })
  assert.deepEqual(host.callsOf('shell.openExternal'), [
    { url: 'https://e.gitee.com/whxunw/issues/table?issue=I1' }
  ])
  assert.deepEqual(view.refusals, [])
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
