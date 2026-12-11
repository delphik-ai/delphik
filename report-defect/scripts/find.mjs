#!/usr/bin/env node
// Find a benchmark in Open Defect's list and say where an issue about it should go.
//
//   node find.mjs <words | owner/repo | GitHub URL> [--limit 5] [--json]
//
// Prints only the top matches: Open Defect name (slug), display name, GitHub repo, whether that
// repo takes issues, which repos Open Defect follows for the benchmark, and whether Open Defect
// has audited it. Reads https://posttrain.dev/api/benchmarks, the public watch map and the GitHub API.

import {
  OPEN_DEFECT_API, OPEN_DEFECT_REPO, argFlags, compact, issueTracker, listBenchmarks, parseRepo, tokens,
  trackerText, watchedReposByBenchmark,
} from './lib.mjs'

let args
try {
  args = argFlags(process.argv.slice(2), { bool: ['json', 'help'] })
} catch (e) {
  console.error(e.message)
  process.exit(2)
}
const query = args._.join(' ').trim()
if (!query || args.help) {
  console.error('Usage: node find.mjs <benchmark name, owner/repo or GitHub URL> [--limit 5] [--json]')
  process.exit(2)
}
const limit = Math.max(1, Math.min(20, Number(args.limit) || 5))

const [benchmarks, watched] = await Promise.all([listBenchmarks(), watchedReposByBenchmark()])

const qRepo = parseRepo(query)?.toLowerCase() ?? null
const qText = qRepo ? '' : query
const qCompact = compact(qText)
const qTokens = new Set(tokens(qText))
// Words that appear in many benchmark names and say little on their own.
const GENERIC = new Set(['bench', 'benchmark', 'eval', 'evals', 'test', 'tests', 'the', 'of', 'and', 'ai', 'llm'])

function score(b) {
  const repos = [b.github_repo, ...(watched?.get(b.name) ?? [])].filter(Boolean).map((r) => r.toLowerCase())
  let s = 0
  let repoHit = false
  if (qRepo && repos.includes(qRepo)) { s += 100; repoHit = true }
  if (qCompact.length >= 2) {
    const fields = [b.name, b.display_name, ...repos.map((r) => r.split('/')[1])].map(compact).filter(Boolean)
    for (const f of fields) {
      if (f === qCompact) { s = Math.max(s, 90); continue }
      if (qCompact.length >= 3 && f.includes(qCompact)) s = Math.max(s, 60 - Math.min(20, f.length - qCompact.length))
      else if (f.length >= Math.max(4, qCompact.length / 2) && qCompact.includes(f)) s = Math.max(s, 50 - Math.min(20, qCompact.length - f.length))
    }
    const fieldTokens = new Set([b.name, b.display_name, ...repos].flatMap(tokens))
    for (const t of qTokens) {
      const weight = GENERIC.has(t) ? 2 : 12
      if (fieldTokens.has(t)) s += weight
      else if (t.length >= 3 && [...fieldTokens].some((f) => f.startsWith(t))) s += weight / 2
    }
    const descTokens = new Set(tokens(b.description))
    s += Math.min(6, [...qTokens].filter((t) => t.length >= 4 && descTokens.has(t)).length * 2)
  }
  return { s, repoHit }
}

const scored = benchmarks
  .map((b) => ({ b, ...score(b) }))
  .filter((x) => x.s >= 12)
  .sort((a, b) => b.s - a.s || (b.b.citation_count ?? 0) - (a.b.citation_count ?? 0))
// Benchmarks that share the queried repo are all shown, so the user can pick the right one.
const repoHits = scored.filter((x) => x.repoHit)
const ranked = repoHits.length > 1 ? repoHits.slice(0, 10) : scored.slice(0, limit)

