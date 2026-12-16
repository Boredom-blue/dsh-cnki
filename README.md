# dsh-cnki

[English](README.en.md) | 中文

把中国知网（CNKI）接进 DeepSeek Harness：检索文献、读题录与摘要、并按你自己的订阅下载全文 PDF/CAJ。

这个 bundle 通过 MCP 挂载上游的 [`cnki-mcp`](https://github.com/SepineTam/cnki-mcp)（检索、题录、期刊查询），
再补两个 Host 工具：

| 工具 | 作用 |
|---|---|
| `cnki_download` | 按知网详情页 URL 下载全文 PDF/CAJ，复用 cnki-mcp 保存的登录态。 |
| `cnki_setup` | 检查 `uv`、`uvx` 与 Playwright Chromium，必要时安装 Chromium。 |

MCP 那一层提供的工具名叫 `mcp__cnki__*`：`login`、`logout`、`easy-search`、`advanced-search`、
`get-info-from-url`、`get-info-by-detail`、`search-issn`、`list-journal`。

## 安装

从 GitHub 安装：

```sh
dsh plugin --profile web add github:Boredom-blue/dsh-cnki
```

或在 DSH 里打开 **插件 → 添加插件**，输入 `github:Boredom-blue/dsh-cnki`。

## 前置条件

- `PATH` 上有 [`uv`](https://docs.astral.sh/uv/)（`uvx` 随它一起装）。Windows：`winget install --id=astral-sh.uv -e`。
- 你的知网订阅能下载全文（校内 IP、机构账号或个人会员）。没有订阅也能检索、看摘要，但下载会被拒。
- 能访问知网。

首次使用：

1. 调 `cnki_setup`；缺 Chromium 就带 `installBrowser: true` 再调一次。
2. 调 `mcp__cnki__login`，在弹出的浏览器窗口里登录。
3. 用 `mcp__cnki__advanced-search` 检索，或用 `mcp__cnki__get-info-from-url` 读单篇。
4. 下载前先调 `mcp__cnki__logout`，再调 `cnki_download` 传详情页 URL。

## 为什么下载前要先 logout

cnki-mcp 的浏览器 profile 在 `~/.cnki-mcp/profiles/<name>`。Chromium 打开时会锁住 profile，
MCP 的浏览器还开着，下载脚本就起不来。`mcp__cnki__logout` 会关掉浏览器但不删 Cookie；
下次检索前再 `mcp__cnki__login` 即可。

## 限制

- 全文下载依赖你自己的知网订阅。知网拒绝时工具会返回原因并停手，不做绕过。
- `.caj` 是私有格式，需要 CAJViewer。部分文章点“CAJ 下载”实际给的是 PDF（文件头是 `%PDF`）。
- 知网有反爬风控，请串行请求；遇到验证码就停下来，在打开的浏览器窗口里手动完成。
- 下载必须 headed 运行：知网对无头浏览器返回空白页。
- Windows、macOS、Linux 都支持浏览器自动化；三者都需要 `uv` 和一个可见的浏览器会话。

## 致谢

检索、题录、期刊查询与登录来自 [`cnki-mcp`](https://github.com/SepineTam/cnki-mcp)（GPL-3.0），
运行时由 `uvx` 从 PyPI 安装。本插件与知网官方无关。`dsh-cnki` 包本身是 MIT。
