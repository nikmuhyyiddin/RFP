# RFP Compliance Verifier — Phase 1 (MVP) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Veridex mock UI into a working tool that ingests a requirements spreadsheet and a vendor proposal, runs OpenAI retrieve→judge→cite per requirement, scores the result, and shows real verdicts in the existing 3-step UI.

**Architecture:** Monorepo. Existing Vite app moves to `client/`; a new `server/` (Express + TypeScript) exposes a REST API backed by SQLite (`better-sqlite3`). A verification run is a background, in-process job: the route returns a runId immediately, a worker advances `submission.status`, and the client polls. OpenAI calls (embeddings + structured-output judging) live behind a small injectable wrapper so tests never hit the network.

**Tech Stack:** TypeScript, Express, better-sqlite3, openai, xlsx (SheetJS), pdfjs-dist, mammoth, tesseract.js, multer, zod, vitest. Client stays Vite + React 19.

## Global Constraints

- **LLM provider:** OpenAI API only. Key read from `OPENAI_API_KEY` server-side env; never imported into `client/` or sent to the browser.
- **Models:** judging = `gpt-4o-2024-08-06` (structured outputs); embeddings = `text-embedding-3-large`. Model ids configurable via env (`JUDGE_MODEL`, `EMBED_MODEL`).
- **Anti-hallucination (non-negotiable):** judge sees only retrieved spans; positive verdict (`Compliant`/`Partially Compliant`) requires a citation that resolves to a real chunk or it is downgraded to `Not Addressed`; no retrieved evidence ⇒ `Not Addressed`; confidence < `0.70` ⇒ `flagged_for_review = true`.
- **Verdict enum (exact strings):** `Compliant | Partially Compliant | Non-Compliant | Not Addressed`.
- **Scoring values:** Compliant 1.0, Partial-High 0.75, Partial-Medium 0.5, Partial-Low 0.25, Non-Compliant 0.0, Not Addressed 0.0. Weighted score = `Σ(weight·value) / Σ(weight) × 100`. Mandatory requirement that is `Non-Compliant` or `Not Addressed` ⇒ knockout.
- **Persistence:** SQLite file + uploads under `server/data/` (gitignored). Per-run isolation.
- **No network in tests:** the OpenAI wrapper is mocked; embeddings/judging validated against canned responses.
- **Commits:** conventional commits, one per task minimum. Branch `feat/compliance-verifier` already exists.

---

## File Structure

```
RFP/
  package.json            # root: workspaces [client, server], dev orchestration
  client/                 # MOVED from root (src/, index.html, vite.config.ts, tsconfigs, eslint)
    vite.config.ts        # + dev proxy /api -> http://localhost:8787
    src/api.ts            # NEW: typed fetch client + run polling
    src/App.tsx           # MODIFIED: replace mock data with api.ts calls
  server/
    package.json
    tsconfig.json
    vitest.config.ts
    .env.example
    src/
      env.ts              # config (port, key, model ids, thresholds)
      llm.ts              # OpenAI wrapper: embed(), judge(); injectable for tests
      db/
        schema.sql        # table DDL
        db.ts             # open db, run schema, typed query helpers
      score/
        score.ts          # pure scoring: tierValue, weightedScore, knockouts
      ingest/
        requirements.ts   # xlsx -> Requirement[] + validation
        parse.ts          # dispatch by format -> ParsedDoc (chunks w/ location)
        pdf.ts            # pdfjs-dist text + location; flags pages needing OCR
        docx.ts           # mammoth -> text chunks
        xlsx-doc.ts       # SheetJS -> cell chunks + compliance-matrix detect
        ocr.ts            # tesseract.js for scanned PDF pages
      index/
        chunk.ts          # normalize parsed text into embeddable chunks
        retrieve.ts       # cosine + keyword hybrid ranking
      verify/
        judge.ts          # build prompt + schema, call llm.judge, apply guardrails
      worker.ts           # runVerification(submissionId): the pipeline
      routes/
        index.ts          # express app + all routes + multer
      main.ts             # boot: db + app.listen
```

---

## Task 1: Restructure repo into client/ + server/ workspaces

**Files:**
- Create: `package.json` (root), `client/` (moved tree)
- Modify: `client/vite.config.ts`, root `.gitignore`

**Interfaces:**
- Produces: a root npm workspace with `client` building as before; `server` placeholder.

