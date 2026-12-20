async function viewOverview() {
  const app = $('#app');
  const ov = await api('/api/overview');
  state.overview = ov;
  const st = ov.stats;
  const am = ov.activeModel;
  const bm = ov.baselineModel;
  const activeCard = am
    ? `<div class="card">
        <h2>Active model</h2>
        <p><strong>${e(am.label)}</strong> ${am.isBaseline ? '<span class="badge">Baseline</span>' : '<span class="badge ok">Primary</span>'} <span class="badge ${am.status === 'approved' ? 'ok' : 'warn'}">${e(am.status)}</span></p>
        <p class="muted small mono">${e(am.versionLabel)} &middot; trained ${e(fmtDate(am.createdAt))} &middot; feature set ${e(am.featureVersion)}</p>
        <div class="grid cols-4" style="margin-top:10px">
          <div class="stat"><span class="label">RPS (test)</span><span class="value">${num(am.metrics.rps)}</span><span class="sub">lower is better</span></div>
          <div class="stat"><span class="label">Log loss</span><span class="value">${num(am.metrics.logLoss)}</span></div>
          <div class="stat"><span class="label">Brier score</span><span class="value">${num(am.metrics.brier)}</span></div>
          <div class="stat"><span class="label">Sample size</span><span class="value">${am.metrics.n ?? 'n/a'}</span><span class="sub">held-out matches</span></div>
        </div>
        ${
          am.metrics.improvement?.rps
            ? `<p class="small" style="margin-top:10px">RPS improvement over the Poisson baseline: <strong>${num(am.metrics.improvement.rps.diff)}</strong> (95% bootstrap CI ${num(am.metrics.improvement.rps.lo)} to ${num(am.metrics.improvement.rps.hi)}) on ${am.metrics.n} held-out matches.</p>`
            : `<p class="small" style="margin-top:10px">Baseline model in service. ${bm && bm.id !== am.id ? 'Approved baseline: ' + e(bm.versionLabel) : ''}</p>`
        }
        <p class="muted small">Performance is reported as calibration, log loss and Brier score against the baseline, with sample size. Accuracy is a secondary statistic only. A 55% favourite can lose and that is not a model error.</p>
        <a class="btn small" href="#/models">Open Model Intelligence</a>
      </div>`
    : `<div class="card"><h2>Active model</h2><div class="banner warn">No approved model yet. An admin must run training and approve a model (see README setup steps).</div></div>`;

  app.innerHTML = `
    <section class="hero">
      <h1>Probability-based sports analysis with transparent validation</h1>
      <p>One specialised football engine (pre-match 1X2), trained on ${ov.events.toLocaleString()} real matches from ${state.meta?.data?.seasons?.length ?? 21} Premier League seasons. Every prediction shows its probabilities, model version, baseline comparison, key factors, uncertainty, data freshness and limitations.</p>
      <div class="banner warn">${e(state.meta?.disclaimer || 'Statistical analysis only. Not betting advice.')}</div>
    </section>

    <div class="grid cols-4" style="margin-top:16px">
      <div class="card stat"><span class="label">Predictions stored</span><span class="value">${st.total}</span><span class="sub">immutable records</span></div>
      <div class="card stat"><span class="label">Settled predictions</span><span class="value">${st.settled}</span><span class="sub">actual results attached</span></div>
      <div class="card stat"><span class="label">Avg RPS (settled)</span><span class="value">${num(st.avgRps, 3)}</span><span class="sub">baseline ${num(st.avgBaselineRps, 3)} &middot; n=${st.settled}</span></div>
      <div class="card stat"><span class="label">Avg log loss (settled)</span><span class="value">${num(st.avgLogLoss, 3)}</span><span class="sub">baseline ${num(st.avgBaselineLogLoss, 3)} &middot; n=${st.settled}</span></div>
    </div>

    <div class="grid cols-2" style="margin-top:16px">
      ${activeCard}
      <div class="card">
        <h2>Data freshness and sources</h2>
        <div class="kv">
          <div><span>Events ingested</span>${ov.events.toLocaleString()} finished matches</div>
          <div><span>Latest result in dataset</span>${e(fmtDate(ov.latestResultKickoff))}</div>
          <div><span>Serving pool seasons</span>${ov.servingPools.map((s) => e(s.season)).join(', ') || 'n/a'}</div>
          <div><span>Live data</span>Not connected. No live feed is used.</div>
        </div>
        <h3 style="margin-top:12px">Providers</h3>
        <div class="table-wrap"><table><thead><tr><th>Provider</th><th>Status</th><th>Last success</th></tr></thead><tbody>
          ${ov.provider.map((p) => `<tr><td>${e(p.name)}</td><td><span class="badge ${p.status === 'ok' ? 'ok' : 'warn'}">${e(p.status)}</span></td><td>${e(fmtDate(p.last_success_at))}</td></tr>`).join('')}
        </tbody></table></div>
        <h3 style="margin-top:12px">Licences</h3>
        ${ov.licences.map((l) => `<p class="small"><strong>${e(l.source)}</strong> &middot; ${e(l.url)}<br/><span class="muted">${e(l.permitted_uses)}</span></p>`).join('')}
        <p class="muted small">The serving pool is ${ov.servingPools.map((s) => e(s.season)).join(', ')}. The deployed model is trained only on data before this pool, so predictions on pool fixtures are out-of-sample.</p>
      </div>
    </div>

    <div class="grid cols-2" style="margin-top:16px">
      <div class="card">
        <h2>Top team ratings (Elo)</h2>
        <p class="muted small">Chronological Elo ratings after the last match in the dataset. Season boundaries pull ratings 25% toward the mean. These ratings are an input to the models and the basis of the baseline.</p>
        <div class="table-wrap"><table><thead><tr><th>#</th><th>Team</th><th class="num">Rating</th><th class="num">Matches</th></tr></thead><tbody>
          ${ov.topRatings.map((r, i) => `<tr><td>${i + 1}</td><td>${e(r.team)}</td><td class="num">${r.rating}</td><td class="num">${r.games}</td></tr>`).join('')}
        </tbody></table></div>
      </div>
      <div class="card">
        <h2>Prediction engines</h2>
        <p><strong>Football AI</strong> <span class="badge ok">MVP active</span> &mdash; pre-match home/draw/away probabilities, expected goals, total goals and scoreline distribution. <a href="#/football">Open Football AI</a></p>
        <hr style="border:none;border-top:1px solid var(--border);margin:12px 0"/>
        <h3>Planned engines</h3>
        <p class="muted small">These engines are not built yet. They are listed as planned and show no predictions or fake content.</p>
        <ul class="small">${(state.meta?.plannedEngines || []).map((p) => `<li><strong>${e(p.name)}</strong> <span class="badge">${e(p.phase.toUpperCase())}</span> &mdash; ${e(p.note)}</li>`).join('')}</ul>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <h2>How to read the numbers</h2>
      <div class="grid cols-3">
        <div><h3>Event probability</h3><p class="small muted">The estimated chance of an outcome (for example home win). It is not a guarantee and not a confidence score.</p></div>
        <div><h3>Validation performance</h3><p class="small muted">RPS, log loss, Brier score and calibration on held-out seasons, compared with a named baseline. Lower is better.</p></div>
        <div><h3>Uncertainty</h3><p class="small muted">The range across bagged ensemble members, or the full scoreline distribution for the baseline. Shown separately from the probability.</p></div>
      </div>
    </div>`;
}

