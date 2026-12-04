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

/** A status the panel may set through PATCH (the list GET uses open/closed only). */
export type IssueStateValue = 'open' | 'progressing' | 'closed'

/** One enterprise work item, normalized for the panel. */
export type GiteeIssue = {
  id: string
  /** The work item number used by the detail and update endpoints, e.g. IL0571. */
  number: string
  title: string
  state: string
  priority: string
  updatedAt: string
  url: string
  /** Null when the work item has no responsible user. */
  assignee: IssueAssignee | null
  programName: string | null
  planStartedAt: string | null
  deadline: string | null
}

export type IssueDetail = {
  number: string
  title: string
  state: string
  /** The state name Gitee reports, or a Chinese fallback. */
  stateLabel: string
  programName: string | null
  assignee: IssueAssignee | null
  planStartedAt: string | null
  deadline: string | null
  /** Plain text; empty when Gitee has no description. */
  body: string
  url: string
}

/** One member of the enterprise, as the assignee picker needs it. */
export type EnterpriseMember = {
  id: string
  /** Gitee login (the personal space address); this is what the assignee PATCH takes. */
  login: string
  name: string
  avatarUrl: string | null
}

export type DetailResult =
  | { ok: true; detail: IssueDetail }
  | { ok: false; error: GiteeError }

export type SaveStateResult = { ok: true } | { ok: false; error: GiteeError }

export type AssigneeSuccess = {
  ok: true
  /** The responsible user the PATCH was sent for. */
  assignee: IssueAssignee
}

export type SaveAssigneeResult = AssigneeSuccess | { ok: false; error: GiteeError }

export type MembersSuccess = {
  ok: true
  members: EnterpriseMember[]
  /** When the member list was fetched, in epoch milliseconds. */
  fetchedAt: number
  /** True when the worker answered from its five-minute cache. */
  cached: boolean
  /** True when the last member page was full, so the list may be incomplete. */
  truncated: boolean
}

export type MembersResult = MembersSuccess | { ok: false; error: GiteeError }

/** Refreshes the status bar count after an assignment made outside the open view. */
export type RefreshStatusResult = { ok: true }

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
    /** Fetches one work item's detail by its number (e.g. IL0571). */
    'gitee.issueDetail': { input: { number: string }; output: DetailResult }
    /** Sets one work item's state with a form-encoded PATCH. */
    'gitee.setIssueState': {
      input: { number: string; state: IssueStateValue }
      output: SaveStateResult
    }
    /** Lists the enterprise's members, paged in the worker and cached for five minutes. */
    'gitee.members': { input?: Record<string, never>; output: MembersResult }
    /**
     * Assigns one work item with a form-encoded PATCH that carries only `assignee`.
     * An empty `login` assigns to the token user; `name` and `id` are display hints.
     */
    'gitee.setAssignee': {
      input: { number: string; login: string; name?: string; id?: string }
      output: SaveAssigneeResult
    }
    /** Recounts the open view for the status bar after an assignment. */
    'gitee.refreshStatus': { input?: Record<string, never>; output: RefreshStatusResult }
  }
}
