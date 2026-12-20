# The morning report

Every run ends with a handover. When the run's end time has passed, the Reporter writes the morning report: what the crew did, what went wrong, and what needs a person. This page is the specification for it (docs/plan.md §5, step 11).

## What the organisers asked for

The Night Shift hackathon gives a separate prize for the best morning report. In the organisers' words:

- **The task:** "Every night shift ends with a handover. Have your agents leave you a morning report of what they did, what they fixed and what needs your attention, and show it in your demo. The funniest, smartest or most useful one wins."
- **How it is judged:** "We look for a report that's clear, useful, honest about what went wrong and fun to read."
- **Their tip:** "Keep it short and honest. A report that admits what went wrong beats one that only shows the wins."
- **Their blog (13 Dec):**
  - "link to the check that produced each finding";
  - "put repair suggestions in a separate section";
  - "If the same finding turns up on every scheduled pass, give it one line with the first and last time you saw it";
  - "put the gate status next to the commit SHA it applies to".

## One set of facts, three formats

All three formats are built from the same facts, so they never disagree.

1. **`runs/<run>/morning-report.md`:** the full report, with every link.
2. **The Discord message:** the short version, at most 15 lines so it fits on a phone screen: the headline, the summary, the pull requests. It is always saved beside the report as `runs/<run>/morning-report-short.md`, and posted to the webhook in `DISCORD_WEBHOOK_URL` with the voice note attached. When the webhook is not set (or `--no-post`), both are still saved, so both can be shown in a demo, and night.log says it was not posted.
3. **The voice note:** at most 30 seconds, the crew reading the headline and "Needs you" aloud, always saved beside the report as `runs/<run>/morning-report.m4a`. It is made on the machine that ran the run, with no paid service (macOS `say` and `afconvert`); elsewhere night.log says why there is none.

The Night Board (step 12) shows the same facts as a one-page dashboard after the run.

`npm run report -- <run folder>` writes the report of any finished run from its folder, for example the first 6-hour run, which ended before step 11 existed (`--no-model` keeps the facts-only wording, `--no-post` never posts). The night writes its own report after its end time. The code is `src/report/` (facts, rendering, writing and posting), `src/roles/reporter.ts` (the agent and its number check), `src/tools/discord.ts` and `src/tools/voice.ts`.

## Who reads it

A busy senior engineer who has 60 seconds. So the page leads with what was fixed and what needs a person, says everything in plain words, and keeps the long lists (each planted bug, each raw message, each issue) inside `<details>` blocks, so it stays short on GitHub and the proof is one click away.

## The order

The sections always come in this order. "What went wrong" is second, before the details of the good news.