async function viewFootball(query) {
  const app = $('#app');
  app.innerHTML = '<p class="loading">Loading football engine...</p>';
  if (!state.meta) state.meta = await api('/api/meta');
  const [teamsRes] = await Promise.all([api('/api/teams')]);
  const teams = teamsRes.teams.map((t) => t.name);
  let season = query.get('season') || state.meta.data.servingPoolSeason || '';
  let teamFilter = query.get('team') || '';
  let offset = 0;
  const limit = 12;

  app.innerHTML = `
    <div class="page-head">
      <div><h1>Football AI</h1><p>Pre-match probabilities for Premier League fixtures. Choose a fixture from the serving pool (${e(state.meta.data.servingPoolSeason)}) or enter a custom fixture. Predictions use only matches that kicked off before the fixture.</p></div>
      <span class="badge info">Engine: football &middot; MVP</span>
    </div>
    <div class="grid cols-2">
      <div class="card">
        <h2>Fixtures in the serving pool</h2>
        <form id="fixture-filter" class="inline-form" style="margin-bottom:10px">
          <div class="field"><label for="fx-season">Season</label><select id="fx-season"></select></div>
          <div class="field" style="flex:1"><label for="fx-team">Team search</label><input id="fx-team" placeholder="e.g. Arsenal" value="${e(teamFilter)}" /></div>
          <button class="btn" type="submit">Filter</button>
        </form>
        <div id="fixture-list"><p class="loading">Loading fixtures...</p></div>
      </div>
      <div class="card">
        <h2>Custom fixture</h2>
        <p class="muted small">Kickoff must be on or after the model training cutoff (${e((state.meta.data.trainingCutoff || '').slice(0, 10))}). The actual result fields are optional. If you add them, the prediction is settled and scored.</p>
        <form id="custom-form">
          <div class="form-row">
            <div class="field"><label for="cf-home">Home team</label><select id="cf-home" required>${teams.map((t) => `<option value="${e(t)}">${e(t)}</option>`).join('')}</select></div>
            <div class="field"><label for="cf-away">Away team</label><select id="cf-away" required>${teams.map((t) => `<option value="${e(t)}" ${t === 'Arsenal' ? 'selected' : ''}>${e(t)}</option>`).join('')}</select></div>
          </div>
          <div class="field"><label for="cf-kickoff">Kickoff (your local time)</label><input id="cf-kickoff" type="datetime-local" required /></div>
          <div class="form-row">
            <div class="field"><label for="cf-hg">Actual home goals (optional)</label><input id="cf-hg" type="number" min="0" max="30" step="1" /></div>
            <div class="field"><label for="cf-ag">Actual away goals (optional)</label><input id="cf-ag" type="number" min="0" max="30" step="1" /></div>
          </div>
          <div id="custom-error" class="banner danger" hidden></div>
          <button class="btn primary" type="submit">Run prediction</button>
        </form>
        <p class="muted small" style="margin-top:10px">Predictions are stored as immutable records and locked at kickoff. The platform does not give betting advice.</p>
      </div>
    </div>
    <div id="prediction-detail" class="stack" style="margin-top:16px"><div class="card muted">Select a fixture or run a custom prediction to see the full result: probabilities, goals forecast, key factors, uncertainty, model version, validation versus baseline, data freshness and limitations.</div></div>
  `;

  // default kickoff: tomorrow 15:00 local
  const d = new Date(Date.now() + 86400000);
  d.setHours(15, 0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  $('#cf-kickoff').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T15:00`;

  const seasonSelect = $('#fx-season');
  const loadFixtures = async () => {
    const list = $('#fixture-list');
    list.innerHTML = '<p class="loading">Loading fixtures...</p>';
    try {
      const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      if (season) qs.set('season', season);
      if (teamFilter) qs.set('team', teamFilter);
      const data = await api('/api/fixtures?' + qs.toString());
      if (!seasonSelect.options.length) {
        seasonSelect.innerHTML = data.seasons.map((s) => `<option value="${e(s)}" ${s === season ? 'selected' : ''}>${e(s)}</option>`).join('');
      }
      if (!data.items.length) {
        list.innerHTML = '<div class="banner">No fixtures found for this filter.</div>';
        return;
      }
      list.innerHTML = `<div class="table-wrap"><table>
        <thead><tr><th>Date (UTC)</th><th>Home</th><th>Away</th><th class="num">Score</th><th></th></tr></thead>
        <tbody>${data.items
          .map(
            (f) => `<tr>
              <td>${e(fmtDate(f.kickoff_utc, false))}<br/><span class="muted small">${e(String(f.kickoff_utc).slice(0, 10))}</span></td>
              <td>${e(f.home_team)}</td><td>${e(f.away_team)}</td>
              <td class="num">${f.home_goals !== null && f.home_goals !== undefined ? `${f.home_goals}-${f.away_goals}` : '-'}</td>
              <td><button class="btn small primary" type="button" data-predict-event="${f.id}">Predict</button></td>
            </tr>`,
          )
          .join('')}</tbody></table></div>
        <div class="row" style="margin-top:10px">
          <button class="btn small" id="fx-prev" type="button" ${offset === 0 ? 'disabled' : ''}>Previous</button>
          <span class="muted small">Showing ${offset + 1}-${Math.min(offset + limit, data.total)} of ${data.total}</span>
          <button class="btn small" id="fx-next" type="button" ${offset + limit >= data.total ? 'disabled' : ''}>Next</button>
        </div>`;
      $('#fx-prev').addEventListener('click', () => {
        offset = Math.max(0, offset - limit);
        loadFixtures();
      });
      $('#fx-next').addEventListener('click', () => {
        offset += limit;
        loadFixtures();
      });
      $$('[data-predict-event]', list).forEach((btn) =>
        btn.addEventListener('click', async () => {
          if (!state.me) {
            toast('Sign in to request predictions.');
            openAuth('login');
            return;
          }
          btn.disabled = true;
          btn.textContent = 'Predicting...';
          try {
            const res = await api('/api/predictions', { method: 'POST', body: { eventId: Number(btn.dataset.predictEvent) } });
            const detail = $('#prediction-detail');
            await openPredictionInto(detail, res.predictionId);
            toast('Prediction created and stored.');
          } catch (err) {
            toast(err.message);
            btn.disabled = false;
            btn.textContent = 'Predict';
          }
        }),
      );
    } catch (err) {
      list.innerHTML = `<div class="banner danger">${e(err.message)}</div>`;
    }
  };

  $('#fixture-filter').addEventListener('submit', (ev) => {
    ev.preventDefault();
    season = seasonSelect.value;
    teamFilter = $('#fx-team').value.trim();
    offset = 0;
    loadFixtures();
  });

  $('#custom-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#custom-error');
    errBox.hidden = true;
    if (!state.me) {
      toast('Sign in to request predictions.');
      openAuth('login');
      return;
    }
    const homeTeam = $('#cf-home').value;
    const awayTeam = $('#cf-away').value;
    const kickoffLocal = $('#cf-kickoff').value;
    const hg = $('#cf-hg').value;
    const ag = $('#cf-ag').value;
    if (!kickoffLocal) {
      errBox.textContent = 'Enter a kickoff time.';
      errBox.hidden = false;
      return;
    }
    const body = { homeTeam, awayTeam, kickoffUtc: new Date(kickoffLocal).toISOString() };
    if (hg !== '' && ag !== '') {
      body.actualHomeGoals = Number(hg);
      body.actualAwayGoals = Number(ag);
    } else if (hg !== '' || ag !== '') {
      errBox.textContent = 'Enter both actual goals or neither.';
      errBox.hidden = false;
      return;
    }
    try {
      const res = await api('/api/predictions', { method: 'POST', body });
      await openPredictionInto($('#prediction-detail'), res.predictionId);
      toast('Prediction created and stored.');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  });

  await loadFixtures();
}
