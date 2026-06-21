# RFP / Proposal Compliance Verification System — Blueprint

**Version:** 0.2 (updated draft)
**Purpose:** Upload a vendor's proposal document set, check it against a structured requirements checklist, and produce a compliance report, a weighted score, a cited gap list, and a ready-to-send vendor clarification document.
**Platform decision:** OpenAI API (structured outputs for verdicts, embeddings for retrieval).

> **What changed in 0.2** — Proposal intake is now a **multi-file document set** (PDF + Word + Excel, including scanned PDFs). Scoring uses **configurable partial-compliance tiers** (default 0.5). Added a **roles & multi-reviewer** model. Added a **vendor clarification loop** that exports gaps into a "questions to vendor" register. Citation granularity recommendation: **passage-level** (see §9). Deployment recommendation added (§10).

---

## 1. Purpose & Scope

The system evaluates **one vendor's submission at a time** against a **structured set of project requirements** (maintained as a spreadsheet/checklist). A submission is a **set of documents** in mixed formats. For each requirement the system determines compliance, points to the exact evidence, rolls results into a score, and generates the questions to send back to the vendor.

**In scope**
- Ingesting a **document set** per run: a primary proposal plus supporting docs (PDF, Word, Excel; scanned PDFs via OCR).
- Loading requirements from a structured spreadsheet.
- Per-requirement verdicts with cited evidence, traceable to the source file and location.
- Weighted scoring with configurable partial tiers and mandatory-requirement gating.
- **Multiple reviewers with roles** and sign-off authority.
- Four outputs: compliance report, weighted scorecard, gap list, and a **vendor clarification (RFI) document**.

**Out of scope (for now)**
- Side-by-side multi-vendor comparison in a single run (scores are stored, so runs can be compared later).
- Authoring the requirements themselves.
- Award / contract decisions — the system informs the decision, it does not make it.

---

## 2. Core Conceptual Model

```
REQUIREMENT ──mapped to──▶ EVIDENCE (passage in a source document) ──produces──▶ VERDICT (+ confidence + citation)
```

- A **Requirement** is one thing that must be true (functional, technical, security, availability, support, commercial, legal).
- **Evidence** is the specific passage(s) in the document set that speak to it — each carrying its **source file, format, and location** so it can be audited.
- A **Verdict** is the judgment drawn from the evidence, never from assumption.

Two non-negotiable principles:

1. **No evidence ⇒ "Not Addressed."** Silence is never compliance.
2. **Every positive verdict must cite** a real passage in a real source file, or it is rejected before a human sees it.

---

## 3. High-Level Architecture

```
  Requirements        ┌─────────────────────────────┐
  spreadsheet  ──────▶│ 1. Requirements Ingestion    │──┐
                      └─────────────────────────────┘  │
                                                        ▼
  Document SET        ┌─────────────────────────────┐ ┌──────────────────────┐
  (PDF/Word/Excel, ──▶│ 2. Document-Set Ingestion    │ │  Requirements Store   │
   1+ files,          │    & Parsing (per-file:       │ │  (normalized objects) │
   incl. scans)       │    text+tables+cells,         │ └──────────┬───────────┘
                      │    OCR, location tags)        │            │
                      └──────────────┬───────────────┘            │
                                     ▼                            │
                      ┌─────────────────────────────┐            │
                      │ 3. Unified Evidence Index    │◀───────────┘
                      │    (embeddings + keyword,    │
                      │     spans across all files)  │
                      └──────────────┬───────────────┘
                                     ▼
                      ┌─────────────────────────────┐
                      │ 4. Verification Engine        │
                      │    per req: retrieve→judge→cite│
                      └──────────────┬───────────────┘
                                     ▼
                      ┌─────────────────────────────┐
                      │ 5. Scoring Engine             │
                      │    (tiers, gating, rollups)   │
                      └──────────────┬───────────────┘
                                     ▼
                      ┌─────────────────────────────┐
                      │ 6. Review Workbench           │
                      │    (roles, assignment,        │
                      │     confirm/override/sign-off)│
                      └──────────────┬───────────────┘
                                     ▼
                      ┌─────────────────────────────┐
                      │ 7. Outputs & Clarification    │
                      │    report·scorecard·gaps      │
                      │    + vendor RFI register      │
                      │    + audit trail              │
                      └─────────────────────────────┘
```

---

## 4. Component Breakdown

### 4.1 Requirements Ingestion
Reads the requirements spreadsheet and normalizes each row into a **Requirement** object. Because the checklist is already structured, this is column mapping plus validation.

