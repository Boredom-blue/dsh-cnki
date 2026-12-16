# dsh-cnki

English | [中文](README.md)

CNKI (中国知网) literature search and full-text download for DeepSeek Harness.

The bundle mounts the upstream [`cnki-mcp`](https://github.com/SepineTam/cnki-mcp) MCP
server (search, metadata, journal lookup) and adds two Host tools:

| Tool | What it does |
|---|---|
| `cnki_download` | Download full-text PDF/CAJ for CNKI article detail URLs, reusing the login profile stored by cnki-mcp. |
| `cnki_setup` | Check `uv`, `uvx`, and the Playwright Chromium build; optionally install Chromium. |

The MCP server contributes tools named `mcp__cnki__*`: `login`, `logout`,
`easy-search`, `advanced-search`, `get-info-from-url`, `get-info-by-detail`,
`search-issn`, `list-journal`.

## Install

From GitHub:

```sh
dsh plugin --profile web add github:Boredom-blue/dsh-cnki
```

Or in the DSH app: **Plugins → Add plugin** and enter `github:Boredom-blue/dsh-cnki`.

## Requirements

- [`uv`](https://docs.astral.sh/uv/) on `PATH` (`uvx` ships with it). Windows: `winget install --id=astral-sh.uv -e`.
- A CNKI subscription that can download full text (campus IP, institutional account, or personal membership). Search and abstracts work without one; downloads do not.
- Network access to CNKI. China mainland networks normally reach it directly.

First run:

1. Call `cnki_setup`. If Chromium is missing, call it again with `installBrowser: true`.
2. Call `mcp__cnki__login` and sign in in the browser window that opens.
3. Search with `mcp__cnki__advanced-search`, or read one article with `mcp__cnki__get-info-from-url`.
4. Before downloading, call `mcp__cnki__logout`, then `cnki_download` with the detail-page URLs.

## Why logout before downloading

cnki-mcp keeps a persistent Chromium profile under `~/.cnki-mcp/profiles/<name>`. Chromium
locks a profile while it is open, so the downloader cannot use it while the MCP server's
browser is running. `mcp__cnki__logout` closes that browser without deleting cookies; call
`mcp__cnki__login` again before the next search.

## Limitations

- Full text requires the user's own CNKI subscription. When CNKI refuses, the tool reports
  the reason and stops; it does not bypass access control.
- `.caj` is a proprietary format that needs CAJViewer. Some articles whose page shows
  "CAJ 下载" actually deliver a PDF (the file starts with `%PDF`).
- CNKI has anti-scraping protections. Keep requests sequential; when a CAPTCHA appears, stop
  and complete it in the browser window.
- The downloader runs headed because CNKI returns a blank page to headless Chromium.
- Windows, macOS, and Linux are supported for the browser automation; `uv` and a headed
  browser session are required on all three.

## Credits

Search, metadata, journal lookup, and login are provided by
[cnki-mcp](https://github.com/SepineTam/cnki-mcp) (GPL-3.0), installed from PyPI at runtime
with `uvx`. This plugin is not affiliated with CNKI. The `dsh-cnki` package itself is MIT.
