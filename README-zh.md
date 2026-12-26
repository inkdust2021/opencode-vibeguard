[English](README.md) | 中文

[![npm](https://img.shields.io/npm/v/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)
[![downloads](https://img.shields.io/npm/dm/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)
[![license](https://img.shields.io/github/license/inkdust2021/opencode-vibeguard)](LICENSE)
[![node](https://img.shields.io/node/v/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)

# opencode-vibeguard

灵感来源：[VibeGuard](https://github.com/inkdust2021/VibeGuard)。

![截图](./screenshot.png)

一个 OpenCode 插件：

- 在 **发送给 LLM 提供商之前**，将匹配到的敏感内容替换为占位符（上游永远看不到明文）
- 在本地显示中还原占位符（V1 也还原完成后的存储内容；实验性的 V2 仅还原显示）
- 在 **工具执行前**（例如 `bash` / `write` / `edit`）把占位符还原为真实值（本机执行拿到明文）

同时兼容 OpenCode **V1** 与 **V2**（见 [OpenCode V2 支持](#opencode-v2-支持)）。

说明：OpenCode 的工具调用在数据库里会记录“真实执行的参数/输出”。本插件会在每次请求前，对 **历史消息中的工具输入/输出** 也做一次脱敏，避免明文被带给上游。

占位符格式与 VibeGuard 保持一致：

- 前缀：`__VG_`
- 形如：`__VG_<CATEGORY>_<hash12>__` 或 `__VG_<CATEGORY>_<hash12>_<N>__`
- `hash12` 为 `HMAC-SHA256(会话内随机 secret, 原文)` 的 12 位十六进制小写截断（同一会话内稳定、对上游不可逆）

## 安装/使用（本地开发）

1. 把本插件目录放到你的项目里（例如 `./opencode-vibeguard/`）。
2. 在你的 OpenCode 配置里加载插件。

OpenCode V2 解析 **本地目录** 时会读取 `<dir>/server`（或 `<dir>/index`），
并忽略 `package.json` 的 `main`/`exports`，因此请把配置指向目录：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["file://./opencode-vibeguard"]
}
```

在 OpenCode V1 上可直接引用入口文件：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["file://./opencode-vibeguard/src/index.js"]
}
```

3. 在项目根目录放置 `vibeguard.config.json`（可从 `vibeguard.config.json.example` 复制）。

> 注意：为了避免“无配置默认就改写内容”的风险，如果找不到配置文件或 `enabled=false`，插件将变为 no-op。

## 安装/使用（npm）

在 `opencode.json` 中引用包名（首次使用时 OpenCode 会自动安装插件）：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-vibeguard"]
}
```

也可以锁定版本：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-vibeguard@0.1.0"]
}
```

可选：用 npm/pnpm/bun 手动安装（离线/可复现环境更方便）：

```bash
npm i -D opencode-vibeguard
# 或：pnpm add -D opencode-vibeguard
# 或：bun add -d opencode-vibeguard
```

如果你希望直接从项目本地的 `node_modules` 加载，可用 `file://` 路径：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["file://./node_modules/opencode-vibeguard/src/index.js"]
}
```

## OpenCode V2 支持

OpenCode V2（>= 2.0.x）通过模块的 **默认导出** 加载插件，且要求它是一个带 `id`
与 `setup`（或 `effect`）函数的对象。旧版本只导出了命名函数，因此 V2 每次启动都会
拒绝加载：

```
PluginModule.LoadError: Plugin must export a default definition with an id and
an effect or setup function. (cause: SchemaError(Missing key at ["default"]))
```

现在入口同时导出两者：

```js
// V2（默认导出——必须是对象；仅导出函数同样会被拒绝）
export default { id: "opencode-vibeguard", setup }

// V1（命名导出）
export const VibeGuardPrivacy = async (ctx) => { ... }
```

V2 适配层（`src/v2.js`）把现有脱敏引擎接到 V2 的 hook 上：

| 行为 | V1 hook | V2 hook |
| --- | --- | --- |
| 请求前脱敏 | `experimental.chat.messages.transform` | `session.hook("context")` |
| 工具执行前还原 | `tool.execute.before` | `tool.hook("execute.before")` |

### 实验性 V2 显示还原

需要 OpenCode 2.0.32 backport `137a6ad873`，包含同步 `markdown.registerPreprocessor`
和服务端可信的 `ctx.session.location`。缺少任一接口时仍显示占位符。该功能只转换渲染后的
Markdown，不修改数据库或模型请求；源代码视图、未知或不完整的占位符不会被还原。超过
65,536 字符的输入或结果不会被还原。流式更新按消息分片防抖；失败后延迟至后续渲染重试。

服务端对每次还原请求检查当前可信会话位置；会话不存在、不可用、已移动或位置不符时拒绝还原。
2.0.32 的 HTTP RPC 无法路由到工作区实例，因此不还原工作区会话。TUI 的公开会话位置不含
workspace ID，工作区请求可能到达基础实例，但服务端会拒绝还原。TUI 收到会话移动事件后
清除相关缓存；事件到达前已渲染的文本可能仍然可见。

RPC 只按会话还原指定文本，不提供映射表。但**服务器访问权限不是会话隔离边界**：
服务器认证可能未启用，即使启用，任何已认证客户端都可以用任意会话 ID 请求还原。
不要向不可信客户端暴露服务器。请求和响应可能包含明文，请使用可信的保密传输（本机或
安全加密隧道）；代理和客户端/服务端监控不得记录请求或响应正文。

映射只保存在服务端内存中，受配置的 TTL 和容量限制，重载或重启后消失。TUI 内存缓存
最多 64 条结果、最多保留 30 秒，插件卸载时清除；缓存过期后屏幕上的文本可能仍可见。
此功能不持久化映射或还原后的消息。详见 [英文说明](README.md#experimental-v2-display-restoration)。

## 配置文件

插件会按如下顺序寻找配置（命中第一个即使用）：

1. 环境变量 `OPENCODE_VIBEGUARD_CONFIG` 指定的路径
2. 当前项目根目录：`./vibeguard.config.json`
3. 项目 `.opencode` 目录：`./.opencode/vibeguard.config.json`
4. 全局配置目录：`~/.config/opencode/vibeguard.config.json`

配置结构示例见 `vibeguard.config.json.example`。

## 测试

```bash
cd opencode-vibeguard
npm test
```

## 调试

如果你怀疑插件没有加载或配置没命中，可开启调试输出（不会打印任何明文关键词，只打印配置路径与替换计数）：

```bash
OPENCODE_VIBEGUARD_DEBUG=1 opencode .
```

也可以在 `vibeguard.config.json` 中设置：

```json
{ "debug": true }
```

## 已知限制

- 流式输出时占位符可能暂时可见；还原需要完整且已知的占位符，V2 还需要异步 RPC 成功。
