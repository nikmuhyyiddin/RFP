import { useMemo, useState } from 'react'
import './App.css'

/* ===== mock data (no backend — see blueprint §14 Phase 1) ===== */
type Verdict = 'Compliant' | 'Partially Compliant' | 'Non-Compliant' | 'Not Addressed'
type Req = {
  id: string
  category: string
  text: string
  mandatory: boolean
  weight: number
  verdict: Verdict
  value: number // scoring value 0..1
  confidence: number // 0..1
  citation: string | null
  claim: 'Evidenced' | 'Claimed · unverified' | null
}

const REQS: Req[] = [
  { id: 'R-001', category: 'Security', text: 'All data encrypted in transit (TLS 1.2+) and at rest (AES-256).', mandatory: true, weight: 3, verdict: 'Compliant', value: 1, confidence: 0.94, citation: 'NexaNet p.12 §4.1', claim: 'Evidenced' },
  { id: 'R-002', category: 'Security', text: 'Role-based access control with audit logging of privileged actions.', mandatory: true, weight: 3, verdict: 'Partially Compliant', value: 0.5, confidence: 0.71, citation: 'p.18, Table 3', claim: 'Evidenced' },
  { id: 'R-003', category: 'Availability', text: 'Service availability of 99.9% measured monthly.', mandatory: true, weight: 2, verdict: 'Compliant', value: 1, confidence: 0.88, citation: 'p.22 SLA table', claim: 'Evidenced' },
  { id: 'R-004', category: 'Technical', text: 'REST API with OpenAPI 3.0 specification provided.', mandatory: false, weight: 2, verdict: 'Compliant', value: 1, confidence: 0.9, citation: 'p.9 §2.3', claim: 'Evidenced' },
  { id: 'R-005', category: 'Security', text: 'All customer data must be stored within Malaysia.', mandatory: true, weight: 3, verdict: 'Non-Compliant', value: 0, confidence: 0.82, citation: 'p.31 — data hosted in Singapore', claim: 'Evidenced' },
  { id: 'R-006', category: 'Support', text: '24/7 support with a 1-hour response time for critical incidents.', mandatory: false, weight: 1, verdict: 'Partially Compliant', value: 0.75, confidence: 0.66, citation: 'p.40 §7.2', claim: 'Evidenced' },
  { id: 'R-007', category: 'Commercial', text: 'Fixed pricing locked for the initial 3-year term.', mandatory: false, weight: 1, verdict: 'Not Addressed', value: 0, confidence: 1, citation: null, claim: null },
  { id: 'R-008', category: 'Technical', text: 'Automated daily backups with 30-day retention.', mandatory: false, weight: 2, verdict: 'Partially Compliant', value: 0.25, confidence: 0.58, citation: 'p.27 (OCR)', claim: 'Claimed · unverified' },
]

const CATEGORIES = ['Security', 'Technical', 'Availability', 'Support', 'Commercial']

// ponytail: dev-only sanity check on the scoring path; swap for vitest if scoring grows
if (import.meta.env.DEV) {
  console.assert(
    Math.round(weighted([{ weight: 3, value: 1 }, { weight: 1, value: 0 }] as Req[])) === 75,
    'weighted() scoring broken',
  )
}

const verdictClass: Record<Verdict, string> = {
  'Compliant': 'v-compliant',
  'Partially Compliant': 'v-partial',
  'Non-Compliant': 'v-noncompliant',
  'Not Addressed': 'v-notaddressed',
}

function weighted(reqs: Req[]): number {
  const w = reqs.reduce((s, r) => s + r.weight, 0)
  if (!w) return 0
  return (reqs.reduce((s, r) => s + r.weight * r.value, 0) / w) * 100
}

/* ===== shared stepper ===== */
function Stepper({ step, go, maxReached }: { step: number; go: (s: number) => void; maxReached: number }) {
  const labels = ['Requirements', 'Upload proposal', 'Review & score']
  return (
    <div className="stepper">
      {labels.map((label, i) => {
        const n = i + 1
        const cls = n < step ? 'step done' : n === step ? 'step active' : 'step'
        return (
          <span key={label} style={{ display: 'contents' }}>
            {i > 0 && <span className="step-line" />}
            <button className={cls} disabled={n > maxReached} onClick={() => go(n)}>
              <span className="num">{n < step ? '✓' : n}</span>
              {label}
            </button>
          </span>
        )
      })}
    </div>
  )
}

