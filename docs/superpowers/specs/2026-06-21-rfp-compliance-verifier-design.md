# RFP / Proposal Compliance Verifier — System Design Spec

**Date:** 2026-06-21
**Status:** Approved for Phase 1 implementation
**Source blueprint:** `.agents/plans/rfp-compliance-verifier-blueprint.md`
**UI reference:** `.agents/plans/veridex-upload.html` (already ported to `client/`)

## 1. Goal

Turn the existing mock UI (Veridex) into a working system: upload a vendor's
proposal document set, check it against a structured requirements checklist,
and produce cited per-requirement verdicts, a weighted compliance score, and a
mandatory-knockout flag. End goal is the full blueprint; this spec designs the
whole architecture and is implemented in phases, MVP first.

## 2. Locked decisions

| Decision | Choice | Rationale |
|---|---|---|
| Scope (end goal) | Full blueprint | Built MVP-first, phased up; each later phase its own spec |
| LLM provider | OpenAI API + Zero-Data-Retention | Simplest; residency applies to storage, ZDR covers inference |
| Backend | Node + Express + TypeScript | Same language as frontend, single repo |
| Persistence | SQLite | Zero infra, single-box deploy; sqlite-vec only if retrieval slows |
| Auth / roles | Deferred to Phase 2 | MVP runs single-user |
| Run execution | Background job, in-process, status polling | No extra infra; queue (BullMQ/Redis) only if concurrency demands |
| Vectors | Embeddings + cosine in memory | One proposal per run = small corpus; no vector DB needed yet |

Prerequisite (user action): an OpenAI API key (server-side env var) and ZDR /
enterprise terms enabled on the account.

## 3. Repo layout

Monorepo. The current Vite app moves under `client/`; a new `server/` is added.

```
RFP/
  client/                 # existing Vite React UI (moved from root src/)
  server/
    src/
      ingest/             # xlsx requirements; pdf/docx/xlsx proposal parse + OCR
      index/              # chunking, embeddings, retrieval (cosine + keyword)
      verify/             # per-requirement retrieve -> judge -> cite
      score/             # tiers, weights, mandatory knockout
      db/                 # SQLite schema + queries
      routes/             # REST API handlers
      worker.ts           # background run pipeline
      env.ts              # config + OpenAI key (server-side only)
    data/                 # sqlite db + uploaded files (gitignored)
  docs/superpowers/specs/ # this spec
```

**Libraries (do not hand-roll — these are the accuracy-critical, well-solved parts):**

- `xlsx` (SheetJS) — Excel requirements + Excel compliance-matrix proposals
- `pdfjs-dist` — PDF body text + table layout + per-span location
- `mammoth` — Word (.docx) text, headings, tables
- `tesseract.js` — OCR for scanned PDF pages (pure JS, no system binary)
- `openai` — official SDK; chat structured outputs + embeddings
- `better-sqlite3` — synchronous SQLite driver
- `express`, `multer` (uploads), `zod` (validation)

## 4. Data model (SQLite)

Mirrors blueprint §11. Machine verdict and human (final) verdict are stored
separately — the audit-trail backbone.

```
project        id, name, rfp_ref, partial_tiers(json), created_at
requirement    id, project_id, ext_id, category, text, mandatory, weight, acceptance_criteria
submission     id, project_id, vendor, run_version, status, created_at
                 # status: parsing | indexing | judging | done | failed
source_file    id, submission_id, filename, format, pages_or_sheets, parse_quality, ocr_used
chunk          id, source_file_id, text, location(json), embedding(blob)
                 # location: {page, offset} for pdf/docx | {sheet, cell} for xlsx
evidence_span  id, requirement_id, submission_id, chunk_id, snippet, score
verdict        id, requirement_id, submission_id, value, tier, confidence,
               claim_or_evidence, citation_ref(json), machine_rationale
review_action  id, verdict_id, reviewer, role, final_value, override_reason,
               checker_approved, timestamp                       # Phase 2
scorecard      id, submission_id, run_version, overall, category_scores(json),
               knockout_flags(json), signed_off_by
clarification  id, requirement_id, verdict_ref, question_text, status, vendor_response  # Phase 2/3
```

Phase 1 writes: `project, requirement, submission, source_file, chunk,
evidence_span, verdict, scorecard`. `review_action` and `clarification` tables
are created now but unused until Phase 2/3 (avoids later migration churn).

## 5. Run pipeline (the engine)

`POST /runs` enqueues an in-process background job that advances
`submission.status` and writes results:

```
1. INGEST requirements   xlsx -> rows -> requirement[]
                         validate: unique ext_id, every row has category + weight,
                         clean Y/N mandatory; missing weight -> equal weight + warning
2. PARSE proposal set     each file -> text + tables + location tags
                         scanned PDF page -> tesseract OCR, set ocr_used, lower parse_quality
                         recognize Excel compliance-matrix pattern, align rows to ext_id where possible
3. CHUNK + EMBED          passages -> text-embedding-3-large -> chunk.embedding
4. PER REQUIREMENT:
   a. RETRIEVE   hybrid: cosine top-N (default 6) + keyword/BM25 for standards,
                 model numbers, exact terms
   b. JUDGE      OpenAI structured output (strict JSON schema); model sees ONLY
                 retrieved spans (never the full document, never an expected answer)
   c. GUARD      positive verdict + no resolvable citation -> reject -> Not Addressed
                 no evidence retrieved -> Not Addressed (silence is never compliance)
                 confidence < threshold (default 0.70) -> flag for human review
5. SCORE         Σ(weight·value) / Σ(weight) × 100; per-category rollup;
                 any mandatory Non-Compliant or Not Addressed -> knockout flag
6. status = done  UI polls and renders the review/score screen
```

### Verdict taxonomy & scoring (blueprint §5–6)

Verdicts: `Compliant | Partially Compliant | Non-Compliant | Not Addressed`.
Partial compliance uses configurable tiers (`partial_tiers` per project),
defaulting to a single 0.5 tier:

| Verdict / tier | Default value |
|---|---|
| Compliant | 1.0 |
| Partial — High | 0.75 |
| Partial — Medium (default) | 0.5 |
| Partial — Low | 0.25 |
| Non-Compliant / Not Addressed | 0.0 |

Each positive verdict carries a claim-vs-evidence flag: `Evidenced` or
`Claimed · unverified`. Unverified claims feed the clarification register (Phase 2/3).

### Anti-hallucination (non-negotiable — never simplified away)

1. **Grounded judgment** — the judge prompt contains only retrieved spans.
2. **Strict schema** — OpenAI structured outputs: verdict is an enum; a citation
   is required for any positive verdict; the claim-vs-evidence flag is required.
3. **Server re-validation** — every stored verdict is re-checked: a positive
   verdict whose citation does not resolve to a real chunk is rejected before storage.
4. **Safe default** — no retrieved evidence yields Not Addressed.
5. **Confidence routing** — sub-threshold verdicts are flagged for human review.

## 6. API (REST)

```
POST /projects                    -> create project
POST /projects/:id/requirements   multipart xlsx -> parsed requirement[]
POST /submissions                 multipart: project_id + files[] -> submission (status=parsing)
POST /runs                        {submission_id} -> start background verify; returns {runId}
GET  /runs/:id                    {status, progress:{step,done,total}, scorecard?, verdicts?}
GET  /submissions/:id/verdicts    full verdict table + evidence spans
```

UI wiring (existing 3-step screens):
- Step 1 Requirements -> `POST /projects` + `POST /projects/:id/requirements`
- Step 2 Upload -> `POST /submissions`
- "Start verification run" -> `POST /runs`, then poll `GET /runs/:id` to drive the
  stepper and the Step 3 review/score screen.

## 7. Security & data handling (blueprint §10)

- OpenAI key in a server-side env var only; never sent to or exposed in the client.
- Uploaded files and the SQLite database live in `server/data/` (gitignored),
  isolated per run.
- Upload boundary validation: file-type and size allowlist (zod + multer limits);
  parsing happens in the background worker, not the request thread.
- ZDR / enterprise terms enabled on the OpenAI account (user/contractual action).

## 8. Phasing (build order)

**Phase 1 — MVP (this build).** Repo split (client/ + server/); Express skeleton;
requirements + proposal ingest with parse and OCR; chunk/embed/retrieve;
judge + guardrails; scoring; REST API; wire the existing UI to real data with
real upload. Single user, no auth. Goal: a real run against a real proposal.

**Phase 2 (own spec).** Auth + the five roles; requirement/category assignment;
override-with-reason; maker–checker sign-off; live recompute; the four exports
(report, scorecard, gap list, vendor clarification register).

**Phase 3 (own spec).** Passage-highlight document viewer; OCR hardening;
claim-vs-evidence routing; full audit trail; clarification re-scoring with run
versioning; stored scorecards for cross-proposal comparison.

## 9. Testing

- **Scoring** (`score/`): unit tests on the weighted formula, tier mapping, and
  mandatory-knockout logic — the money path, must be exact.
- **Ingest** (`ingest/`): parse fixtures (a small xlsx, a text PDF, a scanned PDF,
  a docx, an Excel compliance matrix) assert chunk count + location tags.
- **Guardrails** (`verify/`): given a fabricated positive verdict with no
  resolvable citation, assert the server rejects it to Not Addressed; given no
  retrieved evidence, assert Not Addressed.
- Framework: `vitest` (server). No live OpenAI calls in tests — the judge client
  is mocked; structured-output schema validated against canned responses.

## 10. Open items carried from blueprint §16

- Maker–checker scope (which verdicts need a second approver) — decide in Phase 2.
- Clarification re-scoring policy (updates official score vs annotation) —
  procurement-policy question, decide in Phase 3.
