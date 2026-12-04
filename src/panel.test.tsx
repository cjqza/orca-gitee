// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { GiteeIssue, IssuesResult } from './protocol'

const OPEN_ISSUES: GiteeIssue[] = [
  {
    id: 'I1',
    title: '升级 Gitee 工作台',
    state: 'open',
    priority: 'P0',
    updatedAt: '2026-12-03T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I1'
  },
  {
    id: 'I2',
    title: '补充接口错误提示',
    state: 'open',
    priority: 'P2',
    updatedAt: '2026-12-02T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I2'
  }
]

const CLOSED_ISSUES: GiteeIssue[] = [
  {
    id: 'I3',
    title: '初始化插件骨架',
    state: 'closed',
    priority: 'P3',
    updatedAt: '2026-11-30T08:00:00.000Z',
    url: 'https://e.gitee.com/whxunw/issues/table?issue=I3'
  }
]

function configuredStatus() {
  return {
    configured: true,
    username: null,
    enterprise: 'whxunw',
    protection: 'os-keyring' as const
  }
}

function listFor(state: 'open' | 'closed'): IssuesResult {
  return {
    ok: true,
    items: state === 'open' ? OPEN_ISSUES : CLOSED_ISSUES,
    fetchedAt: 1_765_000_000_000,
    enterprise: 'whxunw',
    assignee: 'alice',
    filteredLocally: false
  }
}

test('guides an unconfigured user, saves a token, then shows work items', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': {
        configured: false,
        username: null,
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
      'gitee.issues': ({ state }) => listFor(state)
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ label: '连接 Gitee 企业工作项' }))
  assert.ok(view.find({ text: '打开 Gitee 令牌设置' }))

  await view.type({ label: '私人访问令牌' }, 'test-token')
  await view.press({ text: '保存并连接' })

  assert.ok(view.find({ text: /升级 Gitee 工作台/ }))
  assert.ok(view.find({ text: /补充接口错误提示/ }))
  assert.ok(view.find({ text: /P0/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('opens a work item in the browser only when pressed', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ state }) => listFor(state)
    },
    results: {
      'shell.openExternal': { opened: true }
    }
  })

  const view = await mount(panel, { host })
  // Loading alone must not open anything: shell.openExternal needs a user gesture.
  assert.deepEqual(host.callsOf('shell.openExternal'), [])

  await view.press({ text: /升级 Gitee 工作台/ })
  assert.deepEqual(host.callsOf('shell.openExternal'), [
    { url: 'https://e.gitee.com/whxunw/issues/table?issue=I1' }
  ])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('switches between open and completed work items', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ state }) => listFor(state)
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /升级 Gitee 工作台/ }))

  await view.select({ label: '工作项状态' }, 'closed')

  assert.ok(view.find({ text: /初始化插件骨架/ }))
  assert.equal(view.find({ text: /升级 Gitee 工作台/ }), null)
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

test('shows an empty state when the assigned list is empty', async () => {
  const host = mockHost({
    requests: {
      'gitee.status': configuredStatus(),
      'gitee.issues': ({ state }) => ({
        ...listFor(state),
        items: []
      })
    }
  })

  const view = await mount(panel, { host })
  const empty = view.find({ label: '没有未完成的工作项' })
  assert.ok(empty)
  assert.match(String(empty?.props.description), /用户 alice 在企业 whxunw 下没有匹配的工作项/)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
