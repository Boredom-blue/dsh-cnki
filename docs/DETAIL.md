# CNKI 文献检索与下载

把中国知网（CNKI）接进 DSH：检索文献、读题录与摘要、按你自己的机构/账号订阅下载全文 PDF 或 CAJ。

## 它做了什么

- 通过 MCP 挂载上游的 [cnki-mcp](https://github.com/SepineTam/cnki-mcp)：开放 `mcp__cnki__login`、`logout`、`easy-search`、`advanced-search`、`get-info-from-url`、`get-info-by-detail`、`search-issn`、`list-journal`。
- 自带两个 Host 工具：`cnki_download`（按详情页 URL 下载全文 PDF/CAJ）、`cnki_setup`（检查 uv / uvx / Playwright Chromium，按需安装 Chromium）。

## 前置条件

1. 在 PATH 上有 `uv`（含 `uvx`）。Windows：`winget install --id=astral-sh.uv -e`；其他平台见 <https://docs.astral.sh/uv/>。
2. 首次使用调用一次 `cnki_setup`，缺失 Chromium 时让它安装（约 200 MB）。
3. 有能下载全文的知网订阅（校内 IP、机构账号或个人会员）。没有订阅也能检索和读摘要，但下载会被知网拒绝。

## 使用顺序

1. `mcp__cnki__login`：打开知网浏览器窗口，在窗口里完成登录；登录态存在 `~/.cnki-mcp` 的 profile 里，之后复用。
2. `mcp__cnki__advanced-search` / `mcp__cnki__get-info-from-url`：检索、读摘要、拿详情页 URL。
3. 下载前先 `mcp__cnki__logout`，再 `cnki_download(urls, prefer: "pdf")`；之后需要检索时再 `mcp__cnki__login`。
   同一 profile 同时只能被一个 Chromium 使用，所以下载需要独占。
4. 文件保存在 `~/.cnki-mcp/downloads/`，文件名取文章标题。

## 限制

- 全文下载要求用户自己的知网订阅；工具在知网拒绝时返回原因，不会重试或绕过。
- `.caj` 是知网私有格式，需要 CAJViewer 打开；部分文章的“CAJ 下载”实际给的是 PDF（文件头是 `%PDF`）。
- CNKI 有反爬风控，请控制频率、不要批量并发；遇到验证码请停下来，在打开的浏览器窗口里手动完成。
- 上游 cnki-mcp 只做检索和题录，不提供全文下载；下载由本插件附带的 Python 脚本完成。

---

English: see the repository README.