if (ranked.length === 0) {
  const out = { query, matches: [], note: `No benchmark in Open Defect's list matches "${query}".` }
  if (args.json) console.log(JSON.stringify(out, null, 2))
  else {
    console.log(out.note)
    console.log(`Try other words (a repo name such as owner/repo works too), or browse ${OPEN_DEFECT_API}/benchmarks.`)
    console.log('If it is not listed, Open Defect does not track it: the issue can still go to the benchmark\'s own repo.')
  }
  process.exit(0)
}

// Check each distinct repo once.
const trackers = new Map()
for (const { b } of ranked) {
  const repo = b.github_repo || null
  const key = repo?.toLowerCase() ?? `none:${b.name}`
  if (!trackers.has(key)) trackers.set(key, await issueTracker(repo))
}

const matches = ranked.map(({ b, s, repoHit }) => {
  const repo = b.github_repo || null
  const tracker = trackers.get(repo?.toLowerCase() ?? `none:${b.name}`)
  const followed = watched
    ? (watched.get(b.name) ?? []).map((r) => (repo && r.toLowerCase() === repo.toLowerCase() ? repo : r))
    : null
  const repoFollowed = repo && followed ? followed.some((r) => r.toLowerCase() === repo.toLowerCase()) : null
  const upstream = tracker.state === 'open' || tracker.state === 'unknown'
  const fileAt = upstream ? repo : OPEN_DEFECT_REPO
  return {
    name: b.name,
    display_name: b.display_name,
    github_repo: repo,
    issue_tracker: tracker.state,
    followed_repos: followed,
    audited: Boolean(b.audited),
    task_rows: b.task_count ?? 0,
    file_at: fileAt,
    file_at_note: !upstream
      ? `issue form; the benchmark repo cannot take issues: ${trackerText(tracker)}`
      : repoFollowed === false
        ? `Open Defect does not follow this repo, so it will not pick the issue up there`
        : tracker.state === 'unknown'
          ? 'check that this repo takes issues before filing'
          : b.audited
            ? 'Open Defect follows this repo and judges new issues there'
            : 'Open Defect follows this repo but has not finished reading it yet',
    page: `${OPEN_DEFECT_API}/benchmarks/${encodeURIComponent(b.name)}`,
    match: repoHit ? 'repo' : s >= 90 ? 'name' : 'partial',
    repo_match: repoHit,
  }
})

const shared = qRepo ? matches.filter((m) => m.repo_match) : []
const note = shared.length > 1
  ? `${shared.length} benchmarks share ${shared[0].github_repo ?? qRepo}: ask the user which one the defect is in (${shared.map((m) => m.name).join(', ')}).`
  : matches[0].match === 'partial'
    ? `No benchmark is named exactly "${query}". These only share words with it: check with the user, since the benchmark may not be in Open Defect's list.`
    : null

if (args.json) {
  console.log(JSON.stringify({ query, matches, note }, null, 2))
  process.exit(0)
}

console.log(`Top ${matches.length} match${matches.length === 1 ? '' : 'es'} for "${query}" in Open Defect:`)
if (matches[0].match === 'partial') console.log(`(${note})`)
matches.forEach((m, i) => {
  console.log('')
  console.log(`${i + 1}. ${m.name}  (${m.display_name})`)
  console.log(`   repo: ${m.github_repo ?? 'none'}${m.github_repo ? `, ${trackerText({ state: m.issue_tracker })}` : ''}`)
  if (m.followed_repos) {
    console.log(`   Open Defect follows: ${m.followed_repos.length ? m.followed_repos.join(', ') : 'no repo for this benchmark'}`)
  }
  console.log(`   audited by Open Defect: ${m.audited ? 'yes' : 'not yet'}`)
  console.log(`   task ids: ${m.task_rows > 0 ? `${m.task_rows} tasks listed` : 'not listed, use the upstream task or instance id'}`)
  console.log(`   file at: ${m.file_at} (${m.file_at_note})`)
  console.log(`   page: ${m.page}`)
})
if (note && matches[0].match !== 'partial') {
  console.log('')
  console.log(note)
}
if (!watched) console.log('\n(Could not read Open Defect\'s watch map, so followed repos are not shown.)')
