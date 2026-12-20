// Sports Prediction Intelligence - single-page frontend (no build step, hash routing).

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const e = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (p, d = 1) => (p === null || p === undefined || Number.isNaN(Number(p)) ? 'n/a' : (Number(p) * 100).toFixed(d) + '%');
const num = (n, d = 4) => (n === null || n === undefined || Number.isNaN(Number(n)) ? 'n/a' : Number(n).toFixed(d));
const ppSigned = (n, d = 2) =>
  n === null || n === undefined || Number.isNaN(Number(n)) ? 'n/a' : (Number(n) >= 0 ? '+' : '') + (Number(n) * 100).toFixed(d) + ' pp';

const state = { me: null, meta: null, overview: null };

function tz() {
  return state.me?.timezone || 'UTC';
}
function fmtDate(iso, withTime = true) {
  if (!iso) return 'n/a';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const opts = { year: 'numeric', month: 'short', day: '2-digit', timeZone: tz() };
  if (withTime) Object.assign(opts, { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
  return new Intl.DateTimeFormat(undefined, opts).format(d);
}

async function api(path, opts = {}) {
  const init = { method: opts.method ?? 'GET', headers: {}, credentials: 'same-origin' };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  if (opts.formData) init.body = opts.formData;
  const res = await fetch(path, init);
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
}

// ---------- age gate & theme ----------

function setupAgeGate() {
  const gate = $('#age-gate');
  if (!gate) return;
  if (localStorage.getItem('spi_age_ok') !== '1') {
    gate.hidden = false;
    document.body.style.overflow = 'hidden';
  }
  $('#age-confirm').addEventListener('click', () => {
    localStorage.setItem('spi_age_ok', '1');
    gate.hidden = true;
    document.body.style.overflow = '';
  });
  $('#age-decline').addEventListener('click', () => {
    $('#age-actions').hidden = true;
    $('#age-decline-msg').hidden = false;
  });
}

function setupTheme() {
  const saved = localStorage.getItem('spi_theme');
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved;
  $('#theme-toggle').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme;
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const next = cur ? (cur === 'dark' ? 'light' : 'dark') : prefersDark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('spi_theme', next);
  });
}

// ---------- nav & auth ----------

const NAV = [
  ['#/overview', 'Overview'],
  ['#/football', 'Football AI'],
  ['#/history', 'Prediction History'],
  ['#/models', 'Model Intelligence'],
  ['#/datasets', 'Datasets'],
  ['#/reports', 'Reports'],
  ['#/settings', 'Settings'],
];

function renderNav() {
  const nav = $('#nav');
  const path = (location.hash || '#/overview').split('?')[0];
  let links = NAV.map(([href, label]) => `<a href="${href}" class="${path === href ? 'active' : ''}">${label}</a>`);
  if (state.me && ['admin', 'auditor'].includes(state.me.role)) {
    links.push(`<a href="#/admin" class="${path === '#/admin' ? 'active' : ''}">Admin</a>`);
  }
  nav.innerHTML = links.join('');
}

function renderAuthArea() {
  const area = $('#auth-area');
  if (state.me) {
    area.innerHTML = `<span class="who" title="${e(state.me.email)}">${e(state.me.email)} <span class="badge info">${e(state.me.role)}</span></span>
      <button class="btn ghost small" id="logout-btn" type="button">Sign out</button>`;
    $('#logout-btn').addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      state.me = null;
      renderAuthArea();
      toast('Signed out.');
      renderRoute();
    });
  } else {
    area.innerHTML = `<button class="btn ghost small" id="login-btn" type="button">Sign in</button>
      <button class="btn primary small" id="register-btn" type="button">Create account</button>`;
    $('#login-btn').addEventListener('click', () => openAuth('login'));
    $('#register-btn').addEventListener('click', () => openAuth('register'));
  }
}

