// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

export type IssueState = 'open' | 'closed'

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

/** One enterprise work item, normalized for the panel. */
export type GiteeIssue = {
  id: string
  title: string
  state: string
  priority: string
  updatedAt: string
  url: string
}

export type IssueListSuccess = {
  ok: true
  items: GiteeIssue[]
  fetchedAt: number
  enterprise: string
  /** The Gitee user the list was filtered or queried by. */
  assignee: string
  /** True when the assignee query was refused and filtering happened locally. */
  filteredLocally: boolean
}

export type IssuesResult = IssueListSuccess | { ok: false; error: GiteeError }

export type TokenProtection = 'os-keyring' | 'unavailable'

export type StatusOutput = {
  configured: boolean
  /** The username setting, when the person filled it in. */
  username: string | null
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
    /** Token presence and the enterprise/username the worker will use. */
    'gitee.status': { output: StatusOutput }
    /** Validates and stores the personal access token in the plugin's encrypted secrets. */
    'gitee.saveToken': { input: { token: string }; output: SaveTokenResult }
    /** Removes the stored token. */
    'gitee.clearToken': { output: ClearTokenResult }
    /** Fetches the current user's enterprise work items in one state. */
    'gitee.issues': { input: { state: IssueState }; output: IssuesResult }
  }
}
