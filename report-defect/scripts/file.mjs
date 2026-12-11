#!/usr/bin/env node
// Check a drafted issue, show how it would be filed, and file it under the user's own GitHub account.
//
//   node file.mjs check   <issue.md>                 scan for secrets and private details, check the format
//   node file.mjs preview <issue.md>                 print the target, the gh command and the prefilled URL; files nothing
//   node file.mjs create  <issue.md> --confirmed     file it with `gh issue create` (only after the user said yes)
//                         [--allow-warnings]         the user has seen the privacy warnings and accepts them
//
// issue.md:
//   ---
//   repo: owner/repo
//   title: One-line title
//   benchmark: open-defect-name      (optional for upstream repos; used for the links printed at the end)
//   ---
//   Markdown body.
//
// For delphik-ai/open-defect the body uses the issue form's sections, in this order:
//   ### Benchmark / ### Tasks / ### What is wrong / ### Where / ### How to reproduce or evidence / ### Upstream link
// Benchmark and What is wrong are required.
//
// Nothing is sent anywhere except by `create`, which runs the user's own `gh` CLI.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OPEN_DEFECT_API, OPEN_DEFECT_REPO, argFlags, ghLogin, ghStatus, issueTracker, trackerText } from './lib.mjs'

// The issue form on delphik-ai/open-defect: template file and field ids (used to prefill the form URL).
const FORM_TEMPLATE = 'report-defect.yml'
const FORM_FIELDS = [
  { id: 'benchmark', label: 'Benchmark', required: true },
  { id: 'tasks', label: 'Tasks' },
  { id: 'problem', label: 'What is wrong', required: true },
  { id: 'location', label: 'Where' },
  { id: 'evidence', label: 'How to reproduce or evidence' },
  { id: 'upstream', label: 'Upstream link' },
]
const MAX_URL = 8000

let args
try {
  args = argFlags(process.argv.slice(2), { bool: ['confirmed', 'allow-warnings', 'help'] })
} catch (e) {
  console.error(e.message)
  process.exit(2)
}
const [cmd, file] = args._
if (!['check', 'preview', 'create'].includes(cmd) || !file || args.help) {
  console.error('Usage: node file.mjs check|preview|create <issue.md> [--confirmed] [--allow-warnings]')
  process.exit(2)
}

// ---- parse the draft

function parseDraft(text) {
  const m = text.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!m) return { error: 'The file must start with a --- block holding repo: and title:.' }
  const meta = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_]+):\s*(.*)$/)
    if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  return { meta, body: m[2].trim() }
}

function formSections(body) {
  const out = {}
  const parts = body.split(/^###[ \t]+/m).slice(1)
  for (const part of parts) {
    const nl = part.indexOf('\n')
    const head = (nl === -1 ? part : part.slice(0, nl)).trim()
    const field = FORM_FIELDS.find((f) => f.label.toLowerCase() === head.toLowerCase())
    if (field) out[field.id] = (nl === -1 ? '' : part.slice(nl + 1)).trim()
  }
  return out
}

// ---- privacy and secret scan

const BLOCK = [
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ['API key (sk-...)', /\bsk-[A-Za-z0-9_-]{20,}/g],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ['Hugging Face token', /\bhf_[A-Za-z0-9]{30,}\b/g],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['bearer token', /\b[Bb]earer\s+[A-Za-z0-9._~+/=-]{20,}/g],
  ['password in a URL', /\bhttps?:\/\/[^\s/:@]+:[^\s/@]+@/g],
]
const WARN = [
  ['secret-looking assignment', /\b(?:api[_-]?key|secret|token|passw(?:or)?d|access[_-]?key)\b["']?\s*[:=]\s*["']?[^\s"',;]{8,}/gi],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ['home directory path', /(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)/g],
  ['temp directory path', /\/(?:private\/)?var\/folders\/\S+/g],
  ['email address', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  ['private IP address', /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g],
]
const mask = (s) => (s.length <= 8 ? s : `${s.slice(0, 6)}…(${s.length} chars)`)

function scan(text) {
  const findings = []
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    for (const [level, rules] of [['block', BLOCK], ['warn', WARN]]) {
      for (const [kind, re] of rules) {
        for (const m of line.matchAll(re)) {
          if (kind === 'email address' && /noreply\.github\.com$|@example\.(com|org)$/i.test(m[0])) continue
          findings.push({ level, kind, line: i + 1, excerpt: level === 'block' || kind.startsWith('secret') || kind === 'JWT' ? mask(m[0]) : m[0] })
        }
      }
    }
  })
  return findings
}

// ---- checks

const raw = readFileSync(file, 'utf8')
const draft = parseDraft(raw)
const problems = []
if (draft.error) problems.push(draft.error)
const meta = draft.meta ?? {}
const body = draft.body ?? ''
const repo = meta.repo ?? ''
const title = meta.title ?? ''
if (!draft.error) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) problems.push('repo: must be owner/repo')
  if (!title) problems.push('title: is empty')
  if (title.length > 256) problems.push(`title: is ${title.length} characters; GitHub allows 256`)
  if (!body) problems.push('the body is empty')
  if (body.length > 65536) problems.push(`the body is ${body.length} characters; GitHub allows 65,536`)
}
const toOpenDefect = repo.toLowerCase() === OPEN_DEFECT_REPO
const sections = toOpenDefect ? formSections(body) : {}
if (toOpenDefect) {
  for (const f of FORM_FIELDS) {
    if (f.required && !sections[f.id]) problems.push(`the ${OPEN_DEFECT_REPO} form needs a "### ${f.label}" section with content`)
  }
}
const benchmark = meta.benchmark || sections.benchmark?.split(/\s/)[0] || ''
const findings = scan(`${title}\n${body}`)
const blocks = findings.filter((f) => f.level === 'block')
const warns = findings.filter((f) => f.level === 'warn')