function openAuth(mode = 'login', onDone) {
  const root = $('#modal-root');
  const isLogin = mode === 'login';
  root.innerHTML = `<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="auth-title">
    <div class="modal">
      <h2 id="auth-title">${isLogin ? 'Sign in' : 'Create account'}</h2>
      <form id="auth-form" novalidate>
        <div class="field"><label for="auth-email">Email</label><input id="auth-email" name="email" type="email" autocomplete="email" required /></div>
        <div class="field"><label for="auth-password">Password</label><input id="auth-password" name="password" type="password" autocomplete="${isLogin ? 'current-password' : 'new-password'}" required minlength="${isLogin ? 1 : 10}" />
          ${isLogin ? '' : '<p class="muted small">At least 10 characters. Use letters and numbers.</p>'}</div>
        ${isLogin ? '' : `<div class="field"><label class="row" style="font-weight:600;color:var(--text)"><input type="checkbox" id="auth-age" /> I confirm that I am 18 or older</label></div>`}
        <div id="auth-error" class="banner danger" hidden></div>
        <div class="modal-actions">
          <button class="btn primary" type="submit">${isLogin ? 'Sign in' : 'Create account'}</button>
          <button class="btn ghost" type="button" id="auth-cancel">Cancel</button>
        </div>
      </form>
      <p class="muted small" style="margin-top:10px">${isLogin ? 'No account?' : 'Already have an account?'}
        <a href="#" id="auth-switch">${isLogin ? 'Create one' : 'Sign in'}</a></p>
    </div>
  </div>`;
  const close = () => (root.innerHTML = '');
  $('#auth-cancel').addEventListener('click', close);
  $('#auth-switch').addEventListener('click', (ev) => {
    ev.preventDefault();
    openAuth(isLogin ? 'register' : 'login', onDone);
  });
  $('#auth-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#auth-error');
    errBox.hidden = true;
    const email = $('#auth-email').value.trim();
    const password = $('#auth-password').value;
    const btn = ev.target.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      let res;
      if (isLogin) {
        res = await api('/api/auth/login', { method: 'POST', body: { email, password } });
      } else {
        const ageConfirmed = $('#auth-age').checked;
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        res = await api('/api/auth/register', { method: 'POST', body: { email, password, ageConfirmed, timezone } });
      }
      state.me = res.user;
      close();
      renderAuthArea();
      toast(isLogin ? `Signed in as ${res.user.email}.` : 'Account created. Welcome.');
      if (onDone) onDone();
      else renderRoute();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
      btn.disabled = false;
    }
  });
  setTimeout(() => $('#auth-email')?.focus(), 30);
}

function requireLoginView(message) {
  return `<div class="card" style="max-width:560px;margin:40px auto;text-align:center">
    <h2>Sign in required</h2><p class="muted">${e(message)}</p>
    <div class="modal-actions" style="justify-content:center">
      <button class="btn primary" id="inline-login" type="button">Sign in</button>
      <button class="btn ghost" id="inline-register" type="button">Create account</button>
    </div></div>`;
}
function wireInlineAuth() {
  $('#inline-login')?.addEventListener('click', () => openAuth('login'));
  $('#inline-register')?.addEventListener('click', () => openAuth('register'));
}

// ---------- shared components ----------

function probBars(out) {
  const max = Math.max(...out.probs);
  return out.labels
    .map((label, i) => {
      const p = out.probs[i];
      const top = p === max;
      return `<div class="prob-row">
        <span class="prob-name">${e(label)}</span>
        <div class="prob-track" role="img" aria-label="${e(label)} probability ${pct(p)}"><div class="prob-fill ${top ? 'top' : ''}" style="width:${Math.max(1, p * 100).toFixed(1)}%"></div></div>
        <span class="prob-val">${pct(p)}</span>
        <span class="prob-baseline">Baseline (Poisson team-strength): ${pct(out.baselineProbs[i])}</span>
      </div>`;
    })
    .join('');
}

