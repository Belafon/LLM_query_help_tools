# PR review report template

Write the report as Markdown into `user_data/reviews/YYYY-MM-DD_HHmm_pr-review.md`
(e.g. `2026-11-12_1730_pr-review.md`). The Review Viewer renders it; follow the rules
below so labels get their colors and the table of contents works.

## Rules

**Reader.** Ondřej reads the report without knowing the code. Explain in plain words,
with a concrete example (one record, its value before and after) instead of code. Short
sentences, small tables, no long paragraphs. Explain a technical term the first time.
Write the report, then re-read it and cut what is repeated, unclear or not needed.

**Text posted to DevOps** (new comments, replies, the suggested reply in `Needs you`) has a
different reader: the PR author and the reviewer, who know the code. Keep it short and simple
(KISS): as short as the issue allows, with no fixed limit, and every sentence needed. The plain-words
explanation stays in this report. Agents write each post down first, then re-read it and cut
what is unclear or not needed (the rules are in the `my-post-review-comment` skill, Step 4).
Never post a merge order or dependency that the PR description already states, also through
the PR it depends on.

**Headings** build the clickable table of contents, so use them only like this:

| Level | Used for |
|---|---|
| `#` | Report title, once |
| `##` | Fixed sections (`Needs you`, `Important changes`, `Skipped drafts`, `Run notes`) and one per task group |
| `###` | One per PR (the heading is the PR link), or one per item in `Important changes` |
| `####` | Details of one thread inside a PR |

