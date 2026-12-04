# Section R — Real-world run (the “What the Ice Kept” log): stress results

Every part of this section was run through the standard stresses (a–j) and out-of-the-box stresses (k…) with the stress harness (`akowe/tools/stress`). Nothing in the product was changed; this is a list of findings for the author to decide on.

**Legend:** ✅ HANDLED — the book still finished, nothing lost · 🟡 SAFE STOP — paused with a clear problem; after the fault was removed, Resume finished the book · ❌ PROBLEM · ⚠️ WORKED BUT RISKY.

Re-run: `cd akowe && python -m tools.stress.run --section R` (one part: `--parts 1`; some stresses: `--stress a,k`).

## Summary

| ID | Part | ✅ | 🟡 | ❌ | ⚠️ |
|---|---|---|---|---|---|
| R-1 | one AI times out on every call of one kind while two others work | 7 | 0 | 0 | 0 |
| R-2 | an answer that arrives late | 3 | 0 | 0 | 0 |
| R-3 | every AI times out | 0 | 2 | 0 | 0 |
| R-4 | a stop while the author is away | 0 | 3 | 0 | 0 |
| R-5 | the finished book without a pen name | 2 | 0 | 0 | 0 |
| R-6 | a long sentence repeated across chapters | 1 | 0 | 0 | 0 |
| R-7 | a book over its length target and the cut pass | 3 | 0 | 0 | 0 |
| R-8 | the editor reads a version that is not the final one | 1 | 0 | 0 | 0 |
| R-9 | planned details missing from the page at the end | 2 | 0 | 0 | 0 |
| R-10 | out of the box: more from the log | 7 | 0 | 0 | 0 |
| R-11 | the AI reviewers will not approve a record (the “Scionwood” log) | 3 | 2 | 0 | 0 |
| R-12 | long prompts on the checker steps | 5 | 0 | 0 | 0 |
| R-13 | book craft: the “Scionwood” book (2026-11-29) | 7 | 0 | 0 | 0 |
| **all** | | **41** | **7** | **0** | **0** |

## R-1 one AI times out on every call of one kind while two others work

**What it does:** The log's ChatGPT: the reply could not be read, so every request of that kind timed out (typed, no answer, late window expired). Claude and Gemini answered everything. Does the step move to a working AI, or stop the book — and how long does the run wait?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-1-a | ChatGPT times out on every review call while the two other AIs work | ✅ | ChatGPT timed out on every review call (typed, no answer, late window expired); the two other AIs worked. The run never stopped. In the end the review calls were answered by Gemini. Note: Of the ≈ 19.9 min waited, ≈ 19.9 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ 0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 19.9 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-1-b | ChatGPT times out on every scenes_check call while the two other AIs work | ✅ | ChatGPT timed out on every scenes_check call (typed, no answer, late window expired); the two other AIs worked. The run never stopped. In the end the scenes_check calls were answered by Gemini. Note: Of the ≈ 5.4 min waited, ≈ 5.4 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ 0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 5.4 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-1-c | ChatGPT times out on every editor call while the two other AIs work | ✅ | ChatGPT timed out on every editor call (typed, no answer, late window expired); the two other AIs worked. The run never stopped. In the end the editor calls were answered by Gemini. Note: Of the ≈ 5.8 min waited, ≈ 5.8 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ 0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 5.8 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-1-d | ChatGPT times out on every planned_check call while the two other AIs work | ✅ | ChatGPT timed out on every planned_check call (typed, no answer, late window expired); the two other AIs worked. The run never stopped. In the end the planned_check calls were answered by Gemini. Note: Of the ≈ 5.4 min waited, ≈ 5.4 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ 0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 5.4 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-1-e | ChatGPT times out on every writers_room call while the two other AIs work | ✅ | ChatGPT timed out on every writers_room call (typed, no answer, late window expired); the two other AIs worked. The run never stopped. In the end the writers_room calls were answered by Claude, Gemini. Note: Of the ≈ 5.4 min waited, ≈ 5.4 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ 0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 5.4 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Claude, Gemini. |
| R-1-f | Claude times out on every bible-fill call while the two other AIs work | ✅ | Claude timed out on every bible-fill call (typed, no answer, late window expired); the two other AIs worked. The run never stopped. In the end the bible-fill calls were answered by ChatGPT. Note: Of the ≈ 19.9 min waited, ≈ 19.9 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ -0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 19.9 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by ChatGPT. |
| R-1-g | Claude times out on every chapter-writer call while the two other AIs work | ✅ | Claude timed out on every chapter-writer call (typed, no answer, late window expired); the two other AIs worked. The run never stopped. In the end the chapter-writer calls were answered by ChatGPT. Note: Of the ≈ 10.9 min waited, ≈ 10.9 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ -0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 10.9 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by ChatGPT. |

