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

## One set of facts, five formats

All the formats are built from the same facts, so they never disagree. All of them are saved in the run folder every time, posted or not, so all can be shown in a demo.

1. **`runs/<run>/morning-report.md`:** the full report, with every link.
2. **The comic strip, "The night in 4 panels"** ("The run in 4 panels" for a daytime run): one line each, with an emoji, for 🌙 the start, ⛈️ the hardest moment, 🛠️ the best fix and ☕ the handover. The Reporter agent draws it from the facts, and it is checked number by number like the rest of its words: one invented number and all its words give way to the facts-only wording, whose panels are worked out from the facts alone (the hardest moment is the first cause with a time, like a network drop or a restart, else the costliest; the best fix is the green pull request whose tests gained the most, then the one that fixed the most issues). It sits under the headline in the full report and in the short version.
3. **The short version (Discord):** the headline, the comic strip, the summary, the two costliest causes of what went wrong, a link to every pull request (each failed or unfinished gate on its own line) and the planted bugs waiting for a decision: at most 20 lines. It is saved as `runs/<run>/morning-report-short.md` and posted to the webhook in `DISCORD_WEBHOOK_URL` as one message, with the voice note attached. Discord's limits are kept: the message's content holds at most 2000 characters, so a longer short version goes on, line by line, in one embed of the same message (at most 4096 characters; links work there too); a voice note over 10 MiB (a server's upload limit without boosts) is left off, and night.log says so. When the webhook is not set (or `--no-post`), nothing is posted, and night.log says so.
4. **The voice note, read by the Reporter:** one voice for the whole note, so it is easy to follow: the macOS voice in `report.voice` in graveyard.yml (Samantha by default); when that voice is not installed, the Mac's default voice reads it, so the note is never lost. It opens with "Good morning, this is the Graveyard Shift's Reporter." ("Hello, …" for a daytime run), then says when the crew clocked in, what was fixed, the planted bugs the tests caught before and after, the gates, the hardest part, what needs you and those things one by one, and signs off. It reads at a natural 170 words a minute and never speeds up. It runs at most 45 seconds and need not fill them: over that, it leaves out the least important line and reads again (the sign-off first, then when the crew clocked in, the list of what needs you, the tests, the gates, the hardest part), but never the fixes or what needs you. The numbers are those of the short version, checked the same way: a line holding a number the short version does not say is left out, and the fixes or what needs you say theirs in plain words instead ("What needs you is in the written report."). It is encoded at 64 kbps (`afconvert -b 64000`), far under Discord's 10 MiB. Saved as `runs/<run>/morning-report.m4a`, the script as it was read as `runs/<run>/morning-report-voice.txt`; night.log says how long it runs, in which voice, and any line left out. It is made on the machine that ran the run, with no paid service (macOS `say` and `afconvert`); elsewhere night.log says why there is none.
5. **The email digest:** the short version as a small HTML page, every pull request a link, the short version itself as its plain-text part, saved as `runs/<run>/morning-report-email.html`. When `RESEND_API_KEY` and `REPORT_EMAIL_TO` are set in `.env` (several addresses separated by commas; `REPORT_EMAIL_FROM` is optional, Resend's own `onboarding@resend.dev` by default, which delivers only to the Resend account's own address), it is sent through Resend's HTTP API with no package of its own. No line ever shows the key or the address, and a failed email never fails the report: night.log says why it was not sent.

The Night Board (step 12) shows the same facts as a one-page dashboard after the run.

`npm run report -- <run folder>` writes the report of any finished run from its folder, for example the first 6-hour run, which ended before step 11 existed (`--no-model` keeps the facts-only wording, `--no-post` neither posts nor emails). The night writes its own report after its end time, every format included. The code is `src/report/` (facts, rendering, the email digest, writing and posting), `src/roles/reporter.ts` (the agent and its number check), `src/tools/discord.ts`, `src/tools/voice.ts` and `src/tools/email.ts`.

## Who reads it

A busy senior engineer who has 60 seconds. So the page leads with what was fixed and what needs a person, says everything in plain words, and keeps the long lists (each planted bug, each raw message, each issue) inside `<details>` blocks, so it stays short on GitHub and the proof is one click away.

## The order

The sections always come in this order. "What went wrong" is second, before the details of the good news.

1. **The headline.** One sentence in the crew's voice that leads with what was fixed and what needs a person, never with the number of planted bugs. For example: "I fixed `<N>` SonarQube issues in `<M>` pull requests, and `<K>` things need you, about `<T>` minutes." A night (one that ran at night) opens with "Good morning."; a daytime run is called a run, never a night. When the network was down for a minute or more, the headline says for how long and how many files it cost.
   - **The comic strip**, "The night in 4 panels", right under the headline (see the formats above).
   - **The summary**, under the headline, at most 6 lines:
     - what was fixed: "Fixed `<N>` SonarQube issues in `<M>` pull requests.";
     - the gate: "SonarQube quality gate: Passed on `<P>` of `<M>` pull requests.";
     - the tests: "Tests: caught `<X>` of `<Y>` planted bugs before, `<Z>` after." (over the fixed files: before and after the Writer's tests);
     - "Needs you: `<K>` things, about `<T>` minutes.";
     - "Ran `<H h M min>`; Tirion, SonarQube and the Omega agents all worked in `<A>` of `<B>` hours.";
     - the restarts: "Restarts: 03:12 stopped, 03:13 picked up again from step 4 of 6.", or "No restarts." (the steps are the night's workflow steps: preflight, scout, files, survey and watch, report).
   - **When and where:** the kind of run, its repos, the date, the times and the time zone ("Sat 19 Dec 2026, 07:03–13:05 IST"), a link to the run's `night.log`, and the crew's commit.
   - **Planted bugs, explained once:** "Planted bugs are small deliberate bugs Stryker plants in a copy of the code, to see whether the tests notice."
2. **⚠️ What went wrong.** Everything the crew is not proud of, including its own mistakes, grouped by cause: one line per cause, never one per file. An optional sentence of the Reporter's comes first, then at most 8 causes, the costliest first (the ones that cost pull requests, then the agents', then the survey's; then by how many files, how often, and what they cost), and "… and N smaller causes, in the details below." for the rest. Each line is one sentence in the same shape: what happened (with its time span, for a network drop or a restart), "Cost:" what it cost, and whether it is fixed or what happens next ("**05:31–06:06** The network was down for 35 min …: Tirion could not start 18 times (“host not found”) and the Prover agent's calls failed 18 times (“fetch failed”). Cost: 5 files: …; fixed: it came back."). Below the list, a "File by file" `<details>` block gives each cause's lines, file by file, each with its first raw message and a pointer to night.log for the rest. The causes:
   - the network: when it dropped and for how long, recognised in the Writer runs' stderr and the agents' errors, and the files it cost (never blamed on Tirion);
   - pull requests whose SonarQube gate fails, named by number (❌);
   - planted bugs the tests could not catch, waiting for a person;
   - files the Prover could not prove (the tests, the fix, or both), files the clock stopped part-way, files with nothing to prove (no planted bug lands on their issue lines);
   - files Stryker failed on, and how many of them no test reaches (Stryker's own words, or the survey's records when the log cut its message short): "Stryker failed on 6 files: no test reaches any of the 6";
   - the agents: a Prover answer cut off at max_tokens apart from its network errors, an agent that could not run (for example a model the budget refused);
   - restarts after a crash, and what was redone;
   - anything the crew could not read (GitHub, SonarQube, the pause switch, a check that never finished);
   - the survey: files no test reaches (each counted once, however often the log says it), files it failed on, parts cut off.
   - **🔁 Working as designed**, its own section after it: the crew's routine, counted apart so it never reads as a failure: hand-backs from the Prover that ended in a pass (and the Writer runs they cost), restarts that redid nothing, survey parts measured again after an interruption, planted bugs that would not compile.
3. **✅ What was done.** One entry per pull request, each with:
   - a link to the pull request (opened into the target's main branch and never merged by the crew);
   - the file and the SonarQube issues it fixes, as rule names with counts ("“Number static methods and properties should be preferred over global equivalents” ×12"), never raw issue keys;
   - the proof in plain words: planted bugs caught before and after the Writer's tests and on the changed lines after the fix, and "the Prover's checks all passed" (or how many failed), never a count of passed, failed and skipped checks;
   - the quality gate status next to the commit SHA it applies to, with links to the pull request's SonarQube page and its check runs;
   - planted bugs a person approved: their shared reason said once, the bugs themselves in a `<details>` block;
   - in a `<details>` block: each issue as SonarQube words it, with its line, and the commits.
4. **🕐 The run, hour by hour.** One line (in how many hours Tirion, SonarQube and the Omega agents all worked, and how many were idle), then a small table from the log in a `<details>` block: for each clock hour, Tirion's runs and minutes, SonarQube's checks (issues read, rules read, gates read, gates passed), each Omega agent's model calls (Scout, Prover, Reporter) and the bugs Stryker planted. An hour where nothing ran says so plainly.
5. **🧪 The test-strength map.** One line with the map's score and a link to `survey.md`, the weakest spot, and "Bug of the night" ("Bug of the run" for a run): the sneakiest planted bug the tests missed, in plain words (the function, the line, what was changed into what). The five weakest spots (the functions with the most planted bugs no test caught) and Stryker's own wording of the bug wait in a `<details>` block.
6. **🙋 Needs you.** Only what needs a person. How many things and about how long, said once ("4 things, about 34 minutes in all:"; 10 minutes for each pull request or failed gate, 2 for each planted bug), then the exact actions, with links:
   - the pull requests to review and merge (fixed, and no gate that failed), on one line: "the crew never merges";
   - the planted bugs waiting in the approval inbox, in one line: "Decide on N planted bugs in M files that the tests cannot catch (`npm run approve`)", never "gave up". The bugs wait in a `<details>` block, file by file, each with the Prover agent's own reason (equivalent, or only out of the tests' reach, and what it would do in the real app), once when they share it, never a blanket "possibly harmless". Once decided, they say "approved by a person" with that person's name and reason, never "approved as harmless", in a "Decided since the night" block;
   - each pull request whose gate fails: "Close #N (`file`), or add the test: its SonarQube gate fails on …";
   - then one line that is not a to-do: "Not for you: of the N files left unfinished, the Scout can retry …" (those the clock stopped, those lost to the network, those it gave up on), and those with nothing to prove stay refused unless their code changes.
   - When nothing needs a person: "Nothing. Have a coffee."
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
- **The agent's words arrive.** The Reporter has room for its whole answer (8,192 output tokens, thinking included, also as its budget reserve in the night). An answer that cannot be read (cut off at its output limit, or with no headline) is asked for once more; only then does the report fall back to the facts-only wording, and night.log says why in its own line, with the provider's stop reason when the answer was cut off.
- **The network does not lose the report.** When the Reporter, the Discord post or the email fails because the network is down, the report waits for it as the crew does (looking every minute), up to 15 minutes, then tries again; if it is still down, the failure is said and the report stands. `npm run report` waits the same way.
- **Short and honest beats impressive.** If the run went badly, the headline says so.
- **One line per repeated finding.** A finding that turns up on several watch checks, or on several runs, gets one line with the first and last time it was seen. Planted bugs that share one reason get the reason once.
- **Plain words.** No raw SonarQube issue keys (rule names with counts instead), no Stryker mutator names outside the `<details>` blocks ("planted bugs" instead), no check counts ("the Prover's checks all passed").
- **Short on the page.** Long lists (each planted bug, each raw message, each issue, the hour table, the weakest spots) go inside `<details>` blocks.
- **Fun, but never fake.** The crew's voice, the comic strip, the voice note and "Bug of the night" are written only from facts: light and friendly, no jokes about people, and what went wrong is still said plainly.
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
