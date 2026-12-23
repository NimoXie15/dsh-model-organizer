# 开发笔记

面向维护这个插件的人；用户文档在 [README.md](./README.md)。

这里**不是 changelog**：版本历史看 git 提交和 tag。本文件只保留还会影响后续改动的机制、约束、踩坑和验证方式。

## 座位与官方模块

- **`ctx.inject([...])` 只要有一个服务不存在，回调就永远不执行**：不报错、不打日志。DSH 升级改名过一次：`settingsScope` → `configForms`（提供者仍是 `dsh-client-ui-settings`，`describe()` 返回同一个 mirror）。`apply()` 同时注入两个名字，用一次性标志保证只挂载一次。升级后座位消失，先 grep 新版 `dsh-client-ui-*` 里自己注入的服务名。
- **条目渲染时抛错 → 静默弃权，官方 UI 自动回填**；座位注册失败 → 该座位静默消失。因此每个座位注册都套 `guard`（失败只 warn），组件外套 `PanelBoundary`（把抛错变成页面红字）。
- **顶层 `inject` 必须列全座位 standardProps 会读的每个服务**（本插件：`locale, slots, sessions, remote, remote.session, remote.settings`）。少一个，渲染时抛 `cannot get property ... without inject` → 弃权。用 `remote.settings.mutate` 就必须声明 `remote.settings`。
- **`single` 座位同优先级已有注册会直接抛错**；不写 `priority` 时运行时会自动分配唯一优先级（后注册更低，渲染胜出）。只有显式写撞车的 `priority` 才会炸。

## 与官方 UI 的耦合

- **官方 CSS-module 类名靠运行时解析**：锚定只有该模块才有的类名，并用第二个类名校验；解析失败退回内置回退样式。**不要硬编码 hash**：已经见过 `_7KE1Ra → _wq12jW` 的变更；个别类名会被上游删掉，必须按类探测（如 `hasGroupSection`）。
- **官方菜单长期缺 `background`/`border-radius`**：不要依赖那条规则。运行时从 `document.body` 解析 `--dsw-specific-menu` 并补 `--dsw-radius-lg`；0.2.0 起该 token 是半透明，真正的磨砂来自 `MenuSurface` 原语：`color-mix(... 50%, transparent)` + `backdrop-filter: var(--dsw-menu-backdrop-filter, blur(28px) saturate(1.6))`。新浮层照同一配方（`S.floatPanel`、`S.pickCard`）。
- **所有浮层 `ReactDOM.createPortal` 到 `document.body`**：座位在设置页很深的子树里，`position: fixed` 会被困在堆叠上下文，被别的插件浮层盖住；调 z-index 没用。portal 必须作为根 div 的 React 子节点，否则合成事件不沿 React 树冒泡，菜单里的 ↑/↓ 收不到。
- **不要占用 `settings.models.provider-card`**：它是 keyed 座位，key 是供应商 namespace，已被 `@linxin666/dsh-client-ui-model-capabilities` 占用；同 key 注册会抛错，而对方 try/catch 吞掉，等于静默压制它。本插件只用 `settings.models.footer`（list 座位）。
- **行不要内联 `cursor`/`background`**：官方 sheet 的抓握光标和悬停高亮靠类名；内联样式优先级更高，会同时盖掉两个效果。状态标记只用不冲突的属性（当前行用 `box-shadow` 画左条）。需要自己的行样式时把布局也一起搬进规则，别只搬背景。
- **`providers` 是 record，键顺序由宿主规范化**：整体 `set` 和 `unset`+`set` 都改不了顺序，所以供应商顺序只能存 `localStorage`；模型顺序是数组，可以写进配置。
- **设置页卡片顺序用 CSS `order` 镜像**：卡片 DOM 里没有供应商标识，按 `rowName` 文本 ↔ `displayName` 匹配（同名会歧义）；观察器盯的是**容纳列表的区段容器**，因为列表会被 React 整体替换，另加 rAF + 300ms 兜底。未匹配的卡片（官方供应商、添加草稿）刻意钉在最前，不当成普通供应商。

## 接管官方「模型」页