- Suggested columns: `ID`, `Category`, `Requirement text`, `Mandatory? (Y/N)`, `Weight`, `Acceptance criteria / notes`.
- Validation: unique IDs, every requirement has a category and weight, clean Y/N flags. Missing weights ⇒ equal weighting with a warning.

### 4.2 Document-Set Ingestion & Parsing  *(updated)*
Accepts **one or more files in mixed formats** as a single submission, and converts each into clean, location-tagged text. This is the accuracy-critical component.

- **PDF** — extract body text and tables; **OCR fallback** for scanned pages, flagged as lower-confidence (noisy text ⇒ shaky citations).
- **Word (.docx)** — extract text, headings, and tables.
- **Excel (.xlsx)** — parse each sheet; treat tables and cells as structured evidence. **Vendors frequently respond inside an Excel "compliance matrix"** (a column of Comply / Partial / Noted answers against requirement rows) — the parser should recognize this pattern and align those rows to your requirement IDs where possible. Excel evidence locations are `sheet + cell range`, not page numbers.
- Every chunk/span records: **source file, format, and location** (page + offset for PDF/Word; sheet + cell for Excel).
- The set is treated as one searchable corpus — evidence for a requirement may live in the main proposal or a supporting doc.

### 4.3 Unified Evidence Index
A single index across **all files in the set**.

- **Hybrid retrieval**: embeddings (OpenAI `text-embedding-3-*`) for paraphrase + keyword/BM25 for exact terms, standards, and model numbers.
- Scoped per run; archived or discarded after.

### 4.4 Verification Engine (the core)
Per requirement: **retrieve candidate evidence (across all files) → judge → cite.**

- An OpenAI model judges the requirement **only against retrieved spans** using **structured outputs** (strict JSON schema) so it cannot omit a citation or invent fields.
- Verdict object: verdict, confidence, citation(s) (file + location), short rationale, **claim-vs-evidence** flag.
- No relevant evidence ⇒ automatic **Not Addressed**.

### 4.5 Scoring Engine
See §6. Produces overall weighted score, per-category rollups, and **mandatory knockouts**.

### 4.6 Review Workbench — multi-reviewer  *(updated)*
Every machine verdict is a *proposal*, confirmed by people. With a committee, the workbench adds collaboration structure:

- **Assignment** — requirements (or whole categories) can be assigned to specific reviewers, e.g. security reqs to the security lead, commercial to procurement.
- **Side-by-side audit** — each verdict shows confidence + the cited passage with a deep link into the source document (see §9).
- **Override with reason** — any reviewer can change a verdict; the reason is recorded.
- **Maker–checker sign-off** — a verdict can require a second role to approve before it's final; mandatory and overridden verdicts are good candidates for this.
- **Live recompute** — the score updates as verdicts settle. The run is final only when an authorized **Approver** signs it off.

### 4.7 Outputs & Vendor Clarification  *(expanded — see §8)*
Generates the compliance report, scorecard, gap list, **vendor clarification register**, and audit trail; exports to PDF, Word, and spreadsheet.

---

## 5. Verdict Taxonomy & Anti-Hallucination

| Verdict | Meaning |
|---|---|
| **Compliant** | Explicitly meets the requirement, with supporting evidence. |
| **Partially Compliant** | Meets part of it, or meets it with caveats (graded by tier — §6). |
| **Non-Compliant** | Explicitly offers something that fails or contradicts the requirement. |
| **Not Addressed** | Silent. Default when no evidence is retrieved. |

**Claim-vs-evidence flag** — each positive verdict is tagged **Evidenced** (backed by a concrete spec/table/cell/mechanism) or **Claimed · unverified** (asserted with no substantiation). Unverified claims flow straight into the vendor clarification register (§8).

**Guardrails:** grounded judgment (model sees only retrieved spans) · mandatory citation (positive verdict with no valid citation auto-rejected) · safe default (no evidence ⇒ Not Addressed) · confidence routing (below threshold ⇒ forced human review) · human sign-off before final.

---

## 6. Scoring Methodology  *(updated)*

### Mandatory gating (knockout)
If any **mandatory** requirement is **Non-Compliant** or **Not Addressed**, the proposal **fails a knockout**. The score is still computed for reference, with the disqualifier surfaced prominently.

### Configurable partial-compliance tiers
Partial compliance is no longer a single 0.5. It is a **configurable tier set**, defaulting to a single 0.5 tier. Example configuration:

