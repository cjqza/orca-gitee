// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

/** The Gitee API's state filter. */
export type IssueState = 'open' | 'closed'

/** A panel view. The public open view also includes work items with no assignee. */
export type IssueView = 'open' | 'mine' | 'closed'

export type GiteeErrorCode =
  | 'no_token'
  | 'invalid_token'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'network_error'
  | 'secrets_unavailable'
  | 'invalid_params'
  | 'unavailable'
  | 'api_error'
  | 'action_failed'

/** A failure the panel can show without guessing at a raw host error. */
export type GiteeError = {
  code: GiteeErrorCode
  message: string
}

export type IssueAssignee = {
  id: string
  login: string
  name: string
}

/** One enterprise work item, normalized for the panel. */
export type GiteeIssue = {
  id: string
  title: string
  state: string
  priority: string
  updatedAt: string
  url: string
  /** Null when the work item has no responsible user. */
  assignee: IssueAssignee | null
}

export type IssueListSuccess = {
  ok: true
  items: GiteeIssue[]
  fetchedAt: number
  enterprise: string
  /** The token user, used by the panel to render "我". */
  viewerId: string
  viewerLogin: string
  /** True when the fifth page was full, so more than 500 items may exist. */
  truncated: boolean
  /** True when the result was filtered in the worker rather than by the API. */
  filteredLocally: boolean
}

export type IssuesResult = IssueListSuccess | { ok: false; error: GiteeError }

export type TokenProtection = 'os-keyring' | 'unavailable'

export type StatusOutput = {
  configured: boolean
  enterprise: string
  protection: TokenProtection
}

export type SaveTokenResult =
  | { ok: true; status: StatusOutput }
  | { ok: false; error: GiteeError }

export type ClearTokenResult =
  | { ok: true; status: StatusOutput }
  | { ok: false; error: GiteeError }

declare module 'orca' {
  interface PluginRequests {
    /** Token presence and the enterprise the worker will use. */
    'gitee.status': { output: StatusOutput }
    /** Validates and stores the personal access token in the plugin's encrypted secrets. */
    'gitee.saveToken': { input: { token: string }; output: SaveTokenResult }
    /** Removes the stored token. */
    'gitee.clearToken': { output: ClearTokenResult }
    /** Fetches one view: public open, my open items, or my closed items. */
    'gitee.issues': { input: { view: IssueView }; output: IssuesResult }
  }
}