- **同 id + 相对 priority**：注册一条 `id: "models"` 的 section；`priority = 官方条目优先级 − 1` 赢下这一格，`+ 1` 交还。导航读原始 `entries()`（不去重），内容用 `entriesOfSlot()`（同 id 取第一个），所以导航会多出我们那一格——它必须在两种状态下都隐藏。
- **隐藏必须是双向的**：React 可能把我们隐藏过的节点复用给官方行，一旦如此官方行永久消失。判断看 DOM 现状，不能只记“我之前藏过谁”；新冒出来的我们那格要重新藏。
- **默认页由插件配置决定**：注册 `plugins.bundle.config`（key = 包名），在 DSH「插件」页本插件的配置区提供一个复选框「默认显示官方模型界面」；偏好存 `localStorage`（键见下表），默认未勾选 = 我们接管。勾选后初始 `bridge.takeover = false`（优先级 `+1`，官方页赢）；设置面板关闭时按当前偏好恢复默认页，不要写死回接管。页内按钮仍只对这一次打开有效，不改偏好。
- **不做“打开设置就跳到模型页”**：默认是指这一行背后是哪一页，不是强制切分区。
- 页头的「官方模型页」就是 `setTakeover(false)`；官方页浮窗的「模型管理页」再切回。不依赖 DOM 导航。改动偏好后立即调 `setTakeover`，未挂载时下次 `mountModelsPage` 自己读取偏好。

## 数据模型与官方路由

- 页面数据来自 `configForms.describe()` 的同一个 mirror；写入走 `remote.settings.mutate`（`set`/`unset`，`providers.<route>.<field>`），密钥走 `remote.credentials`。
- 左栏 = `remote.llm.listConfigurableProviders()` 目录 ∪ `llm-pi-ai` 设置里的 `providers`。`declared === true` 是用户手工声明的自定义路由；`false` 是目录预设。写反过一次，预设那格就恒灰。
- **模型编辑必须保真**：`modelsFromDraft` / `officialModelsFromRows` 用原始模型对象作底，再改本页字段；pi-ai 的 `compat` 等隐藏字段不能丢。`context`/`maxTokens` 统一缩写成 K/M：整千/整百万优先十进制（`128000`→`128K`、`1000000`→`1M`），1024 / 1048576 的整数倍按二进制（`131072`→`128K`、`1048576`→`1M`），其余按二进制保留最多两位小数（`131064`→`127.99K`，绝不把 `131072` 舍入成 `131K`）。输入框解析仍沿用 DSH 的 `K=1000` / `M=1000000`；原文没改时用同一格式化比较并写回原整数（`131072` 仍存 `131072`，`131064` 仍存 `131064`），改过才用解析值。新建/拉取的行带原值（`contextValue`/`maxTokensValue`）以便同样保留。
- **pi-ai 输入模态是三态**：`vision` 为 `true` = 写 `["text","image"]`，`false` = 明确仅文本写 `["text"]`，`undefined` = 未声明/未报告，保存时删掉 `input` 交给 DSH 继承目录项或路由 `defaultInput`。已存模型用 `declaredVision(model.input)` 读取——缺省/空数组是继承，不是仅文本。自动获取先取 `discovered.inputModalities`；缺失时再用 `modelCatalog()` 各 group 的 `model.inputModalities` 按 model id 预填，仍查不到保持 `undefined`。picker 对未报告项标「图片能力未报告」，绝不把未知写成仅文本。官方路由 schema 的 `inputModalities` 缺省即 `["text"]`，仍是二态。
- **官方路由的地址在自己的 settings 命名空间**：`deepseek-official` → `settingsNs: "llm-deepseek"`、`settingsPath: []`；写的是命名空间**根**的 `baseURL`、`apiKeyEnv`、`models`，不是 `providers/`。模型 schema 用 `inputModalities`，编辑时保留本页不展示的字段（`systemPromptUpdate`、`imagePixelBudget`、`imageTargetBytes` 等）；**关闭图片输入时要删除后两者**，否则纯文本模型带图片限额会被 schema 拒绝。
- **`deepseek-account` 没有可写命名空间**：选中只显示只读说明；不要把它接进编辑器。
- **官方路由测速靠 host 半截**：`lib/index.js` 给 `llm-deepseek` 注册 model discovery，回调调用 `llm.listModels(provider)`（官方适配器自己的密钥检查；官方端点会请求 `/models`）；空列表转错误。客户端只调 `remote.llm.discoverModels(ns, { provider })`。
- **官方行的交互**：两行点击只选中；「官方」小按钮在右侧详情头（`official-open`）；行尾是模型数，不是箭头/按钮。选中只加 `box-shadow` 左条，字体保持原样（API 行正常、account 只读灰）。account 的弱化用文字颜色，不要用整行 `opacity`，否则指示条也被压暗。
- **自定义供应商只开放显示名**：`providers.<id>.displayName`，空值 `unset` 回退到 ID。路由 ID 是 key，也是会话 `modelSelection`、默认模型和 `apiKeyEnv` 派生引用的锚点；改 key 需要原子迁移、保留旧密钥引用，且无法自动更新已有会话/默认模型，所以 ID 仍在创建时确定。