## R-2 an answer that arrives late

**What it does:** The prompt was typed, the answer came after the timeout: inside the late-answer window (is it used?) or only after LATE_EXPIRED (is it thrown away, and what does asking again cost?).

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-2-a | the reviewer's answer arrives 2 min after the timeout, inside the late-answer window | ✅ | ChatGPT's first review answer came 2 min after the timeout (prompt typed, late window open): Akọwe re-joined the same request and USED the late answer; the run never stopped. Note: Measured: status done; 0 stop(s); time waited ≈ 16.9 min (simulated clock); 1 TIMEOUT / 0 LATE_EXPIRED / 1 late answer(s) used; answered in the end by ChatGPT, Gemini. |
| R-2-b | the reviewer's answer arrives only after LATE_EXPIRED (too late) | ✅ | ChatGPT's first review answer came only after the late window had closed (LATE_EXPIRED): it was thrown away (Akọwe forgets the late request; AutoInjector drops a reply after LATE_EXPIRED), and the review went elsewhere; the run never stopped. Note: Of the ≈ 19.9 min waited, ≈ 19.9 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ 0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 19.9 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-2-c | the writer's chapter arrives 2 min after the timeout (late window) | ✅ | Claude's first chapter came 2 min after the timeout: the late answer was used (nothing written twice); the run never stopped. Note: Measured: status done; 0 stop(s); time waited ≈ 7.9 min (simulated clock); 1 TIMEOUT / 0 LATE_EXPIRED / 1 late answer(s) used; answered in the end by Claude. |

## R-3 every AI times out

**What it does:** No AI can answer: the expected result is a safe stop (🟡) — how long before it?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-3-a | every AI times out on every review call (no AI can review) | 🟡 | No AI could review. The run stopped 1× (TIMEOUT@canon) after ≈ 60.7 min of timeouts; asked before the stop: ChatGPT, Gemini. After the fault was removed, 🔁 Try again finished the book. Note: Only ChatGPT, Gemini was/were asked before the stop (the writer Claude is never a reviewer of its own work while another AI works) — still a safe stop because no AI could have answered. Measured: status done; 1 stop(s) (TIMEOUT@canon); time waited ≈ 60.7 min (simulated clock); 3 TIMEOUT / 3 LATE_EXPIRED / 0 late answer(s) used; answered in the end by ChatGPT, Gemini. |
| R-3-b | every AI times out on the chapter writer | 🟡 | No AI could write the chapter. The run stopped (TIMEOUT@chapters) after ≈ 44.7 min of timeouts; asked before the stop: ChatGPT, Claude, Gemini. After the fault was removed, 🔁 Try again finished the book. Note: Measured: status done; 1 stop(s) (TIMEOUT@chapters); time waited ≈ 44.7 min (simulated clock); 4 TIMEOUT / 4 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Claude. |

## R-4 a stop while the author is away

