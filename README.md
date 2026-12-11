# Gitee 工作台

Orca 右侧活动栏插件：读取 Gitee 企业未完成工作项、分配给你的任务和已完成工作项，
在详情里修改状态或指派负责人，并提供一个状态栏计数。

- 侧边栏面板（`src/panel.tsx`，Orca components TSX）。
- 插件自己的 Node worker（`src/worker.ts`，`trusted-worker`），调用 Gitee OpenAPI v5。
- 面板通过 `plugin.request` 调 worker；令牌只存入 Orca 的加密 secrets（`secrets:own`），
  不写入普通设置。

## 给同事安装

这一节面向只使用插件、不参与插件开发的同事。

### 前置条件

- Orca 版本 >= 1.4.248（对应 `orca-plugin.json` 的 `engines.orca`）。
- Orca 的 Settings → Plugins 中插件系统已开启。
- 有企业 Gitee 账号，能访问 `https://e.gitee.com/whxunw`。其他企业把下文的
  「企业标识」改成自己的企业路径。
- 电脑能通过 HTTPS 访问 `gitee.com`；插件 worker 会直接请求 Gitee OpenAPI。

### 安装方式

仓库已发布到 GitHub，可以按下面的任一方式安装。当前版本号为 `0.3.1`，对应标签 `v0.3.1`。

#### 从本地文件夹安装

1. 向维护者要完整的 `orca-gitee` 文件夹（包含 `orca-plugin.json` 和 `src/`），
   放到本机任意位置，不要只复制 `src`。
2. 打开终端，执行：

   ```sh
   orca plugin install <插件目录路径>
   ```

   Windows 示例：

   ```sh
   orca plugin install C:\tools\orca-gitee
   ```

3. 第一次会以 `approval_required` 退出，并打印插件需要的权限和 `fingerprint`。
   本插件使用 `trusted-worker`，需要以 Node worker 访问 Gitee API，并申请：

   - `secrets:own`：读写本插件自己的加密令牌；
   - `settings:own`：读写本插件自己的设置；
   - `notifications:show`：弹出桌面通知，用于下班提醒；
   - `storage:own`：在插件自己的存储里记录当天是否已经提醒，避免重复弹出。

   它不会读取其他插件的 secrets、settings 或 storage。
4. 核对来源和权限后，带上同一个 fingerprint 重跑：

   ```sh
   orca plugin install C:\tools\orca-gitee --approve <fingerprint>
   ```

5. 安装成功后，在 Orca 右侧活动栏点击「Gitee 工作台」。

#### 从 Git 仓库安装

仓库已发布到 GitHub 和 Gitee：

- GitHub：<https://github.com/cjqza/orca-gitee>
- Gitee：<https://gitee.com/cenziang/orca-gitee>

两个地址都可以直接安装：

```sh
orca plugin install https://github.com/cjqza/orca-gitee
# 或
orca plugin install https://gitee.com/cenziang/orca-gitee
```

也可以固定到版本标签安装：`orca plugin install <仓库地址>@v0.3.1`。不写版本时，Orca 会
安装默认分支（`master`）的最新提交，并固定到该 commit；此时请确认该提交与 README 描述
一致。首次安装同样需要 `--approve <fingerprint>`。

### 获取并配置 Gitee 私人令牌