## 本机偏好（localStorage）

| 键 | 内容 | 语义 |
| --- | --- | --- |
| `dsh-model-organizer.providerOrder` | 供应商 ID 数组 | 左栏/浮窗/菜单顺序；只影响显示 |
| `dsh-model-organizer.hiddenProviders` | `路由 → true` | 从本插件菜单移除该路由，配置不动 |
| `dsh-model-organizer.hiddenModels` | `路由/模型 → true` | 从本插件菜单移除该模型；**绝不隐藏当前选中项** |
| `dsh-model-organizer.effortByModel` | `路由/模型 → 等级` 或 `null` | 切走再切回恢复等级；`null` = 明确选过 Default；恢复前校验等级仍被声明 |
| `dsh-model-organizer.expandedGroups` | `路由 → true/false` | 显式折叠/展开；无记录时当前供应商默认展开；搜索强制全展开不写回 |
| `dsh-model-organizer.showOfficialByDefault` | `"true"` / `"false"` | 插件配置「默认显示官方模型界面」；缺省/不可读 = `false`（接管官方「模型」页，显示本插件页） |

隐藏列表过滤后为空时回退到完整列表（空菜单比不过滤更糟）。过滤逻辑 `visibleGroupsFor()` 是纯函数，通过 `module.exports.__test` 暴露给冒烟测试。

## 推理等级修复

- 会话把选择钉在 `model/selection`（投影 `modelSelection`：`next = pending ?? lastUsed`）。每轮请求按模型**当前**的 `efforts[].id` 校验，不在列表就抛 `UNSUPPORTED_REASONING_EFFORT`，不 clamp、不回退。改「值」下一轮生效；删「键」才会每轮失败。
- `createReasoningRepair()` 监听 `llm/models-updated` 和 `sessions.list.subscribe`，只扫**主视图**会话（`retainInfo(...).retainedBy.mainView > 0`）；读取 `projections.faceOf("modelSelection").next`，等级已不被声明支持时调用 `remote.session.selectModel({sessionId, provider, model})`（**不带 effort**），下一次发送回退模型默认等级。正在生成的那轮用已记录的 `request/header`，不受影响。
- 边界：后台会话等打开再修；`session/writer-held` 只 warn 并跳过（同键 4s 冷却）；仍被声明的等级不碰。官方 `selectModel` 会顺带保存默认模型选择，这是它的既有行为。

## UI 约定

- **控件必须 `boxSizing: "border-box"`**，否则 `width:100%` 加 padding/边框会顶出设置列。
- **不要用原生 `<select>`**：主题下白底浅字。协议选择用自绘 radio 分段按钮。
- **按钮悬停只能写在注入样式表里**：静态样式内联，内联赢过普通 `:hover`。悬停/按下/禁用三态用 `!important`，作用域 `:where(page/panel/弹窗 button)`；开关 `role="switch"` 排除，只加光环；关闭键悬停提亮图标。
- **弹窗焦点**：portal 在 `<body>` 末尾，Tab 必须由我们整段接管（document 捕获 + 手动步进 + 两端循环 + `focusin` 回拉）；只在边界 `preventDefault` 一定会漏。
- **拖拽**：行 `tabIndex:-1`，drop/dragend 时 `blur()`；不要给行画 `:focus-visible` 背景；`-webkit-user-drag:none` 加在行内容上；drop 会在行与容器各触发一次，需要加锁。
- **排序只改显示顺序**：`sourceKey` 用 provider 集合（排序后）而不是有序 ids，否则拖完会重置 `picked`、选中跳到第一行；提交时把新顺序写进 state 再落 `localStorage`（只写存储会让列表回弹，第二次拖拽和前一次状态不同步）。
- **primitive 组件是 `forwardRef` 对象**：`typeof X === "function"` 永远 false，判定用 `isComponent`。图标名只有 `IconXxxOutlineRegular/Medium`、`IconXxxFillRegular`，猜错会静默返回 null。
- **测试连接**：`remote.llm.discoverModels` 必须带 `baseURL`/`api`（目录外的路由缺地址会抛 `ships no catalog`），统一走 `discoveryRequest()`；点击同帧起转（`dsh-mo-act-busy` + `dsh-mo-spin`），`TEST_SPIN_MS = 450` 保证看得见；结论只换图标，不改按钮尺寸。