1. **The headline.** One sentence in the crew's voice that leads with what was fixed and what needs a person, never with the number of planted bugs. For example: "I fixed `<N>` SonarQube issues in `<M>` pull requests, and `<K>` things need you, about `<T>` minutes." A night (one that ran at night) opens with "Good morning."; a daytime run is called a run, never a night.
   - **The summary**, under the headline, at most 6 lines:
     - what was fixed: "Fixed `<N>` SonarQube issues in `<M>` pull requests.";
     - the gate: "SonarQube quality gate: Passed on `<P>` of `<M>` pull requests.";
     - the tests: "Tests: caught `<X>` of `<Y>` planted bugs before, `<Z>` after." (over the fixed files: before and after the Writer's tests);
     - "Needs you: `<K>` things, about `<T>` minutes.";
     - "Ran `<H h M min>`; Tirion, SonarQube and the Omega agents all worked in `<A>` of `<B>` hours.";
     - the restarts: "Restarts: 03:12 stopped, 03:13 picked up again from step 4 of 6.", or "No restarts." (the steps are the night's workflow steps: preflight, scout, files, survey and watch, report).
   - **When and where:** the kind of run, its repos, the date, the times and the time zone ("Sat 19 Dec 2026, 07:03–13:05 IST"), a link to the run's `night.log`, and the crew's commit.
   - **Planted bugs, explained once:** "Planted bugs are small deliberate bugs Stryker plants in a copy of the code, to see whether the tests notice."
2. **⚠️ What went wrong.** Everything the crew is not proud of, including its own mistakes. Each line is one sentence: what happened, what it cost, and whether it is fixed ("16:37–16:42 The run stopped … and picked up again from step 3 of 5; it cost 5 min down, and task A started over; fixed: no finished step ran twice."). A finding that repeats is one line with how often and its first and last time. The raw messages go in a `<details>` block below the list.
   - restarts after a crash, and what was redone;
   - hand-backs: where the Prover sent the Writer's work back, and why;
   - files the crew gave up on or refused;
   - survey files cut off, and work thrown away;
   - checks or agents that could not run (for example a model the budget refused);
   - anything the crew could not read (GitHub, SonarQube, a check that never finished).
3. **✅ What was done.** One entry per pull request, each with:
   - a link to the pull request (opened into the target's main branch and never merged by the crew);
   - the file and the SonarQube issues it fixes, as rule names with counts ("“Number static methods and properties should be preferred over global equivalents” ×12"), never raw issue keys;
   - the proof in plain words: planted bugs caught before and after the Writer's tests and on the changed lines after the fix, and "the Prover's checks all passed" (or how many failed), never a count of passed, failed and skipped checks;
   - the quality gate status next to the commit SHA it applies to, with links to the pull request's SonarQube page and its check runs;
   - planted bugs a person approved: their shared reason said once, the bugs themselves in a `<details>` block;
   - in a `<details>` block: each issue as SonarQube words it, with its line, and the commits.
4. **🕐 The run, hour by hour.** One line (in how many hours Tirion, SonarQube and the Omega agents all worked, and how many were idle), then a small table from the log in a `<details>` block: for each clock hour, Tirion's runs and minutes, SonarQube's checks (issues read, rules read, gates read, gates passed), each Omega agent's model calls (Scout, Prover, Reporter) and the bugs Stryker planted. An hour where nothing ran says so plainly.
5. **🧪 The test-strength map.** One line with the map's score and a link to `survey.md`, the weakest spot, and "Bug of the night" ("Bug of the run" for a run): the sneakiest planted bug the tests missed, in plain words (the function, the line, what was changed into what). The five weakest spots (the functions with the most planted bugs no test caught) and Stryker's own wording of the bug wait in a `<details>` block.
6. **🙋 Needs you.** How many things and about how long, said once ("2 things, about 12 minutes in all:"), then the exact actions, with links:
   - the pull requests to review and merge, on one line;
   - each file whose planted bugs wait in the approval inbox: "approve or reject N planted bugs" (`npm run approve`), never "gave up". The Prover agent's own reason comes with them (equivalent, or only out of the tests' reach, and what it would do in the real app), once when they share it, never a blanket "possibly harmless"; the bugs themselves wait in a `<details>` block. Once decided, they say "approved by a person" with that person's name and reason, never "approved as harmless";
   - the files the crew refused or gave up on, with why in a `<details>` block.
7. **💡 Suggestions.** In their own section, never mixed into the findings. The Reporter's closing line comes after them.
8. **💸 Cost and time, the footer:**
   - the cost: Tirion's reported cost for each Writer run plus every agent call;
   - the number of Writer runs;
   - Tirion's own savings;
   - how long the run ran unattended, its active time, its longest quiet gap and any time it was down;
   - last, when the next run starts. Nothing schedules runs, so it says so: "Next run: none is scheduled; it starts when a person runs `npm run shift`."

## Rules

- **Every number comes from the run's own records.** `src/report/facts.ts` computes every number from `events.jsonl`. The Reporter, an Omega agent, only writes the words around the facts.
- **No invented number is ever sent.** A checker rejects the Reporter's text if it contains a number that is not in the facts. The report then uses its plain facts-only wording instead.
- **Short and honest beats impressive.** If the run went badly, the headline says so.
- **One line per repeated finding.** A finding that turns up on several watch checks, or on several runs, gets one line with the first and last time it was seen. Planted bugs that share one reason get the reason once.
- **Plain words.** No raw SonarQube issue keys (rule names with counts instead), no Stryker mutator names outside the `<details>` blocks ("planted bugs" instead), no check counts ("the Prover's checks all passed").
- **Short on the page.** Long lists (each planted bug, each raw message, each issue, the hour table, the weakest spots) go inside `<details>` blocks.
- **Fun, but never fake.** The crew's voice, "Bug of the night" and "Fix of the night" are written only from facts.
- **Nothing private.** No secrets, tokens or local home-folder paths appear in any format.

## Where each fact comes from

Each line of `events.jsonl` has a `type` and its `data`. These are the events the report reads:

| Report part | Events |
| --- | --- |
| Start, end time, commit, kind of run | `night.started` (end, commit, dirty, night), `night.until_end`; `scout.only` for a test run that began by starting over |
| Restarts and resumes | `night.picked_up` (the next step), `night.restarted`, `night.redone`, `lock.taken_over`, `reaper.killed`, `file.stage_redone`; the stop is the last line before them |
| Files picked | `scout.repo` (the SonarQube project, for each pull request's SonarQube page), `scout.plan`, `scout.file` |
| The rules of the issues | `plan.json` (each issue's rule, line and message), `writer.sonar_call` (the names Tirion's `show_rule` read) |
| The proof | `breaker.result` (caught, not caught, total), `startfix.decision`, `prover.check`, `prover.verdict` |
| The Writer | `writer.started`, `writer.finished` (cost, savings, SonarQube calls, session id), `writer.sonar_call` |
| Commits and pull requests | `file.committed`, `gatekeeper.pr`, `gatekeeper.waiting`, `gatekeeper.gate` (state, SHA, gate, issues), `gatekeeper.ready` |
| Each file's result | `file.started`, `file.finished` (status) |
| Approvals | `approvals.queued` |
| The survey | `survey.started` and `survey.part` (one line range each), `survey.file` (a file finished: score, caught, not caught, time, the runs that measured it), `survey.paused_for_gate`, `survey.cut_off`, `survey.redone` (why: a gate, the end of a run, a crash), `survey.no_tests`, `survey.failed`, and `survey.json` for the weakest spots of the whole map so far (state/survey-history.jsonl) |
| Watch mode | `watch.check`, `watch.pr`, `watch.upstream`, `watch.handback`, `watch.labelled` |
| Problems | `prover.agent_unavailable`, `scout.reasons_failed`, `survey.error`, `pause.unreadable` |
| Cost | `writer.finished`, `budget.charge` |
| Time worked | every line's timestamp: run time, active time and the longest quiet gap |

## Before it is sent: four questions

All four answers must be "yes".

| The organisers' word | Our question |
| --- | --- |
| Clear | Can someone get the run in 10 seconds from the headline, and all of it in 60 seconds from the summary? |
| Useful | Does every item link to its proof, and does "Needs you" say exactly what to do? |
| Honest | Is "what went wrong" second, and does it include the crew's own mistakes? |
| Fun | Would someone smile reading it: the crew's voice, the bug of the night, the voice note? |
