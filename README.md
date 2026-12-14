# Provenance: proof of authorship for remote technical hiring

> Recruiting tools rank candidates; they don't check that a candidate exists or wrote the code they show.
> Provenance has the candidate **prove it on their own code**, and gives the recruiter a **trust score in which every point has a stated reason**.

**Challenge track:** Proof of work, with the recruiter-workflow trust score as its output.

## The problem

- Gartner projects that by 2028, 1 in 4 candidate profiles will be fake. 6% of surveyed candidates admit to interview fraud.
- CrowdStrike: North Korean operatives were hired at 320+ companies in 12 months, using real-time deepfakes in interviews.
- A GitHub profile is the standard proof of skill, and it is trivial to borrow. Anyone can type `torvalds` into an application form.

## How it works

The recruiter creates a verification (name, GitHub username, stated location). The candidate gets a link, which can also go in the interview's calendar invite.

| Layer | What it checks | How |
|---|---|---|
| **1. Account ownership** | Does the candidate control the GitHub account they claim? | A one-time token must appear in a public gist or the profile bio. It works like DNS TXT verification, for developers. No OAuth app or password is involved. |
| **2. History integrity** | Was the profile assembled or faked? | Account age, ratio of forks to original repos, repos bulk-created on one day, commits linked to the account, **rewritten or backdated history** (many commits with one committer timestamp but author dates months apart), and **commit timezone compared with the stated location**. The UTC offset comes from each commit's raw `Date:` header, which the REST API normalizes away. |
| **3. Rapid recall** | Do they *remember* their own code, or are they looking it up? | Up to 5 multiple-choice questions, 20 seconds each, built from the candidate's own repositories: which package a project depends on, which file lives in a folder, which function a file defines, which repository holds a path, which commit belongs to a repository. **Every decoy is real material from the candidate's own code** (files from other folders, functions from other files, their other repositories and commits) and matches the answer's naming style, so the right answer never stands out. The server hands out one question at a time and times each answer itself. The author answers in seconds; an impostor guesses wrong or slows down to search. "I don't remember" is always allowed and costs nothing, so wrong picks read as guessing. |
| **4. Live authorship task** | Did they actually write this code? | Provenance picks a source file **the candidate committed to** in their own repo. An OpenAI model (default `gpt-6-luna`, the cheapest current text model) chooses a function and injects **one realistic bug**, then writes a symptom-style hint and a "why is it designed this way?" question. The candidate has 10 minutes. The real author finds it quickly; someone with a borrowed profile doesn't. |
| **5. Session integrity** | Were they coached, or were they pasting? | Aggregate browser signals only: paste volume, text inserted without keystrokes (automation), focus loss and time away, and **typing-rhythm variation**, one number that exposes scripted input. |

**Trust score:** the score starts at 50, and every signal adds or subtracts a stated number of points with a plain-language reason. For example, *"+30 Fixed the injected bug in their own code in 2.1 min"* or *"−12 Commits come from UTC+09:00, but the candidate claims America/New_York"*. The bands are Verified (75 or more), Needs review (50–74) and High risk (under 50). The score stays *Provisional* until every layer is complete. **Verified also requires proof of account control:** a high score without it is capped at Needs review, and the report says why.

**Why two authorship tests?** Finding an injected bug proves *skill*, and any strong developer (or an AI on a second screen) can find a bug in anyone's code. Rapid recall proves *memory* of the codebase, which only the author has, under time pressure that leaves no room to search. Together they separate "can code" from "wrote this code".

### Fits the existing hiring flow

- **Calendar invite:** an `.ics` with the candidate link and the interviewer's report link, ready to attach to the interview.
- **ATS:** a JSON report endpoint, plus a webhook (`ATS_WEBHOOK_URL`) that fires `candidate.verification.completed` with the score and reasons.
- **Badge:** an embeddable SVG (`/badge/:id.svg`) for an ATS note, a DevSpot profile or a README.
- **Video call:** the check runs before the call, so interviewers open the report and know which claims to probe.

### Privacy by design

- No camera, microphone, face, voice or screen recording. **Nothing biometric is collected at all.**
- No keystroke log. The browser keeps running aggregates (counts and one rhythm statistic) and sends only those.
- One click (or `DELETE /api/verifications/:id`) removes everything held about the candidate.

### Robust by design

- **Deterministic checks win when they are conclusive.** If the bug line is restored exactly, it counts as fixed, whatever the model says. The model judges alternative fixes and grades the explanation, and every answer is validated against a schema before it is used.
- **Prompt-injection safe.** Candidate code and text are passed to the grader as data, and the system prompt tells it never to follow instructions inside them.
- **Works without an API key.** If no OpenAI key is set (or the model is unavailable), a deterministic mutator (for example `>` to `>=` or `&&` to `||`) builds the task, aligned to the enclosing function, and a heuristic grades the explanation. The report says which method was used.

## Run it

Requires Node 20 or later.

```bash
npm install
cp .env.example .env      # add GITHUB_TOKEN (recommended) and OPENAI_API_KEY (optional)
npm start                 # http://localhost:3000
npm run demo              # demo mode: works offline, no tokens needed (see below)
npm test                  # offline tests for grading, scoring, recall, demo mode and integrations
```

### Demo mode

`npm run demo` (or `DEMO_MODE=1`) builds in GitHub data for two **fictional** developers. It is answered at the HTTP layer, so the history analysis, task generation, recall questions and grading all run exactly as they do against real GitHub. It needs no network, no token and no API key, and it can't hit rate limits during a live pitch or a recording.