| Verdict / tier | Value (default) |
|---|---|
| Compliant | 1.0 |
| Partial — High (minor caveat) | 0.75 |
| Partial — Medium (default partial) | **0.5** |
| Partial — Low (major shortfall) | 0.25 |
| Non-Compliant | 0.0 |
| Not Addressed | 0.0 |

Teams start with just the 0.5 tier and add High/Low tiers if they want finer grading. Tier values are admin-configurable per project.

### Weighted compliance score
```
Weighted score = Σ (weight_i × value_i) ÷ Σ (weight_i) × 100%
```
Computed overall and **per category**. Scores persist per run so multiple proposals can be ranked later.

---

## 7. End-to-End Workflow

1. Load (or reuse) the requirements spreadsheet → system normalizes and shows a summary.
2. Upload the **document set** (proposal + supporting PDF/Word/Excel) → system parses each file, reports parse quality and OCR flags.
3. Start the run → engine produces draft verdict + citation for every requirement.
4. Scoring engine computes draft score, category rollups, knockout flags.
5. Reviewers open the workbench → items are assigned by role; each reviewer confirms/overrides their items; maker–checker where required.
6. Approver signs off → run locks; outputs and the vendor clarification register are generated.
7. (Optional) **Clarification round** — vendor responses come back, relevant verdicts are re-judged, the run is re-scored as a new version (§8).

---

## 8. Vendor Clarification Loop  *(new — my recommendation)*

**Yes — build this, and make it a first-class loop, not just an export.** It's where the system's value compounds: the gaps it finds become the exact questions that protect you during evaluation.

**How it works**
- After sign-off, the system auto-drafts a **Clarification Register**: one entry per **Non-Compliant**, **Partial**, **Not Addressed**, or **Claimed · unverified** verdict.
- Each entry carries: requirement ID + text, current verdict, the citation (or "no evidence found"), and a **suggested question** generated for that gap — e.g. *"R-003 commits to 99.9% uptime; can you offer a 99.99% SLA tier, and on what terms?"*
- Reviewers **curate** the register — edit wording, merge, drop, or add questions — before anything goes out. The system never sends anything itself.
- Export formats: **Word/PDF** (formal RFI letter) and **Excel** (a response matrix the vendor fills in — one row per question with a response column, mirroring the compliance-matrix pattern vendors already use).

**Closing the loop (recommended for v2)**
- When responses return, attach them to the original entries, **re-run the verification engine** on just those requirements, and produce a **new run version**. The audit trail keeps v1 (initial) → v2 (post-clarification) so the score change is fully traceable.

---

## 9. Citation Granularity — Recommendation  *(my advice on your open question)*

**Recommendation: passage-level, not page-level.** With a mixed document set and lots of tables, page-level ("p.18") is too coarse to audit quickly — a reviewer shouldn't have to re-read a page to find the sentence the verdict rests on. Store, per evidence span:

- **PDF/Word**: source file + page + character offsets (and a bounding box if the parser provides one) so the document viewer can **highlight the exact passage**.
- **Excel**: source file + sheet + cell range, so the viewer can highlight the exact cells.

Practical phasing so this doesn't block you:
- **MVP**: page-/section-level deep links (click a citation, jump to the page).
- **v1**: in-app **document viewer with passage highlighting** — this is the feature that makes reviewers trust the tool, because they can verify a verdict in two seconds.

So: page-level is acceptable to *start*, but design the data model for passage-level from day one (carry the offsets through parsing), or retrofitting it later is painful.

---

## 10. Deployment & Data Handling — Recommendation  *(your open question #3)*

You're on the OpenAI API, and proposals are commercially sensitive, so:

- **Keep the app, document store, and evidence index in your own tenancy / VPC.** Only the minimal text needed for a judgment call goes to the API.
- **Enable Zero-Data-Retention / enterprise terms** on the OpenAI API so proposal text is not retained or used for training.
- **If data residency is a hard requirement** (note that one of your own requirements, R-005, demands data stay in Malaysia — the same logic applies to your tooling), consider **Azure OpenAI** in a nearby region for contractual residency control, or a private deployment. Decide this before building, since it affects the API endpoint and architecture.
- Per-run data isolation + role-based access control on every run.

---

## 11. Data Model (key entities)  *(updated)*

