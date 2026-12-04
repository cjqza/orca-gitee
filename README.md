# Gitee 工作台

Orca 右侧活动栏插件：读取 Gitee 企业未完成工作项、分配给你的任务和已完成工作项，
并提供一个状态栏计数。

- 侧边栏面板（`src/panel.tsx`，Orca components TSX）。
- 插件自己的 Node worker（`src/worker.ts`，`trusted-worker`），调用 Gitee OpenAPI v5。
- 面板通过 `plugin.request` 调 worker；令牌只存入 Orca 的加密 secrets（`secrets:own`），
  不写入普通设置。

## 功能

- 未配置令牌时显示引导：在 gitee.com → 设置 → 私人令牌生成令牌，勾选
  **enterprises（企业）** 等读取用户、工作项所需的权限。
- 已配置时显示三个视图：
  - **未完成**：`state=open` 中未指派或责任人是自己的工作项。
  - **我的任务**：责任人自己的未完成工作项。
  - **已完成**：责任人自己的已完成工作项。
- 每项显示标题、状态（待处理 / 进行中 / 已完成）、优先级、更新时间、责任人、关联项目和
  计划时间；责任人为自己显示「我」，未指派显示弱化的「未指派」，其他人显示姓名；
  未关联项目与未设计划也使用弱化样式。
- 点击整行在面板内打开详情：编号、标题、项目、责任人、计划时间、状态和描述（纯文本保留
  换行）；右上角「在浏览器打开」只在该按钮被点击时才调用 `shell.openExternal`。
- 详情中可把状态改为待处理（open）、进行中（progressing）或已完成（closed）；保存成功后
  刷新详情和列表，失败显示可读错误。
- 加载中、接口错误、令牌失效都有可读状态；可重试或更换令牌。
- 状态栏项显示「未完成」视图的工作项数量，刷新后通过 `statusBar.update` 更新。
- 最多读取 5 页（每页 100 条）；第 5 页仍满时面板底部提示「仅显示前 500 条」。
- 除修改工作项状态外只读：不创建或关闭工作项，也不会登录任何网站。

## 安装与开发

开发（文件夹插件）：

```sh
orca plugin validate .
orca plugin check .
orca plugin test .
orca plugin dev load .          # 首次会要求批准，按输出提示带 --approve <指纹> 重跑
```

安装：

```sh
orca plugin install .
# 首次同样会输出 approval_required 和指纹；确认访问范围后：
orca plugin install . --approve <指纹>
```

安装或开发加载后，在 Orca 右侧活动栏打开「Gitee 工作台」。在
「Orca 设置 → 插件 → Gitee 工作台」中可以修改：

- **企业标识**：默认 `whxunw`，即 `e.gitee.com/whxunw/...` 和
  `/api/v5/enterprises/whxunw/...` 中的企业路径。

## 获取私人访问令牌

1. 登录 [gitee.com](https://gitee.com)，打开「设置 → 私人令牌」
   （<https://gitee.com/profile/personal_access_tokens>）。
2. 新建令牌，勾选企业 / 工作项读取相关权限；如果需要在面板内修改状态，还需要企业工作项
   的写权限。
3. 复制令牌，粘贴到面板的密码输入框并保存。

令牌保存在本机 Orca 的加密 secrets 文件中。若系统密钥环不可用，插件会拒绝保存，
而不是把令牌明文写入设置。插件不内置令牌、不读取浏览器 Cookie、不登录网站。

## 数据来源与归一化

worker 的调用顺序：

1. `GET https://gitee.com/api/v5/user`，得到当前用户数字 `id` 与 `login`。
2. `GET https://gitee.com/api/v5/enterprises/{enterprise}/issues`，参数只有
   `state=open|closed`、`per_page=100`、`page=1..5`。企业接口不接受 `sort` / `direction`，
   传了会返回 400 `sort does not have a valid value`；接口默认排序即可。
3. 实测该企业的 `assignee` 查询参数不可靠（传数字 id 也会返回未指派项），因此所有视图都
   分页拉取后再本地过滤：
   - **未完成**：`state=open`，保留 `assignee` 为空或 `assignee.id` 等于当前用户 id 的项。
   - **我的任务**：`state=open`，只保留 `assignee.id` 等于当前用户 id 的项，不含未指派。
   - **已完成**：`state=closed`，只保留 `assignee.id` 等于当前用户 id 的项。
4. 每页 100 条，最多 5 页；第 5 页仍满 100 条时标记截断，面板显示「仅显示前 500 条」。
5. 归一化为
   `{ id, number, title, state, priority, updatedAt, url, assignee, programName, planStartedAt, deadline }`。
   列表行的项目取 `program.name`，计划时间取 `plan_started_at` 与 `deadline`。

优先级优先使用响应中的 `priority_human` / `issue_priority_detail.name`；缺失时回退到
数字 `priority`（0–4，显示为 `P0`–`P4`）。数字到 P 级别的精确含义未由官方文档确认，
建议企业接口返回 `priority_human` 时以它为准。

工作项对象没有 `ident` 字段；插件从 `html_url` 的 `issue_id` 查询参数、`url` 末尾或
`number` 解析 ident。打开的链接始终构造为
`https://e.gitee.com/{enterprise}/issues/table?issue={ident}`（没有 ident 时回退到
`https://e.gitee.com/{enterprise}/issues`），不使用未登录会 401 的 gitee.com dashboard 链接。

详情与改状态：

- `GET /api/v5/enterprises/{enterprise}/issues/{number}` 读取详情；`body` 作为纯文本展示，
  `program.name`、`plan_started_at`、`deadline`、`issue_state_detail.title` 用于详情字段。
- `PATCH /api/v5/enterprises/{enterprise}/issues/{number}` 使用
  `application/x-www-form-urlencoded`，`access_token` 和 `state` 都放在请求体；插件只接受
  `open`、`progressing`、`closed` 三种状态，其他值直接拒绝且不发请求。
- 保存中禁用状态下拉框和保存按钮；成功后重新读取详情并刷新当前列表。

网络或鉴权失败返回结构化错误 `{ code, message }`；Gitee 的 `{"messages":[...]}` 错误体
会拼进 `message`，方便直接看到接口说明。常见 code：

- `no_token`、`invalid_token`、`forbidden`、`not_found`
- `rate_limited`、`network_error`、`secrets_unavailable`、`api_error`

## 验证

```sh
orca plugin validate . --json
orca plugin check . --json
orca plugin test .
orca plugin shot <plugin-key> --panel gitee-workbench
```

`orca plugin check` 的场景在 `src/panel.check.ts`，使用离线 mock 的 Gitee 响应，
不会访问真实接口。截图输出在 `.orca/shots/`（已被 `.gitignore` 忽略）。

## 已知限制

- **不能进入 Orca 的「任务」面板**：manifest 的 `contributes.taskSources` 是保留字段，
  必须为空；本插件只能提供自己的侧边栏面板和状态栏项。
- 面板不能直接访问网络，也不能 iframe 嵌入 e.gitee.com；所有联网都由 worker 完成。
- 只读取前 5 页（每页 100 条，共 500 条）；更多工作项需要在 Gitee 中查看。
- v5 企业工作项接口是只读的（列表 / 详情 / 更新）；本插件只做列表读取。
- 不同企业部署可能对 `assignee` 参数、权限范围和工作项 URL 的处理不同；遇到 403/404
  时请检查企业标识、令牌权限和当前用户是否属于该企业。
- 工作项详情 URL 的 e.gitee.com 路径并非官方公开文档的一部分；插件始终用解析出的
  ident 构造 `issues/table?issue=...`，无法解析 ident 时回退到企业工作项列表。
