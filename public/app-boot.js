const LEGAL = {
  disclaimer: {
    title: 'Disclaimer',
    html: `<p>This platform provides <strong>statistical analysis and probability estimates</strong> of sports events for information, education and research. It does not provide betting advice, odds tips or financial recommendations.</p>
      <ul><li>No prediction is guaranteed. A model output such as "home win 55%" means the outcome happens in about 55% of similar cases, not that the home team will win.</li>
      <li>Event probability, model confidence, validation accuracy and uncertainty are different things. The platform shows validation metrics (calibration, log loss, Brier score, RPS against a baseline, with sample size) instead of a single accuracy percentage.</li>
      <li>Explanations describe how the model used its inputs, not real-world causes.</li>
      <li>Data may contain errors. The MVP uses open historical data and no live feed. Provider and freshness information is shown with every prediction.</li>
      <li>The platform does not show bookmaker odds, does not suggest stakes and does not link to betting operators.</li></ul>
      <p>${e(state.meta?.disclaimer || '')}</p>`,
  },
  terms: {
    title: 'Terms of Service',
    html: `<p><strong>Status:</strong> MVP, free analytics product using open data. These terms are a starting template and need review by qualified legal counsel before any public or commercial launch.</p>
      <h3>1. Service</h3><p>The platform provides statistical models and probability estimates for sports events. Outputs are informational only. You must be 18 or older (or the higher legal age in your region) to use the service.</p>
      <h3>2. Acceptable use</h3><p>Do not use the service for anything unlawful, do not attempt to place bets through or because of it, do not scrape or resell platform outputs, do not upload data you have no right to use, and do not attempt to break the security or rate limits of the service.</p>
      <h3>3. No warranty</h3><p>The service is provided "as is" without warranties of accuracy, availability or fitness for a purpose. Predictions can be wrong. To the extent permitted by law, the operator is not liable for decisions made using the service.</p>
      <h3>4. Accounts</h3><p>You are responsible for your account credentials. Privileged actions are logged. You can delete your account at any time in Settings.</p>
      <h3>5. Uploaded data</h3><p>Uploaded datasets remain private to your account. They are validated and used for your own analysis and preview only, and are never mixed into shared training data.</p>
      <h3>6. Changes</h3><p>Features and these terms may change. Material changes will be noted on this page.</p>`,
  },
  privacy: {
    title: 'Privacy Policy',
    html: `<p><strong>Status:</strong> MVP template, to be reviewed by qualified legal counsel (for example against India's DPDP Act and the GDPR where applicable) before a public launch.</p>
      <h3>Data we store</h3><ul><li><strong>Account:</strong> email address, password hash (argon2id), role, timezone, age-confirmation timestamp, account creation time.</li>
      <li><strong>Usage:</strong> the predictions you request and the reports you generate. Prediction records are immutable and are retained for audit and performance tracking.</li>
      <li><strong>Uploads:</strong> datasets you upload, visible only to your account. You can delete them at any time.</li>
      <li><strong>Technical:</strong> session cookies (strictly necessary, HttpOnly, SameSite=Lax), server logs and audit logs (IP address, action, timestamp) for security and privileged actions.</li></ul>
      <h3>Lawful basis and purpose</h3><p>We process this data to operate the service, keep it secure, track model performance and meet legal duties. We do not sell personal data. No advertising or analytics trackers are used in the MVP.</p>
      <h3>Cookies</h3><p>Only a session cookie is used. Local browser storage is used for the age confirmation, the colour theme and nothing else.</p>
      <h3>Retention and your rights</h3><p>Account deletion removes your login, sessions and uploaded dataset rows. Immutable prediction records are kept without your email being shown to other users. You can export your prediction history in Settings. Contact the project owner for correction or erasure requests.</p>
      <h3>Third parties</h3><p>The open dataset is downloaded at setup time from GitHub. No personal data is sent to third parties at runtime. There are no sub-processors in the MVP.</p>`,
  },
  'responsible-use': {
    title: 'Responsible Use',
    html: `<p>This platform provides statistical analysis only. It is not a betting service and it does not promote betting.</p>
      <h3>What the platform does not do</h3><ul><li>No odds, no stake suggestions, no "best bet" labels, no links to betting operators.</li>
      <li>No streaks, urgency prompts or designs that encourage compulsive use.</li>
      <li>No guarantee of outcomes. A favourite can lose; that is normal and not a model error.</li></ul>
      <h3>If gambling is a problem for you</h3><p>Help is free and confidential. In India, call the Tele-MANAS helpline at 14416 (toll-free). In the UK, contact GamCare (0808 8020 133) or BeGambleAware at begambleaware.org. In the US, call 1-800-GAMBLER. In other regions, search for your national gambling-support helpline.</p>
      <h3>Age limit</h3><p>Users must be 18 or older, or the higher legal age in their region.</p>`,
  },
  attribution: {
    title: 'Data and Licences',
    html: `<p>The platform uses open historical football data. Every source is recorded in the licence register.</p>
      <h3>Football match data</h3><p><strong>Source:</strong> football-data.co.uk, through the open mirror <a href="https://github.com/datasets/football-datasets" target="_blank" rel="noopener noreferrer">github.com/datasets/football-datasets</a>.<br/>
      <strong>Licence:</strong> Public Domain Dedication and License v1.0 (PDDL-1.0).<br/>
      <strong>Attribution:</strong> Football data sourced from football-data.co.uk via github.com/datasets/football-datasets (PDDL-1.0).<br/>
      <strong>Coverage:</strong> English Premier League, seasons 2005/06 to 2025/26 (results and shot statistics).</p>
      <h3>Team and league names</h3><p>Team names are used as text identifiers only. No club logos or league marks are used.</p>
      <h3>No live data</h3><p>No live feed is connected in the MVP. Data freshness timestamps come from the open dataset.</p>
      <h3>Licence register</h3>${(state.meta?.data?.licences || []).map((l) => `<p class="small"><strong>${e(l.source)}</strong> - ${e(l.permitted_uses)} Restrictions: ${e(l.restrictions)}</p>`).join('')}`,
  },
  method: {
    title: 'Method and Limitations',
    html: `<p>The football engine predicts pre-match 1X2 probabilities for Premier League fixtures.</p>
      <h3>Baseline</h3><p>Time-weighted Poisson team-strength model with home advantage. Attack and defence strengths are fitted with exponential time decay (half-life 270 days) using only earlier matches. It produces a full scoreline distribution, giving home/draw/away probabilities, expected goals, over 2.5 goals, both teams to score and most likely scorelines.</p>
      <h3>Candidate models</h3><p>(1) Multinomial logistic regression on 13 features, bagged over 3 bootstrap samples, with L2 regularisation. (2) Histogram-based gradient boosted decision trees (3 bags). Both are calibrated with temperature scaling fitted on a separate calibration season.</p>
      <h3>Features</h3><p>Elo ratings (home, away, difference with home advantage), recent form (points per game and goal difference over the last 5 matches), venue-specific points per game, rest days, and recent shots-on-target difference. Every feature uses only matches that kicked off before the fixture. Elo ratings regress 25% toward the mean at each season boundary.</p>
      <h3>Validation protocol</h3><ul><li>Development seasons 2005/06 to 2020/21. Walk-forward folds on 2018/19 and 2019/20: train on earlier seasons, calibrate on the season before the fold, validate on the fold.</li>
      <li>Model selection uses validation RPS only, never training performance.</li>
      <li>Held-out test seasons 2021/22 to 2025/26 are touched once per model family. Metrics are shown with a paired bootstrap 95% confidence interval on the improvement over the baseline.</li>
      <li>The deployed model is retrained on all seasons before the serving pool (2005/06 to 2023/24) and calibrated on 2024/25. Predictions on 2025/26 fixtures and future custom fixtures are out-of-sample.</li></ul>
      <h3>Uncertainty</h3><p>For bagged models, the range across the 3 ensemble members is shown. For the baseline, the full scoreline distribution is shown and parameter uncertainty is not estimated (the UI says so).</p>
      <h3>Cold start</h3><p>A team with no prior matches is refused. A team with fewer than 5 prior matches gives a low-data warning and uses league-average priors.</p>
      <h3>Limitations</h3><ul><li>No lineup, injury, suspension, weather or xG data in the MVP.</li><li>Only one competition (Premier League) is modelled.</li><li>A single league's data is small for complex models, so simple baselines are strong.</li><li>Held-out historical performance does not guarantee future performance (drift).</li></ul>
      <h3>Integrity rules</h3><p>No hardcoded predictions or fake metrics. Every metric, chart and prediction shown comes from stored records computed from real data. Baseline ships when no candidate beats it.</p>`,
  },
};

