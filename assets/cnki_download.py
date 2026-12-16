"""Download CNKI (中国知网) full text: reuse the cnki-mcp persistent login profile,
click the PDF / CAJ download button on an article page, and save the file.

Run through uv so no manual environment is needed:

    uv run --no-project --python 3.12 --with cnki-mcp python cnki_download.py <URL> [--json]

Notes:
  - The browser must run headed: CNKI returns a blank page to headless Chromium.
  - One profile can only be used by one Chromium at a time. If the cnki-mcp MCP
    server has a browser open, call mcp__cnki__logout first and retry.
  - When not signed in, clicking download opens login.cnki.net. --wait-login N keeps
    the window open for N seconds so the user can sign in; the session is stored in
    the profile and reused afterwards.
  - Files are saved under ~/.cnki-mcp/downloads and named after the article title.
"""
import argparse
import json
import re
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

from cnki_mcp.core.config import get_profile_path, get_downloads_dir

SAFE = re.compile(r'[\\/:*?"<>|\r\n\t]+')
LOGIN_HOST = "login.cnki.net"

LOCK_HINT = (
    "cnki-mcp 的浏览器还占着 profile：先调用 mcp__cnki__logout（或关闭那个 Chromium），"
    "再重试下载。"
)


def safe_name(text: str, fallback: str = "article", limit: int = 90) -> str:
    s = SAFE.sub("_", text or "").strip(" ._")
    return (s[:limit] or fallback)


def download_one(ctx, url: str, prefer: str, wait_login: int, delay: float) -> dict:
    result: dict = {"url": url, "ok": False}
    captured: list = []
    login_pages: list = []

    def grab(dl) -> None:
        captured.append(dl)

    def on_page(pg) -> None:
        if LOGIN_HOST in (pg.url or ""):
            login_pages.append(pg)
        pg.on("download", grab)

    ctx.on("page", on_page)

    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    page.on("download", grab)

    try:
        page.goto(url, wait_until="domcontentloaded", timeout=45000)
    except Exception as exc:  # noqa: BLE001
        result.update(reason="goto-failed", detail=str(exc)[:200])
        return result

    page.wait_for_timeout(2500)
    result["title"] = (
        (page.title() or "").replace("- 中国知网", "").replace(" - 中国知网", "").strip()
    )
    if not result["title"]:
        result.update(reason="blank-page", detail="页面空白：链接过期或浏览器无头")
        return result

    order = ["#pdfDown", "#cajDown"] if prefer == "pdf" else ["#cajDown", "#pdfDown"]
    el, sel = None, None
    for s in order:
        cand = page.query_selector(s)
        if cand is not None:
            el, sel = cand, s
            break
    if el is None:
        result.update(reason="no-download-link", hint=(page.inner_text("body") or "")[:200])
        return result
    result["selector"] = sel

    el.click(force=True)
    page.wait_for_timeout(1200)

    # The login page can open as a new tab that needs a moment to navigate; poll for
    # it (or for the current tab moving to login) before deciding nobody is signing in.
    first_login = []
    login_deadline = time.time() + 15
    while time.time() < login_deadline and not captured:
        first_login = [pg for pg in ctx.pages if LOGIN_HOST in (pg.url or "")]
        if not first_login and LOGIN_HOST in (page.url or ""):
            first_login = [page]
        if first_login:
            break
        page.wait_for_timeout(500)

    if first_login and not captured:
        result["login_required"] = True
        # The login page opens as a background tab in the same window; bring it forward.
        try:
            first_login[-1].bring_to_front()
            first_login[-1].wait_for_timeout(400)
        except Exception:  # noqa: BLE001
            pass
        if wait_login > 0:
            result["waited_for_login"] = wait_login
            deadline = time.time() + wait_login
            while time.time() < deadline and not captured:
                page.wait_for_timeout(700)
                if page.is_closed():
                    break

            # After signing in the login tab usually does not bounce back to the download.
            if not captured:
                for pg in list(ctx.pages):
                    if LOGIN_HOST in (pg.url or ""):
                        try:
                            pg.close()
                        except Exception:  # noqa: BLE001
                            pass
                try:
                    if not page.is_closed():
                        page.bring_to_front()
                        page.wait_for_timeout(800)
                        again = page.query_selector(sel)
                        if again is not None:
                            again.click(force=True)
                except Exception:  # noqa: BLE001
                    pass
                retry_deadline = time.time() + 30
                while time.time() < retry_deadline and not captured:
                    if page.is_closed():
                        break
                    page.wait_for_timeout(700)

    if not captured:
        result.update(
            reason="login-required" if first_login else "no-download",
            hint=(page.inner_text("body") or "")[:160] if not page.is_closed() else "",
        )
        return result

    dl = captured[0]
    suggested = dl.suggested_filename or "article.pdf"
    suffix = Path(suggested).suffix or (".caj" if sel == "#cajDown" else ".pdf")
    base = safe_name(result["title"])
    target = get_downloads_dir() / (base + suffix)
    i = 2
    while target.exists():
        target = get_downloads_dir() / f"{base}({i}){suffix}"
        i += 1
    dl.save_as(str(target))
    result.update(ok=True, file=str(target), size=target.stat().st_size, filename=suggested)

    if delay:
        page.wait_for_timeout(int(delay * 1000))
    return result


