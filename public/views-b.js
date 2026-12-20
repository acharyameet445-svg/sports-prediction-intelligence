async function viewHistory(query) {
  const app = $('#app');
  if (!state.me) {
    app.innerHTML = requireLoginView('Sign in to see your prediction history and performance tracking.');
    wireInlineAuth();
    return;
  }
  let scope = query.get('scope') === 'all' && ['admin', 'auditor'].includes(state.me.role) ? 'all' : 'own';
  let offset = 0;
  const limit = 20;
  app.innerHTML = '<p class="loading">Loading prediction history...</p>';
  let data;
  try {
    data = await api(`/api/predictions?scope=${scope}&limit=${limit}&offset=${offset}`);
  } catch (err) {
    app.innerHTML = `<div class="banner danger">${e(err.message)}</div>`;
    return;
  }
  const st = data.stats;
  app.innerHTML = `
    <div class="page-head">
      <div><h1>Prediction History</h1><p>Immutable prediction records with actual-result tracking. Performance is shown with log loss, Brier score and RPS against the baseline, with sample size.</p></div>
      <div class="row">
        ${data.canViewAll ? `<label class="row" style="margin:0;color:var(--text)"><input type="checkbox" id="scope-all" ${scope === 'all' ? 'checked' : ''}/> Show all users</label>` : ''}
        <a class="btn small" href="/api/predictions/export.csv?scope=${scope}">Export CSV</a>
      </div>
    </div>
    <div class="grid cols-4">
      <div class="card stat"><span class="label">Predictions</span><span class="value">${st.total}</span></div>
      <div class="card stat"><span class="label">Settled</span><span class="value">${st.settled}</span><span class="sub">sample size for averages</span></div>
      <div class="card stat"><span class="label">Avg RPS</span><span class="value">${num(st.avgRps, 3)}</span><span class="sub">baseline ${num(st.avgBaselineRps, 3)} &middot; n=${st.settled}</span></div>
      <div class="card stat"><span class="label">Avg log loss</span><span class="value">${num(st.avgLogLoss, 3)}</span><span class="sub">baseline ${num(st.avgBaselineLogLoss, 3)} &middot; lower is better</span></div>
    </div>
    <div class="card" style="margin-top:16px">
      ${
        data.items.length
          ? `<div class="table-wrap"><table>
              <thead><tr><th>#</th><th>Created</th><th>Fixture</th><th>Kickoff</th><th>Most likely</th><th>Result</th><th class="num">RPS (baseline)</th><th class="num">Log loss</th><th>Model</th><th>Actions</th></tr></thead>
              <tbody>${data.items
                .map(
                  (it) => `<tr>
                    <td>${it.id}</td>
                    <td>${e(fmtDate(it.createdAt, false))}${scope === 'all' ? `<br/><span class="muted small">${e(it.userEmail || '')}</span>` : ''}</td>
                    <td>${e(it.homeTeam)} vs ${e(it.awayTeam)}${it.fallbackUsed ? ' <span class="badge warn">fallback</span>' : ''}</td>
                    <td>${e(fmtDate(it.kickoffUtc, false))}</td>
                    <td>${e(it.mostLikely)} (${pct(it.probs?.[['Home win', 'Draw', 'Away win'].indexOf(it.mostLikely)] ?? 0)})</td>
                    <td>${it.settled ? `${it.actual?.home_goals}-${it.actual?.away_goals} <span class="badge info">${e(it.outcome)}</span>` : '<span class="badge">Pending</span>'}</td>
                    <td class="num">${it.rps !== null ? `${num(it.rps, 3)} (${num(it.baselineRps, 3)})` : '-'}</td>
                    <td class="num">${it.logLoss !== null ? num(it.logLoss, 3) : '-'}</td>
                    <td><span class="badge ${it.isBaseline ? '' : 'ok'}">${e(it.modelVersion)}</span></td>
                    <td><div class="row" style="gap:4px"><button class="btn small" type="button" data-view="${it.id}">View</button>
                      <button class="btn small" type="button" data-report-pdf="${it.id}">PDF</button>
                      <button class="btn small" type="button" data-report-csv="${it.id}">CSV</button></div></td>
                  </tr>`,
                )
                .join('')}</tbody></table></div>
              <div class="row" style="margin-top:10px">
                <button class="btn small" id="hist-prev" type="button" ${offset === 0 ? 'disabled' : ''}>Previous</button>
                <span class="muted small">Showing ${offset + 1}-${Math.min(offset + limit, data.total)} of ${data.total}</span>
                <button class="btn small" id="hist-next" type="button" ${offset + limit >= data.total ? 'disabled' : ''}>Next</button>
              </div>`
          : '<div class="banner">No predictions yet. Open <a href="#/football">Football AI</a> to create one.</div>'
      }
    </div>
    <div id="history-detail" class="stack" style="margin-top:16px"></div>`;

  $('#scope-all')?.addEventListener('change', () => {
    location.hash = `#/history${$('#scope-all').checked ? '?scope=all' : ''}`;
  });
  if (!$('#scope-all') && location.hash !== `#/history${scope === 'all' ? '?scope=all' : ''}`) {
    history.replaceState(null, '', `#/history${scope === 'all' ? '?scope=all' : ''}`);
  }
  $('#hist-prev')?.addEventListener('click', () => {
    offset = Math.max(0, offset - limit);
    location.hash = `#/history${scope === 'all' ? '?scope=all' : ''}`;
  });
  $('#hist-next')?.addEventListener('click', () => {
    offset += limit;
    viewHistoryWithOffset(offset, scope);
  });
  $$('[data-view]').forEach((btn) =>
    btn.addEventListener('click', () => openPredictionInto($('#history-detail'), Number(btn.dataset.view), { onSettled: () => {} })),
  );
  $$('[data-report-pdf]').forEach((btn) => btn.addEventListener('click', () => downloadReport(Number(btn.dataset.reportPdf), 'pdf')));
  $$('[data-report-csv]').forEach((btn) => btn.addEventListener('click', () => downloadReport(Number(btn.dataset.reportCsv), 'csv')));
}