- [ ] **Step 1: Move the Vite app into client/**

```bash
cd "E:/Training/AiEngineering/RFP"
mkdir client
git mv src client/src
git mv index.html client/index.html
git mv vite.config.ts client/vite.config.ts
git mv tsconfig.json client/tsconfig.json
git mv tsconfig.app.json client/tsconfig.app.json
git mv tsconfig.node.json client/tsconfig.node.json
git mv eslint.config.js client/eslint.config.js
git mv package.json client/package.json
git mv public client/public
```

- [ ] **Step 2: Create root workspace package.json**

Create `package.json`:

```json
{
  "name": "rfp-monorepo",
  "private": true,
  "workspaces": ["client", "server"],
  "scripts": {
    "dev": "npm run dev --workspace client & npm run dev --workspace server",
    "dev:client": "npm run dev --workspace client",
    "dev:server": "npm run dev --workspace server",
    "build": "npm run build --workspace client && npm run build --workspace server",
    "test": "npm run test --workspace server"
  }
}
```

- [ ] **Step 3: Add Vite dev proxy so the client reaches the API**

In `client/vite.config.ts`, add a `server.proxy` entry inside `defineConfig`:

```ts
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': { target: 'http://localhost:8787', changeOrigin: true },
    },
  },
})
```

- [ ] **Step 4: Ignore server data**

Append to root `.gitignore`:

```
# server runtime data
server/data/
.env
.env.local
```

- [ ] **Step 5: Verify client still builds**

Run: `npm install && npm run build --workspace client`
Expected: Vite build succeeds, emits `client/dist/`.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "refactor: move Vite app into client/ workspace, add root monorepo"
```

---

## Task 2: Scaffold the server (Express + TS + vitest)

**Files:**
- Create: `server/package.json`, `server/tsconfig.json`, `server/vitest.config.ts`, `server/.env.example`, `server/src/env.ts`, `server/src/main.ts`, `server/src/routes/index.ts`

**Interfaces:**
- Produces: `createApp(): express.Express` from `routes/index.ts`; `env` object from `env.ts` with `{ port, openaiKey, judgeModel, embedModel, topN, confidenceThreshold }`.

- [ ] **Step 1: Create server package.json**

```json
{
  "name": "server",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "tsx watch src/main.ts",
    "build": "tsc",
    "start": "node dist/main.js",
    "test": "vitest run"
  },
  "dependencies": {
    "better-sqlite3": "^11.8.0",
    "express": "^4.21.2",
    "mammoth": "^1.9.0",
    "multer": "^1.4.5-lts.1",
    "openai": "^4.77.0",
    "pdfjs-dist": "^4.10.38",
    "tesseract.js": "^5.1.1",
    "xlsx": "^0.18.5",
    "zod": "^3.24.1"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.12",
    "@types/express": "^4.17.21",
    "@types/multer": "^1.4.12",
    "@types/node": "^22.10.5",
    "tsx": "^4.19.2",
    "typescript": "~5.7.2",
    "vitest": "^2.1.8"
  }
}
```

- [ ] **Step 2: Create tsconfig + vitest config**

`server/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true
  },
  "include": ["src"]
}
```

`server/vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config'
export default defineConfig({ test: { environment: 'node' } })
```

- [ ] **Step 3: Create env config + example**

`server/.env.example`:

```
OPENAI_API_KEY=sk-...
PORT=8787
JUDGE_MODEL=gpt-4o-2024-08-06
EMBED_MODEL=text-embedding-3-large
TOP_N=6
CONFIDENCE_THRESHOLD=0.70
```

`server/src/env.ts`:

```ts
export const env = {
  port: Number(process.env.PORT ?? 8787),
  openaiKey: process.env.OPENAI_API_KEY ?? '',
  judgeModel: process.env.JUDGE_MODEL ?? 'gpt-4o-2024-08-06',
  embedModel: process.env.EMBED_MODEL ?? 'text-embedding-3-large',
  topN: Number(process.env.TOP_N ?? 6),
  confidenceThreshold: Number(process.env.CONFIDENCE_THRESHOLD ?? 0.7),
}
```

- [ ] **Step 4: Write the failing health-route test**

`server/src/routes/health.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import request from 'node:http'
import { createApp } from './index.js'

describe('health', () => {
  it('GET /api/health returns ok', async () => {
    const app = createApp()
    const server = app.listen(0)
    const port = (server.address() as any).port
    const body = await new Promise<string>((resolve) => {
      request.get(`http://localhost:${port}/api/health`, (res) => {
        let d = ''
        res.on('data', (c) => (d += c))
        res.on('end', () => resolve(d))
      })
    })
    server.close()
    expect(JSON.parse(body)).toEqual({ status: 'ok' })
  })
})
```

- [ ] **Step 5: Run test to verify it fails**

Run: `npm test --workspace server`
Expected: FAIL — `createApp` not found.

- [ ] **Step 6: Implement createApp + main**

`server/src/routes/index.ts`:

```ts
import express from 'express'

export function createApp() {
  const app = express()
  app.use(express.json())
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }))
  return app
}
```

`server/src/main.ts`:

```ts
import { createApp } from './routes/index.js'
import { env } from './env.js'

createApp().listen(env.port, () => {
  console.log(`server on :${env.port}`)
})
```

- [ ] **Step 7: Run test to verify it passes**

Run: `npm test --workspace server`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "feat(server): scaffold express app with health route and vitest"
```

---

## Task 3: SQLite schema + db module

**Files:**
- Create: `server/src/db/schema.sql`, `server/src/db/db.ts`, `server/src/db/db.test.ts`

**Interfaces:**
- Produces: `openDb(path?: string): Database` (re-runs schema idempotently). Tables per spec §4. `Database` is the `better-sqlite3` type.

- [ ] **Step 1: Write schema.sql**

`server/src/db/schema.sql`:

```sql
CREATE TABLE IF NOT EXISTS project (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, rfp_ref TEXT,
  partial_tiers TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS requirement (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, ext_id TEXT NOT NULL,
  category TEXT, text TEXT NOT NULL, mandatory INTEGER NOT NULL DEFAULT 0,
  weight REAL NOT NULL DEFAULT 1, acceptance_criteria TEXT,
  UNIQUE(project_id, ext_id)
);
CREATE TABLE IF NOT EXISTS submission (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, vendor TEXT,
  run_version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'created',
  error TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS source_file (
  id INTEGER PRIMARY KEY, submission_id INTEGER NOT NULL, filename TEXT NOT NULL,
  format TEXT NOT NULL, pages_or_sheets INTEGER, parse_quality TEXT, ocr_used INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS chunk (
  id INTEGER PRIMARY KEY, source_file_id INTEGER NOT NULL, text TEXT NOT NULL,
  location TEXT NOT NULL, embedding BLOB
);
CREATE TABLE IF NOT EXISTS evidence_span (
  id INTEGER PRIMARY KEY, requirement_id INTEGER NOT NULL, submission_id INTEGER NOT NULL,
  chunk_id INTEGER NOT NULL, snippet TEXT, score REAL
);
CREATE TABLE IF NOT EXISTS verdict (
  id INTEGER PRIMARY KEY, requirement_id INTEGER NOT NULL, submission_id INTEGER NOT NULL,
  value TEXT NOT NULL, tier TEXT, confidence REAL, claim_or_evidence TEXT,
  citation_ref TEXT, machine_rationale TEXT, flagged_for_review INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS review_action (
  id INTEGER PRIMARY KEY, verdict_id INTEGER NOT NULL, reviewer TEXT, role TEXT,
  final_value TEXT, override_reason TEXT, checker_approved INTEGER, timestamp TEXT
);
CREATE TABLE IF NOT EXISTS scorecard (
  id INTEGER PRIMARY KEY, submission_id INTEGER NOT NULL, run_version INTEGER NOT NULL DEFAULT 1,
  overall REAL, category_scores TEXT, knockout_flags TEXT, signed_off_by TEXT
);
CREATE TABLE IF NOT EXISTS clarification (
  id INTEGER PRIMARY KEY, requirement_id INTEGER NOT NULL, verdict_ref INTEGER,
  question_text TEXT, status TEXT DEFAULT 'draft', vendor_response TEXT
);
```

- [ ] **Step 2: Write the failing db test**

`server/src/db/db.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { openDb } from './db.js'

describe('openDb', () => {
  it('creates tables and inserts a project', () => {
    const db = openDb(':memory:')
    const info = db.prepare("INSERT INTO project (name) VALUES (?)").run('Test RFP')
    const row = db.prepare('SELECT name FROM project WHERE id = ?').get(info.lastInsertRowid)
    expect(row).toEqual({ name: 'Test RFP' })
  })
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test --workspace server -- db.test`
Expected: FAIL — `openDb` not found.

- [ ] **Step 4: Implement db.ts**

`server/src/db/db.ts`:

```ts
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))

export function openDb(path = join(here, '..', '..', 'data', 'app.db')) {
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.exec(readFileSync(join(here, 'schema.sql'), 'utf8'))
  return db
}
export type DB = ReturnType<typeof openDb>
```

> Note for `:memory:` and the default path — the default writes to `server/data/`; ensure that directory exists. Add to Step 4: `import { mkdirSync } from 'node:fs'` and, when `path !== ':memory:'`, `mkdirSync(dirname(path), { recursive: true })` before opening.

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test --workspace server -- db.test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat(server): sqlite schema and openDb helper"
```

---

## Task 4: Scoring engine (pure, money path)

**Files:**
- Create: `server/src/score/score.ts`, `server/src/score/score.test.ts`

**Interfaces:**
- Produces:
  - `type Verdict = 'Compliant' | 'Partially Compliant' | 'Non-Compliant' | 'Not Addressed'`
  - `type Tier = 'High' | 'Medium' | 'Low' | null`
  - `tierValue(verdict: Verdict, tier: Tier): number`
  - `type Scored = { requirementId: number; category: string; weight: number; mandatory: boolean; verdict: Verdict; tier: Tier }`
  - `weightedScore(items: Scored[]): number` (0–100)
  - `categoryScores(items: Scored[]): Record<string, number>`
  - `knockouts(items: Scored[]): number[]` (requirementIds of mandatory fails)

- [ ] **Step 1: Write the failing tests**

`server/src/score/score.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { tierValue, weightedScore, categoryScores, knockouts, type Scored } from './score.js'

describe('tierValue', () => {
  it('maps verdicts and partial tiers', () => {
    expect(tierValue('Compliant', null)).toBe(1)
    expect(tierValue('Partially Compliant', 'High')).toBe(0.75)
    expect(tierValue('Partially Compliant', 'Medium')).toBe(0.5)
    expect(tierValue('Partially Compliant', null)).toBe(0.5)
    expect(tierValue('Partially Compliant', 'Low')).toBe(0.25)
    expect(tierValue('Non-Compliant', null)).toBe(0)
    expect(tierValue('Not Addressed', null)).toBe(0)
  })
})

const items: Scored[] = [
  { requirementId: 1, category: 'Security', weight: 3, mandatory: true, verdict: 'Compliant', tier: null },
  { requirementId: 2, category: 'Security', weight: 1, mandatory: false, verdict: 'Non-Compliant', tier: null },
]

describe('weightedScore', () => {
  it('computes Σ(weight·value)/Σweight × 100', () => {
    expect(Math.round(weightedScore(items))).toBe(75)
  })
  it('returns 0 for empty', () => {
    expect(weightedScore([])).toBe(0)
  })
})

describe('categoryScores', () => {
  it('rolls up per category', () => {
    expect(Math.round(categoryScores(items).Security)).toBe(75)
  })
})

describe('knockouts', () => {
  it('flags mandatory Non-Compliant / Not Addressed', () => {
    const ko: Scored[] = [
      { requirementId: 5, category: 'S', weight: 3, mandatory: true, verdict: 'Non-Compliant', tier: null },
      { requirementId: 6, category: 'S', weight: 1, mandatory: true, verdict: 'Compliant', tier: null },
      { requirementId: 7, category: 'S', weight: 1, mandatory: true, verdict: 'Not Addressed', tier: null },
    ]
    expect(knockouts(ko)).toEqual([5, 7])
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test --workspace server -- score.test`
Expected: FAIL — `./score.js` has no exports.

- [ ] **Step 3: Implement score.ts**

```ts
export type Verdict = 'Compliant' | 'Partially Compliant' | 'Non-Compliant' | 'Not Addressed'
export type Tier = 'High' | 'Medium' | 'Low' | null
export type Scored = {
  requirementId: number; category: string; weight: number
  mandatory: boolean; verdict: Verdict; tier: Tier
}

const PARTIAL: Record<'High' | 'Medium' | 'Low', number> = { High: 0.75, Medium: 0.5, Low: 0.25 }

export function tierValue(verdict: Verdict, tier: Tier): number {
  if (verdict === 'Compliant') return 1
  if (verdict === 'Partially Compliant') return PARTIAL[tier ?? 'Medium']
  return 0
}

export function weightedScore(items: Scored[]): number {
  const w = items.reduce((s, i) => s + i.weight, 0)
  if (!w) return 0
  return (items.reduce((s, i) => s + i.weight * tierValue(i.verdict, i.tier), 0) / w) * 100
}

export function categoryScores(items: Scored[]): Record<string, number> {
  const cats = [...new Set(items.map((i) => i.category))]
  return Object.fromEntries(cats.map((c) => [c, weightedScore(items.filter((i) => i.category === c))]))
}

export function knockouts(items: Scored[]): number[] {
  return items
    .filter((i) => i.mandatory && (i.verdict === 'Non-Compliant' || i.verdict === 'Not Addressed'))
    .map((i) => i.requirementId)
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test --workspace server -- score.test`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(server): pure weighted scoring engine with knockout logic"
```

---

## Task 5: Requirements ingest (xlsx → Requirement[] + validation)

**Files:**
- Create: `server/src/ingest/requirements.ts`, `server/src/ingest/requirements.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `type ParsedRequirement = { extId: string; category: string; text: string; mandatory: boolean; weight: number; acceptanceCriteria: string }`
  - `type RequirementsResult = { requirements: ParsedRequirement[]; warnings: string[] }`
  - `parseRequirements(buf: Buffer): RequirementsResult` — throws `Error` on duplicate ext ids or missing required columns.

Column mapping (case-insensitive, trimmed headers): `ID`→extId, `Category`→category, `Requirement`/`Requirement text`→text, `Mandatory`→mandatory (Y/Yes/true ⇒ true), `Weight`→weight, `Acceptance`/`Acceptance criteria`/`Notes`→acceptanceCriteria. Missing weight ⇒ 1 + warning.

- [ ] **Step 1: Write the failing test**

`server/src/ingest/requirements.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import { parseRequirements } from './requirements.js'

function makeXlsx(rows: any[][]): Buffer {
  const ws = XLSX.utils.aoa_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

describe('parseRequirements', () => {
  it('maps columns and coerces types', () => {
    const buf = makeXlsx([
      ['ID', 'Category', 'Requirement', 'Mandatory', 'Weight', 'Notes'],
      ['R-001', 'Security', 'Encrypt at rest', 'Y', 3, 'AES-256'],
      ['R-002', 'Support', '24/7 support', 'N', 1, ''],
    ])
    const { requirements } = parseRequirements(buf)
    expect(requirements).toHaveLength(2)
    expect(requirements[0]).toEqual({
      extId: 'R-001', category: 'Security', text: 'Encrypt at rest',
      mandatory: true, weight: 3, acceptanceCriteria: 'AES-256',
    })
    expect(requirements[1].mandatory).toBe(false)
  })

  it('warns on missing weight and defaults to 1', () => {
    const buf = makeXlsx([['ID', 'Requirement', 'Weight'], ['R-001', 'x', '']])
    const { requirements, warnings } = parseRequirements(buf)
    expect(requirements[0].weight).toBe(1)
    expect(warnings.some((w) => w.includes('R-001'))).toBe(true)
  })

  it('throws on duplicate ids', () => {
    const buf = makeXlsx([['ID', 'Requirement'], ['R-001', 'a'], ['R-001', 'b']])
    expect(() => parseRequirements(buf)).toThrow(/duplicate/i)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace server -- requirements.test`
Expected: FAIL — `parseRequirements` not found.

- [ ] **Step 3: Implement requirements.ts**

```ts
import * as XLSX from 'xlsx'

export type ParsedRequirement = {
  extId: string; category: string; text: string
  mandatory: boolean; weight: number; acceptanceCriteria: string
}
export type RequirementsResult = { requirements: ParsedRequirement[]; warnings: string[] }

const pick = (row: Record<string, any>, keys: string[]): any => {
  const norm = (s: string) => s.trim().toLowerCase()
  const map = new Map(Object.keys(row).map((k) => [norm(k), row[k]]))
  for (const k of keys) {
    const v = map.get(norm(k))
    if (v !== undefined && v !== '') return v
  }
  return undefined
}

export function parseRequirements(buf: Buffer): RequirementsResult {
  const wb = XLSX.read(buf, { type: 'buffer' })
  const sheet = wb.Sheets[wb.SheetNames[0]]
  const rows: Record<string, any>[] = XLSX.utils.sheet_to_json(sheet, { defval: '' })
  const warnings: string[] = []
  const seen = new Set<string>()
  const requirements: ParsedRequirement[] = []

  for (const row of rows) {
    const extId = String(pick(row, ['ID', 'Req ID', 'Requirement ID']) ?? '').trim()
    const text = String(pick(row, ['Requirement', 'Requirement text', 'Text']) ?? '').trim()
    if (!extId || !text) continue
    if (seen.has(extId)) throw new Error(`Duplicate requirement ID: ${extId}`)
    seen.add(extId)

    const rawWeight = pick(row, ['Weight'])
    let weight = Number(rawWeight)
    if (!rawWeight || Number.isNaN(weight)) {
      weight = 1
      warnings.push(`Requirement ${extId}: missing weight, defaulted to 1`)
    }
    const mRaw = String(pick(row, ['Mandatory', 'Required']) ?? '').trim().toLowerCase()
    const mandatory = ['y', 'yes', 'true', '1'].includes(mRaw)

    requirements.push({
      extId,
      category: String(pick(row, ['Category']) ?? 'Uncategorized').trim(),
      text,
      mandatory,
      weight,
      acceptanceCriteria: String(pick(row, ['Acceptance', 'Acceptance criteria', 'Notes']) ?? '').trim(),
    })
  }
  if (!requirements.length) throw new Error('No requirements found: need ID and Requirement columns')
  return { requirements, warnings }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test --workspace server -- requirements.test`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(server): xlsx requirements ingest with validation"
```

---

## Task 6: Proposal parsing — shared types + PDF (pdfjs-dist)

**Files:**
- Create: `server/src/ingest/parse.ts` (shared types + dispatcher), `server/src/ingest/pdf.ts`, `server/src/ingest/pdf.test.ts`

**Interfaces:**
- Produces:
  - `type ChunkLoc = { page?: number; offset?: number; sheet?: string; cell?: string }`
  - `type RawChunk = { text: string; location: ChunkLoc }`
  - `type ParsedDoc = { format: 'pdf' | 'docx' | 'xlsx'; pagesOrSheets: number; chunks: RawChunk[]; ocrPages: number[]; parseQuality: 'good' | 'partial' }`
  - `parsePdf(buf: Buffer): Promise<ParsedDoc>` — pages with little/no text are returned in `ocrPages` (empty `chunks` for those pages; OCR added in Task 8).
  - `parseDoc(filename: string, buf: Buffer): Promise<ParsedDoc>` (dispatcher; wires docx/xlsx in Tasks 7).

- [ ] **Step 1: Write parse.ts shared types + dispatcher stub**

```ts
import { parsePdf } from './pdf.js'

export type ChunkLoc = { page?: number; offset?: number; sheet?: string; cell?: string }
export type RawChunk = { text: string; location: ChunkLoc }
export type ParsedDoc = {
  format: 'pdf' | 'docx' | 'xlsx'
  pagesOrSheets: number
  chunks: RawChunk[]
  ocrPages: number[]
  parseQuality: 'good' | 'partial'
}

export async function parseDoc(filename: string, buf: Buffer): Promise<ParsedDoc> {
  const ext = filename.toLowerCase().split('.').pop()
  if (ext === 'pdf') return parsePdf(buf)
  throw new Error(`Unsupported format: ${ext}`)
}
```

- [ ] **Step 2: Write the failing PDF test**

`server/src/ingest/pdf.test.ts` (uses a tiny generated PDF; if generating a PDF in-test is impractical, place a fixture at `server/src/ingest/__fixtures__/sample.pdf` with one text page and commit it):

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePdf } from './pdf.js'

const here = fileURLToPath(new URL('.', import.meta.url))

describe('parsePdf', () => {
  it('extracts text chunks with page locations', async () => {
    const buf = readFileSync(join(here, '__fixtures__', 'sample.pdf'))
    const doc = await parsePdf(buf)
    expect(doc.format).toBe('pdf')
    expect(doc.pagesOrSheets).toBeGreaterThanOrEqual(1)
    expect(doc.chunks.length).toBeGreaterThan(0)
    expect(doc.chunks[0].location.page).toBe(1)
    expect(doc.chunks[0].text.length).toBeGreaterThan(0)
  })
})
```

> Fixture: create `server/src/ingest/__fixtures__/sample.pdf` — any PDF with selectable text on page 1 (e.g. print a one-line doc to PDF) and `git add` it.

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test --workspace server -- pdf.test`
Expected: FAIL — `parsePdf` not found.

- [ ] **Step 4: Implement pdf.ts**

```ts
import type { ParsedDoc, RawChunk } from './parse.js'
// pdfjs legacy build works under Node
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

export async function parsePdf(buf: Buffer): Promise<ParsedDoc> {
  const data = new Uint8Array(buf)
  const pdf = await getDocument({ data, useSystemFonts: true }).promise
  const chunks: RawChunk[] = []
  const ocrPages: number[] = []

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p)
    const content = await page.getTextContent()
    const text = content.items.map((i: any) => i.str).join(' ').replace(/\s+/g, ' ').trim()
    if (text.length < 20) {
      ocrPages.push(p) // likely scanned -> OCR in Task 8
      continue
    }
    // chunk by ~1000 chars to keep embeddings focused
    for (let off = 0; off < text.length; off += 1000) {
      chunks.push({ text: text.slice(off, off + 1000), location: { page: p, offset: off } })
    }
  }
  return {
    format: 'pdf',
    pagesOrSheets: pdf.numPages,
    chunks,
    ocrPages,
    parseQuality: ocrPages.length ? 'partial' : 'good',
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test --workspace server -- pdf.test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat(server): pdf parsing with page locations and OCR-page detection"
```

---

## Task 7: Proposal parsing — docx (mammoth) + xlsx (SheetJS)

**Files:**
- Create: `server/src/ingest/docx.ts`, `server/src/ingest/xlsx-doc.ts`, `server/src/ingest/docx.test.ts`, `server/src/ingest/xlsx-doc.test.ts`
- Modify: `server/src/ingest/parse.ts` (wire docx + xlsx into dispatcher)

**Interfaces:**
- Produces:
  - `parseDocx(buf: Buffer): Promise<ParsedDoc>` — `format:'docx'`, chunks with `{ offset }` location.
  - `parseXlsxDoc(buf: Buffer): Promise<ParsedDoc>` — `format:'xlsx'`, one chunk per non-empty cell, location `{ sheet, cell }`. Detects compliance-matrix sheets (a column whose header matches `/compl|comply|status|response/i`) and includes that column's value in the chunk text.

- [ ] **Step 1: Write the failing docx + xlsx tests**

`server/src/ingest/xlsx-doc.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import { parseXlsxDoc } from './xlsx-doc.js'

function makeXlsx(rows: any[][]): Buffer {
  const ws = XLSX.utils.aoa_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Matrix')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

describe('parseXlsxDoc', () => {
  it('emits a chunk per non-empty cell with sheet+cell location', async () => {
    const buf = makeXlsx([['Req', 'Comply'], ['Encrypt at rest', 'Yes, AES-256']])
    const doc = await parseXlsxDoc(buf)
    expect(doc.format).toBe('xlsx')
    const cells = doc.chunks.map((c) => c.location.cell)
    expect(cells).toContain('A2')
    expect(doc.chunks.find((c) => c.location.cell === 'B2')?.text).toContain('AES-256')
    expect(doc.chunks[0].location.sheet).toBe('Matrix')
  })
})
```

`server/src/ingest/docx.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { parseDocx } from './docx.js'

const here = fileURLToPath(new URL('.', import.meta.url))

describe('parseDocx', () => {
  it('extracts text chunks from a docx fixture', async () => {
    const buf = readFileSync(join(here, '__fixtures__', 'sample.docx'))
    const doc = await parseDocx(buf)
    expect(doc.format).toBe('docx')
    expect(doc.chunks.length).toBeGreaterThan(0)
    expect(doc.chunks[0].text.length).toBeGreaterThan(0)
  })
})
```

> Fixture: create `server/src/ingest/__fixtures__/sample.docx` (a Word doc with a paragraph of text) and `git add` it.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test --workspace server -- xlsx-doc.test docx.test`
Expected: FAIL — functions not found.

- [ ] **Step 3: Implement xlsx-doc.ts**

```ts
import * as XLSX from 'xlsx'
import type { ParsedDoc, RawChunk } from './parse.js'

export async function parseXlsxDoc(buf: Buffer): Promise<ParsedDoc> {
  const wb = XLSX.read(buf, { type: 'buffer' })
  const chunks: RawChunk[] = []
  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName]
    const ref = ws['!ref']
    if (!ref) continue
    const range = XLSX.utils.decode_range(ref)
    for (let r = range.s.r; r <= range.e.r; r++) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c })
        const cell = ws[addr]
        if (cell && cell.v !== undefined && String(cell.v).trim() !== '') {
          chunks.push({ text: String(cell.v).trim(), location: { sheet: sheetName, cell: addr } })
        }
      }
    }
  }
  return { format: 'xlsx', pagesOrSheets: wb.SheetNames.length, chunks, ocrPages: [], parseQuality: 'good' }
}
```

- [ ] **Step 4: Implement docx.ts**

```ts
import mammoth from 'mammoth'
import type { ParsedDoc, RawChunk } from './parse.js'

export async function parseDocx(buf: Buffer): Promise<ParsedDoc> {
  const { value } = await mammoth.extractRawText({ buffer: buf })
  const text = value.replace(/\s+\n/g, '\n').trim()
  const chunks: RawChunk[] = []
  for (let off = 0; off < text.length; off += 1000) {
    chunks.push({ text: text.slice(off, off + 1000), location: { offset: off } })
  }
  return { format: 'docx', pagesOrSheets: 1, chunks, ocrPages: [], parseQuality: 'good' }
}
```

- [ ] **Step 5: Wire dispatcher in parse.ts**

Replace the dispatcher body:

```ts
import { parsePdf } from './pdf.js'
import { parseDocx } from './docx.js'
import { parseXlsxDoc } from './xlsx-doc.js'

export async function parseDoc(filename: string, buf: Buffer): Promise<ParsedDoc> {
  const ext = filename.toLowerCase().split('.').pop()
  if (ext === 'pdf') return parsePdf(buf)
  if (ext === 'docx') return parseDocx(buf)
  if (ext === 'xlsx' || ext === 'xls') return parseXlsxDoc(buf)
  throw new Error(`Unsupported format: ${ext}`)
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `npm test --workspace server -- xlsx-doc.test docx.test`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "feat(server): docx and xlsx proposal parsing with location tags"
```

---

## Task 8: OCR fallback for scanned PDF pages (tesseract.js)

**Files:**
- Create: `server/src/ingest/ocr.ts`, `server/src/ingest/ocr.test.ts`
- Modify: `server/src/ingest/pdf.ts` (render OCR pages to image, OCR, append chunks)

**Interfaces:**
- Produces: `ocrImage(png: Buffer): Promise<string>` (recognized text). `parsePdf` now fills `ocrPages` text into chunks (location `{ page, offset }`), keeping pages in `ocrPages` for the `ocr_used` flag.

- [ ] **Step 1: Write the failing OCR test**

`server/src/ingest/ocr.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { ocrImage } from './ocr.js'

const here = fileURLToPath(new URL('.', import.meta.url))

describe('ocrImage', () => {
  it('reads text from a png of rendered words', async () => {
    const png = readFileSync(join(here, '__fixtures__', 'scan.png'))
    const text = await ocrImage(png)
    expect(text.toLowerCase()).toContain('compliance')
  }, 60000)
})
```

> Fixture: create `server/src/ingest/__fixtures__/scan.png` — an image containing the printed word "Compliance" (a screenshot of the text is fine) and `git add` it.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace server -- ocr.test`
Expected: FAIL — `ocrImage` not found.

- [ ] **Step 3: Implement ocr.ts**

```ts
import { createWorker } from 'tesseract.js'

export async function ocrImage(png: Buffer): Promise<string> {
  const worker = await createWorker('eng')
  try {
    const { data } = await worker.recognize(png)
    return data.text.replace(/\s+/g, ' ').trim()
  } finally {
    await worker.terminate()
  }
}
```

- [ ] **Step 4: Wire OCR into pdf.ts**

Rendering a PDF page to an image in Node needs a canvas. To avoid a native canvas dependency, OCR is driven from a pre-rendered image path is out of scope here; instead render with pdfjs + `@napi-rs/canvas`. Add dependency `@napi-rs/canvas` to `server/package.json` dependencies (`"^0.1.65"`), then in `pdf.ts` replace the `ocrPages.push(p); continue` branch with:

```ts
import { createCanvas } from '@napi-rs/canvas'
import { ocrImage } from './ocr.js'
// ...inside the page loop, when text.length < 20:
{
  ocrPages.push(p)
  const viewport = page.getViewport({ scale: 2 })
  const canvas = createCanvas(viewport.width, viewport.height)
  const ctx = canvas.getContext('2d') as any
  await page.render({ canvasContext: ctx, viewport }).promise
  const png = canvas.toBuffer('image/png')
  const ocrText = await ocrImage(png)
  for (let off = 0; off < ocrText.length; off += 1000) {
    chunks.push({ text: ocrText.slice(off, off + 1000), location: { page: p, offset: off } })
  }
  continue
}
```

- [ ] **Step 5: Run OCR test to verify it passes**

Run: `npm test --workspace server -- ocr.test`
Expected: PASS (may take 10–30s on first run; tesseract downloads the eng model).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat(server): OCR fallback for scanned PDF pages via tesseract.js"
```

---

## Task 9: OpenAI wrapper — embeddings + judge (injectable)

**Files:**
- Create: `server/src/llm.ts`, `server/src/llm.test.ts`

**Interfaces:**
- Produces:
  - `type JudgeInput = { requirement: string; acceptanceCriteria: string; spans: { id: number; text: string; location: string }[] }`
  - `type JudgeOutput = { verdict: Verdict; tier: 'High'|'Medium'|'Low'|null; confidence: number; claim_or_evidence: 'Evidenced'|'Claimed · unverified'|null; citation_chunk_id: number|null; rationale: string }`
  - `interface Llm { embed(texts: string[]): Promise<number[][]>; judge(input: JudgeInput): Promise<JudgeOutput> }`
  - `createOpenAiLlm(apiKey: string): Llm` (real)
  - The JSON schema constant `JUDGE_SCHEMA` (exported for reuse/tests).

- [ ] **Step 1: Write the failing schema test (no network)**

`server/src/llm.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { JUDGE_SCHEMA } from './llm.js'

describe('JUDGE_SCHEMA', () => {
  it('constrains verdict to the enum and requires the key fields', () => {
    const props = (JUDGE_SCHEMA as any).schema.properties
    expect(props.verdict.enum).toEqual([
      'Compliant', 'Partially Compliant', 'Non-Compliant', 'Not Addressed',
    ])
    const required = (JUDGE_SCHEMA as any).schema.required
    expect(required).toEqual(
      expect.arrayContaining(['verdict', 'confidence', 'citation_chunk_id', 'claim_or_evidence', 'rationale']),
    )
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace server -- llm.test`
Expected: FAIL — `JUDGE_SCHEMA` not found.

- [ ] **Step 3: Implement llm.ts**

```ts
import OpenAI from 'openai'
import { env } from './env.js'
import type { Verdict } from './score/score.js'

export type JudgeInput = {
  requirement: string
  acceptanceCriteria: string
  spans: { id: number; text: string; location: string }[]
}
export type JudgeOutput = {
  verdict: Verdict
  tier: 'High' | 'Medium' | 'Low' | null
  confidence: number
  claim_or_evidence: 'Evidenced' | 'Claimed · unverified' | null
  citation_chunk_id: number | null
  rationale: string
}
export interface Llm {
  embed(texts: string[]): Promise<number[][]>
  judge(input: JudgeInput): Promise<JudgeOutput>
}

export const JUDGE_SCHEMA = {
  name: 'verdict',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      verdict: { type: 'string', enum: ['Compliant', 'Partially Compliant', 'Non-Compliant', 'Not Addressed'] },
      tier: { type: ['string', 'null'], enum: ['High', 'Medium', 'Low', null] },
      confidence: { type: 'number' },
      claim_or_evidence: { type: ['string', 'null'], enum: ['Evidenced', 'Claimed · unverified', null] },
      citation_chunk_id: { type: ['integer', 'null'] },
      rationale: { type: 'string' },
    },
    required: ['verdict', 'tier', 'confidence', 'claim_or_evidence', 'citation_chunk_id', 'rationale'],
  },
} as const

const SYSTEM = `You judge whether a vendor proposal meets ONE requirement, using ONLY the evidence spans provided.
Rules: Judge solely from the spans — never assume. If no span supports it, verdict is "Not Addressed".
Any "Compliant" or "Partially Compliant" verdict MUST set citation_chunk_id to the id of the span that proves it.
Set claim_or_evidence to "Evidenced" when a concrete spec/table/mechanism backs it, else "Claimed · unverified".
confidence is 0..1.`

export function createOpenAiLlm(apiKey: string): Llm {
  const client = new OpenAI({ apiKey })
  return {
    async embed(texts) {
      const res = await client.embeddings.create({ model: env.embedModel, input: texts })
      return res.data.map((d) => d.embedding as number[])
    },
    async judge(input) {
      const user = [
        `REQUIREMENT: ${input.requirement}`,
        input.acceptanceCriteria ? `ACCEPTANCE CRITERIA: ${input.acceptanceCriteria}` : '',
        'EVIDENCE SPANS:',
        ...input.spans.map((s) => `[id ${s.id}] (${s.location}) ${s.text}`),
        input.spans.length ? '' : '(no spans retrieved)',
      ].join('\n')
      const res = await client.chat.completions.create({
        model: env.judgeModel,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }],
        response_format: { type: 'json_schema', json_schema: JUDGE_SCHEMA },
      })
      return JSON.parse(res.choices[0].message.content!) as JudgeOutput
    },
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test --workspace server -- llm.test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(server): openai wrapper with embeddings and structured-output judge"
```

---

## Task 10: Retrieval — cosine + keyword hybrid

**Files:**
- Create: `server/src/index/retrieve.ts`, `server/src/index/retrieve.test.ts`

**Interfaces:**
- Produces:
  - `type Candidate = { chunkId: number; text: string; location: string; embedding: number[] }`
  - `cosine(a: number[], b: number[]): number`
  - `retrieve(queryEmbedding: number[], queryText: string, candidates: Candidate[], topN: number): { chunkId: number; text: string; location: string; score: number }[]` — hybrid: cosine score plus a keyword bonus (+0.1 per distinct query term, length ≥ 4, found in the chunk text, capped at +0.3); returns top-N by combined score, descending.

- [ ] **Step 1: Write the failing tests**

`server/src/index/retrieve.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { cosine, retrieve, type Candidate } from './retrieve.js'

describe('cosine', () => {
  it('is 1 for identical, 0 for orthogonal', () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1)
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0)
  })
})

describe('retrieve', () => {
  const cands: Candidate[] = [
    { chunkId: 1, text: 'unrelated text about pricing', location: 'p1', embedding: [0, 1] },
    { chunkId: 2, text: 'data encrypted with AES-256 at rest', location: 'p2', embedding: [1, 0] },
  ]
  it('ranks by cosine and returns topN', () => {
    const out = retrieve([1, 0], 'encryption at rest', cands, 1)
    expect(out).toHaveLength(1)
    expect(out[0].chunkId).toBe(2)
  })
  it('adds a keyword bonus for matching terms', () => {
    const out = retrieve([0.7, 0.7], 'AES-256 encryption', cands, 2)
    expect(out[0].chunkId).toBe(2) // keyword bonus lifts the AES chunk
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test --workspace server -- retrieve.test`
Expected: FAIL — exports missing.

- [ ] **Step 3: Implement retrieve.ts**

```ts
export type Candidate = { chunkId: number; text: string; location: string; embedding: number[] }

export function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]
  }
  if (!na || !nb) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

export function retrieve(
  queryEmbedding: number[], queryText: string, candidates: Candidate[], topN: number,
) {
  const terms = [...new Set(queryText.toLowerCase().split(/\W+/).filter((t) => t.length >= 4))]
  return candidates
    .map((c) => {
      const lc = c.text.toLowerCase()
      const bonus = Math.min(0.3, terms.filter((t) => lc.includes(t)).length * 0.1)
      return { chunkId: c.chunkId, text: c.text, location: c.location, score: cosine(queryEmbedding, c.embedding) + bonus }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, topN)
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test --workspace server -- retrieve.test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(server): hybrid cosine + keyword retrieval"
```

---

## Task 11: Verification — judge wrapper + guardrails

**Files:**
- Create: `server/src/verify/judge.ts`, `server/src/verify/judge.test.ts`

**Interfaces:**
- Consumes: `Llm`, `JudgeOutput` (Task 9); `retrieve` output shape (Task 10).
- Produces:
  - `type Span = { chunkId: number; text: string; location: string }`
  - `type GuardedVerdict = { verdict: Verdict; tier: Tier; confidence: number; claimOrEvidence: string | null; citationChunkId: number | null; citation: string | null; rationale: string; flaggedForReview: boolean }`
  - `judgeRequirement(llm: Llm, requirement: string, acceptance: string, spans: Span[], confidenceThreshold: number): Promise<GuardedVerdict>`

Guardrails (apply after the model returns):
1. No spans ⇒ force `Not Addressed`, no citation, not flagged (deterministic).
2. Positive verdict (`Compliant`/`Partially Compliant`) whose `citation_chunk_id` is null or not in the provided span ids ⇒ downgrade to `Not Addressed`, citation null.
3. Else resolve `citation` to the matching span's location.
4. `flaggedForReview = confidence < confidenceThreshold && verdict !== 'Not Addressed'`.

- [ ] **Step 1: Write the failing tests (mock Llm)**

`server/src/verify/judge.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { judgeRequirement, type Span } from './judge.js'
import type { Llm, JudgeOutput } from '../llm.js'

const mockLlm = (out: JudgeOutput): Llm => ({
  embed: async () => [],
  judge: async () => out,
})
const spans: Span[] = [{ chunkId: 7, text: 'AES-256 at rest', location: 'p2' }]

describe('judgeRequirement guardrails', () => {
  it('forces Not Addressed when there are no spans (no model call needed)', async () => {
    const llm = mockLlm({} as JudgeOutput)
    const v = await judgeRequirement(llm, 'Encrypt at rest', '', [], 0.7)
    expect(v.verdict).toBe('Not Addressed')
    expect(v.citation).toBeNull()
  })

  it('downgrades a positive verdict with an invalid citation', async () => {
    const llm = mockLlm({
      verdict: 'Compliant', tier: null, confidence: 0.9,
      claim_or_evidence: 'Evidenced', citation_chunk_id: 999, rationale: 'x',
    })
    const v = await judgeRequirement(llm, 'Encrypt at rest', '', spans, 0.7)
    expect(v.verdict).toBe('Not Addressed')
    expect(v.citation).toBeNull()
  })

  it('keeps a positive verdict with a valid citation and resolves location', async () => {
    const llm = mockLlm({
      verdict: 'Compliant', tier: null, confidence: 0.9,
      claim_or_evidence: 'Evidenced', citation_chunk_id: 7, rationale: 'x',
    })
    const v = await judgeRequirement(llm, 'Encrypt at rest', '', spans, 0.7)
    expect(v.verdict).toBe('Compliant')
    expect(v.citation).toBe('p2')
    expect(v.flaggedForReview).toBe(false)
  })

  it('flags low-confidence non-trivial verdicts', async () => {
    const llm = mockLlm({
      verdict: 'Partially Compliant', tier: 'Medium', confidence: 0.5,
      claim_or_evidence: 'Evidenced', citation_chunk_id: 7, rationale: 'x',
    })
    const v = await judgeRequirement(llm, 'Encrypt at rest', '', spans, 0.7)
    expect(v.flaggedForReview).toBe(true)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test --workspace server -- judge.test`
Expected: FAIL — `judgeRequirement` not found.

- [ ] **Step 3: Implement judge.ts**

```ts
import type { Llm } from '../llm.js'
import type { Verdict, Tier } from '../score/score.js'

export type Span = { chunkId: number; text: string; location: string }
export type GuardedVerdict = {
  verdict: Verdict; tier: Tier; confidence: number
  claimOrEvidence: string | null; citationChunkId: number | null
  citation: string | null; rationale: string; flaggedForReview: boolean
}

const POSITIVE = new Set<Verdict>(['Compliant', 'Partially Compliant'])

export async function judgeRequirement(
  llm: Llm, requirement: string, acceptance: string, spans: Span[], confidenceThreshold: number,
): Promise<GuardedVerdict> {
  if (spans.length === 0) {
    return {
      verdict: 'Not Addressed', tier: null, confidence: 1, claimOrEvidence: null,
      citationChunkId: null, citation: null, rationale: 'No evidence retrieved.', flaggedForReview: false,
    }
  }
  const out = await llm.judge({
    requirement, acceptanceCriteria: acceptance,
    spans: spans.map((s) => ({ id: s.chunkId, text: s.text, location: s.location })),
  })
  let verdict = out.verdict
  let citationChunkId = out.citation_chunk_id
  const valid = citationChunkId != null && spans.some((s) => s.chunkId === citationChunkId)

  if (POSITIVE.has(verdict) && !valid) {
    verdict = 'Not Addressed'
    citationChunkId = null
  }
  const citation = citationChunkId != null
    ? spans.find((s) => s.chunkId === citationChunkId)!.location
    : null
  const tier = (verdict === 'Partially Compliant' ? out.tier ?? 'Medium' : null) as Tier

  return {
    verdict, tier, confidence: out.confidence,
    claimOrEvidence: verdict === 'Not Addressed' ? null : out.claim_or_evidence,
    citationChunkId, citation, rationale: out.rationale,
    flaggedForReview: out.confidence < confidenceThreshold && verdict !== 'Not Addressed',
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test --workspace server -- judge.test`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(server): verification judge with anti-hallucination guardrails"
```

---

## Task 12: Run worker (the pipeline)

**Files:**
- Create: `server/src/worker.ts`, `server/src/worker.test.ts`

**Interfaces:**
- Consumes: `DB`, `Llm`, `parseDoc`, `retrieve`, `judgeRequirement`, scoring fns.
- Produces: `runVerification(db: DB, llm: Llm, submissionId: number): Promise<void>` — drives status `parsing → indexing → judging → done` (or `failed` with `error`), writing `chunk`, `evidence_span`, `verdict`, `scorecard`. Embeddings stored as `Buffer` of `Float32Array`.
- Helpers (exported for tests): `floatToBlob(v: number[]): Buffer`, `blobToFloat(b: Buffer): number[]`.

- [ ] **Step 1: Write the failing test (mock Llm, in-memory db)**

`server/src/worker.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { openDb } from './db/db.js'
import { runVerification, floatToBlob, blobToFloat } from './worker.js'
import type { Llm } from './llm.js'

// embed: encryption-ish text -> [1,0], else -> [0,1]; judge: Compliant citing first span
const mockLlm: Llm = {
  embed: async (texts) => texts.map((t) => (/encrypt|aes/i.test(t) ? [1, 0] : [0, 1])),
  judge: async (input) => ({
    verdict: input.spans.length ? 'Compliant' : 'Not Addressed',
    tier: null, confidence: 0.95, claim_or_evidence: 'Evidenced',
    citation_chunk_id: input.spans[0]?.id ?? null, rationale: 'matched',
  }),
}

describe('floatToBlob/blobToFloat', () => {
  it('round-trips', () => {
    expect(blobToFloat(floatToBlob([1, 0.5, -0.25]))).toEqual([1, 0.5, -0.25])
  })
})

describe('runVerification', () => {
  it('parses, judges, scores and marks done', async () => {
    const db = openDb(':memory:')
    const p = db.prepare('INSERT INTO project (name) VALUES (?)').run('T').lastInsertRowid
    db.prepare('INSERT INTO requirement (project_id, ext_id, category, text, mandatory, weight) VALUES (?,?,?,?,?,?)')
      .run(p, 'R-001', 'Security', 'Encrypt at rest', 1, 3)
    const sub = db.prepare('INSERT INTO submission (project_id, status) VALUES (?, ?)').run(p, 'created').lastInsertRowid
    const sf = db.prepare('INSERT INTO source_file (submission_id, filename, format) VALUES (?,?,?)')
      .run(sub, 'proposal.txt', 'pdf').lastInsertRowid
    // seed a chunk directly (skip real parsing in this unit test)
    db.prepare('INSERT INTO chunk (source_file_id, text, location) VALUES (?,?,?)')
      .run(sf, 'data encrypted with AES-256 at rest', JSON.stringify({ page: 2 }))

    await runVerification(db, mockLlm, Number(sub))

    const submission = db.prepare('SELECT status FROM submission WHERE id = ?').get(sub) as any
    expect(submission.status).toBe('done')
    const verdict = db.prepare('SELECT value FROM verdict WHERE submission_id = ?').get(sub) as any
    expect(verdict.value).toBe('Compliant')
    const card = db.prepare('SELECT overall FROM scorecard WHERE submission_id = ?').get(sub) as any
    expect(Math.round(card.overall)).toBe(100)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test --workspace server -- worker.test`
Expected: FAIL — exports missing.

- [ ] **Step 3: Implement worker.ts**

```ts
import type { DB } from './db/db.js'
import type { Llm } from './llm.js'
import { retrieve, type Candidate } from './index/retrieve.js'
import { judgeRequirement } from './verify/judge.js'
import { weightedScore, categoryScores, knockouts, type Scored } from './score/score.js'
import { env } from './env.js'

export function floatToBlob(v: number[]): Buffer {
  return Buffer.from(new Float32Array(v).buffer)
}
export function blobToFloat(b: Buffer): number[] {
  return Array.from(new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4))
}

const setStatus = (db: DB, id: number, status: string, error: string | null = null) =>
  db.prepare('UPDATE submission SET status = ?, error = ? WHERE id = ?').run(status, error, id)

export async function runVerification(db: DB, llm: Llm, submissionId: number): Promise<void> {
  try {
    const sub = db.prepare('SELECT * FROM submission WHERE id = ?').get(submissionId) as any

    // INDEXING: embed any chunks that lack an embedding
    setStatus(db, submissionId, 'indexing')
    const chunkRows = db.prepare(
      `SELECT c.id, c.text, c.location FROM chunk c
       JOIN source_file sf ON sf.id = c.source_file_id
       WHERE sf.submission_id = ?`,
    ).all(submissionId) as { id: number; text: string; location: string }[]

    if (chunkRows.length) {
      const embeddings = await llm.embed(chunkRows.map((c) => c.text))
      const upd = db.prepare('UPDATE chunk SET embedding = ? WHERE id = ?')
      chunkRows.forEach((c, i) => upd.run(floatToBlob(embeddings[i]), c.id))
    }
    const candidates: Candidate[] = db.prepare(
      `SELECT c.id as chunkId, c.text, c.location, c.embedding FROM chunk c
       JOIN source_file sf ON sf.id = c.source_file_id
       WHERE sf.submission_id = ? AND c.embedding IS NOT NULL`,
    ).all(submissionId).map((r: any) => ({
      chunkId: r.chunkId, text: r.text,
      location: JSON.stringify(JSON.parse(r.location)),
      embedding: blobToFloat(r.embedding),
    }))

    // JUDGING
    setStatus(db, submissionId, 'judging')
    const reqs = db.prepare('SELECT * FROM requirement WHERE project_id = ?').all(sub.project_id) as any[]
    const scored: Scored[] = []
    const insVerdict = db.prepare(
      `INSERT INTO verdict
       (requirement_id, submission_id, value, tier, confidence, claim_or_evidence, citation_ref, machine_rationale, flagged_for_review)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    const insSpan = db.prepare(
      'INSERT INTO evidence_span (requirement_id, submission_id, chunk_id, snippet, score) VALUES (?,?,?,?,?)',
    )

    for (const r of reqs) {
      const qEmbed = candidates.length ? (await llm.embed([r.text]))[0] : []
      const top = candidates.length ? retrieve(qEmbed, r.text, candidates, env.topN) : []
      top.forEach((t) => insSpan.run(r.id, submissionId, t.chunkId, t.text.slice(0, 300), t.score))

      const v = await judgeRequirement(
        llm, r.text, r.acceptance_criteria ?? '',
        top.map((t) => ({ chunkId: t.chunkId, text: t.text, location: t.location })),
        env.confidenceThreshold,
      )
      insVerdict.run(
        r.id, submissionId, v.verdict, v.tier, v.confidence, v.claimOrEvidence,
        v.citation ? JSON.stringify({ chunkId: v.citationChunkId, location: v.citation }) : null,
        v.rationale, v.flaggedForReview ? 1 : 0,
      )
      scored.push({
        requirementId: r.id, category: r.category ?? 'Uncategorized',
        weight: r.weight, mandatory: !!r.mandatory, verdict: v.verdict, tier: v.tier,
      })
    }

    // SCORE
    db.prepare(
      'INSERT INTO scorecard (submission_id, run_version, overall, category_scores, knockout_flags) VALUES (?,?,?,?,?)',
    ).run(
      submissionId, sub.run_version ?? 1, weightedScore(scored),
      JSON.stringify(categoryScores(scored)), JSON.stringify(knockouts(scored)),
    )
    setStatus(db, submissionId, 'done')
  } catch (e: any) {
    setStatus(db, submissionId, 'failed', String(e?.message ?? e))
    throw e
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test --workspace server -- worker.test`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(server): verification run worker orchestrating the pipeline"
```

---

## Task 13: REST routes + uploads

**Files:**
- Modify: `server/src/routes/index.ts`, `server/src/main.ts`
- Create: `server/src/routes/api.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces routes (all under `/api`):
  - `POST /projects` `{name, rfpRef?}` → `{id}`
  - `POST /projects/:id/requirements` multipart field `file` (xlsx) → `{count, warnings}`
  - `POST /submissions` multipart `projectId` + `files[]` → parses each file synchronously into `source_file` + `chunk`, returns `{submissionId, files:[{filename, format, pagesOrSheets, ocrUsed, parseQuality}]}`
  - `POST /runs` `{submissionId}` → kicks `runVerification` (fire-and-forget) → `{runId: submissionId}`
  - `GET /runs/:id` → `{status, error, scorecard?, counts?}`
  - `GET /submissions/:id/verdicts` → verdict rows joined to requirements
- `createApp(db, llm)` now takes injected deps (default to real in `main.ts`).

- [ ] **Step 1: Write the failing API test (supertest-style via node http, mock llm)**

`server/src/routes/api.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import { openDb } from '../db/db.js'
import { createApp } from './index.js'
import type { Llm } from '../llm.js'

const llm: Llm = {
  embed: async (t) => t.map(() => [1, 0]),
  judge: async (i) => ({
    verdict: i.spans.length ? 'Compliant' : 'Not Addressed', tier: null, confidence: 0.9,
    claim_or_evidence: 'Evidenced', citation_chunk_id: i.spans[0]?.id ?? null, rationale: 'ok',
  }),
}

function reqXlsx(): Buffer {
  const ws = XLSX.utils.aoa_to_sheet([['ID', 'Category', 'Requirement', 'Mandatory', 'Weight'], ['R-001', 'Security', 'Encrypt', 'Y', 2]])
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'S')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

async function call(app: any, method: string, path: string, body?: any, multipart?: { field: string; buf: Buffer; filename: string }) {
  const server = app.listen(0)
  const port = (server.address() as any).port
  const url = `http://localhost:${port}${path}`
  let res: Response
  if (multipart) {
    const fd = new FormData()
    fd.append(multipart.field, new Blob([multipart.buf]), multipart.filename)
    if (body) for (const k of Object.keys(body)) fd.append(k, String(body[k]))
    res = await fetch(url, { method, body: fd })
  } else {
    res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  }
  const json = await res.json()
  server.close()
  return json
}

describe('API flow', () => {
  it('creates project, loads requirements', async () => {
    const app = createApp(openDb(':memory:'), llm)
    const proj = await call(app, 'POST', '/api/projects', { name: 'RFP' })
    expect(proj.id).toBeGreaterThan(0)
    const reqs = await call(app, 'POST', `/api/projects/${proj.id}/requirements`, undefined, { field: 'file', buf: reqXlsx(), filename: 'r.xlsx' })
    expect(reqs.count).toBe(1)
  })
})
```

> Note: each `call` uses a fresh `listen`; the app must be created once per test so the in-memory db persists across calls. Refactor `call` to accept an already-listening server if you prefer — but creating `app` once and re-listening per call works because the db lives on the app closure.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace server -- api.test`
Expected: FAIL — `createApp` signature mismatch / routes missing.

- [ ] **Step 3: Implement routes/index.ts**

```ts
import express from 'express'
import multer from 'multer'
import { z } from 'zod'
import type { DB } from '../db/db.js'
import type { Llm } from '../llm.js'
import { parseRequirements } from '../ingest/requirements.js'
import { parseDoc } from '../ingest/parse.js'
import { runVerification } from '../worker.js'

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } })

export function createApp(db: DB, llm: Llm) {
  const app = express()
  app.use(express.json())
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }))

  app.post('/api/projects', (req, res) => {
    const body = z.object({ name: z.string().min(1), rfpRef: z.string().optional() }).parse(req.body)
    const id = db.prepare('INSERT INTO project (name, rfp_ref) VALUES (?,?)').run(body.name, body.rfpRef ?? null).lastInsertRowid
    res.json({ id })
  })

  app.post('/api/projects/:id/requirements', upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'file required' })
    const projectId = Number(req.params.id)
    let parsed
    try { parsed = parseRequirements(req.file.buffer) }
    catch (e: any) { return res.status(400).json({ error: String(e.message) }) }
    const ins = db.prepare(
      'INSERT INTO requirement (project_id, ext_id, category, text, mandatory, weight, acceptance_criteria) VALUES (?,?,?,?,?,?,?)',
    )
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM requirement WHERE project_id = ?').run(projectId)
      for (const r of parsed.requirements)
        ins.run(projectId, r.extId, r.category, r.text, r.mandatory ? 1 : 0, r.weight, r.acceptanceCriteria)
    })
    tx()
    res.json({ count: parsed.requirements.length, warnings: parsed.warnings })
  })

  app.post('/api/submissions', upload.array('files'), async (req, res) => {
    const projectId = Number(req.body.projectId)
    const vendor = req.body.vendor ?? null
    const files = (req.files as Express.Multer.File[]) ?? []
    if (!projectId || !files.length) return res.status(400).json({ error: 'projectId and files required' })
    const submissionId = Number(
      db.prepare('INSERT INTO submission (project_id, vendor, status) VALUES (?,?,?)').run(projectId, vendor, 'parsing').lastInsertRowid,
    )
    const out: any[] = []
    try {
      for (const f of files) {
        const doc = await parseDoc(f.originalname, f.buffer)
        const sfId = db.prepare(
          'INSERT INTO source_file (submission_id, filename, format, pages_or_sheets, parse_quality, ocr_used) VALUES (?,?,?,?,?,?)',
        ).run(submissionId, f.originalname, doc.format, doc.pagesOrSheets, doc.parseQuality, doc.ocrPages.length ? 1 : 0).lastInsertRowid
        const insChunk = db.prepare('INSERT INTO chunk (source_file_id, text, location) VALUES (?,?,?)')
        for (const c of doc.chunks) insChunk.run(sfId, c.text, JSON.stringify(c.location))
        out.push({ filename: f.originalname, format: doc.format, pagesOrSheets: doc.pagesOrSheets, ocrUsed: doc.ocrPages.length > 0, parseQuality: doc.parseQuality })
      }
      db.prepare('UPDATE submission SET status = ? WHERE id = ?').run('parsed', submissionId)
      res.json({ submissionId, files: out })
    } catch (e: any) {
      db.prepare('UPDATE submission SET status = ?, error = ? WHERE id = ?').run('failed', String(e.message), submissionId)
      res.status(400).json({ error: String(e.message) })
    }
  })

  app.post('/api/runs', (req, res) => {
    const submissionId = Number(req.body.submissionId)
    if (!submissionId) return res.status(400).json({ error: 'submissionId required' })
    runVerification(db, llm, submissionId).catch((e) => console.error('run failed', e))
    res.json({ runId: submissionId })
  })

  app.get('/api/runs/:id', (req, res) => {
    const id = Number(req.params.id)
    const sub = db.prepare('SELECT status, error FROM submission WHERE id = ?').get(id) as any
    if (!sub) return res.status(404).json({ error: 'not found' })
    const card = db.prepare('SELECT overall, category_scores, knockout_flags FROM scorecard WHERE submission_id = ?').get(id) as any
    res.json({
      status: sub.status, error: sub.error,
      scorecard: card ? { overall: card.overall, categoryScores: JSON.parse(card.category_scores), knockouts: JSON.parse(card.knockout_flags) } : null,
    })
  })

  app.get('/api/submissions/:id/verdicts', (req, res) => {
    const id = Number(req.params.id)
    const rows = db.prepare(
      `SELECT r.ext_id as id, r.category, r.text, r.mandatory, r.weight,
              v.value as verdict, v.tier, v.confidence, v.claim_or_evidence as claim,
              v.citation_ref, v.flagged_for_review as flagged
       FROM requirement r LEFT JOIN verdict v
         ON v.requirement_id = r.id AND v.submission_id = ?
       WHERE r.project_id = (SELECT project_id FROM submission WHERE id = ?)
       ORDER BY r.ext_id`,
    ).all(id, id).map((r: any) => ({
      ...r, mandatory: !!r.mandatory, flagged: !!r.flagged,
      citation: r.citation_ref ? JSON.parse(r.citation_ref).location : null,
    }))
    res.json({ verdicts: rows })
  })

  return app
}
```

- [ ] **Step 4: Update main.ts to inject real deps**

```ts
import { createApp } from './routes/index.js'
import { openDb } from './db/db.js'
import { createOpenAiLlm } from './llm.js'
import { env } from './env.js'

const db = openDb()
const llm = createOpenAiLlm(env.openaiKey)
createApp(db, llm).listen(env.port, () => console.log(`server on :${env.port}`))
```

Also update `server/src/routes/health.test.ts` from Task 2 to pass deps: `createApp(openDb(':memory:'), { embed: async () => [], judge: async () => ({} as any) })`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test --workspace server`
Expected: PASS (all suites).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat(server): REST routes for projects, requirements, submissions, runs, verdicts"
```

---

## Task 14: Wire the client to the real API

**Files:**
- Create: `client/src/api.ts`
- Modify: `client/src/App.tsx`

**Interfaces:**
- Consumes: the `/api/*` routes.
- Produces in `api.ts`:
  - `createProject(name: string): Promise<{id:number}>`
  - `uploadRequirements(projectId:number, file:File): Promise<{count:number; warnings:string[]}>`
  - `uploadProposal(projectId:number, files:File[]): Promise<{submissionId:number; files:any[]}>`
  - `startRun(submissionId:number): Promise<{runId:number}>`
  - `getRun(id:number): Promise<{status:string; error:string|null; scorecard:any}>`
  - `getVerdicts(id:number): Promise<{verdicts:any[]}>`
  - `pollRun(id:number, onTick:(s:string)=>void): Promise<void>` (resolves on `done`, rejects on `failed`)

- [ ] **Step 1: Implement api.ts**

```ts
const J = (r: Response) => { if (!r.ok) return r.json().then((e) => Promise.reject(new Error(e.error ?? r.statusText))); return r.json() }

export const createProject = (name: string) =>
  fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }).then(J)

export const uploadRequirements = (projectId: number, file: File) => {
  const fd = new FormData(); fd.append('file', file)
  return fetch(`/api/projects/${projectId}/requirements`, { method: 'POST', body: fd }).then(J)
}

export const uploadProposal = (projectId: number, files: File[]) => {
  const fd = new FormData(); fd.append('projectId', String(projectId)); files.forEach((f) => fd.append('files', f))
  return fetch('/api/submissions', { method: 'POST', body: fd }).then(J)
}

export const startRun = (submissionId: number) =>
  fetch('/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId }) }).then(J)

export const getRun = (id: number) => fetch(`/api/runs/${id}`).then(J)
export const getVerdicts = (id: number) => fetch(`/api/submissions/${id}/verdicts`).then(J)

export async function pollRun(id: number, onTick: (s: string) => void): Promise<void> {
  for (;;) {
    const r = await getRun(id)
    onTick(r.status)
    if (r.status === 'done') return
    if (r.status === 'failed') throw new Error(r.error ?? 'run failed')
    await new Promise((res) => setTimeout(res, 1500))
  }
}
```

- [ ] **Step 2: Rewire App.tsx state to real data**

Replace the mock `REQS` constant usage with real flow. Key changes (keep the existing presentational components and CSS; swap data sources):

1. Add state: `projectId`, `submissionId`, `reqMeta` (count/warnings/categories), `proposalMeta`, `runStatus`, `verdicts`, `scorecard`, `error`.
2. **Step 1** — real file input (`<input type="file" accept=".xlsx">`). On select: `createProject('RFP-2026-014')` then `uploadRequirements(id, file)`, store `count`/`warnings`; render them in the existing summary block. "Continue" enabled once `count > 0`.
3. **Step 2** — real proposal input (`accept=".pdf,.docx,.xlsx"`, `multiple`). On select: `uploadProposal(projectId, files)`, store `submissionId` and parse meta (pages, ocrUsed, parseQuality) into the existing parsed-state block. "Start verification run" enabled once `submissionId` set.
4. **Start run** → `startRun(submissionId)` then `pollRun(submissionId, setRunStatus)`; on resolve `getVerdicts` + `getRun` and `go(3)`. Show `runStatus` in the action bar status line while polling.
5. **Step 3** — render `verdicts` and `scorecard` from state instead of mock `REQS`. Map server fields: `verdict`, `tier`, `confidence` (×100), `claim`, `citation`, `flagged`, `mandatory`. Compute the displayed overall from `scorecard.overall`; per-category bars from `scorecard.categoryScores`; knockout banner from `scorecard.knockouts` (array of requirement ext_ids — adjust: server returns requirement **ids**; expose ext_id by mapping through verdicts, or change the scorecard query to store ext_ids. Simplest: in Step 3 derive knockouts client-side from verdicts where `mandatory && (verdict==='Non-Compliant' || verdict==='Not Addressed')`).

Keep the `verdictClass` map and the existing JSX structure; only the data source changes. Remove the dev-only `console.assert` scoring check (scoring now lives and is tested server-side).

- [ ] **Step 3: Manual verification (real end-to-end)**

Prereqks: `cp server/.env.example server/.env` and set a real `OPENAI_API_KEY`.

```bash
npm run dev   # starts client (5173) + server (8787)
```

Then in the browser at http://localhost:5173:
1. Upload a requirements `.xlsx` (columns ID, Category, Requirement, Mandatory, Weight) → see parsed count.
2. Upload a proposal `.pdf` → see pages + parse quality.
3. Start run → watch status advance → land on Step 3 with real verdicts, citations, score, and knockout banner if any mandatory item failed.

Expected: every Compliant/Partial verdict shows a citation; any requirement with no evidence shows "Not Addressed" / "no evidence found".

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "feat(client): wire UI to real API with upload and run polling"
```

---

## Task 15: README + finalize Phase 1

**Files:**
- Create: `server/README.md`
- Modify: root `README.md` (add run instructions)

- [ ] **Step 1: Document setup**

Add to root `README.md` a "Running locally" section: `npm install`, copy `server/.env.example` → `server/.env`, set `OPENAI_API_KEY`, `npm run dev`, open http://localhost:5173. Note ZDR terms requirement for sensitive proposals.

- [ ] **Step 2: Full test pass**

Run: `npm test --workspace server`
Expected: PASS (all suites).

- [ ] **Step 3: Build check**

Run: `npm run build`
Expected: client `dist/` + server `dist/` build clean.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "docs: phase 1 run instructions and server readme"
```

---

## Self-Review (coverage against spec)

- §3 repo layout → Task 1. ✓
- §3 libraries → Tasks 5–9. ✓
- §4 data model → Task 3 (all tables; Phase 1 tables written by Tasks 5,12,13). ✓
- §5 pipeline steps 1–6 → ingest (5–8), embed/retrieve (9–10), judge+guard (11), worker+score (12), status (12–13). ✓
- §5 verdict taxonomy + tiers → Task 4. ✓
- §5 anti-hallucination (grounded, strict schema, server re-validation, safe default, confidence routing) → Tasks 9 (schema) + 11 (guardrails) + 12 (wiring). ✓
- §6 REST API → Task 13. ✓
- §6 UI wiring → Task 14. ✓
- §7 security (key server-side, gitignored data, upload limits/validation) → Tasks 1,2,13. ✓
- §9 testing (scoring, ingest, guardrails, vitest, mocked OpenAI) → Tasks 4,5,6,7,8,11,12,13. ✓
- Phase 2/3 deliberately out of scope. ✓

Open implementation risks (acceptable, noted):
- `@napi-rs/canvas` is a native dep for PDF-page rendering in OCR (Task 8). If install is troublesome on the target OS, OCR can be deferred (pages still flagged `ocr_used`, just no text) without blocking the rest.
- pdfjs-dist legacy ESM import path can vary by version; if `pdfjs-dist/legacy/build/pdf.mjs` fails, use `pdfjs-dist` main export and disable the worker (`GlobalWorkerOptions.workerSrc` unset under Node).