function calibrationSvg(series) {
  const W = 380, H = 270, L = 44, R = 14, TOP = 16, B = 40;
  const x = (p) => L + p * (W - L - R);
  const y = (p) => H - B - p * (H - B - TOP);
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map(
      (g) => `<line class="grid-line" x1="${x(0)}" y1="${y(g)}" x2="${x(1)}" y2="${y(g)}"/>
      <text x="${L - 6}" y="${y(g) + 3}" text-anchor="end">${Math.round(g * 100)}%</text>
      <line class="grid-line" x1="${x(g)}" y1="${y(0)}" x2="${x(g)}" y2="${y(1)}"/>
      <text x="${x(g)}" y="${H - B + 15}" text-anchor="middle">${Math.round(g * 100)}%</text>`,
    )
    .join('');
  const lines = series
    .map((s) => {
      const pts = s.data.map((d) => [x(d.predicted), y(d.observed)]);
      const path = pts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt[0].toFixed(1)},${pt[1].toFixed(1)}`).join(' ');
      const cls = s.cls === 'a' ? 'a' : 'b';
      const dots = s.data
        .map(
          (d, i) =>
            `<circle class="dot-${cls}" cx="${pts[i][0].toFixed(1)}" cy="${pts[i][1].toFixed(1)}" r="${Math.min(7, 2.5 + Math.sqrt(d.n) * 0.35).toFixed(1)}"><title>${e(s.name)}: predicted ${pct(d.predicted)}, observed ${pct(d.observed)} (n=${d.n})</title></circle>`,
        )
        .join('');
      return `<path class="line-${cls}" d="${path}"/>${dots}`;
    })
    .join('');
  const legend = series
    .map((s) => `<span><i style="background:${s.cls === 'a' ? 'var(--chart-1)' : 'var(--muted)'}"></i>${e(s.name)}</span>`)
    .join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Calibration curve: predicted probability against observed frequency">
    ${grid}
    <line class="line-b" x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}"/>
    ${lines}
    <line class="axis" x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(0)}"/>
    <line class="axis" x1="${x(0)}" y1="${y(0)}" x2="${x(0)}" y2="${y(1)}"/>
    <text x="${(x(0) + x(1)) / 2}" y="${H - 6}" text-anchor="middle">Predicted probability of the top outcome</text>
  </svg>
  <div class="legend">${legend}<span><i style="background:transparent;border:1px dashed var(--muted)"></i>Perfect calibration</span></div>`;
}

function reliabilityTable(rel) {
  if (!rel || !rel.length) return '';
  return `<details><summary>Show reliability table (real stored test data)</summary>
    <div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>Confidence bin</th><th class="num">Predicted</th><th class="num">Observed</th><th class="num">Sample</th></tr></thead><tbody>
    ${rel.map((r) => `<tr><td>${e(r.bin)}</td><td class="num">${pct(r.predicted)}</td><td class="num">${pct(r.observed)}</td><td class="num">${r.n}</td></tr>`).join('')}
    </tbody></table></div></details>`;
}

function metricTable(run) {
  const m = run?.metrics || {};
  if (!m.test) return '<p class="muted">No metrics stored.</p>';
  const test = m.test, base = m.baseline, imp = m.improvement;
  if (run.isBaseline || !base) {
    return `<div class="table-wrap"><table><thead><tr><th>Held-out test metric</th><th class="num">Value</th></tr></thead><tbody>
      <tr><td>Ranked Probability Score (RPS, lower is better)</td><td class="num">${num(test.rps)}</td></tr>
      <tr><td>Log loss (lower is better)</td><td class="num">${num(test.logLoss)}</td></tr>
      <tr><td>Brier score (lower is better)</td><td class="num">${num(test.brier)}</td></tr>
      <tr><td>Expected calibration error (ECE)</td><td class="num">${num(test.ece)}</td></tr>
      <tr><td>Sample size (matches)</td><td class="num">${test.n ?? m.n ?? 'n/a'}</td></tr>
      <tr><td>Accuracy (secondary statistic only)</td><td class="num">${pct(test.accuracy)}</td></tr>
    </tbody></table></div>`;
  }
  const row = (name, key, d = 4) =>
    `<tr><td>${name}</td><td class="num">${num(test[key], d)}</td><td class="num">${num(base[key], d)}</td>
      <td class="num">${num(imp?.[key]?.diff, d)}</td><td class="num">${imp?.[key] ? `[${num(imp[key].lo, d)}, ${num(imp[key].hi, d)}]` : 'n/a'}</td></tr>`;
  return `<div class="table-wrap"><table>
    <thead><tr><th>Held-out test metric</th><th class="num">Model</th><th class="num">Baseline</th><th class="num">Improvement</th><th class="num">95% bootstrap CI</th></tr></thead>
    <tbody>
      ${row('RPS (primary, lower is better)', 'rps')}
      ${row('Log loss', 'logLoss')}
      ${row('Brier score', 'brier')}
      <tr><td>Expected calibration error (ECE)</td><td class="num">${num(test.ece)}</td><td class="num">${num(base.ece)}</td><td class="num">-</td><td class="num">-</td></tr>
      <tr><td>Sample size (matches)</td><td class="num" colspan="4">${test.n ?? m.n ?? 'n/a'}</td></tr>
      <tr><td>Accuracy (secondary only)</td><td class="num">${pct(test.accuracy)}</td><td class="num">${pct(base.accuracy)}</td><td class="num">-</td><td class="num">-</td></tr>
    </tbody></table></div>
    <p class="muted small" style="margin-top:8px">Improvement = baseline minus model. A positive improvement with a 95% bootstrap interval that excludes zero means the model beats the baseline out-of-sample. ${m.beatsBaseline ? '<span class="badge ok">Beats baseline</span>' : '<span class="badge warn">Does not beat baseline</span>'}</p>`;
}

async function downloadReport(predictionId, format) {
  try {
    const { report } = await api('/api/reports', { method: 'POST', body: { predictionId, format } });
    window.location.href = `/api/reports/${report.id}/download`;
    toast(`Report generated: ${report.filename}`);
  } catch (err) {
    toast(err.message);
  }
}

function predictionDetailHtml(p, modelDetail) {
  const out = p.output;
  const ev = p.evaluation;
  const badges = [
    out.mode === 'event' ? `<span class="badge info">Serving-pool fixture</span>` : `<span class="badge info">Custom fixture</span>`,
    out.retrospective ? `<span class="badge warn">Retrospective: result already known</span>` : `<span class="badge ok">Prospective</span>`,
    out.model.isBaseline ? `<span class="badge">Baseline distribution</span>` : `<span class="badge ok">Calibrated (temperature scaling)</span>`,
    out.lowData ? `<span class="badge warn">Low-data warning</span>` : '',
    p.fallbackUsed ? `<span class="badge warn">Fallback used</span>` : '',
  ].join(' ');
  const factors = p.factors?.factors || [];
  const goals = out.goals;
  const settleForm =
    !ev && p.userId === state.me?.id && new Date(p.kickoffUtc).getTime() <= Date.now()
      ? `<form class="inline-form" id="settle-form-${p.id}">
          <div class="field"><label for="settle-h-${p.id}">Actual home goals</label><input id="settle-h-${p.id}" type="number" min="0" max="30" step="1" required /></div>
          <div class="field"><label for="settle-a-${p.id}">Actual away goals</label><input id="settle-a-${p.id}" type="number" min="0" max="30" step="1" required /></div>
          <button class="btn" type="submit">Settle with actual result</button>
        </form>`
      : '';
  return `<div class="card">
    <div class="detail-head">
      <div>
        <h2>${e(p.homeTeam)} vs ${e(p.awayTeam)}</h2>
        <p class="muted small">${e(p.competition || '')}${p.season ? ' &middot; ' + e(p.season) : ''} &middot; Kickoff ${e(fmtDate(p.kickoffUtc))} &middot; Prediction #${p.id} created ${e(fmtDate(p.createdAt))}</p>
        <div class="pill-row">${badges}</div>
      </div>
      <div class="row">
        <button class="btn small" type="button" data-report-pdf="${p.id}">Download PDF report</button>
        <button class="btn small" type="button" data-report-csv="${p.id}">Download CSV report</button>
      </div>
    </div>
    ${p.fallbackUsed ? `<div class="banner warn" style="margin-top:10px">${e(p.fallbackUsed)}</div>` : ''}
    ${out.lowData ? `<div class="banner warn" style="margin-top:10px">${e(out.lowDataNote || 'Low-data warning')}</div>` : ''}

    <div class="grid cols-2" style="margin-top:14px">
      <section aria-labelledby="prob-h-${p.id}">
        <h3 id="prob-h-${p.id}">Outcome probabilities</h3>
        ${probBars(out)}
        <p class="muted small">Most likely outcome: <strong>${e(out.mostLikely)}</strong>. Probabilities describe how often such outcomes happen in similar situations. They are not certainty, and they are not the model's confidence that the prediction is correct.</p>
      </section>
      <section aria-labelledby="goals-h-${p.id}">
        <h3 id="goals-h-${p.id}">Goals forecast</h3>
        <div class="kv">
          <div><span>Expected home goals</span>${num(goals.lambdaHome, 2)}</div>
          <div><span>Expected away goals</span>${num(goals.lambdaAway, 2)}</div>
          <div><span>Expected total goals</span>${num(goals.expectedTotal, 2)}</div>
          <div><span>Over 2.5 goals</span>${pct(goals.over25)}</div>
          <div><span>Both teams to score</span>${pct(goals.btts)}</div>
          <div><span>Sample sizes at kickoff</span>home ${out.samples?.homeMatches ?? '?'} / away ${out.samples?.awayMatches ?? '?'} matches</div>
        </div>
        <p class="muted small" style="margin-top:8px">Most likely scorelines: ${goals.topScores.map((s) => `${s.home}-${s.away} (${pct(s.probability)})`).join(', ')}. Source: ${e(goals.source)}.</p>
      </section>
    </div>

    <section style="margin-top:16px">
      <h3>Key factors</h3>
      ${factors.length ? `<div class="table-wrap"><table>
        <thead><tr><th>Factor</th><th class="num">Value</th><th class="num">Training average</th><th class="num">Effect on most likely outcome</th><th>Direction</th></tr></thead>
        <tbody>${factors.map((f) => `<tr><td>${e(f.label)}</td><td class="num">${e(f.value)}</td><td class="num">${f.reference ?? '-'}</td>
          <td class="num">${f.effect !== undefined ? ppSigned(f.effect) : '-'}</td>
          <td>${f.direction ? `<span class="badge ${f.direction === 'increases' ? 'ok' : f.direction === 'decreases' ? 'warn' : ''}">${e(f.direction)}</span>` : '-'}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">No factors stored.</p>'}
      <p class="muted small" style="margin-top:6px">${e(p.factors?.caveat || '')}</p>
    </section>

    <div class="grid cols-2" style="margin-top:16px">
      <section>
        <h3>Uncertainty</h3>
        <p class="small"><strong>Method:</strong> ${e(p.uncertainty?.method || 'n/a')}</p>
        <p class="muted small">${e(p.uncertainty?.note || '')}</p>
        ${
          p.uncertainty?.intervals
            ? `<div class="table-wrap"><table><thead><tr><th>Outcome</th><th class="num">Lowest member</th><th class="num">Highest member</th></tr></thead><tbody>
                ${Object.entries(p.uncertainty.intervals)
                  .map(([k, v]) => `<tr><td>${e(k)}</td><td class="num">${pct(v[0])}</td><td class="num">${pct(v[1])}</td></tr>`)
                  .join('')}
              </tbody></table></div>`
            : '<p class="muted small">This model does not estimate per-prediction uncertainty. No number is shown rather than a made-up one.</p>'
        }
      </section>
      <section>
        <h3>Model and validation versus baseline</h3>
        <p class="small"><strong>${e(out.model.label)}</strong> &middot; version <span class="mono">${e(out.model.version)}</span><br/>
        Feature version <span class="mono">${e(out.model.featureVersion)}</span>${out.model.isBaseline ? '' : ` &middot; calibration temperature ${modelDetail?.calibration?.temperature ?? 'n/a'}`}</p>
        ${modelDetail ? metricTable(modelDetail) : '<p class="muted small">Model details are not available.</p>'}
      </section>
    </div>

    <section style="margin-top:16px">
      <h3>Data freshness and provenance</h3>
      <div class="kv">
        <div><span>Provider</span>${e(p.dataFreshness?.provider)}</div>
        <div><span>Licence</span>${e(p.dataFreshness?.licence)}</div>
        <div><span>Data version</span><span class="mono">${e(p.dataFreshness?.dataVersion)}</span></div>
        <div><span>Latest result used before kickoff</span>${e(fmtDate(p.dataFreshness?.latestResultUsedBeforeKickoff))}</div>
        <div><span>Model trained at</span>${e(fmtDate(p.dataFreshness?.modelTrainedAt))}</div>
        <div><span>Lock time (kickoff)</span>${e(fmtDate(p.lockTime))}</div>
      </div>
      <p class="muted small" style="margin-top:6px">${e(p.dataFreshness?.note || '')}</p>
    </section>

    <section style="margin-top:16px">
      <h3>Actual result and evaluation</h3>
      ${
        ev
          ? `<p class="scorebox">${ev.actual.home_goals} - ${ev.actual.away_goals} &nbsp; <span class="badge info">${e(ev.outcome)}</span></p>
             <div class="table-wrap"><table><thead><tr><th>Metric</th><th class="num">Model</th><th class="num">Baseline</th></tr></thead><tbody>
               <tr><td>Log loss</td><td class="num">${num(ev.logLoss)}</td><td class="num">${num(ev.baselineLogLoss)}</td></tr>
               <tr><td>Brier score</td><td class="num">${num(ev.brier)}</td><td class="num">${num(ev.baselineBrier)}</td></tr>
               <tr><td>RPS</td><td class="num">${num(ev.rps)}</td><td class="num">${num(ev.baselineRps)}</td></tr>
             </tbody></table></div>
             <p class="muted small" style="margin-top:6px">Source: ${e(ev.source)} &middot; Evaluated ${e(fmtDate(ev.evaluatedAt))}. Lower scores are better. A single result is one observation, not proof of performance.</p>`
          : `<p class="muted small">Not settled yet. The prediction record is immutable and locked before kickoff.</p>${settleForm}`
      }
    </section>
    <div class="banner" style="margin-top:14px">${e(out.disclaimer)}</div>
  </div>`;
}

function attachPredictionActions(container, p, opts = {}) {
  $$('[data-report-pdf]', container).forEach((btn) =>
    btn.addEventListener('click', () => downloadReport(Number(btn.dataset.reportPdf), 'pdf')),
  );
  $$('[data-report-csv]', container).forEach((btn) =>
    btn.addEventListener('click', () => downloadReport(Number(btn.dataset.reportCsv), 'csv')),
  );
  const form = $('#settle-form-' + p.id, container);
  if (form) {
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const homeGoals = Number($('#settle-h-' + p.id, container).value);
      const awayGoals = Number($('#settle-a-' + p.id, container).value);
      try {
        await api(`/api/predictions/${p.id}/settle`, { method: 'POST', body: { homeGoals, awayGoals } });
        toast('Prediction settled with the actual result.');
        if (opts.onSettled) opts.onSettled();
        openPredictionInto(container, p.id, opts);
      } catch (err) {
        toast(err.message);
      }
    });
  }
}

async function openPredictionInto(container, id, opts = {}) {
  container.innerHTML = '<p class="loading">Loading prediction...</p>';
  try {
    const { prediction } = await api(`/api/predictions/${id}`);
    let modelDetail = null;
    try {
      modelDetail = (await api(`/api/models/${prediction.modelId}`)).run;
    } catch {
      /* model details optional */
    }
    container.innerHTML = predictionDetailHtml(prediction, modelDetail);
    attachPredictionActions(container, prediction, opts);
    container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    container.innerHTML = `<div class="banner danger">${e(err.message)}</div>`;
  }
}

// ---------- views ----------
