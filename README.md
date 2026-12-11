# Delphik agent skills

## report-defect

A pre-filing check for benchmark defects. Before you post a benchmark bug, your coding agent:

- finds the benchmark among the ones [Open Defect](https://posttrain.dev/open-defect) tracks ([list](https://posttrain.dev/benchmarks));
- checks whether the defect is already recorded in Open Defect or already reported in the benchmark's GitHub repo;
- goes through Open Defect's criteria with you: is the defect in the current version, would a maintainer fix it, can a run show it, is a hack worth patching;
- drafts an issue with file and line links and steps to reproduce, and scans it for secrets and private paths;
- files it on GitHub under your own account, after you confirm the final text.

The result is a self-check against Open Defect's criteria, not a verdict. Open Defect judges the issue after it is filed.

### Install

```
npx skills add delphik-ai/delphik --skill report-defect
```

- The `skills` CLI needs Node.js 22.20 or later.
- The skill's scripts need Node.js 18 or later and no packages.
- The GitHub CLI (`gh`) is optional. With it, the skill files the issue for you. Without it, you get a prefilled new-issue link to open yourself.

If you installed an earlier version, update it with `npx skills update report-defect`. Earlier versions sent reports to Delphik's server; this version files them on GitHub.

### Use

- Claude Code: type `/report-defect`, or describe the problem, for example "I think a task in this benchmark rejects a correct answer".
- Codex: type `$report-defect`, or describe the problem.
- Other agents that read Agent Skills: name the skill or describe the problem.

It works with or without a run (a Harbor run or any other), for any benchmark on the list.

### What it sends where

- It reads public data only: Open Defect's benchmark list and records from posttrain.dev, the list of repos Open Defect follows from GitHub, and issue search results from the GitHub API.
- It does not send your report, code, runs or account details to Delphik. There is no sign-in and no API key.
- The issue goes to GitHub: to the benchmark's own repo, or to [delphik-ai/open-defect](https://github.com/delphik-ai/open-defect) when the benchmark's repo cannot take issues. Your `gh` login creates it, or you submit it in the browser.

### Credit

- Open Defect follows the GitHub issues and pull requests of the benchmarks that frontier labs cite, and judges each thread against written rules.
- A defect is credited to the GitHub account that opened the original report.
- Your page: `https://posttrain.dev/open-defect/reporters/<your GitHub login>`.

### License

Apache-2.0. See [LICENSE](LICENSE).