## 测试

`test/smoke.mjs` 是零依赖无头冒烟测试：桩 React（带真实 hook 槽位与一层组件解析）、桩 DOM、假宿主。

```sh
node test/smoke.mjs      # 或 npm test
```

覆盖：三个座位注册 + 插件配置槽位；设置页三态；拖拽/编辑真的写配置（含排序不重置选中、连续两次拖拽）；模型增删改走单次 `mutate`；空 ID 在写前被拒；密钥只走 `credentials.set`；模型字段/容量保真（隐藏 `compat`、未改的 `1048576` 不因显示舍入变 `1000000`、关闭图片时清图片限额）；输入模态三态（未报告保持继承且不写 `input`、目录已知项预填、显式仅文本才写 `["text"]`，含保存与新建提供商两条路径）；接管/交还优先级（含「默认显示官方模型界面」默认未勾选、切换、关闭恢复与全新激活）；官方 API Key 路由编辑 + host discovery；推理等级修复；本机偏好（顺序/隐藏/等级记忆/分组展开）；弹窗焦点与拖拽；显示名编辑；原生 select 深浅两套 option/optgroup 规则与注入样式无死类。

每条关键机制都做过「故意改坏 → 必须失败」的反向对照。座位渲染抛错会被静默弃权，这是提交前唯一能撞出这类错误的手段——改座位注册或页面结构后先跑它。

## 发版

```sh
npm version patch        # 或手改 package.json；npm 不允许覆盖已发布版本
git add -A
git commit -m "..."
git push origin main
git tag vX.Y.Z
git push origin vX.Y.Z
npm publish
```

- 先 `npm whoami`；401 说明 token 失效，重新登录或换 token。
- 需要带 **Bypass 2FA** 的 Granular Access Token；`npm config set //registry.npmjs.org/:_authToken=npm_xxx` 写用户级 `.npmrc`，不要进仓库。
- 发布后 `npm view` 可能短暂只显示旧版本（CDN 同步）；以 `npm publish` 成功输出为准，别改版本重发。
- 包名是宿主解析插件的文件系统坐标：改包名要同步 `cordis.patch.yml` 的 `insert.name` 和 `lib/client.js` 的 `__ModuleLoader__.load({ id })`；localStorage/locale 键是纯数据键，不要跟着改。
- 开发环境用 `link:`，不要用 `file:`（后者是打包快照，改仓库不生效）。客户端 bundle 有长缓存，改完 Ctrl+Shift+R。

## 已知的非插件告警：permission preset "auto"

与本插件无关（只写 `llm-pi-ai`）。现象：权限选择消失、工具通道报 `cannot get required service "sessionProjections" in inactive context`。

原因是一个循环：`dsh-permission-presets` 恢复 `permissions.preset = "auto"` 时要求 `autoAdmit`，而 `autoAdmit` 只由 `dsh-experimental-auto-review` 注册，后者又 `inject: ["permissionPresets"]`——同一轮永远不会自愈。

处置（缓存最稳，因为 UI 里改不了权限）：

1. 彻底退出 DSH（不是关窗口）；
2. 把 `<DSH_HOME>/storages/session_projcache/sessions/*.json` 里 `record.rows.permissions.val` 置 `null`，先备份 `.bak`；
3. 重开客户端。

真正要修的是 DSH：auto-review 不该 inject permissionPresets，或 pin 失败时降级。插件侧改不了。