**What it does:** The run stopped on a TIMEOUT at night. How long until anything happens on its own (no auto-retry, the stand-in vote off by default)?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-4-a | a TIMEOUT stop at night with the default settings (stand-in vote off) | 🟡 | The run stopped on TIMEOUT@canon (ChatGPT timed out, Gemini was being repaired, the writer Claude does not review its own work). The author is away; AutoInjector repaired Gemini meanwhile: +19 min: tried again by itself with another AI (run done). The AIs that would vote on this stop: Claude, Gemini. Note: Measured: status done; 1 stop(s) (TIMEOUT@canon); time waited ≈ 40.9 min (simulated clock); 2 TIMEOUT / 2 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-4-b | the same stop with 🗳 “when something goes wrong, the AIs vote” on (after 20 min) | 🟡 | The run stopped on TIMEOUT@canon (ChatGPT timed out, Gemini was being repaired, the writer Claude does not review its own work). The author is away; AutoInjector repaired Gemini meanwhile: +19 min: tried again by itself with another AI (run done). The AIs that would vote on this stop: Claude, Gemini. Note: Measured: status done; 1 stop(s) (TIMEOUT@canon); time waited ≈ 40.9 min (simulated clock); 2 TIMEOUT / 2 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-4-c | 🗳 on and the broken AI can still vote: the AIs agree on “another AI” | 🟡 | The run stopped on TIMEOUT@canon (ChatGPT timed out, Gemini was being repaired, the writer Claude does not review its own work). The author is away; AutoInjector repaired Gemini meanwhile: +19 min: tried again by itself with another AI (run done). The AIs that would vote on this stop: Claude, Gemini. Note: Measured: status done; 1 stop(s) (TIMEOUT@canon); time waited ≈ 40.9 min (simulated clock); 2 TIMEOUT / 2 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |

## R-5 the finished book without a pen name