function report() {
  console.log(`target: ${repo || '(missing)'}${toOpenDefect ? ' (Open Defect issue form)' : ''}`)
  console.log(`title: ${title || '(missing)'}`)
  console.log(`body: ${body.length} characters`)
  if (problems.length) {
    console.log('\nFormat problems:')
    for (const p of problems) console.log(`- ${p}`)
  }
  if (findings.length) {
    console.log('\nPrivacy and secret scan (line numbers count the title as line 1):')
    for (const f of findings) {
      console.log(`- ${f.level === 'block' ? 'REMOVE' : 'check'}: ${f.kind} on line ${f.line}: ${f.excerpt}`)
    }
    if (blocks.length) console.log('Remove every REMOVE item before filing. Revoke any real credential that was exposed.')
    if (warns.length) {
      console.log('Show each "check" item to the user. Keep it only if it is safe to publish (a path inside the task container is fine).')
    }
  } else {
    console.log('\nPrivacy and secret scan: nothing found. Still read the text once more yourself.')
  }
}

// ---- filing helpers

function bodyFile() {
  const p = join(tmpdir(), `report-defect-${createHash('sha256').update(raw).digest('hex').slice(0, 12)}.md`)
  writeFileSync(p, `${body}\n`)
  return p
}

const query = (params) =>
  Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v ?? '')}`).join('&')

function prefilledUrl() {
  const base = `https://github.com/${repo}/issues/new`
  const full = toOpenDefect
    ? `${base}?${query({ template: FORM_TEMPLATE, title, ...sections })}`
    : `${base}?${query({ title, body })}`
  if (full.length <= MAX_URL) return { url: full, truncated: false }
  const short = toOpenDefect
    ? `${base}?${query({ template: FORM_TEMPLATE, title, benchmark: sections.benchmark, tasks: sections.tasks })}`
    : `${base}?${query({ title })}`
  return { url: short, truncated: true }
}

const shellQuote = (s) => (/^[A-Za-z0-9_./:@-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)

function printFallback(path) {
  const { url, truncated } = prefilledUrl()
  console.log('Prefilled new-issue URL (the user opens it, reviews, and submits it on GitHub under their own account):')
  console.log(url)
  if (truncated) {
    console.log(`The full text is too long for a URL. The URL fills the title${toOpenDefect ? ', benchmark and tasks' : ''}; paste the rest from ${path}`)
  }
}

function printLinks(login) {
  console.log('')
  console.log('Open Defect:')
  if (login) console.log(`- reporter page: ${OPEN_DEFECT_API}/open-defect/reporters/${encodeURIComponent(login)}`)
  if (benchmark) console.log(`- benchmark page: ${OPEN_DEFECT_API}/benchmarks/${encodeURIComponent(benchmark)}`)
}

// ---- commands

if (cmd === 'check') {
  report()
  process.exit(problems.length || blocks.length ? 1 : 0)
}

report()
if (problems.length || blocks.length) {
  console.log('\nFix the items above first. Nothing was filed.')
  process.exit(1)
}

const tracker = await issueTracker(repo)
if (!['open', 'unknown'].includes(tracker.state)) {
  console.log(`\n${repo}: ${trackerText(tracker)}. File on ${OPEN_DEFECT_REPO} with its issue form instead. Nothing was filed.`)
  process.exit(1)
}

const gh = ghStatus()
const login = ghLogin()
const path = bodyFile()
const ghArgs = ['issue', 'create', '--repo', repo, '--title', title, '--body-file', path]

if (cmd === 'preview') {
  console.log('')
  console.log(`repo check: ${repo} ${trackerText(tracker)}`)
  console.log(`gh: ${!gh.installed ? 'not installed' : !gh.authed ? 'installed, not logged in' : `logged in as ${login ?? '(unknown login)'}`}`)
  console.log('')
  console.log('Command that `create --confirmed` will run (not run now):')
  console.log(['gh', ...ghArgs].map(shellQuote).join(' '))
  console.log('')
  printFallback(path)
  console.log('\nPreview only. Nothing was filed.')
  process.exit(0)
}

// create
if (!args.confirmed) {
  console.log('\nNot filed: pass --confirmed only after the user has read the final title, body and target and said to file it.')
  process.exit(1)
}
if (warns.length && !args['allow-warnings']) {
  console.log('\nNot filed: show the "check" items to the user. If they accept them, run again with --allow-warnings.')
  process.exit(1)
}
if (!gh.installed || !gh.authed) {
  console.log(`\ngh is ${gh.installed ? 'not logged in (run `gh auth login`)' : 'not installed'}, so nothing was filed.`)
  printFallback(path)
  printLinks(null)
  process.exit(3)
}
console.log(`\nFiling on ${repo} as ${login ?? 'the logged-in gh account'}...`)
let out
try {
  out = execFileSync('gh', ghArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
} catch (e) {
  console.log(`gh issue create failed: ${String(e.stderr || e.message).trim()}`)
  console.log('Nothing was filed.')
  printFallback(path)
  process.exit(1)
}
const issueUrl = out.trim().split('\n').filter((l) => /^https:\/\/github\.com\//.test(l)).pop() ?? out.trim()
console.log(`Filed: ${issueUrl}`)
printLinks(login)
