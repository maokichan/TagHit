# serena-agent —— 本地 agent 语义检索 MCP

> 本文件管一件事：本仓的 Serena MCP 怎么配、怎么用、哪里交给接手的人。与守卫脚本无关，单列于此。

## 它是什么

Serena（Python 包 `serena-agent`）是跑在本机的 MCP 服务器，不是编辑器插件。它把语言服务器
（LSP：tsserver / vue）的语义能力包装成 MCP 工具，供 agent 调用：

- 符号总览与按名查找：给结构、签名、文档，不必整文件读入。
- 跨文件引用与实现查询：只回真实调用点与实现，不回注释与字符串里的同名文本。
- 按符号编辑：按符号边界替换、插入、改名，不整文件重写。
- 静态诊断：直接取 LSP 诊断，不必先跑构建。
- 记忆：跨会话知识落在仓内，随仓库走。

MCP（Model Context Protocol）是 agent 与外部工具的通用协议；Serena 以 stdio 子进程方式被客户端拉起。

## 本仓现状

- 仓内 `.serena/` 是 Serena 的项目配置与记忆目录；其项目配置随仓提交，语言服务器为
  本仓实际用到的 `typescript` + `vue`。缓存与本地覆盖文件由该目录自带的 gitignore 排除。
- 仓根 [`.vscode/mcp.json`](../.vscode/mcp.json) 登记了 MCP 条目，不含绝对路径，克隆后可直接使用。
- 运行器为 `uv`（`pip install uv` 提供 `uvx`）；Serena 版本钉在 PyPI 稳定版 `serena-agent==2.1.0`。

## 接上与使用

MCP 客户端之间不共享注册表：VS Code、opencode、Claude Code 各读自己的配置文件，**装了几个客户端就要
各自登记一次**，没有「装好服务器全家自动认领」。登记粒度是客户端而非仓库——配置不写死仓库路径时，
一份配置服务本机所有仓。

[`.vscode/mcp.json`](../.vscode/mcp.json) 的关键参数：

- `--project-from-cwd`：向上找 Serena 项目配置或 `.git` 激活当前仓。客户端不以仓根为 cwd 时改用 `--project` 指定仓根。
- `--context ide-assistant`：屏蔽 Serena 自带的文件读写/搜索/跑命令工具，避免与客户端能力重复。
- `--agent-interface tools`：暴露独立工具集；缺省为 REPL，只给一个 `serena_repl` 工具。
- `--open-web-dashboard false`：不自动弹面板；需要调用日志与统计时改 `true`，或打开 `http://127.0.0.1:24282/dashboard/`。

常用顺序：`get_symbols_overview` 看结构 → `find_symbol` 取签名与注释 → 动契约前 `find_referencing_symbols`
与 `find_implementations` 摸调用面 → `replace_symbol_body` / `insert_after_symbol` / `rename_symbol` 改代码 →
`get_diagnostics_for_file` 收诊断。跨会话结论用 `write_memory` 落到 `.serena/`，下次 `read_memory` 取回。

其他客户端（本仓未登记，命令供接用时使用）：

```powershell
# opencode：写入项目配置，加 --global 写入用户级
opencode mcp add serena -- uvx --from serena-agent==2.1.0 serena start-mcp-server --context ide-assistant --agent-interface tools --project-from-cwd --open-web-dashboard false

# Claude Code：Serena 自带 setup
uvx --from serena-agent==2.1.0 serena setup claude-code
```

## 成本与排障

- 冷启动：首个符号查询要等语言服务器起来，十几秒量级；`serena project index` 可预建索引摊掉。
- 内存：每个客户端各拉一套语言服务器进程；多客户端同时用可改单实例（`--transport streamable-http` 加端口），各客户端只写一行 URL。
- 工具报 `No language servers available` 即项目未激活，检查 cwd 或 `--project`。
- 升级：改配置里的版本号，无其他迁移步骤。

## 交接边界

本仓只验证过 VS Code。其余 harness（opencode / Claude Code / Codex 等）的登记与兼容性由接手的开发 agent
负责：模板见上文，验证口径为跑通 `get_symbols_overview` 与 `find_referencing_symbols` 两个调用。