async function viewLegal(doc) {
  const app = $('#app');
  const item = LEGAL[doc];
  if (!item) {
    app.innerHTML = '<div class="banner danger">Document not found.</div>';
    return;
  }
  app.innerHTML = `<div class="page-head"><div><h1>${e(item.title)}</h1></div></div><article class="card">${item.html}</article>`;
}

// ---------- router ----------

async function renderRoute() {
  purgeHistoryOffset();
  renderNav();
  const app = $('#app');
  const raw = (location.hash || '#/overview').replace(/^#/, '');
  const [path, qs] = raw.split('?');
  const query = new URLSearchParams(qs || '');
  window.scrollTo({ top: 0 });
  try {
    switch (path) {
      case '/':
      case '/overview':
        app.innerHTML = '<p class="loading">Loading overview...</p>';
        await viewOverview();
        break;
      case '/football':
        await viewFootball(query);
        break;
      case '/history':
        await viewHistory(query);
        break;
      case '/models':
        await viewModels();
        break;
      case '/datasets':
        await viewDatasets();
        break;
      case '/reports':
        await viewReports();
        break;
      case '/settings':
        await viewSettings();
        break;
      case '/admin':
        await viewAdmin();
        break;
      default:
        if (path.startsWith('/legal/')) await viewLegal(path.replace('/legal/', ''));
        else app.innerHTML = '<div class="card"><h2>Page not found</h2><p><a href="#/overview">Go to Overview</a></p></div>';
    }
  } catch (err) {
    app.innerHTML = `<div class="card"><h2>Something went wrong</h2><p class="banner danger">${e(err.message)}</p><button class="btn" type="button" id="retry-route">Try again</button></div>`;
    $('#retry-route')?.addEventListener('click', renderRoute);
  }
}
function purgeHistoryOffset() {
  window.__historyOffset = 0;
}

async function boot() {
  setupAgeGate();
  setupTheme();
  renderNav();
  try {
    state.meta = await api('/api/meta');
    const fd = $('#footer-disclaimer');
    if (fd && state.meta.disclaimer) fd.textContent = state.meta.disclaimer;
  } catch {
    /* meta is optional for boot */
  }
  try {
    const me = await api('/api/auth/me');
    state.me = me.user;
  } catch {
    state.me = null;
  }
  renderAuthArea();
  window.addEventListener('hashchange', renderRoute);
  renderRoute();
}

boot();
