# dsh-account-balance-rows

DeepSeek Harness（DSH）插件：把「设置 → 账号与余额」里的余额行改成**按已配置的模型提供商逐行显示**，并附带一个模型显示管理弹窗。

本插件基于 DSH 内置的账号设置页 `@deepseek-ai/dsh-client-ui-settings-account`（MIT，取自 DSH 0.2.2-rc.5）的本地副本修改，在 DSH NEXT 2.0.26-next / DSH 0.2.3-alpha.4 上使用；会接管同名设置页（插件行 id `ui-settings-account`）。

## 功能

- **多提供商余额**：按 `设置 → 模型` 里已配置凭据的提供商（`*_API_KEY` / `nativeAuth.env`）逐行显示余额；DeepSeek 账号登录后始终在列。支持 DeepSeek 账号、DeepSeek 官方 API、OpenAI（控制台 session key）、OpenRouter、SiliconFlow、Moonshot、Tokens Anywhere、Cephalon、本地端点等；查不到的显示 `—` 并给控制台链接。
- **Tokens Anywhere 合并行**：7 条 Tokens Anywhere 路由合并成一行余额，美元余额显示为 `$N ≈ ¥N`（汇率取 Tokens Anywhere 状态里的 `cnyRate`）；模型显示弹窗里 7 个标签也合并为一个 `Tokens Anywhere` 标签。
- **修复**：
  - DeepSeek 账号标签里的模型以前无法勾选（弹窗禁用了编辑）——现在可以勾选/取消，取消的模型从模型选择器里隐藏（本地隐藏列表，存 `localStorage`，不影响其他提供商的同名模型）；
  - 弹窗里 Tokens Anywhere 每个路由一个标签、且 Tokens Anywhere 合并行进不了弹窗——已合并并可用；
  - 手动添加、但不在模型探测目录里的模型（例如 `gpt-6.3-astra`）在弹窗里不显示——现在会与配置里的模型求并集，保存时保留。
- **模型显示弹窗排序**：按模型家族分组，家族内按能力档位 → 版本号 → 提供商顺序（DeepSeek 账号最优先，其次官方 API，再次知名聚合平台、Cephalon、混合模型）排序。例如 GPT：Astra > Sol > Terra；Claude：Fable > Opus > Sonnet > Haiku；DeepSeek：Pro > Flash。
- **统一命名**：模型显示弹窗和模型选择器里的模型名改为按模型 ID 生成的官方显示名（如 `gpt-6.3-astra` → `GPT-6.3 Astra`、`claude-fable-5-2` → `Claude Fable 5.2`、`deepseek-v4.1-flash` → `DeepSeek-V4.1-Flash`、`gemini-3.1-pro-preview` → `Gemini 3.1 Pro Preview`、`kimi-k3.1-pro-highspeed` → `Kimi K3.1 Pro Highspeed`），弹窗内鼠标悬停可看原始 ID / 提供商备注。
- **性能**：启动约 0.3 秒后预热余额缓存、约 0.8 秒后后台并行预取所有模型列表（含 Tokens Anywhere 7 条路由）；模型列表缓存 5 分钟（保存/设置变更时清除）；余额探测结果主机端缓存 5 分钟；客户端每 30 秒后台预热一次（刷新按钮仍会强制重新探测）。

## 安装

DSH Desktop：**设置 → 插件 → 添加插件**，填 `github:Herobrine-ZXY/dsh-account-balance-rows`（或本仓库本地目录），安装后重启 DSH。

安装后，插件行会以 `ui-settings-account` 插入，并替换内置账号设置页。升级 DSH 后若内置账号页大改，需重新基于新版本同步。

## 开发说明

- `lib/client.js` 和 `lib/index.js` 是实际运行的构建产物，包含本插件的全部改动（手工打补丁）。
- `src/` 是上游 DSH 0.2.2-rc.5 的源码参考，**不包含**本插件的改动。
- `tools/patch-client.mjs` 是早期用于同步上游新版本的补丁脚本参考，可能未覆盖后续所有改动。
- 余额探测用的 Key 只在 Host 侧读取；模型隐藏列表保存在浏览器 `localStorage`（`dsh-model-picker.hidden.v1`）。
- 旧的开发说明见 `docs/说明.md`（部分细节已过时，以本 README 为准）；上游 README 见 `docs/upstream-README.md` / `docs/upstream-README.zh.md`。

## 许可

MIT。Upstream portions © DeepSeek；`LICENSE` 保留原始版权声明。
