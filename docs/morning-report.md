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

## Every line true

Run 3's report (runs/2026-12-22, sent at 06:59) got most numbers right, but four lines said things the run did not do. These rules keep them from coming back:

- **The newest reading stands.** A pull request is read by the Gatekeeper and then, every 15 minutes, by watch mode. The report takes the newest reading, whoever made it (Run 3's #15: "gate not read", when watch mode had read it at 06:51).
- **The quality gate and the CI checks are apart.** "SonarQube's quality gate passed on N of M pull requests" counts SonarQube's gate only. A CI check that failed is named, with why in its own words: its error annotation on GitHub (Run 3's #15: “Tests, mutants and SonarQube Cloud” failed: “Stryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step”). The crew records the annotation with each reading; for a run whose records do not keep it, `npm run report` reads it from GitHub, and a check GitHub says nothing about is named alone.
- **Ready means all three.** A pull request is ready to merge only when its checks passed, its gate passed and SonarQube shows no open issue on it. A fix that brought a new issue says so ("fixed 1 issue, but SonarQube found 2 new ones in the fix", Run 3's #14: S2310 “Remove this assignment of "i"” on lines 55 and 56) under What went wrong and Needs you, and is never the best fix.
- **Part-way means started.** A file the clock stopped is part-way only when it did some work (planted bugs counted, a Writer run, a commit); the others never started ("1 file part-way and 9 not started"). The headline says it in those words too, and the Reporter's words are dropped for the facts-only wording when they count a file that never started as part-way.
- **A drop's number is that drop's own.** The network's line gives each drop its own count beside its own time: Run 3's 04:19 drop stopped 15 reads of a pull request and its 01:17 drop 1, never "04:19 … 16 times". Two pull requests with the same number in two repos (actual #5, hono #5) are two lines, each with its file.
- **The run's own clock.** Every time and date is said in the run's own time zone, never the machine's, so a report rebuilt on a server in UTC reads the same as the one written on the laptop that ran the night. The night records its zone (`timeZone` on `night.started`); for a run from before that, the zone comes from its records: the night's end on its own clock ("the night ends at 06:55") beside the same moment in UTC, or the first night.log line beside its event, named by the zone that has that offset (+05:30 is IST).
- **The whole cost.** The Reporter's own model call counts in the cost and in the hour it answered. It is only known once the agent answers, so the cost and the hours are worked out again after it.
- **An estimate looks like one.** The time a person needs is rounded to 5 minutes and said in hours and minutes ("about 2 h 25 min").
- **A report written again says so.** At the bottom: "Written again at 10:40 from the night's records; first sent at 06:59."

## The crew lives up to it

- **The same rule for ready.** The Gatekeeper's reading passes only with the checks passed, the gate passed and no open issue. A fix that brings a new issue goes back to the Writer with that issue, like a failed gate (surviving mutants to Writer A, other issues to Writer B), within the file's hand-backs. Watch mode never labels such a pull request `graveyard:ready`, and takes the label off one that has it (it looks at GitHub's own labels first); a later clean reading labels it again.
- **The network, in gh's own words.** gh is written in Go, and a dropped connection reaches it as Go's words: "read tcp", "dial tcp", "write tcp", "connection reset by peer", "i/o timeout", "TLS handshake timeout", "no such host". The network rule (`networkError` in `src/report/facts.ts`) knows them, so the crew waits for the network instead of giving the file up (Run 3, 06:35: #15). The crew matches the full error; the report matches the line the log kept, and "read tcp" also names the line the log cut short ("read: connection rese…").

## One short version, four places

The same short version, in the same order, in Discord, the email, the top of `morning-report.md` and the voice note (`src/report/short.ts`):

1. **"Good morning. Here is what happened while you were asleep."** ("Hello. Here is what happened during the run." for a daytime run), with the date, the times and the repos on a small line under it.
2. **✅ Done:** the issues fixed in the pull requests ready to merge, SonarQube's quality gate, and the planted bugs the tests caught before and after (over every pull request the crew opened). When a pull request's newest reading shows surviving-mutant issues, the same sentence says so: "…, 59 of 59 after; then CI found 1 more on #3's changed lines that no test catches" (Run 2's #3, line 506).
3. **⚠️ What went wrong:** never cut to make room: its 3 costliest causes, one line each in plain words (a pull request that cannot merge first: its work is done; then lost pull requests, the agents, the survey), and how many more are in the full report.
4. **🙋 Needs you, with the time it takes:** review and merge the ready pull requests; fix, re-run or close each one that needs a look; decide on the planted bugs waiting (`npm run approve`). "Nothing. Have a coffee." when nothing does.
5. **🕐 Every hour:** one row of squares per tool, one square per clock hour of the run: 🟩 when the tool worked in that hour, ⬜ when it sat idle. Tirion (its runs), SonarQube (its gate reads) and the Omega agents (their calls), each with its count for the run, counted the same way as the hour-by-hour table.
6. **🎞️ The night in 4 panels** ("The run in 4 panels"): 🌙 the start, ⛈️ the hardest moment, 🛠️ the best fix and ☕ the handover, each with the time or pull request it is about. The Reporter agent draws the panels from the facts, checked number by number; the best fix is always a ready pull request (the one whose tests gained the most, then the one that fixed the most issues), and a panel that names another gives way to the facts-only one.
7. **A small footer:** the voice note, where the full report is, the restarts and the cost; and the "written again" line when there is one.

Each section has a heading and a blank line after it, and at most 3 bullets, each on one line.

### The formats

- **Discord** (`morning-report-short.md`, and `morning-report-discord.json` as it is posted): the text in one message under 2,000 characters, in Discord's own markdown (`##` and `###` headings, `-#` small lines), with the voice note attached. The pull requests' links go in an embed card under it, split into ✅ Ready to merge and ⚠️ Needs a look (and ⏳ Checks still running), grouped by repo, so a night with 30 pull requests still fits. Discord's limits are kept and checked (`discordLimits`): 2,000 characters of text, at most 10 embeds, a title at most 256, a field's name at most 256 and its value at most 1,024, at most 25 fields, 6,000 characters in all; a text over 2,000 first loses its links, then has its long lines cut, and what went wrong is never left out. A voice note over 10 MiB (a server's upload limit without boosts) is left off, and night.log says so. Posted to the webhook in `DISCORD_WEBHOOK_URL`; when it is not set (or `--no-post`), nothing is posted.
- **The email** (`morning-report-email.html`): a real HTML email that looks right in Gmail: a 600 px card with three big numbers at the top (issues fixed, pull requests ready, quality gates passed), What went wrong and Needs you in coloured boxes, every pull request as a link grouped by repo, the hours as a small table, the 4 panels as a 2 × 2 grid of cards, and the voice note attached as `morning-report.m4a`. Tables and inline styles only: Gmail strips `<style>` blocks, classes, flexbox and grid. Its plain-text part is the Discord text. When `RESEND_API_KEY` and `REPORT_EMAIL_TO` are set in `.env` (several addresses separated by commas; `REPORT_EMAIL_FROM` is optional, Resend's own `onboarding@resend.dev` by default, which delivers only to the Resend account's own address), it is sent through Resend's HTTP API with no package of its own. No line ever shows the key or the address, and a failed email never fails the report: night.log says why it was not sent.
- **`morning-report.md`:** the short version on top (the panels as a 4-column table), then a line and "🔎 The details", each part in its own fold: what went wrong file by file (every cause with what it cost and whether it is fixed, the first raw message of each, and the crew's routine apart); each pull request (its proof, its newest reading with the checks and the gate apart, its open issues, its commits); the night hour by hour; the test-strength map; needs you in full, with the planted bugs waiting and the Prover's reason for each; suggestions; cost and time.
- **The voice note** (`morning-report.m4a`, its script in `morning-report-voice.txt`): the Reporter reads the short version's own lines in one voice (the macOS voice in `report.voice` in graveyard.yml, Samantha by default; the Mac's default voice when that one is not installed), in the same order: what was done, what went wrong, what needs you. It reads at a natural 170 words a minute and never speeds up, and runs at most 45 seconds: over that it leaves out the sign-off first, then the rest of the good news, then the later lines of what went wrong, but never the first line of what was done or of what went wrong, or what needs you. Its numbers are the Discord text's: a line holding another number is left out, and a line never left out says its plain words instead. Encoded at 64 kbps (`afconvert -b 64000`), made on the machine that ran the run with no paid service (macOS `say` and `afconvert`); elsewhere night.log says why there is none.

All of them are saved in the run folder every time, posted or not, so all can be shown in a demo. The Night Board (step 12) shows the same facts as a one-page dashboard after the run.

## The Night Board

The one-page dashboard of the night (`src/board/`), for a judge who has seconds:

- **On top, the short version as it is:** read back from `morning-report.md`'s own top, so every line is in the same words (while a night still runs, the same lines from the facts so far): the greeting, ✅ Done, ⚠️ What went wrong (near the top, never folded away; its "N more causes in the details below" opens a fold that lists them, in the report's words), 🙋 Needs you, the 🕐 Every-hour squares, and the 4 panels as a real comic strip: four boxes side by side (2 × 2 on a phone), each with its big emoji, its title, its time or pull request and its one line.
- **No number worded by the board itself:** its counters come from the facts with the report's own words (`src/report/counters.ts`): files worked on and not started (part-way means started), pull requests ready to merge and needing a look, Tirion runs, Breaker runs, survey parts, watch checks and the cost. A replay counts them as the facts stood at that moment.
- **Its footer** points to morning-report.md for every detail ("📄 Every detail: morning-report.md", linked), since each pull request's proof and the planted bugs waiting are only there; morning-report.md itself keeps "Every detail is below".
- **Under them:** the voice note as a player (with what it says), and every pull request as a link, grouped by repo, under ✅ Ready to merge, ⚠️ Needs a look (with why) and ⏳ Checks still running.
- **The night itself:** the six roles (Scout, Breaker, Writer, Prover, Gatekeeper, Reporter) with the one at work highlighted, the file at work (a fix, or a survey part), counters, the night's own last log lines (headed "as written then", so no one reads them as today's count), "OFFLINE since …" when no line came for 20 minutes (a running step writes one at least every 5, an idle night every 15), and SonarQube's open issues as a chart: each repo's main branch as watch mode read it, and the open issues on the night's pull requests at each reading.
- **Hour by hour:** whether Tirion, SonarQube and the Omega agents each worked, one cell per clock hour, counted the same way as the morning report (its own hour rows).

`npm run board -- runs/<run>` serves it on http://127.0.0.1:4646/ (`--port` for another): it needs only the run folder, no keys, and writes nothing. The page follows a live night as it runs (every 5 seconds, only the parts that changed), and its slider replays a finished night from its records, minute by minute; with no folder named it follows the live night (state/current-night.json), else the newest run. At the end of each night, after the morning report, the night saves `runs/<run>/night-board.html`: the board as the night ended, with no script and the voice note inside it, so it opens and plays from the repo with nothing running, and reads on a phone (`npm run board -- runs/<run> --save` writes it for any run). Its footer says when it was really saved: "Saved at 06:59 on Tue 22 Dec 2026 with the morning report", or, saved later, "Saved at 16:40 on Tue 22 Dec 2026 from the night's records; its last line is from 06:59 on Tue 22 Dec 2026" ("Saved again at …; first saved at …" when the night saved one first). No home-folder path appears on it.

`npm run report -- <run folder>` writes the report of any finished run from its folder (`--no-model` keeps the facts-only wording, `--no-post` neither posts nor emails). The night writes its own report after its end time, every format included. The code is `src/report/` (facts, the short version, the full report, the email, writing and posting), `src/roles/reporter.ts` (the agent and its number check), `src/tools/discord.ts`, `src/tools/voice.ts` and `src/tools/email.ts`.

## Who reads it

A busy senior engineer who has 60 seconds. So the top leads with what was done, what went wrong and what needs a person, says everything in plain words, and keeps every detail one click away in its fold.

## Rules

- **Every number comes from the run's own records.** `src/report/facts.ts` computes every number from `events.jsonl` and the files its events point to (`gate-N.json` for the issues of a reading, the start-fix decisions for the tests before and after). The Reporter, an Omega agent, only writes the words around the facts.
- **No invented number is ever sent.** A checker rejects the Reporter's text if it contains a number that is not in the facts. The report then uses its plain facts-only wording instead.
- **The agent's words arrive.** The Reporter has room for its whole answer (8,192 output tokens, thinking included, also as its budget reserve in the night). An answer that cannot be read (cut off at its output limit, or with no headline) is asked for once more; only then does the report fall back to the facts-only wording, and night.log says why in its own line, with the provider's stop reason when the answer was cut off.
- **The network does not lose the report.** When the Reporter, the Discord post or the email fails because the network is down, the report waits for it as the crew does (looking every minute), up to 15 minutes, then tries again; if it is still down, the failure is said and the report stands. `npm run report` waits the same way.
- **Short and honest beats impressive.** What went wrong is never cut to make room.
- **One line per repeated finding.** A finding that turns up on several watch checks, or on several runs, gets one line with the first and last time it was seen. Planted bugs that share one reason get the reason once.
- **Plain words.** No raw SonarQube issue keys (rule names with counts instead), no Stryker mutator names outside the details ("planted bugs" instead), no check counts ("the Prover's checks all passed").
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
| Commits and pull requests | `file.committed`, `gatekeeper.pr`, `gatekeeper.waiting`, `gatekeeper.ready` |
| Each reading of a pull request | `gatekeeper.gate` and `watch.pr`, the newest first: the CI checks (`checks`, `failed`, `failedChecks` with each one's annotation), SonarQube's gate (`gate`), the open issues (`issues`, `issueDetails`); older records say it in their line ("2 of 2 checks passed; SonarQube gate OK; 2 open issues"), and `gate-N.json` keeps the issues of the Gatekeeper's readings |
| Each file's result | `file.started`, `file.finished` (status) |
| Approvals | `approvals.queued` |
| The survey | `survey.started` and `survey.part` (one line range each), `survey.file`, `survey.paused_for_gate`, `survey.cut_off`, `survey.redone`, `survey.no_tests`, `survey.failed`, and `survey.json` for the weakest spots of the whole map so far (state/survey-history.jsonl) |
| Watch mode | `watch.check`, `watch.pr`, `watch.upstream`, `watch.handback`, `watch.labelled`, `watch.unlabelled` |
| Problems | `prover.agent_unavailable`, `scout.reasons_failed`, `survey.error`, `pause.unreadable` |
| Cost | `writer.finished`, `budget.charge` (the Reporter's own too) |
| A report written again | `report.written` (when the first one was written, and whether it was sent) |
| Time worked | every line's timestamp: run time, active time and the longest quiet gap |

## Before it is sent: four questions

All four answers must be "yes".

| The organisers' word | Our question |
| --- | --- |
| Clear | Can someone get the run in 10 seconds from the top, with a blank line between its sections and at most 3 bullets in each? |
| Useful | Does every pull request link to its proof, and does "Needs you" say exactly what to do and how long it takes? |
| Honest | Is every line true against the records, is "What went wrong" never cut, and does it include the crew's own mistakes? |
| Fun | Would someone smile reading it: the crew's voice, the 4 panels, the voice note? |