1. 登录 [gitee.com](https://gitee.com)，点右上角头像 → 设置 → 私人令牌，或直接打开
   <https://gitee.com/profile/personal_access_tokens>。
2. 点「生成新令牌」，勾选企业 / 工作项相关权限。只查看工作项需要读权限；如果要在面板里
   修改状态或指派负责人，还需要企业工作项的写权限，以及读取企业成员列表的权限。
3. 回到 Orca，打开右侧「Gitee 工作台」。第一次打开是引导页，把令牌粘贴到
   「私人访问令牌」，点「保存并连接」。
4. 企业标识默认 `whxunw`。如果所在企业不是这个，到
   Orca 设置 → 插件 → Gitee 工作台 → 企业标识，改成自己的企业路径标识。
5. 令牌只保存在本机 Orca 的加密 secrets 中（优先使用系统密钥环）。每个同事使用自己的
   令牌，不要共享，也不要把令牌提交到仓库或发到聊天里。

### 使用说明

- 三个视图：
  - **未完成**：责任人是自己或未指派的工作项；
  - **我的任务**：责任人只有自己的未完成工作项；
  - **已完成**：责任人是自己的已完成工作项。
- 每个列表项显示标题、状态、优先级、更新时间、责任人、关联项目和计划时间；责任人为
  自己显示「我」，未指派显示弱化的「未指派」，其他人显示姓名。
- 点击整行进入详情，可以查看编号、标题、项目、责任人、计划时间和描述（纯文本保留换行）。
- 详情内可把状态改为 待处理（open）、进行中（progressing）、已完成（closed）。保存中
  下拉框和按钮会禁用，失败会显示可读错误。
- 详情里的「指派」区可以把工作项指派给负责人：
  - 「指派给我」一键指派给当前令牌对应的用户；
  - 「指派给成员」展开可搜索的企业成员选择器，按姓名或登录名过滤，选中即指派。
  - 指派成功后重新读取详情，刷新当前列表和状态栏；操作中按钮和成员项会禁用，失败会显示
    可读错误。成员列表在 worker 内按企业缓存 5 分钟。
  - 指派给其他人后，该项不再属于「未指派或由我负责」，刷新后会从未完成视图里消失，这是
    预期行为。
- 详情右上角「在浏览器打开」会跳到 e.gitee.com 对应工作项。只有点击按钮才会打开浏览器。
- 状态栏「Gitee N」显示未完成视图的数量，刷新后更新。

### 下班提醒

- 默认在**工作日（周一至周五）17:30** 弹一条桌面通知，提醒确认当天的 Gitee 工作项进度，
  防止任务逾期。
- 打开 Orca 设置 → 插件 → Gitee 工作台，可以修改：
  - 「下班提醒」开关（默认开启）；
  - 「提醒时间」：24 小时制 `HH:MM`，按本机时区，例如 `17:30`；
  - 「提醒星期」：`1`=周一 … `7`=周日，逗号分隔，例如 `1,2,3,4,5`；留空表示每天。
- 提醒只在设定时间起的两小时窗口内触发，且同一自然日最多一次，避免电脑休眠或 Orca 关闭后
  深夜补弹；当天已经提醒过后再改设置，也不会重复提醒。
- 通知会尽量附带当前令牌用户的未完成工作项数量，以及其中计划时间（截止时间）已过期的数量；
  没有配置令牌或网络失败时，退化为不带动计数的提醒。
- 时间或星期格式非法时插件不会崩溃：当天跳过提醒，并在 worker 日志里给出警告。
- 提醒需要 `notifications:show`（弹通知）和 `storage:own`（记录当天是否已提醒）权限。从旧版本
  升级时审批指纹会变化，Orca 会拒绝更新并给出
  新的 `--approve` 命令，确认后继续，这是预期行为。
- 只有 Orca 正在运行且插件处于启用状态时才会提醒；Orca 关闭或插件停用期间不会补发。

### 更新与卸载

更新所有插件：

```sh
orca plugin update --all
```

更新会从版本 tag 或默认分支拉取新提交。如果新版本新增了权限（新的 capabilities、
execution 级别、命令、快捷键或面板），Orca 会拒绝更新并给出新的 `--approve` 命令，
确认后执行：

```sh
orca plugin update <plugin-key> --approve <fingerprint>
```

卸载：

```sh
orca plugin uninstall local.gitee-workbench
```

注意：用 `orca plugin dev load` 加载的开发目录不能用 uninstall 删除，应使用
`orca plugin dev unload <目录>`。卸载只删除本机插件文件、审批记录和主题选择，不影响
Gitee 上的工作项。

### 已知限制

- Orca 插件不能扩展左侧「任务」面板，只能使用右侧边栏面板；manifest 的
  `contributes.taskSources` 是保留字段，必须为空。
- 最多显示前 500 条（5 页 × 100）；第 5 页仍满时面板底部提示「仅显示前 500 条」。
- 公开 API 不支持新建企业工作项（`POST` 返回 405），新建仍需在 Gitee 网页里操作。
- Orca 大版本更新后如果插件接口有变化，可能需要更新插件版本；升级 Orca 后请先确认
  插件仍能正常加载。

## 开发

### 本地开发

```sh
orca plugin validate .
orca plugin check .
orca plugin test .
orca plugin dev load .          # 首次会要求批准，按输出提示带 --approve <指纹> 重跑
orca plugin dev reload .
```

`orca plugin dev load` 加载的是当前文件夹；改完代码后执行 `dev reload` 重新加载，也可以
用 `orca plugin dev watch .` 持续监听。开发加载和正常安装是两套记录。

### 验证

```sh
orca plugin validate . --json
orca plugin check . --json
orca plugin test .
orca plugin shot <plugin-key> --panel gitee-workbench
```

`orca plugin check` 的场景在 `src/panel.check.ts`，使用离线 mock 的 Gitee 响应，
不会访问真实接口。截图输出在 `.orca/shots/`（已被 `.gitignore` 忽略）。

### 数据来源与归一化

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

详情、改状态与指派：

- `GET /api/v5/enterprises/{enterprise}/issues/{number}` 读取详情；`body` 作为纯文本展示，
  `program.name`、`plan_started_at`、`deadline`、`issue_state_detail.title` 用于详情字段。
- `PATCH /api/v5/enterprises/{enterprise}/issues/{number}` 使用
  `application/x-www-form-urlencoded`，`access_token` 和 `state` 都放在请求体；插件只接受
  `open`、`progressing`、`closed` 三种状态，其他值直接拒绝且不发请求。
- 改状态的 PATCH 只带 `state`；保存中禁用状态下拉框和保存按钮，成功后重新读取详情并刷新
  当前列表。
- `GET /api/v5/enterprises/{enterprise}/members` 分页读取企业成员（`per_page=100`，
  最多 10 页 1000 人，短页即停止），归一化为 `{ id, login, name, avatarUrl }`，按 `login`
  去重。成员列表在 worker 内按企业缓存 5 分钟；缓存键不含令牌，保存或清除令牌时清空缓存。
- 指派同样使用上面的工作项 PATCH，表单只带 `assignee=<login>`（多个负责人用英文逗号分隔，
  本插件每次只写一个）。「指派给我」先用 `GET /api/v5/user` 取当前用户的 `login`，再把
  该登录名写入 `assignee`；选择成员时直接使用成员列表里的 `login`。
- 只发送 `assignee` 是有意为之：社区反馈省略 `title`、`repo` 等字段时曾出现标题被清空的
  情况，因此不发送空值字段。插件不提供「取消指派」。
- 指派成功后重新读取详情、刷新当前列表；如果当前不在「未完成」视图，再单独刷新状态栏
  计数。失败沿用结构化错误，保存中禁用重复点击。

网络或鉴权失败返回结构化错误 `{ code, message }`；Gitee 的 `{"messages":[...]}` 错误体
会拼进 `message`，方便直接看到接口说明。常见 code：

- `no_token`、`invalid_token`、`forbidden`、`not_found`
- `rate_limited`、`network_error`、`secrets_unavailable`、`api_error`

### 其他技术限制

- 面板不能直接访问网络，也不能 iframe 嵌入 e.gitee.com；所有联网都由 worker 完成。
- 除修改工作项状态与指派负责人外只读：不创建或删除工作项，也不会登录任何网站。指派目前
  只支持设置一个负责人，不支持取消指派或多负责人。
- 不同企业部署可能对 `assignee` 参数、权限范围和工作项 URL 的处理不同；遇到 403/404
  时请检查企业标识、令牌权限和当前用户是否属于该企业。
- 工作项详情 URL 的 e.gitee.com 路径并非官方公开文档的一部分；插件始终用解析出的
  ident 构造 `issues/table?issue=...`，无法解析 ident 时回退到企业工作项列表。