**What it does:** No pen name was typed: what do the title page, the running heads and the metadata of the PDF / EPUB / DOCX say?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-5-a | no pen name typed: what the PDF / EPUB / DOCX print as the author | ✅ | No pen name was typed. A placeholder author (“Unknown author” or “No pen name”) is printed on 0 of 14 PDF page(s) (the title page: no; this PDF's running heads carry the title and chapter, not the author), in the PDF's Author field (no), in the EPUB (nowhere: the title page and the dc:creator metadata) and in the DOCX (nowhere). The run noted: PEN_NAME_MISSING. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-5-b | control: a pen name typed for the run | ✅ | With the pen name typed, it is printed on 1 of 14 PDF page(s); “Unknown author” appears on 0 page(s), EPUB nowhere, DOCX nowhere. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |

## R-6 a long sentence repeated across chapters

**What it does:** The same long sentence word for word in chapters 1 and 3: does any check catch it, and is it still in the finished book?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-6-a | the same long sentence word for word in chapters 1 and 3 | ✅ | The finished book has the sentence 1×: the copy in chapter 3 was cut before that chapter was approved (1 tidy-up line(s) in the journal: “a sentence copied word for word from an earlier chapter cut”); chapter 1, already approved, kept it. No phrase finding is left about it. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |

## R-7 a book over its length target and the cut pass

**What it does:** Chapters written well over their share: does the cut pass keep any of the editor's cuts?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-7-a | chapters ~25 % over their share; the editor proposes valid labelled cuts | ✅ | Book 3983 words of a 4000-word target (100 %). The editor proposed cuts in 3 chapter(s); the cut pass KEPT cuts in 3 of 3 chapter(s) (ch1: 18 cut(s); ch2: 18 cut(s); ch3: 17 cut(s)). Note: Cut pass per chapter: [{"chapter": "ch1", "kept": true, "cuts": 18, "proposed": 18, "outcome": "kept", "refused": {}, "retyped": 0, "not_found": 0, "words": "1528→1324"}, {"chapter": "ch2", "kept": true, "cuts": 18, "proposed": 18, "outcome": "kept", "refused": {}, "retyped": 0, "not_found": 0, "words": "1535→1330"}, {"chapter": "ch3", "kept": true, "cuts": 17, "proposed": 17, "outcome": "kept", "refused": {}, "retyped": 0, "not_found": 0, "words": "1526→1329"}] Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-7-b | the Practice AI's own cut pass on a book over its target (no scripted cuts) | ✅ | With the Practice AI's editor (it proposes no cuts) the cut pass kept cuts in 0 of 3 chapter(s). Note: The Practice AI never proposes a cut (cut_script empty): a run with it can never show the cut pass working — a test of the cut pass needs scripted cuts (R-7-a). Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-7-c | the editor's cuts quote the chapter with straight apostrophes where the text has curly ones | ✅ | The editor proposed 49 cut(s), each the exact sentence except a straight apostrophe for the chapter's curly one; the cut pass kept cuts in 3 of 3 chapter(s). Note: Cut pass per chapter: [{"chapter": "ch1", "kept": true, "cuts": 16, "proposed": 16, "outcome": "kept", "refused": {}, "retyped": 16, "not_found": 0, "words": "1530→1330"}, {"chapter": "ch2", "kept": true, "cuts": 17, "proposed": 17, "outcome": "kept", "refused": {}, "retyped": 17, "not_found": 0, "words": "1533→1322"}, {"chapter": "ch3", "kept": true, "cuts": 16, "proposed": 16, "outcome": "kept", "refused": {}, "retyped": 16, "not_found": 0, "words": "1525→1322"}] Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |

## R-8 the editor reads a version that is not the final one

**What it does:** After the editor's read the chapter changes again (planned details, cuts, the opening pass): which version did the editor's notes describe?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-8-a | the chapter changes after the editor's read (planned details worked in, cuts kept) | ✅ | Editor's read vs the final version: ch1: editor read v5, final v5; ch2: editor read v3, final v3; ch3: editor read v3, final v3. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |

## R-9 planned details missing from the page at the end

**What it does:** The planned-to-page check keeps finding the same planned details missing and the rewrites do not add them: what does the finished book / the author get?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-9-a | the writer's planned-detail fixes do not match the text (the default Practice AI writer) | ✅ | 10 planned detail(s) are not on the page in the finished book (ch1, ch2, ch3); the Practice AI never works them in (its fixes change nothing). Each of those chapters got 2 fix round(s), by 1 different AI(s). The journal and the report list them (PLANNED_MISSING); the book goes on. Note: 1 AI works here (the Practice AI), and it never works the details in (planned_fix off), so they stay missing whatever Akọwe does; what is measured is the second try (by another AI when one works) and the list for the author. Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-9-b | a writer that does work the planned details in | ✅ | With a writer whose fixes match the text: 0 planned detail(s) still missing at the end (none). Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |

## R-10 out of the box: more from the log

**What it does:** The writer's AI pane broken for hours, the bridge reporting the stalled AI, ChatGPT failing every kind for the whole night with the author pressing Try again, and the clean-run score.

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-10-a | Claude's pane broken for the whole run (SEND_NOT_CONFIRMED, pane-broken) | ✅ | AutoInjector reported Claude's pane as broken (SEND_NOT_CONFIRMED) all run. The writing went to ChatGPT; the run never stopped; Claude was sent 0 request(s) anyway. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used; answered in the end by ChatGPT. |
| R-10-b | Claude's pane breaks in the middle of the chapters | ✅ | Claude's pane broke as the chapters began. The run never stopped. Chapters written by ChatGPT. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used; answered in the end by ChatGPT. |
| R-10-c | AutoInjector hands a stalled reply back early (capture_stalled) and shows ChatGPT as being repaired | ✅ | ChatGPT's review replies cannot be read; AutoInjector hands each stalled request back after ≈ 3.3 min (capture_stalled) and shows ChatGPT as being repaired. The run never stopped. ChatGPT stalled 1× and timed out 0× in all (vs 14 timeouts in R-1-a before the round-2 fixes); reviews answered by Gemini. Note: Measured: status done; 0 stop(s); time waited ≈ 3.3 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-10-d | the log's night: ChatGPT cannot be read on ANY call; the author presses Try again on every stop | ✅ | ChatGPT timed out on every call of every kind (Claude and Gemini fine). 1 TIMEOUTs (review ×1); 0 stop(s) for the author (); clean-run score 9.2/10. Note: Of the ≈ 19.9 min waited, ≈ 19.9 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ 0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 19.9 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used. |
| R-10-e | the clean-run score after hours lost to a timed-out AI but no stop | ✅ | The editor and the planned-to-page check timed out on ChatGPT (≈ 5.8 min lost, then the checks moved to the other AIs), no stop: the clean-run score says 9.2/10. Note: The score's own line: 🧼 Clean-run score: 9.2/10 — 0 stops for you, 0 AI fixes, 1 AI answer that never came (timed out), 1 job moved to another AI. (the harness's clock is simulated: the real seconds lost are near 0 here, so the score counts the timeouts and skipped checks, not hours) Of the ≈ 5.8 min waited, ≈ 5.8 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ 0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 5.8 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-10-f | crew members named by number (“Crewman Two”) | ✅ | A character the AI named “Crewman Two” is in the finished book 0×; the AI was asked for a real name (“Juno Hale”, in the book 4×; 4 journal line(s) say what was renamed); a check flagged the name. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-10-g | Claude's health reads ok but every send fails (SEND_NOT_CONFIRMED on each request) | ✅ | AutoInjector's health said Claude was fine, but every prompt sent to Claude failed (SEND_NOT_CONFIRMED). Claude was tried 6× during the run; the run never stopped; chapters written by ChatGPT. 2 job(s) sent to Claude before Akọwe held it down (its sends kept failing); after that no job asked it or waited for it. Note: Claude was tried 6× (Akọwe's own 3 tries per call; after 2 calls in a row whose sends all failed, Claude is held down while another AI works — slot_down.py; AutoInjector's own 3 send tries per prompt are not simulated). The simulated clock holds only Akọwe's 1–4 s provider retries. Measured: status done; 0 stop(s); time waited ≈ 0.1 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used; answered in the end by ChatGPT. |

