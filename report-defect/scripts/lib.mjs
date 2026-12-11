// Shared helpers for the report-defect scripts. Node 18+, no dependencies.
// Every network call here is a read: public JSON from posttrain.dev and the GitHub API.

import { execFileSync } from 'node:child_process'

export const OPEN_DEFECT_API = process.env.OPEN_DEFECT_API || 'https://posttrain.dev'
export const OPEN_DEFECT_REPO = 'delphik-ai/open-defect'
export const WATCH_MAP_URL = `https://raw.githubusercontent.com/${OPEN_DEFECT_REPO}/main/config/repo-watch-map.json`

export async function getJson(url, { timeoutMs = 20000, headers = {} } = {}) {
  const res = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'report-defect-skill', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await res.text()
  let body = null
  try { body = text ? JSON.parse(text) : null } catch { body = null }
  return { status: res.status, ok: res.ok, body, headers: res.headers }
}

// "τ²-Bench" -> ["tau2", "bench"]; used for loose name matching.
export function tokens(s) {
  return String(s ?? '')
    .replace(/τ/gi, 'tau')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}
export const compact = (s) => tokens(s).join('')

// "https://github.com/o/r/issues/1", "github.com/o/r", "o/r" -> "o/r"
export function parseRepo(s) {
  const str = String(s ?? '').trim()
  const m = str.match(/github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i)
  if (m) return `${m[1]}/${m[2].replace(/\.git$/i, '')}`
  const p = str.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/)
  return p ? `${p[1]}/${p[2]}` : null
}

// ---- GitHub: use the user's gh login when present (higher rate limits), else anonymous REST.

let ghState
export function ghStatus() {
  if (ghState) return ghState
  try {
    execFileSync('gh', ['--version'], { stdio: 'ignore' })
  } catch {
    ghState = { installed: false, authed: false }
    return ghState
  }
  try {
    execFileSync('gh', ['auth', 'status', '--hostname', 'github.com'], { stdio: 'ignore' })
    ghState = { installed: true, authed: true }
  } catch {
    ghState = { installed: true, authed: false }
  }
  return ghState
}

export function ghLogin() {
  if (!ghStatus().authed) return null
  try {
    return execFileSync('gh', ['api', 'user', '--jq', '.login'], { encoding: 'utf8' }).trim() || null
  } catch {
    return null
  }
}

// GET a GitHub REST path. Returns { status, body } and never throws.
export async function githubGet(path, params = {}) {
  if (ghStatus().authed) {
    const args = ['api', '-X', 'GET', path]
    for (const [k, v] of Object.entries(params)) args.push('-f', `${k}=${v}`)
    try {
      const out = execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 })
      return { status: 200, body: JSON.parse(out) }
    } catch (e) {
      const err = String(e.stderr || e.message || '')
      const status = Number(err.match(/HTTP (\d{3})/)?.[1]) || 0
      return { status, body: null, error: err.trim().split('\n')[0] }
    }
  }
  const qs = new URLSearchParams(params).toString()
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  try {
    const r = await getJson(`https://api.github.com/${path.replace(/^\//, '')}${qs ? `?${qs}` : ''}`, {
      headers: {
        accept: 'application/vnd.github+json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    })
    const limited = (r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0'
    return {
      status: r.status,
      body: r.ok ? r.body : null,
      error: r.ok ? undefined : limited ? 'GitHub rate limit reached (log in with `gh auth login`, or wait a minute)' : r.body?.message,
    }
  } catch (e) {
    return { status: 0, body: null, error: String(e.message || e) }
  }
}

// Whether a repository takes issues:
// { state: 'none' | 'open' | 'disabled' | 'archived' | 'missing' | 'blocked' | 'unknown' }
export async function issueTracker(repo) {
  if (!repo) return { state: 'none' }
  const r = await githubGet(`repos/${repo}`)
  if (r.status === 404) return { state: 'missing' }
  if (r.status === 451) return { state: 'blocked' }
  if (!r.body) return { state: 'unknown', error: r.error }
  if (r.body.archived) return { state: 'archived', fullName: r.body.full_name }
  if (!r.body.has_issues) return { state: 'disabled', fullName: r.body.full_name }
  return { state: 'open', fullName: r.body.full_name }
}

export function trackerText(t) {
  return {
    none: 'no GitHub repo listed',
    open: 'takes issues',
    disabled: 'issues are turned off',
    archived: 'archived (read-only)',
    missing: 'repo not found',
    blocked: 'GitHub blocks access to this repo',
    unknown: `could not check${t.error ? ` (${t.error})` : ''}`,
  }[t.state]
}

// Open Defect's public watch map: which GitHub repos it follows for each benchmark.
export async function watchedReposByBenchmark() {
  try {
    const r = await getJson(WATCH_MAP_URL)
    if (!r.ok || !r.body) return null
    const byName = new Map()
    for (const [repo, names] of Object.entries(r.body)) {
      for (const n of Array.isArray(names) ? names : []) {
        if (!byName.has(n)) byName.set(n, [])
        byName.get(n).push(repo)
      }
    }
    return byName
  } catch {
    return null
  }
}

export async function listBenchmarks() {
  const r = await getJson(`${OPEN_DEFECT_API}/api/benchmarks`)
  if (!r.ok || !Array.isArray(r.body)) {
    throw new Error(`Could not read ${OPEN_DEFECT_API}/api/benchmarks (HTTP ${r.status})`)
  }
  return r.body
}

export function argFlags(argv, { multi = [], bool = [] } = {}) {
  const out = { _: [] }
  for (const m of multi) out[m] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s)
      if (bool.includes(k)) { out[k] = true; continue }
      const v = inline ?? argv[++i]
      if (v === undefined) throw new Error(`--${k} needs a value`)
      if (multi.includes(k)) out[k].push(v)
      else out[k] = v
    } else {
      out._.push(a)
    }
  }
  return out
}

export const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}