Start every `####` with the thread id (`#### 20366 — short title`, or `#### 20401 / 20402 — ...`).
The viewer links each `Needs you` row to that block (or to the PR's `###`), so always put the
thread link or the PR link into each `Needs you` row and bullet.

**Labels.** Write a label as inline code with exactly this text; the viewer turns it into
a colored badge (with its meaning on hover). Use no other inline code for these words.

| Label | When |
|---|---|
| `Fixed` | Agent changed code, pushed, and replied in the thread |
| `Replied` | Agent replied without changing code (not an issue, already done, ...) |
| `Needs you` | Real problem, the fix needs Ondřej's decision; nothing pushed or posted |
| `OK to resolve` | (reviewed PRs) the author's answer really solves the comment |
| `Not resolved` | (reviewed PRs) the answer does not solve it; agent posted a reply why |
| `Commented` | (reviewed PRs) agent reviewed the PR and posted new comments |
| `Waiting` | thread already has Ondřej's reply; skipped |
| `Waiting for author` | (reviewed PRs) Ondřej's comment has no answer from the author yet |
| `Nothing to do` | no rule of this round applied |
| `OK to merge` | (reviewed PRs) merge verdict: nothing on the PR blocks merging |
| `Blocked` | (reviewed PRs) merge verdict: do not merge yet, always followed by the reason |
| `Regression` | something that worked before the PR is now worse |
| `Real` / `Partly real` / `Not real` | the verdict on a comment |
| `Business change` / `Large change` | kind of an item in `Important changes` |
| `Your PR` / `You review` | Ondřej's role on the PR |

**Merge verdict (PRs Ondřej reviews).** Thread labels describe one thread, never the PR.
Every reviewed PR gets exactly one merge verdict, `OK to merge` or `Blocked` + reason, in its
`###` meta line, in the task table and in its `Needs you` bullet. It is `Blocked` while
*any* active thread is not `OK to resolve`, including:
- threads nobody answered yet (`Waiting for author`), for example Ondřej's own comments;
- merge-order threads ("merge after PR X") whose PRs are not merged yet;
- threads with a checklist (`[ ]` items) where an item is not done; list the open items.

Say when auto-complete is on: then resolving the last open thread merges the PR on its own,
so the `Needs you` bullet must say which thread to keep open. Never write "resolve threads
…" for a `Blocked` PR without saying it is blocked and why.

**Callouts.** Use GitHub alert blocks, sparingly:
`> [!IMPORTANT]` a decision or action for Ondřej, `> [!WARNING]` a regression or risk,
`> [!NOTE]` useful context, `> [!CAUTION]` something was not verified (no DB run, no browser check).

**Links.** Always `[text](url)`: PRs by title, threads by id, work items as `#1234 title`.
Never paste bare URLs.

**What each agent returns** (the report can only show what the agents report). All agents use
KISS (keep it short and simple), in what they post and in what they return. Return it as a list:
- per thread: id, link, one-line issue, verdict label, result label, commit id if pushed,
  and for `Needs you` the question, options and recommendation;
- for PRs Ondřej reviews: every active thread, including ones without any reply, and the
  merge verdict `OK to merge` / `Blocked` with the open items (merge order, checklists, auto-complete);
- `Important changes`: business logic and large code changes, each with before / now / who notices;
- checks: what was built and run, and what was not run and why.

**Review history** — `user_data/reviews/review_state.json` lists the threads that wait for
Ondřej (`Needs you`, `OK to resolve`), so later rounds don't process them again:

```json
{ "threads": [ {
  "thread": 20366, "pr": 2864, "url": "<thread url>", "state": "Needs you",
  "question": "Merge the Media and Subject count services into one base?",
  "recommendation": "Not in this PR, follow-up task",
  "recordedAt": "2026-11-12T16:56:00+01:00", "firstReported": "2026-11-12_1656_pr-review.md"
} ] }
```

Before starting agents, check every listed thread in DevOps:

| Thread now | Do |
|---|---|
| Active, no comment published after `recordedAt` | Run **no** agent. Copy it into `Needs you` unchanged; `Since` = date of `firstReported`. Keep the entry |
| Active, new comment by Ondřej (he decided) | Drop the entry; it is `Waiting` for the reviewer like any thread with his reply |
| Active, new comment by someone else | Drop the entry and process the thread normally (it has new information) |
| Resolved, closed or won't fix | Drop the entry |

**Sent decisions** — `user_data/reviews/decisions.json` lists the decisions Ondřej typed into
the Review Viewer and sent to a Claude session (`thread`, `text`, `sessionTitle`, `sentAt`).
A thread with a sent decision and no new comment in DevOps yet is being worked on: run no
agent for it, keep it in `Needs you` with `Since` as before, and write
"Decision sent <date> to <session>: <text>" as its recommendation. Once the session has
replied in the thread, the rules above apply again (his reply means `Waiting`).
An entry without `thread` is a decision on a `Needs you` row that had no thread (`pr`, and
`topic` = the row's question): keep that row in `Needs you` the same way until the PR shows
the decision carried out (a new comment, a linked work item, a new push), then drop it.

The viewer adds a decision box to every `Needs you` table row that links a PR or a thread, so
keep the columns `#`, `Question` and `Recommendation` with these exact names. The box goes into
the block whose heading ends with `(Needs you <#>)`, else the thread's block, else the PR's
section. A row without a thread gets the text of that block in its prompt, so the block must
say everything a session needs to carry out the decision (e.g. the suggested comment).

After the round, add every thread that ended as `Needs you` or `OK to resolve` with
`recordedAt` = now and `firstReported` = the new report's file name, and write the file back.

**Leave out:** a legend of the labels, PRs/threads where nothing happened beyond one table
row, and implementation details nobody needs to decide anything.

---

## Skeleton (copy from here)

# PR review — 2026-11-12 17:30

**11** your PRs · **5** you review · **9** drafts skipped

## Needs you

| # | PR / thread | Question | Recommendation | Since |
|---|---|---|---|---|
| 1 | [2864](pr-url) / [20366](thread-url) | One-sentence question in plain words | What the agent recommends, in one sentence | new |
| 2 | [2861](pr-url) / [20291](thread-url) | Carried over from the history, unchanged | ... | 2026-11-12 |

- [ ] [PAT (2608)](pr-url) — `OK to merge`: approve, your vote is the only thing missing
- [ ] [Hot store DB (2865)](pr-url) — `Blocked`: 2856 and 2864 not merged, tests for `@Write = 0` missing. You can resolve 20467–20469, but keep 20466 open: auto-complete is on

## Important changes

Business logic and large code changes from all PRs in this round (pushed by the agents
or already in the PRs), explained from a high level.

### Subjects in deleted subfolders are no longer counted

`Business change` · [PR 2862](pr-url) · #4389

- **Before:** folder A is live, its child B is being deleted and still holds 2 subjects.
  Listing A "with subfolders" showed and counted those 2 subjects.
- **Now:** deleted subfolders are skipped, so A shows 2 subjects fewer.
- **Who notices:** users with folders being deleted in the background; counts drop slightly.

### The old "hierarchy updater" for subjects was removed

`Large change` · [PR 2864](pr-url) · #4385

- What was replaced by what, in 2–3 bullets. No file lists.

## Task #4385 — Subject counts time out on large data

[#4385 Full work item title](work-item-url)

One or two sentences in plain words: what the task is about and what the PRs change.

| PR | Repo | Role | This round |
|---|---|---|---|
| [Short PR description](pr-url) | REST API | `Your PR` | `Fixed` 1 · `Needs you` 3 |
| [Short PR description](pr-url) | DB | `You review` | `Blocked` · `OK to resolve` 3 · `Waiting for author` 1 |

### [feat(subjects): path count recompute and periodic repair walk (#4385)](pr-url)

`Your PR` · REST API · `feature/#4385-x` → `dev` · 21 threads, 17 `Waiting`

| Thread | Issue | Verdict | Result |
|---|---|---|---|
| [20377](thread-url) | Two mechanisms update the subject after a face change | `Real` | `Fixed` in `e1a046f4` |
| [20366](thread-url) | Media and Subject count services are two copies | `Partly real` | `Needs you` |

#### 20377 — one update path for face changes

- **Before:** ... **Now:** ... (only when the change is worth knowing)

#### 20366 — merge the two count services?

> [!IMPORTANT]
> Decision: the question in one sentence.

| Option | What it means |
|---|---|
| **A (recommended)** | ... |
| B | ... |

Suggested reply: *"..."*

**Checks:** build ✅ · unit tests 2,616 ✅ · API tests with DB ⚠️ not run

### [feat(db): @Write on SubjectFolder_RecomputeCounts_Batch (hot store)](pr-url)

`You review` · DB · `Blocked` by 20466 · auto-complete on

| Thread | Your comment | What the author did | Result |
|---|---|---|---|
| [20466](thread-url) | Merge after 2856 and 2864; add `@Write = 0` tests; fix title | No answer yet. 2856 and 2864 still active, tests missing, title unchanged | `Waiting for author` |
| [20467](thread-url) | ... | ... | `OK to resolve` |

## No task — Short description

(same shape as a task group)

## Skipped drafts

| PR | Task |
|---|---|
| [Title](pr-url) | #4387 |

## Run notes

- Short bullets: how many agents, what was verified afterwards, what could not run and why.
