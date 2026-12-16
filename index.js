/**
 * dsh-cnki — CNKI (中国知网) tools for DeepSeek Harness.
 *
 * `cordis.patch.yml` mounts the upstream `cnki-mcp` MCP server (tools
 * `mcp__cnki__*`). This Host plugin adds two tools on top:
 *
 *   - `cnki_download` — save full-text PDF/CAJ files for CNKI detail-page URLs,
 *     reusing the login profile that cnki-mcp keeps in `~/.cnki-mcp`.
 *   - `cnki_setup` — check / install the Python prerequisites (uv, uvx, Playwright
 *     Chromium) that the MCP server and the downloader depend on.
 *
 * The downloader is run with `uv run --no-project --with cnki-mcp`, so a user with
 * `uv` on PATH needs no manual virtualenv: uv resolves a Python >= 3.11 and fetches
 * cnki-mcp (and playwright) on first use.
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url))
const DOWNLOAD_SCRIPT = path.join(PACKAGE_ROOT, 'assets', 'cnki_download.py')
const PYTHON_VERSION = '3.12'
const MAX_URLS_PER_CALL = 10
const DOWNLOAD_TIMEOUT_MS = 840_000

export const name = 'dsh-cnki'
export const inject = ['tools', 'systemPrompt']

/**
 * Spawn a process and collect its output.
 * @param {string} command
 * @param {string[]} args
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runProcess(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? 120_000
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error) })
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      stderr += `\n[timeout after ${Math.round(timeoutMs / 1000)}s]`
      finish(-2)
    }, timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      stderr += `\n${error.message}`
      finish(-1)
    })
    child.on('close', (code) => finish(code ?? -1))
  })
}

/** Directory where Playwright keeps downloaded browsers on this platform. */
function playwrightBrowsersDir() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright')
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
  return path.join(os.homedir(), '.cache', 'ms-playwright')
}

/** @returns {{ available: boolean, path: string | null }} */
function findChromium() {
  const dir = playwrightBrowsersDir()
  try {
    if (!existsSync(dir)) return { available: false, path: null }
    const hit = readdirSync(dir).find((entry) => entry.startsWith('chromium-'))
    return hit ? { available: true, path: path.join(dir, hit) } : { available: false, path: null }
  } catch {
    return { available: false, path: null }
  }
}

/**
 * Ask the uvx-provided playwright where its Chromium build should be, and check it
 * exists. A machine can hold an older chromium-* build that satisfies findChromium()
 * but not the playwright version cnki-mcp currently pins, so the directory listing
 * alone is not enough.
 */
async function probeChromium() {
  const probe = await runProcess(
    'uvx',
    ['--from', 'cnki-mcp', 'python', '-c',
      'import playwright.sync_api as a; p = a.sync_playwright().start(); print(p.chromium.executable_path); p.stop()'],
    { timeoutMs: 180_000 },
  )
  const line = (probe.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || ''
  if (probe.code === 0 && line) {
    return { available: existsSync(line), path: line }
  }
  return findChromium()
}

/** First line of a version banner, e.g. "uv 0.13.9 (…)". */
function firstLine(text) {
  return (text || '').trim().split(/\r?\n/)[0] || ''
}

/** Parse the downloader's stdout JSON; return null when it is not JSON. */
function parsePayload(stdout) {
  const text = (stdout || '').trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    const start = Math.min(...[text.indexOf('['), text.indexOf('{')].filter((i) => i >= 0))
    if (!Number.isFinite(start)) return null
    try {
      return JSON.parse(text.slice(start))
    } catch {
      return null
    }
  }
}

/** Keep only defined fields: tool output must be lossless JSON (no undefined). */
function pickDefined(object) {
  const out = {}
  for (const [key, value] of Object.entries(object)) {
    if (value !== undefined) out[key] = value
  }
  return out
}

/** Turn the downloader payload into a compact model-facing report. */
function formatDownload(value) {
  const lines = []
  for (const article of value.articles || []) {
    lines.push(`OK  ${article.title || article.url}`)
    lines.push(`    -> ${article.file} (${article.bytes} bytes, ${article.format})`)
  }
  for (const failure of value.failures || []) {
    lines.push(`FAIL ${failure.title || failure.url}`)
    lines.push(`    reason=${failure.reason}${failure.detail ? ` ${failure.detail}` : ''}`)
  }
  if (lines.length === 0) lines.push('No article was downloaded.')
  return lines.join('\n')
}

const DOWNLOAD_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', required: true },
    articles: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string', required: true },
          title: { type: 'string' },
          file: { type: 'string' },
          bytes: { type: 'number' },
          format: { type: 'string' },
        },
      },
    },
    failures: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string', required: true },
          title: { type: 'string' },
          reason: { type: 'string', required: true },
          detail: { type: 'string' },
        },
      },
    },
  },
}