async function viewHistoryWithOffset(offset, scope) {
  // Simple approach: re-render with offset stored on the window for this session.
  window.__historyOffset = offset;
  await viewHistory(new URLSearchParams(scope === 'all' ? 'scope=all' : ''));
  window.__historyOffset = 0;
}

async function viewModels() {
  const app = $('#app');
  app.innerHTML = '<p class="loading">Loading model intelligence...</p>';
  let mi, models;
  try {
    [mi, models] = await Promise.all([api('/api/model-intelligence'), api('/api/models')]);
  } catch (err) {
    app.innerHTML = `<div class="banner danger">${e(err.message)}</div>`;
    return;
  }
  const primary = mi.primary;
  const baseline = mi.baseline;
  const runs = models.runs;
  const primaryReliability = primary?.metrics?.reliability || null;
  const baselineReliability = baseline?.metrics?.reliability || null;
  const calChart =
    primaryReliability || baselineReliability
      ? calibrationSvg(
          [
            ...(baselineReliability ? [{ name: 'Baseline (Poisson)', data: baselineReliability, cls: 'b' }] : []),
            ...(primaryReliability ? [{ name: primary.label, data: primaryReliability, cls: 'a' }] : []),
          ],
        )
      : '<p class="muted">No reliability data stored yet.</p>';
  const imp = primary?.importance || null;
  const impHtml = imp
    ? `<div style="margin-top:8px">${[...imp]
        .sort((a, b) => b.importance - a.importance)
        .map((f) => `<div class="imp-row"><div><div>${e(f.feature)}</div><div class="imp-track"><div class="imp-fill" style="width:${(f.importance * 100).toFixed(1)}%"></div></div></div><div class="num">${(f.importance * 100).toFixed(1)}%</div></div>`)
        .join('')}</div><p class="muted small">Gain-based feature importance across the bagged trees (relative, sums to 100%). These share how the model uses inputs, not real-world causes.</p>`
    : `<p class="muted small">${primary ? 'The primary model is linear, so importance is shown through coefficients. Feature importance charts are available for the gradient boosting candidate.' : 'No primary model.'}</p>`;
  const folds = primary?.folds || null;

  app.innerHTML = `
    <div class="page-head">
      <div><h1>Model Intelligence</h1><p>Model registry, walk-forward validation, calibration and explanation. A model is promoted only if it beats the baseline out-of-sample on the primary metric (RPS) with a 95% bootstrap interval that excludes zero.</p></div>
      <div class="row">
        ${models.canTrain ? `<button class="btn primary" id="train-btn" type="button">Run training &amp; backtest</button>` : ''}
      </div>
    </div>
    ${mi.fallbackUsed ? `<div class="banner warn" style="margin-bottom:12px">${e(mi.fallbackUsed)}</div>` : ''}
    <div id="train-panel"></div>
    ${
      primary
        ? `<div class="grid cols-2">
          <div class="card">
            <h2>Primary model</h2>
            <p><strong>${e(primary.label)}</strong> <span class="badge ok">approved</span> <span class="badge info">primary</span></p>
            <p class="muted small mono">${e(primary.versionLabel)} &middot; trained ${e(fmtDate(primary.createdAt))} &middot; data ${e(primary.dataVersion)} &middot; features ${e(primary.featureVersion)} &middot; seed ${primary.seed}</p>
            ${metricTable(primary)}
            <h3 style="margin-top:12px">Calibration (fitted on a separate season)</h3>
            <div class="kv">
              <div><span>Temperature</span>${primary.calibration?.temperature ?? 'n/a'}</div>
              <div><span>ECE before</span>${num(primary.calibration?.before?.ece)}</div>
              <div><span>ECE after</span>${num(primary.calibration?.after?.ece)}</div>
              <div><span>Log loss before / after</span>${num(primary.calibration?.before?.logLoss)} / ${num(primary.calibration?.after?.logLoss)}</div>
              <div><span>Calibration sample</span>${primary.calibration?.n ?? 'n/a'} matches (${e(primary.calibration?.note ? 'see note' : 'held-out season')})</div>
            </div>
            <p class="muted small" style="margin-top:6px">${e(primary.metrics?.deployedArtifactTraining?.note || '')}</p>
            <p class="muted small">Approvals: ${(primary.approvals || []).map((a) => `${e(a.decision)} by ${e(a.approver_email || 'admin')} ${e(fmtDate(a.created_at))}${a.note ? ' - ' + e(a.note) : ''}`).join(' | ') || 'none recorded'}</p>
          </div>
          <div class="card">
            <h2>Calibration curve (held-out test)</h2>
            ${calChart}
            ${reliabilityTable(primaryReliability)}
            <p class="muted small" style="margin-top:8px">A perfectly calibrated model lies on the diagonal: events predicted at 70% happen about 70% of the time. Circle size shows the number of matches in the bin.</p>
          </div>
        </div>`
        : `<div class="banner warn">No approved model. ${models.canTrain ? 'Run training, then approve a candidate.' : 'Ask an admin to approve a model.'}</div>`
    }

    <div class="grid cols-2" style="margin-top:16px">
      <div class="card">
        <h2>Feature importance and key factors</h2>
        ${impHtml}
        <p class="muted small">Caveat shown to users: explanations describe how the model used its inputs, not real-world causes.</p>
      </div>
      <div class="card">
        <h2>Walk-forward validation folds</h2>
        ${
          folds && folds.length
            ? `<div class="table-wrap"><table><thead><tr><th>Validation season</th><th class="num">Matches</th><th class="num">Model RPS</th><th class="num">Baseline RPS</th><th class="num">Model log loss</th><th class="num">Baseline log loss</th></tr></thead><tbody>
                ${folds.map((f) => `<tr><td>${e(f.season)}</td><td class="num">${f.n}</td><td class="num">${num(f.rps)}</td><td class="num">${num(f.baselineRps)}</td><td class="num">${num(f.logLoss)}</td><td class="num">${num(f.baselineLogLoss)}</td></tr>`).join('')}
              </tbody></table></div>
              <p class="muted small" style="margin-top:8px">Each fold trains on earlier seasons, calibrates on the season before the fold and validates on the fold. The primary model was selected by validation RPS, then evaluated once on the held-out test seasons.</p>`
            : '<p class="muted">No validation folds stored for this model.</p>'
        }
        <h3 style="margin-top:12px">Baseline</h3>
        ${baseline ? `<p class="small"><strong>${e(baseline.label)}</strong> <span class="badge">baseline</span> <span class="mono muted">${e(baseline.versionLabel)}</span></p>${metricTable(baseline)}` : '<p class="muted">No approved baseline.</p>'}
        <p class="muted small" style="margin-top:8px">Goal forecasts (held-out test, Poisson component): total-goals MAE ${num(primary?.metrics?.goals?.mae ?? baseline?.metrics?.goals?.mae, 3)}, RMSE ${num(primary?.metrics?.goals?.rmse ?? baseline?.metrics?.goals?.rmse, 3)}, Poisson deviance ${num(primary?.metrics?.goals?.poissonDeviance ?? baseline?.metrics?.goals?.poissonDeviance, 3)}.</p>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <h2>All model runs (registry)</h2>
      <p class="muted small">Lifecycle: draft &rarr; validated (candidate) &rarr; approved (production) &rarr; deprecated / retired. Previous versions are kept for rollback. No automatic promotion: approval by an admin is required.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>ID</th><th>Algorithm</th><th>Version</th><th>Status</th><th class="num">Test n</th><th class="num">RPS</th><th class="num">Log loss</th><th class="num">Brier</th><th class="num">ECE</th><th>Beats baseline</th><th>Approval</th></tr></thead>
        <tbody>${runs
          .map(
            (r) => `<tr>
              <td>${r.id}</td><td>${e(r.label)}</td><td class="mono small">${e(r.versionLabel)}</td>
              <td><span class="badge ${r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'danger' : 'warn'}">${e(r.status)}</span>${r.isPrimary ? ' <span class="badge info">primary</span>' : ''}</td>
              <td class="num">${r.metrics.n ?? '-'}</td><td class="num">${num(r.metrics.rps)}</td><td class="num">${num(r.metrics.logLoss)}</td><td class="num">${num(r.metrics.brier)}</td><td class="num">${num(r.metrics.ece)}</td>
              <td>${r.isBaseline ? '<span class="muted small">reference</span>' : r.metrics.beatsBaseline ? '<span class="badge ok">yes</span>' : '<span class="badge warn">no</span>'}</td>
              <td>${models.canReview && r.status === 'candidate' ? `<div class="row" style="gap:4px"><button class="btn small primary" type="button" data-review="${r.id}" data-decision="approved">Approve</button><button class="btn small danger" type="button" data-review="${r.id}" data-decision="rejected">Reject</button></div>` : r.isBaseline ? 'baseline' : e(r.status)}</td>
            </tr>`,
          )
          .join('')}</tbody></table></div>
      <p class="muted small" style="margin-top:8px">${e(mi.monitoring.note)}</p>
    </div>`;

  $$('[data-review]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const note = window.prompt('Note for the audit log (optional):', '');
      if (note === null) return;
      try {
        await api(`/api/models/${btn.dataset.review}/review`, { method: 'POST', body: { decision: btn.dataset.decision, note } });
        toast(`Model ${btn.dataset.decision}.`);
        viewModels();
      } catch (err) {
        toast(err.message);
      }
    }),
  );

  const trainPanel = $('#train-panel');
  const showJob = (job, done) => {
    if (!job) return;
    trainPanel.innerHTML = `<div class="card" style="margin-bottom:12px">
      <h3 style="margin-bottom:4px">Training job <span class="badge ${job.status === 'running' ? 'warn' : job.status === 'succeeded' ? 'ok' : 'danger'}">${e(job.status)}</span></h3>
      <p class="muted small">Started ${e(fmtDate(job.startedAt))} by ${e(job.startedBy)}. Training takes about a minute. New runs are stored as candidates and need approval.</p>
      <pre class="log" id="train-log">${e(job.log || 'Starting...')}</pre>
      ${done ? '<button class="btn small" type="button" id="train-refresh">Refresh page data</button>' : ''}
    </div>`;
    const log = $('#train-log');
    if (log) log.scrollTop = log.scrollHeight;
    $('#train-refresh')?.addEventListener('click', () => viewModels());
  };
  const poll = () => {
    const t = setInterval(async () => {
      try {
        const { job } = await api('/api/admin/train');
        if (!job) {
          clearInterval(t);
          return;
        }
        showJob(job, job.status !== 'running');
        if (job.status !== 'running') {
          clearInterval(t);
          toast(job.status === 'succeeded' ? 'Training finished. Review and approve the new candidates.' : 'Training failed. See the log.');
        }
      } catch {
        clearInterval(t);
      }
    }, 2000);
  };
  $('#train-btn')?.addEventListener('click', async () => {
    try {
      const { job } = await api('/api/admin/train', { method: 'POST' });
      showJob(job, false);
      poll();
    } catch (err) {
      toast(err.message);
    }
  });
  if (models.canTrain) {
    try {
      const { job } = await api('/api/admin/train');
      if (job) {
        showJob(job, job.status !== 'running');
        if (job.status === 'running') poll();
      }
    } catch {
      /* ignore */
    }
  }
}