| Account | Story | Expected result |
|---|---|---|
| `@ada-demo`, stated location `Europe/Berlin` | Honest developer: 6-year account, 5 original projects, 43 commits spread over time, commits from Berlin | Verified |
| `@quick-hire-dev`, stated location `America/New_York` | Fraud pattern: 40-day account, 6 repos created on one day, a copied project whose history was rewritten in one operation, commits from UTC+09:00 | High risk, before the candidate even starts |

- The recruiter console shows one-click buttons for both accounts and a **Reset demo** button.
- Fictional accounts can't publish a real gist, so the candidate page offers **Publish the gist for me (demo)**. It adds the token to the account's simulated gists, and the normal ownership check then finds it.
- Every report for a demo account is labeled *demo account · simulated GitHub data*. Demo runs are stored in `data/demo-db.json`, separate from real candidates. Any other username still uses real GitHub.

| Variable | Purpose |
|---|---|
| `OPENAI_API_KEY` | OpenAI key for task generation and grading. Optional. |
| `OPENAI_MODEL` | Defaults to `gpt-6-luna` ($0.10 / $0.50 per million input / output tokens). Any chat model works; one without Structured Outputs automatically falls back to JSON mode. |
| `GITHUB_TOKEN` | A no-scope token raises the GitHub limit from 60 to 5,000 requests/hour. One verification uses about 15 requests. |
| `ATS_WEBHOOK_URL` | Optional URL to POST to when a candidate completes. |
| `PUBLIC_URL` | The base URL used in candidate links and invites. |

## 3-minute demo script

Run `npm run demo`. Every step below also works with real GitHub accounts.

1. **Recruiter console** (`/`): click the `@quick-hire-dev` preset and create the verification. Open the report: before the candidate does anything, **History integrity** flags a 40-day-old account, a bulk-created portfolio, a rewritten history and commits from UTC+09:00 for a "New York" candidate. Then create one for `@ada-demo`.
2. **Candidate link** (`/c/:id`) for `@ada-demo`: show the token step (click *Publish the gist for me (demo)*, then *Verify account*). Then the **rapid recall** round: five 20-second questions about the candidate's own repositories, answered with keys 1–4.
3. **Honest run:** answer recall questions instantly, fix the bug and answer the design question. The report shows each recall question with the answer time, the diff with the injected line highlighted, the score, and the reasons. The badge turns green.
4. **Impostor run:** a second verification of `@ada-demo`, the "borrowed real profile" case, where the history looks clean. Skip the token step, guess the recall questions (or switch tabs to search, and watch the clock run), paste code, give a vague answer. The result is **High risk**, with every reason listed.

## API

| Method | Path | |
|---|---|---|
| `POST` | `/api/verifications` | Create (`candidateName`, `githubLogin`, `candidateEmail?`, `role?`, `claimedTimezone?`, `interviewAt?`) |
| `GET` | `/api/verifications` | List with scores, newest first. Query: `q` (search), `result` (`Verified`, `Needs review`, `High risk`, `Provisional`), `stage` (`waiting`, `in_progress`, `finished`), `page`, `pageSize` (max 50) |
| `GET` | `/api/verifications/:id/report` | Full report with trust breakdown (for the ATS) |
| `GET` | `/api/verifications/:id/invite.ics` | Calendar invite |
| `GET` | `/badge/:id.svg` | Status badge |
| `POST` | `/api/verifications/:id/reanalyze` | Re-run the history analysis |
| `DELETE` | `/api/verifications/:id` | Delete all candidate data |
| `POST` | `/api/demo/publish-gist/:id` | Demo mode only: simulate the candidate publishing the token gist |
| `POST` | `/api/demo/reset` | Demo mode only: delete every demo verification |
| `POST` | `/api/verifications/:id/ownership` | Candidate: check the token (`{skip:true}` to continue without it) |
| `POST` | `/api/verifications/:id/recall/next` | Candidate: get the next recall question (the server starts its clock) |
| `POST` | `/api/verifications/:id/recall/answer` | Candidate: answer it (`qid`, `choice` or `-1` for "I don't remember", `blurred`) |
| `POST` | `/api/verifications/:id/start` | Candidate: start the timed task (after the recall round) |
| `POST` | `/api/verifications/:id/submit` | Candidate: submit code, explanation and aggregate telemetry |

## Architecture

```
public/            no-build frontend (recruiter console, candidate flow, report)
server.js          Express routes, background jobs
src/github.js      GitHub REST + .patch timezone extraction + ownership check
src/signals.js     history-integrity signals
src/taskgen.js     file selection, LLM task generation, deterministic fallback
src/recall.js      rapid recall questions with own-code decoys, answer statistics
src/demo.js        demo mode: fictional GitHub accounts answered at the HTTP layer
demo/repos/        source code of the fictional developer's project
src/grader.js      deterministic and LLM grading (structured JSON output)
src/trust.js       explainable trust score
src/integrations.js  .ics, badge, ATS webhook
src/llm.js         OpenAI wrapper (strict JSON schema, JSON-mode fallback, zod validation, graceful degradation)
```

## Known limitations (and next steps)

- **The original file is public.** An impostor could diff against GitHub on a second device. Focus-loss tracking catches lookups on the same machine, and the design question tests *why*, not *what*. Next step: generate tasks from private-repo files through a GitHub App install.
- Some recall questions can be narrowed down by topic (a `rules/` path probably belongs to the ESLint plugin, not the HTTP client). Answer time still separates recall from reasoning, and the next step is to have the model rate each question's guessability and drop the easy ones.
- The timezone signal has innocent explanations (travel, VPN, a wrong clock). It is weighted as one input and always shown with its reason, never as a verdict.
- The JSON-file store and the unauthenticated recruiter API are for the hackathon demo only. Production would need SSO for recruiters and a real database.
- Next: a GitHub OAuth option alongside the gist token, GitLab support, and native Greenhouse and Lever integrations.
