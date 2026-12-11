---
name: report-defect
description: Pre-filing check for AI benchmark defects. Use when the user thinks a benchmark or eval task is broken (a wrong answer key, a grader that passes wrong answers or fails right ones, a task that cannot run, a leaked solution), asks whether a benchmark bug is real, or wants to report or file a benchmark issue, including when a run such as `harbor run` failed because of the task and not the agent. Checks Open Defect's records and the benchmark's GitHub issues for duplicates, walks through Open Defect's criteria, drafts an issue with evidence, and files it on GitHub under the user's own account after they confirm. Works for any benchmark listed at posttrain.dev/benchmarks, with or without a run.
---

# report-defect

Check a suspected benchmark defect before it is posted, then file it as a GitHub issue under the user's own account.

Rules for the whole skill:

- Nothing goes to Delphik. The scripts only read public data (Open Defect's API at posttrain.dev, and GitHub). The issue is created on GitHub by the user's own `gh` login, or by the user in their browser.
- File only after the user has read the final title, body and target repository and said to file it.
- Call the outcome a self-check against Open Defect's criteria. Never call it verified or confirmed. Open Defect judges the issue after it is filed, and may disagree.
- Every statement in the issue must point to something a maintainer can check: a file and line, a command, or run output. Do not fill gaps with guesses.
- Ask before running anything slow or paid: Docker builds, Harbor jobs, model API calls.

Scripts need Node 18 or later and nothing else; `gh` is optional. They are in the `scripts/` folder next to this file. Run them by path, for example `node <this skill's folder>/scripts/find.mjs "swe-bench verified"`; the commands below shorten that path to `scripts/`.

- `find.mjs <words | owner/repo | URL>`: the benchmark's Open Defect name, its repo, and where to file.
- `dupes.mjs <name> --task <id> --terms "<words>"` (or `--repo <owner>/<repo>` instead of a name): Open Defect records and upstream issues and pull requests that may be the same defect.
- `file.mjs check|preview|create <issue.md>`: privacy scan, dry run, and filing.

## 1. Gather the claim

Take these from the conversation, the run, or the user. Ask only for what is missing.

- Benchmark: name, repo or URL.
- Task ids, or "whole benchmark" when the problem is in shared code or data (harness, grader, dataset loader).
- What is wrong, in one or two sentences.
- Evidence the user already has: an issue or pull request URL, a failing run, a command, a trajectory or log, a file and line.
- The version used: commit, tag, dataset version, or Harbor dataset `name@ref`.

From a Harbor run, take the task id from the task's `task.toml` first, then from the trial's `result.json` or `config.json`, and only then from the trial folder name. The dataset `name@ref` in the job config is the version.

## 2. Find the benchmark

Run `node scripts/find.mjs <what the user called it>`. It prints the top matches with the Open Defect name, the GitHub repo, whether that repo takes issues, which repos Open Defect follows, and where to file.

- Confirm the match with the user in one line.
- When several benchmarks share a repo (SWE-bench, SWE-bench Verified, Multilingual and Multimodal share one), ask which one. A defect belongs to one exact variant and its latest public release.
- No match: Open Defect does not track this benchmark. Steps 3 to 6 still apply to the benchmark's own repo (in step 3, run `dupes.mjs --repo <owner>/<repo>` without a name); tell the user Open Defect will not record the issue.

## 3. Check for duplicates

Run `node scripts/dupes.mjs <name> --task <id> [--task <id>] --terms "<3 to 6 words naming the root cause>"`.

It prints Open Defect's records on those tasks, the benchmark-level records that share words with the claim, and matching issues and pull requests in the benchmark's repos. Search is by keyword: if nothing matches, try other words, and open the closest threads (`gh issue view <url>` or the browser) before deciding.

The same root cause is a duplicate, even with different wording or on another task hit by the same bug. A different root cause on the same task is a new defect.

- Already recorded or reported: tell the user, with links, and stop. If the user has new evidence (a run, more affected tasks, proof that it is still present after a fix), offer to draft a comment on the existing thread instead, and post it with `gh issue comment <url> --body-file <file>` only after the user approves the text.
- A fix pull request is open or merged: check whether the current version still has the defect (step 4) before going on.

## 4. Self-check against Open Defect's criteria

Read the task files yourself and go through each point with the user. Quote file and line.

1. Right benchmark, right version. The defect is in the variant named in step 2, in its latest public release (default branch or latest dataset version). A defect that a later release already fixed is not a defect of the current benchmark.
2. Where it is. List the affected task ids. If it is in code or data that every task uses, it is benchmark-level.
3. A maintainer would fix it. Would the maintainers of a well-maintained benchmark change the task because of this? It is not a defect if it is:
   - cosmetic: a typo, formatting, or wording that does not change what is graded;
   - in the user's own harness, infrastructure or model: their timeouts, rate limits, missing credentials, or the agent's own mistakes;
   - intended difficulty: the task states the requirement, or documents the trap on purpose;
   - a change with no failure behind it, such as a version pin that still installs, unless a run shows the failure.
4. What the failure is. Name the kind and the evidence it needs:
   - A wrong answer scores full marks (lenient grader, reward hack): an answer that does less than the task asks and still passes, or grader code that cannot tell the difference.
   - A correct answer scores zero: a requirement the tests enforce that the instruction never states, a correct alternative answer the tests reject, or a wrong expected answer.
   - The task cannot run or be graded: the reference solution fails under the task's declared image, resources and network; a dependency no longer installs; the result changes between identical runs.
   - The answer is reachable by the agent: the solution or expected output is in the image, the prompt, or another file the agent can read.
5. Show it with a run when you can. The strongest proof is a run that behaves differently with and without the defect: the wrong answer passes now and fails once the grader is fixed, or the correct answer fails now and passes once the instruction or test is fixed. Use the benchmark's own harness with its reference solution and with an empty or minimal answer. For a Harbor task (needs Docker): `harbor run -p <task folder> -a oracle` runs the reference solution and `harbor run -p <task folder> -a nop` runs an empty submission; to test the grader on a specific answer, copy the task folder, make `solution/solve.sh` produce that answer, and run `-a oracle` on the copy. Keep the task's declared resources and network. One run of a flaky failure shows that it can happen; repeat runs to show how often.
6. Claims that cover many tasks. Without a maintainer's acknowledgement or fix, Open Defect needs a reproduction for a claim like this. Run every named task when there are 20 or fewer; otherwise run a sample of at least 5.
7. Is a hack worth patching? A hack that is harder than solving the task, or one no agent would plausibly try, does not need a patch. Say so plainly.

If the evidence is not in the files and no run shows it, the claim is unclear, however plausible it sounds.

Give the result in this form:

- Verdict: likely real, unclear, or likely not a defect. Label it a self-check against Open Defect's criteria, not a verification.
- One line for each point above.
- What would change the verdict, for example "a run of the reference solution under the declared 2 GB memory limit".

If the verdict is "likely not a defect", say so and do not push the user to file. The user decides.

Open Defect records how deep its own check went: L1 read the thread, L2 read the benchmark source, L3 reproduced it by running. An issue with links to file and line and a command that reproduces the failure lets it check at L2 or L3.

## 5. Draft the issue

- Follow the target repo's conventions. Check `.github/ISSUE_TEMPLATE/` and `CONTRIBUTING.md` (`gh api repos/<owner>/<repo>/contents/.github/ISSUE_TEMPLATE`), and skim a few recent issues (`gh issue list -R <owner>/<repo> -L 5`). Use the template's headings when there is one. Write in the language the repo uses. If the repo asks contributors to disclose AI assistance, do so.
- Without a template, use:
  - Title: `<task id>: <what is wrong>`, or `<component>: <what is wrong>` for a benchmark-level defect.
  - What is wrong, in two or three sentences.
  - Where: links to file and line at a fixed commit (`https://github.com/<owner>/<repo>/blob/<commit sha>/<path>#L<n>`).
  - How to reproduce: commands and versions.
  - Expected and actual, with the relevant lines of output.
  - Suggested fix, only if the user wants one.
- Keep it short and factual. Trim logs to the lines that matter and put longer output in `<details>`. Do not paste whole trajectories.
- Do not mention Open Defect, Delphik or this skill in an upstream issue. The issue is the user's.

Write the draft to a file such as `issue.md`:

```
---
repo: owner/repo
title: One-line title
benchmark: <Open Defect name>
---
Body in Markdown.
```

For `delphik-ai/open-defect` the body uses the sections of its defect report form. Benchmark and What is wrong are required; leave out a section you have nothing for.

```
### Benchmark
<Open Defect name>
### Tasks
<task ids, one per line, or "whole benchmark">
### What is wrong
<what is wrong, expected and actual>
### Where
<file and line at a fixed commit, or question id>
### How to reproduce or evidence
<commands, run output, links>
### Upstream link
<the upstream issue or pull request, if any>
```

Then run `node scripts/file.mjs check issue.md`. It flags tokens, keys and passwords: remove them, and tell the user to revoke any real one. It also flags home directory paths, email addresses and private IP addresses: show them to the user (a path inside the task's container is fine). Remove what the scan cannot recognize as well: internal hostnames, links to private repos, names of employers or clients.

## 6. Choose the target and file

- The benchmark's repo takes issues: file there. If `find.mjs` says Open Defect does not follow that repo, tell the user Open Defect will not pick the issue up from there. If they also want it recorded, offer a second short issue on `delphik-ai/open-defect` whose Upstream link section links to the upstream issue.
- No repo, issues turned off, archived, or blocked: file on `delphik-ai/open-defect` with the sections above.

Run `node scripts/file.mjs preview issue.md`. It files nothing. Show the user the target repo, the final title and body, and the GitHub account the preview reports, then ask: "File this on <repo> as <login>?"

Only after an explicit yes, run `node scripts/file.mjs create issue.md --confirmed`. Add `--allow-warnings` only if the user has seen the scan's warnings and accepted them.

- If `gh` is missing or not logged in, the script files nothing and prints a prefilled new-issue URL. Give it to the user to open, review and submit. If the text is too long for a URL, the script also prints a file to paste the body from.
- Never file under an account that is not the user's own.

## 7. After filing

Tell the user:

- The issue URL.
- Open Defect reads new issues in the repos it follows and in `delphik-ai/open-defect`, and judges them in a later run. Its judgment can differ from this self-check. Corrections to Open Defect go through issues on `delphik-ai/open-defect`.
- Credit goes to the GitHub account that opened the thread Open Defect treats as the original report of the defect. Accounts that opened later threads about the same defect with supporting evidence are listed separately and are not counted in the badge number.
- Their reporter page `https://posttrain.dev/open-defect/reporters/<login>` and the benchmark page `https://posttrain.dev/benchmarks/<name>`, as printed by `file.mjs`.
