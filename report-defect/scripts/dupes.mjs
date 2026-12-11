#!/usr/bin/env node
// Is this defect already recorded or reported? Checks two places and prints the closest matches.
//
//   node dupes.mjs <benchmark-name> [--task <task id>]... [--terms "<words of the root cause>"] [--repo owner/repo]...
//   node dupes.mjs --repo owner/repo [--task <task id>]... [--terms "..."]   (benchmark not in Open Defect's list)
//
// (a) Open Defect records, from https://posttrain.dev/api/tasks (benchmark-level records and,
//     for each --task, the records on that task).
// (b) Issues and pull requests in the benchmark's GitHub repos (GitHub search, read-only).
// <benchmark-name> is the Open Defect name printed by find.mjs (for example swebench-verified).

import {
  OPEN_DEFECT_API, OPEN_DEFECT_REPO, argFlags, clip, compact, getJson, githubGet, issueTracker, listBenchmarks,
  tokens, trackerText, watchedReposByBenchmark,
} from './lib.mjs'

let args
try {
  args = argFlags(process.argv.slice(2), { multi: ['task', 'repo'], bool: ['help'] })
} catch (e) {
  console.error(e.message)
  process.exit(2)
}
const name = args._[0] ?? ''
if ((!name && !args.repo.length) || args.help) {
  console.error('Usage: node dupes.mjs <benchmark-name> [--task <id>]... [--terms "<words>"] [--repo owner/repo]...')
  console.error('       node dupes.mjs --repo owner/repo [--task <id>]... [--terms "<words>"]')
  process.exit(2)
}
const taskArgs = args.task.flatMap((t) => t.split(',')).map((t) => t.trim()).filter(Boolean)
const terms = (args.terms ?? '').trim()
const termTokens = new Set([...tokens(terms), ...taskArgs.flatMap(tokens)].filter((t) => t.length >= 3))

const tasksUrl = `${OPEN_DEFECT_API}/api/tasks?benchmark=${encodeURIComponent(name)}&include_resolved=1&include_all_tasks=1`
const [board, benchmarks, watched] = await Promise.all([
  name ? getJson(tasksUrl) : { status: 404 },
  name ? listBenchmarks().catch(() => []) : [],
  name ? watchedReposByBenchmark() : null,
])
if (board.status === 404 && !args.repo.length) {
  console.error(`"${name}" is not an Open Defect benchmark name. Run find.mjs first and use the name it prints,`)
  console.error('or pass --repo owner/repo to search only the benchmark\'s GitHub repo.')
  process.exit(2)
}
if (board.status !== 404 && (!board.ok || !board.body)) {
  console.error(`Could not read ${tasksUrl} (HTTP ${board.status}).`)
  process.exit(1)
}
const listed = board.status !== 404
const data = listed ? board.body : { benchmark: null, tasks: [], common_defects: {}, unlisted_task_defects: {} }
const meta = benchmarks.find((b) => b.name === name) ?? {}
const status = (r) => ({ open: 'found', upstream_review: 'found', upstream_fixed: 'fixing', published: 'fixed' }[r] ?? r)
const relevance = (r) => {
  const words = new Set(tokens(`${r.title ?? ''} ${r.summary ?? ''} ${(r.task_names ?? []).join(' ')}`))
  return [...termTokens].filter((t) => words.has(t)).length
}
function printRecord(r) {
  const tasks = r.task_names?.length ? `  tasks: ${clip(r.task_names.join(', '), 120)}` : ''
  console.log(`- [${status(r.resolution ?? r.status)}] ${clip(r.title ?? r.summary, 140)}`)
  console.log(`  ${r.source_url ?? r.upstream_url}${tasks}`)
  if (r.summary && r.summary !== r.title) console.log(`  ${clip(r.summary, 240)}`)
}

if (!listed) {
  console.log(`# Open Defect records`)
  console.log(name
    ? `"${name}" is not in Open Defect's list, so there are no Open Defect records to check.`
    : 'No Open Defect name given, so only GitHub is searched. Run find.mjs to check Open Defect\'s records too.')
}
if (listed) console.log(`# Open Defect records for ${name} (${data.benchmark?.display_name ?? name})`)
if (listed && meta.audited === false) {
  console.log('Open Defect has not audited this benchmark yet, so an empty list here does not mean nobody reported it.')
}
const taskRows = data.tasks ?? []
const tasksWithRecords = taskRows.filter((t) => t.defect_now + t.fixing_now + t.total_fixed > 0).length
const common = data.common_defects?.threads ?? []
const unlisted = data.unlisted_task_defects?.threads ?? []
if (listed) console.log(`Benchmark-level records: ${common.length}. Tasks with records: ${tasksWithRecords}${unlisted.length ? `. Records on tasks without a task row: ${unlisted.length}` : ''}.`)