## R-11 the AI reviewers will not approve a record (the “Scionwood” log)

**What it does:** Round 3: the reviewers keep saying REVISE on a character sheet / on chapter 3 after the review and fix rounds, with three AIs working (the log waited ≈ 2¼ h and ≈ 4 h for the author, who then approved both without checks). Does the run decide by itself, under its consent, and keep the quality notes for the author?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-11-a | the reviewers keep saying REVISE on chapter 3 (a big note: a count that does not add up) | ✅ | The reviewers kept saying REVISE on chapter 3 (the last chapter). The run never stopped for the author. It decided 1 record(s) itself: Chapter 3 (vote, 2 note(s) kept) Extra fix rounds by another AI: 1; votes: 1. Note: approvals by the run's decision listed for the report: 1 Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used. |
| R-11-b | the reviewers keep saying REVISE on a character sheet | ✅ | The reviewers kept saying REVISE on a character sheet (Tom Reed). The run never stopped for the author. It decided 1 record(s) itself: Tom Reed (character) (vote, 1 note(s) kept) Extra fix rounds by another AI: 1; votes: 1. Note: approvals by the run's decision listed for the report: 1 Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used. |
| R-11-c | only small notes left on every chapter after the fixes | ✅ | The reviewers kept saying REVISE on every chapter (small notes only). The run never stopped for the author. It decided 3 record(s) itself: Chapter 1 (minor_notes, 2 note(s) kept); Chapter 2 (minor_notes, 2 note(s) kept); Chapter 3 (minor_notes, 2 note(s) kept) Extra fix rounds by another AI: 0; votes: 0. Note: approvals by the run's decision listed for the report: 3 Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used. |
| R-11-d | the AIs' vote cannot decide (they are not sure) on chapter 3 | 🟡 | The reviewers kept saying REVISE on chapter 3 and the AIs' vote could not decide. The run stopped 1× (REVIEW_DECISION@chapters); the stop says: The AIs weren't all sure (Claude: not sure) — waiting for you. Note: Measured: status done; 1 stop(s) (REVIEW_DECISION@chapters); time waited ≈ 0.0 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used. |
| R-11-e | the author chose “Show me first”: the reviewers keep saying REVISE on chapter 3 | 🟡 | With “Show me first” the run stopped 8× (REVIEW_DECISION@chapters, REVIEW_DECISION@chapters, REVIEW_NOT_PASSED@chapters, REVIEW_DECISION@chapters, REVIEW_DECISION@chapters, REVIEW_NOT_PASSED@chapters, REVIEW_DECISION@chapters, REVIEW_DECISION@chapters) for the author, as chosen. Note: Measured: status done; 8 stop(s) (REVIEW_DECISION@chapters, REVIEW_DECISION@chapters, REVIEW_NOT_PASSED@chapters, REVIEW_DECISION@chapters, REVIEW_DECISION@chapters, REVIEW_NOT_PASSED@chapters, REVIEW_DECISION@chapters, REVIEW_DECISION@chapters); time waited ≈ 0.0 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used. |