/* ===== step 1: requirements ===== */
function StepRequirements({ next }: { next: () => void }) {
  return (
    <>
      <h1 className="page-title">Load requirements</h1>
      <p className="page-sub">Upload the requirements spreadsheet. Veridex normalizes each row and validates IDs, categories, and weights.</p>
      <div className="card">
        <div className="card-head">
          <span className="kicker">01</span>
          <h2>Requirements</h2>
          <span className="req-star">Spreadsheet</span>
        </div>
        <div className="card-pad">
          <div className="file-row">
            <span className="ft xls">XLSX</span>
            <span className="fn"><span className="name">requirements_RFP-2026-014.xlsx</span><span className="sz">38 KB · uploaded</span></span>
            <button className="replace">Replace</button>
          </div>
          <div className="summary">
            <div className="sline"><span className="lbl">Requirements parsed</span><span className="v">{REQS.length}</span></div>
            <div className="sline"><span className="lbl">Mandatory</span><span className="v">{REQS.filter(r => r.mandatory).length}</span></div>
            <div className="sline"><span className="lbl">Weight column</span><span className="pill-ok">Detected</span></div>
            <div className="sline"><span className="lbl">Validation</span><span className="pill-ok">All IDs unique</span></div>
          </div>
          <div className="cat-chips">
            {CATEGORIES.map(c => <span key={c} className="cc">{c}</span>)}
          </div>
        </div>
      </div>
      <div className="actionbar">
        <div className="status">Requirements are <b>ready</b>. {REQS.length} parsed, {REQS.filter(r => r.mandatory).length} mandatory.</div>
        <div className="spacer" />
        <button className="btn btn-run" onClick={next}>Continue to upload</button>
      </div>
    </>
  )
}

