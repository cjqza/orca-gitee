# Gitee 工作台

Orca 右侧活动栏插件：读取指派给当前用户的 Gitee 企业工作项，并提供一个状态栏计数。

- 侧边栏面板（`src/panel.tsx`，Orca components TSX）。
- 插件自己的 Node worker（`src/worker.ts`，`trusted-worker`），调用 Gitee OpenAPI v5。
- 面板通过 `plugin.request` 调 worker；令牌只存入 Orca 的加密 secrets（`secrets:own`），
  不写入普通设置。

## 功能

- 未配置令牌时显示引导：在 gitee.com → 设置 → 私人令牌生成令牌，勾选
  **enterprises（企业）** 等读取用户、工作项所需的权限。
- 已配置时显示「未完成 / 已完成」两个列表；每项显示标题、优先级和更新时间。
- 点击工作项在系统浏览器打开对应的 e.gitee.com 页面。
- 加载中、接口错误、令牌失效都有可读状态；可重试或更换令牌。
- 状态栏项显示未完成工作项数量，刷新后通过 `statusBar.update` 更新。
- 只读：本插件不会创建、修改或关闭工作项，也不会登录任何网站。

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
- **Gitee 用户名**：留空时使用令牌所属用户（由 `GET /api/v5/user` 得到）；填写其他用户时，
  插件会拉取工作项列表后按该登录名在本地过滤。

## 获取私人访问令牌

1. 登录 [gitee.com](https://gitee.com)，打开「设置 → 私人令牌」
   （<https://gitee.com/profile/personal_access_tokens>）。
2. 新建令牌，勾选企业 / 工作项读取相关权限；至少需要访问当前用户和企业工作项。
3. 复制令牌，粘贴到面板的密码输入框并保存。

令牌保存在本机 Orca 的加密 secrets 文件中。若系统密钥环不可用，插件会拒绝保存，
而不是把令牌明文写入设置。插件不内置令牌、不读取浏览器 Cookie、不登录网站。

## 数据来源与归一化

worker 的调用顺序：

1. `GET https://gitee.com/api/v5/user`，得到当前用户数字 `id` 与 `login`。
2. `GET https://gitee.com/api/v5/enterprises/{enterprise}/issues`，参数只有
   `state=open|closed`、`per_page=50` 和 `assignee={当前用户 id}`。
   企业接口不接受 `sort` / `direction`，传了会返回 400 `sort does not have a valid value`；
   接口默认排序即可。
3. `assignee` 必须传数字用户 id；传 login 会返回 200 但静默过滤为空。若企业接口以
   HTTP 400/422 拒绝 `assignee` 参数，则去掉该参数重新请求，并在本地按 `assignee.login`
   过滤；配置的 Gitee 用户名不是令牌用户时也走本地过滤。接口响应不含负责人信息时不
   做本地过滤。
4. 归一化为 `{ id, title, state, priority, updatedAt, url }`。

优先级优先使用响应中的 `priority_human` / `issue_priority_detail.name`；缺失时回退到
数字 `priority`（0–4，显示为 `P0`–`P4`）。数字到 P 级别的精确含义未由官方文档确认，
建议企业接口返回 `priority_human` 时以它为准。

工作项对象没有 `ident` 字段；插件从 `html_url` 的 `issue_id` 查询参数、`url` 末尾或
`number` 解析 ident。打开的链接始终构造为
`https://e.gitee.com/{enterprise}/issues/table?issue={ident}`（没有 ident 时回退到
`https://e.gitee.com/{enterprise}/issues`），不使用未登录会 401 的 gitee.com dashboard 链接。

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
- 仅读取前 50 条工作项，不做分页；状态栏计数因此最多统计这 50 条。
- v5 企业工作项接口是只读的（列表 / 详情 / 更新）；本插件只做列表读取。
- 不同企业部署可能对 `assignee` 参数、权限范围和工作项 URL 的处理不同；遇到 403/404
  时请检查企业标识、令牌权限和当前用户是否属于该企业。
- 工作项详情 URL 的 e.gitee.com 路径并非官方公开文档的一部分；插件优先使用接口返回的
  e.gitee.com 链接，否则使用企业工作项列表地址。