// (a1) records on the named tasks
const taskKey = (s) => compact(s)
for (const wanted of listed ? taskArgs : []) {
  console.log('')
  console.log(`## Task ${wanted}`)
  const exact = taskRows.filter((t) => t.task_name === wanted || taskKey(t.task_name) === taskKey(wanted))
  const loose = exact.length ? exact : taskRows.filter((t) => {
    const a = taskKey(t.task_name)
    const b = taskKey(wanted)
    return b.length >= 4 && (a.includes(b) || b.includes(a))
  })
  const fromUnlisted = unlisted.filter((r) => (r.task_names ?? []).some((n) => taskKey(n) === taskKey(wanted)))
  if (loose.length > 3) {
    console.log(`"${wanted}" matches ${loose.length} task ids, for example: ${loose.slice(0, 5).map((t) => t.task_name).join(', ')}. Use the exact id.`)
    continue
  }
  if (loose.length === 0 && fromUnlisted.length === 0) {
    console.log(taskRows.length
      ? 'No task with this id in Open Defect\'s task list, and no record names it.'
      : 'No record names this task. (Open Defect lists no task rows for this benchmark; records use upstream ids.)')
    continue
  }
  for (const row of loose) {
    if (row.task_name !== wanted) console.log(`(closest task id: ${row.task_name})`)
    if (row.defect_now + row.fixing_now + row.total_fixed === 0) {
      console.log('No Open Defect record on this task.')
      continue
    }
    const r = await getJson(`${OPEN_DEFECT_API}/api/tasks/${encodeURIComponent(row.id)}/defects`)
    const records = Array.isArray(r.body) ? r.body.filter((d) => String(d.id).startsWith('v5:')) : []
    if (!records.length) console.log('Could not read the records on this task.')
    records.forEach(printRecord)
  }
  fromUnlisted.forEach(printRecord)
}

// (a2) benchmark-level records and records on tasks without a row, ranked by the words given
for (const [label, list] of [['Benchmark-level records', common], ['Records on tasks without a task row', unlisted]]) {
  if (!list.length) continue
  console.log('')
  const ranked = termTokens.size
    ? list.map((r) => ({ r, n: relevance(r) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).map((x) => x.r)
    : list
  const shown = ranked.slice(0, 8)
  console.log(`## ${label}: ${termTokens.size ? `${ranked.length} share words with the claim` : `${list.length} in all, found and fixing first`}${shown.length < ranked.length ? `, top ${shown.length} shown` : ''}`)
  shown.forEach(printRecord)
  if (!termTokens.size && list.length > shown.length) console.log('(Pass --terms "<words>" to rank these against the claim.)')
}

// (b) upstream issues and pull requests
console.log('')
console.log('# Upstream issues and pull requests')
let repos = args.repo.length ? args.repo : [data.benchmark?.github_repo, ...(watched?.get(name) ?? [])].filter(Boolean)
repos = [...new Map(repos.reverse().map((r) => [r.toLowerCase(), r])).values()].reverse().slice(0, 3)
const mainRepo = args.repo[0] ?? data.benchmark?.github_repo
const tracker = mainRepo ? await issueTracker(mainRepo) : { state: 'none' }
if (listed && tracker.state !== 'open' && !repos.some((r) => r.toLowerCase() === OPEN_DEFECT_REPO)) repos.push(OPEN_DEFECT_REPO)
if (mainRepo && tracker.state !== 'open' && tracker.state !== 'unknown') console.log(`(${mainRepo}: ${trackerText(tracker)})`)

if (!taskArgs.length && !terms) {
  console.log('Give --task and/or --terms to search GitHub.')
  process.exit(0)
}
const quoted = taskArgs.slice(0, 5).map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
for (const repo of repos) {
  console.log('')
  console.log(`## ${repo}`)
  const scope = repo.toLowerCase() === OPEN_DEFECT_REPO && name ? ` "${name}"` : ''
  const queries = [quoted && `repo:${repo}${scope} ${quoted}`, terms && `repo:${repo}${scope} ${terms}`].filter(Boolean)
  const seen = new Map()
  for (const q of queries) {
    const r = await githubGet('search/issues', { q, per_page: '10' })
    if (!r.body) {
      console.log(`Search failed for: ${q} (${r.error ?? `HTTP ${r.status}`})`)
      continue
    }
    for (const it of r.body.items ?? []) if (!seen.has(it.number)) seen.set(it.number, { it, q })
  }
  if (!seen.size) {
    console.log(`No matches for: ${queries.join('  |  ')}`)
    continue
  }
  for (const { it } of [...seen.values()].slice(0, 10)) {
    const kind = it.pull_request ? 'PR' : 'issue'
    const state = it.pull_request?.merged_at ? 'merged' : it.state
    console.log(`- #${it.number} ${kind}, ${state}: ${clip(it.title, 120)}`)
    console.log(`  ${it.html_url}`)
  }
}
console.log('')
console.log('Keyword search misses rewordings. Open the closest threads and compare the root cause, not the wording.')