export function apply(ctx, config = {}) {
  const pythonVersion = typeof config.pythonVersion === 'string' ? config.pythonVersion : PYTHON_VERSION

  ctx.systemPrompt.section({
    name: 'tool:cnki',
    order: 152,
    text:
      'CNKI (中国知网) access comes from two layers: the mcp__cnki__* tools search and read '
      + 'metadata (login, logout, easy-search, advanced-search, get-info-from-url, get-info-by-detail, '
      + 'search-issn, list-journal), and cnki_download saves full-text PDF/CAJ files. A search call that '
      + 'reports "please call login before using browser tools" means the MCP browser is not signed in: '
      + 'call mcp__cnki__login first. cnki_download needs exclusive use of the same browser profile, so '
      + 'call mcp__cnki__logout before it and mcp__cnki__login again before the next search. Full text '
      + 'requires the user\'s own CNKI/institution subscription; when a download fails, report the reason '
      + 'and stop instead of retrying in a loop.',
  })

  ctx.tools.register(defineTool({
    name: 'cnki_download',
    description:
      'Download full-text PDF or CAJ files for CNKI (中国知网) article detail URLs, reusing the CNKI login '
      + 'profile kept by cnki-mcp (~/.cnki-mcp). Call mcp__cnki__logout before it: the downloader needs '
      + 'exclusive use of that browser profile. Full text needs the user\'s own subscription; the tool '
      + 'reports a reason instead of retrying when CNKI refuses.',
    parameters: {
      urls: {
        type: 'array',
        required: true,
        items: { type: 'string' },
        description: 'CNKI article detail URLs (kns.cnki.net/kcms2/article/abstract?v=...), one per article. Up to 10 per call.',
      },
      prefer: {
        type: 'string',
        enum: ['pdf', 'caj'],
        description: 'Preferred format (default pdf). Falls back to the other when the page offers only one.',
      },
      waitLoginSeconds: {
        type: 'number',
        description: 'When CNKI asks for a login, keep the browser open this many seconds so the user can sign in, then retry once. Default 0.',
      },
      profile: {
        type: 'string',
        description: 'cnki-mcp profile name (default: the profile cnki-mcp configured as default).',
      },
    },
    output: {
      schema: DOWNLOAD_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: formatDownload(value) }],
    },
    timeoutMs: DOWNLOAD_TIMEOUT_MS + 60_000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const urls = Array.isArray(args.urls)
        ? args.urls.map((u) => String(u).trim()).filter(Boolean)
        : []
      if (urls.length === 0) throw new Error('cnki_download: urls must contain at least one CNKI article URL.')
      if (urls.length > MAX_URLS_PER_CALL) throw new Error(`cnki_download: at most ${MAX_URLS_PER_CALL} URLs per call.`)

      const cli = [
        'run',
        '--no-project',
        '--python',
        pythonVersion,
        '--with',
        'cnki-mcp',
        'python',
        DOWNLOAD_SCRIPT,
        '--json',
        '--prefer',
        args.prefer === 'caj' ? 'caj' : 'pdf',
        '--delay',
        '4',
      ]
      if (typeof args.waitLoginSeconds === 'number' && args.waitLoginSeconds > 0) {
        cli.push('--wait-login', String(Math.floor(args.waitLoginSeconds)))
      }
      if (typeof args.profile === 'string' && args.profile) {
        cli.push('--profile', args.profile)
      }
      cli.push(...urls)

      const result = await runProcess('uv', cli, { timeoutMs: DOWNLOAD_TIMEOUT_MS })
      const payload = parsePayload(result.stdout)

      if (!payload) {
        const detail = (result.stderr || result.stdout || 'no output').trim().slice(-800)
        return {
          ok: false,
          articles: [],
          failures: urls.map((url) => ({
            url,
            reason: result.code === -1 ? 'uv-not-found' : 'downloader-failed',
            detail,
          })),
        }
      }

      if (Array.isArray(payload)) {
        const articles = []
        const failures = []
        for (const item of payload) {
          if (item && item.ok) {
            articles.push(pickDefined({
              url: String(item.url),
              title: item.title ? String(item.title) : undefined,
              file: String(item.file),
              bytes: Number(item.size) || 0,
              format: item.selector === '#cajDown' ? 'caj' : 'pdf',
            }))
          } else if (item) {
            failures.push(pickDefined({
              url: String(item.url ?? ''),
              title: item.title ? String(item.title) : undefined,
              reason: String(item.reason ?? 'unknown'),
              detail: item.detail ? String(item.detail) : undefined,
            }))
          }
        }
        return { ok: failures.length === 0, articles, failures }
      }

      if (payload.ok === true) {
        return {
          ok: true,
          articles: [pickDefined({
            url: String(payload.url ?? urls[0]),
            title: payload.title ? String(payload.title) : undefined,
            file: String(payload.file),
            bytes: Number(payload.size) || 0,
            format: payload.selector === '#cajDown' ? 'caj' : 'pdf',
          })],
          failures: [],
        }
      }

      return {
        ok: false,
        articles: [],
        failures: urls.map((url) => pickDefined({
          url,
          title: payload.title ? String(payload.title) : undefined,
          reason: String(payload.reason ?? 'unknown'),
          detail: payload.hint ? String(payload.hint) : (payload.detail ? String(payload.detail) : undefined),
        })),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'cnki_setup',
    description:
      'Check what the CNKI plugin needs — uv, uvx, the Playwright Chromium build, and whether cnki-mcp is '
      + 'installed — and optionally install Chromium. Run it when mcp__cnki__* tools are missing or '
      + 'cnki_download fails to start.',
    parameters: {
      installBrowser: {
        type: 'boolean',
        description: 'Download the Playwright Chromium build when it is missing (about 200 MB). Default false.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ready: { type: 'boolean', required: true },
          uv: {
            type: 'object',
            additionalProperties: false,
            properties: {
              available: { type: 'boolean', required: true },
              version: { type: 'string' },
            },
          },
          uvx: {
            type: 'object',
            additionalProperties: false,
            properties: {
              available: { type: 'boolean', required: true },
              version: { type: 'string' },
            },
          },
          chromium: {
            type: 'object',
            additionalProperties: false,
            properties: {
              available: { type: 'boolean', required: true },
              path: { type: 'string' },
            },
          },
          install: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ran: { type: 'boolean', required: true },
              ok: { type: 'boolean' },
              detail: { type: 'string' },
            },
          },
          next: { type: 'string', required: true },
        },
      },
      render: (_args, value) => {
        const lines = [
          `ready: ${value.ready}`,
          `uv: ${value.uv.available ? value.uv.version || 'yes' : 'MISSING'}`,
          `uvx: ${value.uvx.available ? value.uvx.version || 'yes' : 'MISSING'}`,
          `chromium: ${value.chromium.available ? value.chromium.path : 'missing'}`,
        ]
        if (value.install?.ran) lines.push(`install: ${value.install.ok ? 'ok' : `failed — ${value.install.detail || ''}`}`)
        lines.push(`next: ${value.next}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    timeoutMs: DOWNLOAD_TIMEOUT_MS + 60_000,
    isConcurrencySafe: () => false,
    async execute(args) {
      const uv = await runProcess('uv', ['--version'], { timeoutMs: 20_000 })
      const uvx = await runProcess('uvx', ['--version'], { timeoutMs: 20_000 })
      let chromium = await probeChromium()

      const uvInfo = {
        available: uv.code === 0,
        ...(uv.code === 0 ? { version: firstLine(uv.stdout) } : {}),
      }
      const uvxInfo = {
        available: uvx.code === 0,
        ...(uvx.code === 0 ? { version: firstLine(uvx.stdout) } : {}),
      }

      let install
      if (args.installBrowser === true && !chromium.available) {
        const result = await runProcess(
          'uvx',
          ['--from', 'cnki-mcp', 'playwright', 'install', 'chromium'],
          { timeoutMs: DOWNLOAD_TIMEOUT_MS },
        )
        chromium = await probeChromium()
        install = {
          ran: true,
          ok: result.code === 0,
          detail: result.code === 0
            ? ''
            : (result.stderr || result.stdout || `exit ${result.code}`).trim().slice(-400),
        }
      }

      const ready = uvInfo.available && uvxInfo.available && chromium.available
      let next
      if (!uvInfo.available) {
        next = 'Install uv first: winget install --id=astral-sh.uv -e (Windows), or see https://docs.astral.sh/uv/. Then restart DSH.'
      } else if (!chromium.available) {
        next = 'Call cnki_setup with installBrowser: true to download Playwright Chromium (about 200 MB).'
      } else if (!ready) {
        next = 'uvx is unavailable: reinstall uv so that uv and uvx are both on PATH, then restart DSH.'
      } else {
        next = 'Ready. Call mcp__cnki__login to open the CNKI browser and sign in; then search with mcp__cnki__advanced-search or cnki_download.'
      }

      return {
        ready,
        uv: uvInfo,
        uvx: uvxInfo,
        chromium: chromium.available
          ? { available: true, path: chromium.path ?? '' }
          : { available: false },
        ...(install ? { install } : {}),
        next,
      }
    },
  }))
}