- **Requirement** — `id, category, text, mandatory, weight, acceptance_criteria`
- **Submission** — `id, vendor, run_version, created_at` (a set of files)
- **SourceFile** — `submission_id, filename, format(pdf|docx|xlsx), pages_or_sheets, parse_quality, ocr_used`
- **EvidenceSpan** — `requirement_id, source_file_id, location(page+offset | sheet+cell), snippet`
- **Verdict** — `requirement_id, value, tier, confidence, claim_or_evidence, citation_ref, machine_rationale`
- **ReviewAction** — `verdict_id, reviewer, role, final_value, override_reason, checker_approved, timestamp`
- **ClarificationItem** — `requirement_id, verdict_ref, question_text, status(draft|sent|answered), vendor_response`
- **ScoreCard** — `submission_id, run_version, overall_score, category_scores, knockout_flags, signed_off_by`

Machine verdict and final (human) verdict are stored separately — the backbone of the audit trail.

---

## 12. Roles & Permissions  *(new — multiple reviewers)*

| Role | Can do |
|---|---|
| **Administrator** | Configure requirements, weights, partial tiers, run settings, user roles. |
| **Evaluator / Reviewer** | Review assigned requirements; confirm or override verdicts with reasons; draft notes. |
| **Checker** | Second-line approval on verdicts that require maker–checker (e.g. mandatory or overridden). |
| **Approver** | Final sign-off that locks the run and releases outputs. |
| **Viewer** | Read-only access to reports and scorecards. |

Supports assignment by requirement or category, so each reviewer owns their domain, and the run can't be signed off with unreviewed mandatory items.

---

## 13. Suggested Tech Approach (OpenAI)

- **Parsing**: robust PDF/Word/Excel extractors with table support; OCR for scans.
- **Retrieval**: OpenAI embeddings + a vector store, plus keyword/BM25.
- **Judgment**: OpenAI **structured outputs** (strict JSON schema) constrained to retrieved spans.
- **Backend**: workflow service orchestrating the per-requirement loop, role assignment, and run versioning.
- **Frontend**: review workbench + **document viewer with passage highlighting**; upload/run-setup screen; clarification register.

---

## 14. Phased Build Plan  *(updated)*

**Phase 1 — MVP**
Spreadsheet ingestion → multi-file PDF/Word/Excel parsing → retrieve-and-judge → verdict + page-level citation → simple output table. Single reviewer. Goal: confirm verdict and citation quality on a real submission.

**Phase 2 — Scoring, roles & review**
Weighting + partial tiers + knockout, multi-reviewer roles and assignment, maker–checker sign-off, the four exports including the clarification register. First genuinely usable version.

**Phase 3 — Trust & loop**
Passage-level document viewer, OCR hardening, claim-vs-evidence tagging, confidence routing, full audit trail, **clarification round with re-scoring and run versioning**, stored scorecards for later cross-proposal comparison.

---

## 15. Key Risks & Mitigations

| Risk | Mitigation |
|---|---|
| System fabricates compliance ("false Compliant") | Grounded judgment + mandatory citation + safe default; human sign-off on positives. |
| Evidence missed in tables / Excel matrices / scans | Format-aware extraction; recognize vendor compliance matrices; flag OCR pages. |
| Reviewers rubber-stamp machine verdicts | Surface low-confidence and mandatory items first; require override reasons; maker–checker; machine vs. final stored separately. |
| Sensitive proposal data leakage | Own-tenancy store; OpenAI ZDR/enterprise terms; consider Azure OpenAI for residency; RBAC per run. |
| Inconsistent requirements spreadsheet | Validate on ingest; flag missing weights/IDs before a run starts. |

---

## 16. Resolved Decisions & What's Still Open

**Resolved in 0.2**
1. **Formats** — PDF, Word, Excel, plus scanned PDFs (OCR). Submission is a multi-file set. ✓
2. **Partial value** — configurable tiers, default single 0.5 tier. ✓
3. **Users** — multiple reviewers with roles (Admin / Reviewer / Checker / Approver / Viewer). ✓
4. **Citation** — recommend passage-level (page-level acceptable to start; carry offsets from day one). ✓
5. **Clarification loop** — yes; auto-drafted register exported to Word/PDF/Excel, with re-scoring round in v2. ✓

**Still open**
- **Deployment / residency (#3)** — confirm whether data must stay in-country (drives OpenAI vs Azure OpenAI vs private). My recommendation is in §10.
- **Maker–checker scope** — which verdicts require a second approver (all mandatory? all overrides? configurable?).
- **Clarification re-scoring** — does a vendor's clarified answer update the official score, or sit as an annotation pending a formal re-submission? (Procurement-policy question.)
