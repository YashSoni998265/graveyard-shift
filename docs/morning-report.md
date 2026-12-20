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
2. **The Discord message:** the short version, at most 15 lines so it fits on a phone screen, posted to the webhook in `DISCORD_WEBHOOK_URL` with the voice note attached. When the webhook is not set, the report is still saved, and night.log says it was not posted.
3. **The voice note:** at most 30 seconds, the crew reading the headline and "Needs you" aloud. It is made on the machine that ran the night, with no paid service.

The Night Board (step 12) shows the same facts as a one-page dashboard after the run.

`npm run report -- <run folder>` writes the report of any finished run from its folder, for example the first 6-hour run, which ended before step 11 existed (`--no-model` keeps the facts-only wording, `--no-post` never posts). The night writes its own report after its end time. The code is `src/report/` (facts, rendering, writing and posting), `src/roles/reporter.ts` (the agent and its number check), `src/tools/discord.ts` and `src/tools/voice.ts`.

## The order

The sections always come in this order. "What went wrong" is second, before the details of the good news.

1. **The headline.** One sentence with three numbers, in the crew's voice, and how long the run ran. For example: "Good morning. I planted `<N>` bugs in your code, fixed `<N>` SonarQube issues, and refused to touch `<N>` files. I worked `<H h M min>` without anyone touching me."
2. **⚠️ What went wrong.** Everything the crew is not proud of, including its own mistakes:
   - restarts after a crash, and what was redone;
   - hand-backs: where the Prover sent the Writer's work back, and why;
   - files the crew gave up on or refused;
   - survey files cut off, and work thrown away;
   - checks or agents that could not run (for example a model the budget refused);
   - anything the crew could not read (GitHub, SonarQube, a check that never finished).
3. **✅ What was done.** One line per pull request, each with:
   - a link to the pull request (opened into the target's main branch and never merged by the crew);
   - the file and the SonarQube issues it fixes;
   - the proof: planted bugs caught before and after the Writer's tests, and the Prover's checks;
   - the quality gate status next to the commit SHA it applies to, with a link to the check runs.
4. **🕐 The run, hour by hour.** A small table from the log: for each clock hour, Tirion's runs and minutes, SonarQube's checks (issues read, rules read, gates read, gates passed), each Omega agent's model calls (Scout, Prover, Reporter) and the mutants Stryker planted. An hour where nothing ran says so plainly.
5. **🧪 The test-strength map.** The survey's five weakest spots (the functions with the most planted bugs no test caught), each file's mutation score, and a link to `survey.md`. "Bug of the night" is the sneakiest planted bug the tests missed.
6. **🙋 Needs you.** The exact actions, with links and a time estimate ("about 10 minutes"):
   - the pull requests to review and merge;
   - each file whose mutants wait in the approval inbox: "waiting for you: approve N mutants" (`npm run approve`), never "gave up". Each mutant comes with the Prover agent's own reason (equivalent, or only out of the tests' reach, and what it would do in the real app), never a blanket "possibly harmless". Once decided, it says "approved by a person" with that person's name and reason, never "approved as harmless";
   - the files the crew refused or gave up on, and why.
7. **💡 Suggestions.** In their own section, never mixed into the findings.
8. **💸 The footer:**
   - the cost: Tirion's reported cost for each Writer run plus every agent call;
   - Tirion's own savings;
   - the number of Writer runs;
   - how long the run ran unattended, its active time and its longest quiet gap;
   - when the next run starts.

## Rules

- **Every number comes from the run's own records.** `src/report/facts.ts` computes every number from `events.jsonl`. The Reporter, an Omega agent, only writes the words around the facts.
- **No invented number is ever sent.** A checker rejects the Reporter's text if it contains a number that is not in the facts. The report then uses its plain facts-only wording instead.
- **Short and honest beats impressive.** If the run went badly, the headline says so.
- **One line per repeated finding.** A finding that turns up on several watch checks, or on several runs, gets one line with the first and last time it was seen.
- **Fun, but never fake.** The crew's voice, "Bug of the night" and "Fix of the night" are written only from facts.
- **Nothing private.** No secrets, tokens or local home-folder paths appear in any format.

## Where each fact comes from

Each line of `events.jsonl` has a `type` and its `data`. These are the events the report reads:

| Report part | Events |
| --- | --- |
| Start, end time, commit | `night.started` (end, commit, dirty), `night.until_end` |
| Restarts and resumes | `night.picked_up`, `night.restarted`, `night.redone`, `lock.taken_over`, `reaper.killed` |
| Files picked | `scout.repo`, `scout.plan`, `scout.file` |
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
| Clear | Can someone get the run in 10 seconds from the headline? |
| Useful | Does every item link to its proof, and does "Needs you" say exactly what to do? |
| Honest | Is "what went wrong" second, and does it include the crew's own mistakes? |
| Fun | Would someone smile reading it: the crew's voice, the bug of the night, the voice note? |