## R-12 long prompts on the checker steps

**What it does:** The “Scionwood” log: ChatGPT went silent three times on the writers' room and the editor with ≈ 57 000-character prompts (≈ 60 min lost, no stall detected) and Gemini refused a review with the same prompts. How long are those prompts after the fix, what does a silent AI cost an optional step, and is a refusal of a very long prompt asked again shorter?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-12-a | a ≈ 57 000-character editor prompt (a real-size chapter and Book Bible): its size after the fix | ✅ | With the fix off the editor's prompts were up to 64,434 characters (the log's ≈ 57 000); with it on up to 48,444 (25 % shorter). The chapter text was whole in 6 of 6 editor prompt(s); the biggest prompt of any kind was 69,000 characters. Of the longest editor prompt, before → after: the chapter 19,915 → 19,915 (never cut), the editor's instructions and answer schema 12,119 → 12,119 (never cut), the Book Bible context and protected facts 32,354 → 16,364 (budget 12,000 + what the step's rules point at). Note: The book with the fix off: status done, 0 stop(s). Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used. |
| R-12-b | ChatGPT silent on every editor call (an optional step): minutes lost | ✅ | ChatGPT was silent on every editor call (typed, no answer); Claude and Gemini worked. 1 TIMEOUT(s), ≈ 5.8 min lost in all (≈ 19.9 min per silent call before the fix: the whole 895 s + the 300 s late window); no stop; the editor calls were answered by Gemini. Note: Per silent call ≈ 5.8 min (a deadline of ≈ 270–360 s scaled with the prompt + a 60 s late window, only while another AI can take the call). Of the ≈ 5.8 min waited, ≈ 5.8 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ -0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 5.8 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-12-c | ChatGPT silent in the writers' room (an optional step): minutes lost | ✅ | ChatGPT was silent on every writers' room call (typed, no answer); Claude and Gemini worked. 1 TIMEOUT(s), ≈ 5.4 min lost in all (≈ 19.9 min per silent call before the fix: the whole 895 s + the 300 s late window); no stop; the writers' room calls were answered by Gemini, Claude. Note: Per silent call ≈ 5.4 min (a deadline of ≈ 270–360 s scaled with the prompt + a 60 s late window, only while another AI can take the call). Of the ≈ 5.4 min waited, ≈ 5.4 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ 0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 5.4 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini, Claude. |
| R-12-d | ChatGPT silent on every planned-to-page check: minutes lost | ✅ | ChatGPT was silent on every planned-to-page check call (typed, no answer); Claude and Gemini worked. 1 TIMEOUT(s), ≈ 5.4 min lost in all (≈ 19.9 min per silent call before the fix: the whole 895 s + the 300 s late window); no stop; the planned-to-page check calls were answered by Gemini. Note: Per silent call ≈ 5.4 min (a deadline of ≈ 270–360 s scaled with the prompt + a 60 s late window, only while another AI can take the call). Of the ≈ 5.4 min waited, ≈ 5.4 min went on the first timeout before anything could know the AI would not answer (the whole timeout + the late window); after that ≈ -0.0 min. Only AutoInjector's early capture-stalled hand-back shortens the first one (R-10-c). Measured: status done; 0 stop(s); time waited ≈ 5.4 min (simulated clock); 1 TIMEOUT / 1 LATE_EXPIRED / 0 late answer(s) used; answered in the end by Gemini. |
| R-12-e | every AI refuses an editor prompt over 30 000 characters (“I can't help with that”) | ✅ | Every AI refused the editor's prompt while its context was over 30,000 characters: 36 refusal(s), then 6 editor answer(s) to the shorter prompt; no stop. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock); 0 TIMEOUT / 0 LATE_EXPIRED / 0 late answer(s) used. |

## R-13 book craft: the “Scionwood” book (2026-11-29)

**What it does:** A running count that does not add up across chapters, food eaten after it was lost, chapters over their share that the cut pass did not tighten (one “cuts not kept”, one never cut because the author approved it), a payoff overdue at the end, a trade detail that is not how the job is done: what reaches the finished book, and what is the author told?

| ID | Stress | Result | What happened |
|---|---|---|---|
| R-13-a | a running count that does not add up (16 ≠ 8 + 5 + 2) and oats eaten after they were lost | ✅ | Craft check: 2 problem(s) fixed, 0 listed; in the finished book: both put right; chapter 3's writer got the running tallies. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-13-b | the counts check times out on every call | ✅ | Every check timed out; the book finished, 2 possible problem(s) from Akọwe's own reading listed for the author in the book report. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-13-c | every chapter over its share; the chapter rounds find nothing usable to cut | ✅ | Length check before the book was put together: 3 chapter(s) over their share, 3 got a cut round, 3 kept cuts; the book is 4417 words of a 4000-word target (110 %). Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-13-d | the reviewer does not pass the shorter chapter (“cuts not kept”) | ✅ | The reviewer said REVISE to 3 cut version(s); the smaller, safer set was kept in 1 chapter(s); the run said why the full set was not kept. Per chapter: [{"chapter": "ch1", "kept": true, "cuts": 20, "proposed": 21, "outcome": "kept", "refused": {"OVER_CAP": 1}, "retyped": 0, "not_found": 0, "words": "1701→1469"}, {"chapter": "ch2", "kept": true, "cuts": 20, "proposed": 21, "outcome": "kept", "refused": {"OVER_CAP": 1}, "retyped": 0, "not_found": 0,  Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-13-e | a chapter the author approved while its review waited (never cut in its own round) | ✅ | Chapter 3 approved by the author after 1 stop(s) (REVIEW_NOT_PASSED); the length check before the book was put together: chapter 3 kept cuts. Note: The stop itself (the author's decision) is what the log shows; agent rev's change may avoid it. Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-13-f | a promise-ledger payoff still overdue at the last chapter | ✅ | 📜 Before the book was put together: 12 payoff(s) or planned detail(s) still owed in 3 chapter(s); 3 chapter(s) fixed and checked again; 1 still not on the page. The ledger now says: resolved. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |
| R-13-g | a trade detail on the page that the trade card lists as a mistake | ✅ | The check read the chapter against the trade card; the mistake is put right. Note: Measured: status done; 0 stop(s); time waited ≈ 0.0 min (simulated clock). |

## All findings in this section

Ordered by severity: would lose work > crash/hang > blocks the book needlessly > confusing message > cosmetic.

No ❌ or ⚠️ results.