/* ===== step 2: upload proposal ===== */
function StepUpload({ next }: { next: () => void }) {
  const [uploaded, setUploaded] = useState(false)
  return (
    <>
      <h1 className="page-title">Upload proposal</h1>
      <p className="page-sub">Load one vendor proposal. Veridex parses text and tables, applies OCR to scanned pages, and reports parse quality.</p>
      <div className="grid">
        <div className="card">
          <div className="card-head"><span className="kicker">01</span><h2>Requirements</h2><span className="req-star">Spreadsheet</span></div>
          <div className="card-pad">
            <div className="file-row">
              <span className="ft xls">XLSX</span>
              <span className="fn"><span className="name">requirements_RFP-2026-014.xlsx</span><span className="sz">38 KB · uploaded</span></span>
            </div>
            <div className="summary">
              <div className="sline"><span className="lbl">Requirements parsed</span><span className="v">{REQS.length}</span></div>
              <div className="sline"><span className="lbl">Mandatory</span><span className="v">{REQS.filter(r => r.mandatory).length}</span></div>
              <div className="sline"><span className="lbl">Validation</span><span className="pill-ok">All IDs unique</span></div>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-head"><span className="kicker">02</span><h2>Vendor proposal</h2><span className="req-star">PDF / Word</span></div>
          <div className="card-pad">
            {!uploaded ? (
              <button type="button" className="drop" onClick={() => setUploaded(true)}>
                <div className="ic">↑</div>
                <div className="big">Drop the proposal here</div>
                <div className="small">PDF or Word, up to 50 MB · or <span className="browse">browse files</span></div>
              </button>
            ) : (
              <>
                <div className="file-row">
                  <span className="ft pdf">PDF</span>
                  <span className="fn"><span className="name">NexaNet_Proposal_RFP-2026-014.pdf</span><span className="sz">4.2 MB · parsed</span></span>
                  <button className="replace" onClick={() => setUploaded(false)}>Replace</button>
                </div>
                <div className="summary">
                  <div className="sline"><span className="lbl">Pages</span><span className="v">47</span></div>
                  <div className="sline"><span className="lbl">Tables extracted</span><span className="v">12</span></div>
                  <div className="sline"><span className="lbl">Parse quality</span><span className="pill-ok">Good</span></div>
                  <div className="sline"><span className="lbl">Scanned pages</span><span className="pill-warn">1 · OCR applied</span></div>
                </div>
                <div className="warn-note">
                  <span className="wi">!</span>
                  <span>Page 33 was scanned and read via OCR — text may be noisier. Citations from that page are flagged for closer review.</span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="card settings">
        <div className="card-head"><span className="kicker">03</span><h2>Run settings</h2><span className="req-star">OpenAI API</span></div>
        <div className="card-pad">
          <div className="set-grid">
            <div className="field">
              <label>Judgment model</label>
              <select><option>gpt — structured outputs (recommended)</option><option>gpt — high reasoning</option><option>gpt — fast / lower cost</option></select>
              <div className="hint">Returns strict JSON verdicts. A positive verdict without a citation is auto-rejected.</div>
            </div>
            <div className="field">
              <label>Embedding model (retrieval)</label>
              <select><option>text-embedding-3-large</option><option>text-embedding-3-small</option></select>
              <div className="hint">Used to find candidate evidence per requirement.</div>
            </div>
            <div className="field">
              <label>Evidence chunks per requirement</label>
              <input className="mono-in" type="text" defaultValue="6" />
              <div className="hint">Top-N passages the judge is allowed to read.</div>
            </div>
            <div className="field">
              <label>Auto-route to review below</label>
              <input className="mono-in" type="text" defaultValue="70% confidence" />
              <div className="hint">Lower-confidence verdicts are flagged for a human first.</div>
            </div>
          </div>
        </div>
      </div>

      <div className="actionbar">
        <div className="status">
          {uploaded
            ? <>Ready to run — <b>{REQS.length} requirements</b> against <b>1 proposal</b> (47 pages).</>
            : <>Waiting for the vendor proposal — requirements are <b>ready</b>.</>}
        </div>
        <div className="spacer" />
        <button className="btn btn-secondary">Save draft</button>
        <button className="btn btn-run" disabled={!uploaded} onClick={next}>Start verification run</button>
      </div>
    </>
  )
}

/* ===== step 3: review & score ===== */
function StepReview() {
  const overall = useMemo(() => weighted(REQS), [])
  const catScores = useMemo(
    () => CATEGORIES.map(c => ({ name: c, pct: weighted(REQS.filter(r => r.category === c)) }))
      .filter(c => REQS.some(r => r.category === c.name)),
    [],
  )
  const knockouts = REQS.filter(r => r.mandatory && (r.verdict === 'Non-Compliant' || r.verdict === 'Not Addressed'))

  return (
    <>
      <h1 className="page-title">Review &amp; score</h1>
      <p className="page-sub">Every verdict is a machine proposal backed by a citation — confirm or override before sign-off. No evidence ⇒ Not Addressed.</p>

      {knockouts.length > 0 && (
        <div className="knockout">
          <span className="ki">✕</span>
          <span className="kt">
            <b>Mandatory knockout.</b> {knockouts.length} mandatory requirement{knockouts.length > 1 ? 's' : ''} failed
            ({knockouts.map(k => k.id).join(', ')}). Score shown for reference only.
          </span>
        </div>
      )}

      <div className="card">
        <div className="card-head"><span className="kicker">SCORECARD</span><h2>Weighted compliance</h2></div>
        <div className="card-pad">
          <div className="scorecard">
            <div className="score-big">
              <span className="pct">{overall.toFixed(0)}%</span>
              <span className="cap">Overall</span>
            </div>
            <div className="cat-rollup">
              {catScores.map(c => (
                <div className="crow" key={c.name}>
                  <span className="cname">{c.name}</span>
                  <span className="bar"><span style={{ width: `${c.pct}%` }} /></span>
                  <span className="cval">{c.pct.toFixed(0)}%</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="card settings">
        <div className="card-head"><span className="kicker">VERDICTS</span><h2>Per-requirement</h2><span className="req-star">{REQS.length} requirements</span></div>
        <table className="vtable">
          <thead>
            <tr><th>ID</th><th>Requirement</th><th>Verdict</th><th>Confidence</th><th>Citation</th></tr>
          </thead>
          <tbody>
            {REQS.map(r => {
              const low = r.confidence < 0.7 && r.verdict !== 'Not Addressed'
              return (
                <tr key={r.id}>
                  <td><span className="rid">{r.id}</span></td>
                  <td className="rtext">
                    <span className="rcat">{r.category}{r.mandatory && <span className="rmand">Mandatory</span>}</span>
                    {r.text}
                  </td>
                  <td><span className={`verdict ${verdictClass[r.verdict]}`}>{r.verdict}</span></td>
                  <td>
                    <span className={`conf ${low ? 'low' : ''}`}>{r.verdict === 'Not Addressed' ? '—' : `${(r.confidence * 100).toFixed(0)}%`}</span>
                    {low && <div className="flag">Review</div>}
                    {r.claim === 'Claimed · unverified' && <div className="flag claim">Claimed</div>}
                  </td>
                  <td>
                    {r.citation
                      ? <span className="cite">{r.citation}</span>
                      : <span className="cite none">no evidence found</span>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="actionbar">
        <div className="status">{knockouts.length > 0 ? <>Run <b>blocked by knockout</b> — resolve mandatory failures before sign-off.</> : <>All items reviewed — ready for approver sign-off.</>}</div>
        <div className="spacer" />
        <button className="btn btn-secondary">Export gap list</button>
        <button className="btn btn-run">Sign off run</button>
      </div>
    </>
  )
}

export default function App() {
  const [step, setStep] = useState(1)
  const [maxReached, setMaxReached] = useState(1)
  const go = (s: number) => { setStep(s); setMaxReached(m => Math.max(m, s)) }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand"><span className="logo">Veridex<span className="dot">.</span></span><span className="tag">Compliance Verified</span></div>
          <div className="spacer" />
          <div className="who mono">RFP-2026-014 · Network &amp; Security Refresh</div>
        </div>
      </header>

      <div className="wrap">
        <Stepper step={step} go={go} maxReached={maxReached} />
        {step === 1 && <StepRequirements next={() => go(2)} />}
        {step === 2 && <StepUpload next={() => go(3)} />}
        {step === 3 && <StepReview />}
      </div>

      <footer className="note">
        Mockup · Veridex run setup. Proposal text is processed per run and isolated; enable zero-data-retention terms on the OpenAI API for commercially sensitive proposals.
      </footer>
    </>
  )
}