def main() -> int:
    ap = argparse.ArgumentParser(description="Download CNKI full text via the cnki-mcp profile")
    ap.add_argument("urls", nargs="*")
    ap.add_argument("--url-file", default=None, help="每行一个详情页 URL 的文本文件")
    ap.add_argument("--prefer", choices=["pdf", "caj"], default="pdf")
    ap.add_argument("--wait-login", type=int, default=0, help="出现登录弹窗后最多等多少秒")
    ap.add_argument("--profile", default=None, help="cnki-mcp profile 名；默认用它的默认 profile")
    ap.add_argument("--delay", type=float, default=3.0)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    urls = list(args.urls)
    if args.url_file:
        urls += [
            line.strip()
            for line in Path(args.url_file).read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
    if not urls:
        ap.error("至少给一个 URL，或用 --url-file")

    profile_path = get_profile_path(args.profile)
    results = []

    with sync_playwright() as p:
        try:
            ctx = p.chromium.launch_persistent_context(
                user_data_dir=str(profile_path),
                headless=False,
                viewport={"width": 1280, "height": 900},
                accept_downloads=True,
            )
        except Exception as exc:  # noqa: BLE001
            message = str(exc)
            lower = message.lower()
            if "executable doesn't exist" in lower:
                reason = "chromium-missing"
                hint = "Playwright 的 Chromium 没装或版本变了：先调用 cnki_setup installBrowser=true，再重试下载。"
            elif "singleton" in lower or "user data" in lower:
                reason = "browser-launch-failed"
                hint = LOCK_HINT
            else:
                reason = "browser-launch-failed"
                hint = ""
            payload = {
                "ok": False,
                "reason": reason,
                "detail": message[:300],
                "hint": hint,
            }
            print(json.dumps(payload, ensure_ascii=False, indent=2))
            return 3
        try:
            for i, url in enumerate(urls):
                results.append(
                    download_one(
                        ctx, url, args.prefer, args.wait_login,
                        args.delay if i < len(urls) - 1 else 0,
                    )
                )
        finally:
            ctx.close()

    payload = results[0] if len(results) == 1 else results
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        for r in results:
            print(f"[{'OK' if r.get('ok') else 'FAIL'}] {r.get('title', r['url'])}")
            if r.get("ok"):
                print(f"        -> {r['file']} ({r['size']} bytes)")
            else:
                print(f"        reason={r.get('reason')} {r.get('detail', '')}")
    return 0 if all(r.get("ok") for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
