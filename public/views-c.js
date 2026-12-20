async function viewDatasets() {
  const app = $('#app');
  if (!state.me) {
    app.innerHTML = requireLoginView('Sign in to upload and manage private datasets.');
    wireInlineAuth();
    return;
  }
  if (!state.meta) state.meta = await api('/api/meta');
  const schema = state.meta.platformSchema || {};
  const limitMb = ((state.meta.uploadLimits?.maxBytes ?? 5242880) / (1024 * 1024)).toFixed(1);

  const renderList = async () => {
    const { datasets } = await api('/api/datasets');
    const list = $('#dataset-list');
    list.innerHTML = datasets.length
      ? `<div class="table-wrap"><table><thead><tr><th>ID</th><th>Name</th><th>Format</th><th class="num">Rows</th><th class="num">Columns</th><th class="num">Quality</th><th>Uploaded</th><th></th></tr></thead><tbody>
          ${datasets
            .map(
              (d) => `<tr><td>${d.id}</td><td>${e(d.name)}</td><td>${e(d.format)}</td><td class="num">${d.rowCount}</td><td class="num">${d.columnCount}</td>
                <td class="num"><span class="badge ${d.qualityScore >= 80 ? 'ok' : d.qualityScore >= 50 ? 'warn' : 'danger'}">${d.qualityScore}/100</span></td>
                <td>${e(fmtDate(d.createdAt, false))}</td>
                <td><button class="btn small" type="button" data-open-ds="${d.id}">Open</button>
                    <button class="btn small danger" type="button" data-delete-ds="${d.id}">Delete</button></td></tr>`,
            )
            .join('')}</tbody></table></div>`
      : '<div class="banner">No datasets uploaded yet. Accepted formats: CSV, Excel (.xlsx/.xls) and JSON.</div>';
    $$('[data-open-ds]', list).forEach((btn) => btn.addEventListener('click', () => openDataset(Number(btn.dataset.openDs))));
    $$('[data-delete-ds]', list).forEach((btn) =>
      btn.addEventListener('click', async () => {
        if (!window.confirm('Delete this dataset? The uploaded rows are removed.')) return;
        try {
          await api(`/api/datasets/${btn.dataset.deleteDs}`, { method: 'DELETE' });
          toast('Dataset deleted.');
          $('#dataset-detail').innerHTML = '';
          renderList();
        } catch (err) {
          toast(err.message);
        }
      }),
    );
  };

  const mappingForm = (ds) => {
    const cols = ds.columns;
    return cols
      .map((c) => {
        const cur = ds.mapping[c] ?? '';
        return `<div class="field"><label for="map-${e(c)}">${e(c)}</label><select id="map-${e(c)}" data-map-col="${e(c)}">
          <option value="">- not mapped -</option>
          ${Object.entries(schema)
            .map(([k, v]) => `<option value="${e(k)}" ${cur === k ? 'selected' : ''}>${e(k)} (${e(v.type)}) - ${e(v.description)}</option>`)
            .join('')}
        </select></div>`;
      })
      .join('');
  };

  const openDataset = async (id) => {
    const box = $('#dataset-detail');
    box.innerHTML = '<p class="loading">Loading dataset...</p>';
    try {
      const { dataset: ds } = await api(`/api/datasets/${id}`);
      const previewCols = ds.columns.slice(0, 12);
      box.innerHTML = `<div class="card">
        <div class="detail-head">
          <div><h2>${e(ds.name)}</h2>
            <p class="muted small">${e(ds.filename)} &middot; ${ds.format.toUpperCase()} &middot; ${ds.rowCount} rows &middot; ${ds.columnCount} columns &middot; version ${ds.version} &middot; ${e(fmtDate(ds.createdAt))}</p>
            <div class="pill-row"><span class="badge info">user-provided data</span><span class="badge ${ds.qualityScore >= 80 ? 'ok' : ds.qualityScore >= 50 ? 'warn' : 'danger'}">Quality score ${ds.qualityScore}/100</span></div></div>
        </div>
        <p class="muted small" style="margin-top:8px">${e(ds.label)}. These rows are used only for your own analysis and preview. They are not used to train platform models.</p>
        <h3 style="margin-top:12px">Data-quality checks</h3>
        ${
          ds.issues.length
            ? `<ul class="small">${ds.issues.map((i) => `<li><span class="badge ${i.severity === 'error' ? 'danger' : i.severity === 'warning' ? 'warn' : 'info'}">${e(i.severity)}</span> ${e(i.message)}${i.column ? ` <span class="muted">(column: ${e(i.column)})</span>` : ''}</li>`).join('')}</ul>`
            : '<p class="small"><span class="badge ok">No issues found</span></p>'
        }
        <h3 style="margin-top:12px">Column mapping to the platform schema</h3>
        <div class="form-row">${mappingForm(ds)}</div>
        <button class="btn small" type="button" id="save-mapping">Save mapping and re-check</button>
        <h3 style="margin-top:14px">Column summary</h3>
        <div class="table-wrap"><table><thead><tr><th>Column</th><th>Type</th><th class="num">Min</th><th class="num">Max</th><th class="num">Mean / distinct</th><th class="num">Missing</th></tr></thead><tbody>
          ${ds.summary.numericColumns.map((c) => `<tr><td>${e(c.column)}</td><td>numeric</td><td class="num">${c.min}</td><td class="num">${c.max}</td><td class="num">${c.mean}</td><td class="num">${c.missing}</td></tr>`).join('')}
          ${ds.summary.textColumns.map((c) => `<tr><td>${e(c.column)}</td><td>text</td><td class="num">-</td><td class="num">-</td><td class="num">${c.distinct} distinct</td><td class="num">${c.missing}</td></tr>`).join('')}
        </tbody></table></div>
        <h3 style="margin-top:14px">Preview (first ${Math.min(20, ds.rowCount)} rows${ds.columns.length > 12 ? ', first 12 columns' : ''})</h3>
        <div class="table-wrap"><table><thead><tr>${previewCols.map((c) => `<th>${e(c)}</th>`).join('')}</tr></thead><tbody>
          ${ds.preview.map((r) => `<tr>${previewCols.map((c) => `<td>${e(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}
        </tbody></table></div>
        <p class="muted small" style="margin-top:8px">Spreadsheet formula characters at the start of a cell are neutralised (formula-injection protection). File type, size, row, column and encoding checks run at upload.</p>
      </div>`;
      $('#save-mapping').addEventListener('click', async () => {
        const mapping = {};
        $$('[data-map-col]', box).forEach((sel) => {
          if (sel.value) mapping[sel.dataset.mapCol] = sel.value;
        });
        try {
          await api(`/api/datasets/${ds.id}/mapping`, { method: 'PATCH', body: { mapping } });
          toast('Mapping saved. Dataset version increased.');
          renderList();
          openDataset(ds.id);
        } catch (err) {
          toast(err.message);
        }
      });
    } catch (err) {
      box.innerHTML = `<div class="banner danger">${e(err.message)}</div>`;
    }
  };

  app.innerHTML = `
    <div class="page-head">
      <div><h1>Datasets</h1><p>Upload your own CSV, Excel or JSON data. The platform validates schema, types, dates, duplicates, missing values and outliers, scores data quality, and lets you map columns to the platform schema.</p></div>
    </div>
    <div class="grid cols-2">
      <div class="card">
        <h2>Upload a dataset</h2>
        <form id="upload-form">
          <div class="upload-drop">
            <div class="field"><label for="upload-file">File (CSV, XLSX, XLS, JSON; max ${limitMb} MB, 5000 rows, 80 columns)</label><input id="upload-file" type="file" accept=".csv,.xlsx,.xls,.json" required /></div>
            <div class="field"><label for="upload-name">Dataset name (optional)</label><input id="upload-name" maxlength="80" placeholder="e.g. My league results 2025" /></div>
          </div>
          <div id="upload-error" class="banner danger" hidden style="margin-top:10px"></div>
          <button class="btn primary" type="submit" style="margin-top:10px">Upload and validate</button>
        </form>
        <p class="muted small" style="margin-top:10px">By uploading you confirm that you have the right to use this data. Do not upload personal or private information about other people.</p>
        <details style="margin-top:8px"><summary>Platform schema for football match data</summary>
          <ul class="small">${Object.entries(schema)
            .map(([k, v]) => `<li><code>${e(k)}</code> (${e(v.type)}) - ${e(v.description)}</li>`)
            .join('')}</ul>
        </details>
      </div>
      <div class="card">
        <h2>My datasets</h2>
        <div id="dataset-list"><p class="loading">Loading...</p></div>
      </div>
    </div>
    <div id="dataset-detail" style="margin-top:16px"></div>`;

  $('#upload-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#upload-error');
    errBox.hidden = true;
    const file = $('#upload-file').files[0];
    if (!file) {
      errBox.textContent = 'Choose a file first.';
      errBox.hidden = false;
      return;
    }
    const fd = new FormData();
    fd.append('file', file);
    const name = $('#upload-name').value.trim();
    if (name) fd.append('name', name);
    const btn = ev.target.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Validating...';
    try {
      const { dataset } = await api('/api/datasets', { method: 'POST', formData: fd });
      toast(`Dataset uploaded: quality score ${dataset.qualityScore}/100.`);
      $('#upload-form').reset();
      await renderList();
      openDataset(dataset.id);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Upload and validate';
    }
  });
  await renderList();
}

async function viewReports() {
  const app = $('#app');
  if (!state.me) {
    app.innerHTML = requireLoginView('Sign in to see and generate reports.');
    wireInlineAuth();
    return;
  }
  app.innerHTML = '<p class="loading">Loading reports...</p>';
  let data;
  try {
    data = await api('/api/reports');
  } catch (err) {
    app.innerHTML = `<div class="banner danger">${e(err.message)}</div>`;
    return;
  }
  app.innerHTML = `
    <div class="page-head">
      <div><h1>Reports</h1><p>Reports are generated from stored, immutable prediction records and model records. Each report includes the event, model and validation metrics versus baseline, key factors, uncertainty, data provenance, limitations, disclaimer and attribution.</p></div>
      <a class="btn primary" href="#/history">Generate from Prediction History</a>
    </div>
    <div class="card">
      ${
        data.reports.length
          ? `<div class="table-wrap"><table><thead><tr><th>ID</th><th>Filename</th><th>Format</th><th>Prediction</th><th class="num">Size</th><th>Generated</th><th></th></tr></thead><tbody>
              ${data.reports
                .map(
                  (r) => `<tr><td>${r.id}</td><td>${e(r.filename)}</td><td><span class="badge info">${e(r.format.toUpperCase())}</span></td>
                    <td>${e(r.home_team || '')} vs ${e(r.away_team || '')} <span class="muted small">#${r.prediction_id}</span></td>
                    <td class="num">${r.size_bytes ? (r.size_bytes / 1024).toFixed(1) + ' KB' : '-'}</td><td>${e(fmtDate(r.created_at))}</td>
                    <td><a class="btn small" href="/api/reports/${r.id}/download">Download</a></td></tr>`,
                )
                .join('')}</tbody></table></div>`
          : '<div class="banner">No reports generated yet. Open a prediction in Prediction History and choose PDF or CSV.</div>'
      }
      <p class="muted small" style="margin-top:10px">Formats: PDF and CSV are in the MVP. Excel reports are planned for P2. Reports are generated as server-side background work in later phases; in the MVP generation is synchronous and fast.</p>
    </div>`;
}

async function viewSettings() {
  const app = $('#app');
  if (!state.me) {
    app.innerHTML = requireLoginView('Sign in to manage your account settings.');
    wireInlineAuth();
    return;
  }
  const commonZones = ['UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney'];
  app.innerHTML = `
    <div class="page-head"><div><h1>Settings</h1><p>Account, display timezone and privacy controls.</p></div></div>
    <div class="grid cols-2">
      <div class="card">
        <h2>Account</h2>
        <div class="kv">
          <div><span>Email</span>${e(state.me.email)}</div>
          <div><span>Role</span>${e(state.me.role)}</div>
        </div>
        <form id="tz-form" style="margin-top:12px">
          <div class="field"><label for="tz-input">Display timezone (IANA name)</label>
            <input id="tz-input" list="tz-list" value="${e(state.me.timezone || 'UTC')}" />
            <datalist id="tz-list">${commonZones.map((z) => `<option value="${z}"></option>`).join('')}</datalist>
          </div>
          <button class="btn primary" type="submit">Save timezone</button>
        </form>
        <h3 style="margin-top:16px">Data export</h3>
        <p class="small muted">Download your prediction history as CSV.</p>
        <a class="btn small" href="/api/predictions/export.csv">Export my predictions (CSV)</a>
      </div>
      <div class="card">
        <h2>Privacy and account deletion</h2>
        <p class="small">Account deletion removes your login, sessions and uploaded datasets (rows are erased). Prediction records are immutable and are kept for audit and performance tracking, as described in the Privacy Policy.</p>
        <button class="btn danger" id="delete-account" type="button">Delete my account</button>
        <h3 style="margin-top:16px">Age confirmation</h3>
        <p class="small muted">Confirmed on ${e(fmtDate(state.me.age_confirmed_at || state.me.createdAt))}. Users must be 18 or older.</p>
        <h3 style="margin-top:12px">Legal</h3>
        <div class="row"><a href="#/legal/terms">Terms</a><a href="#/legal/privacy">Privacy</a><a href="#/legal/disclaimer">Disclaimer</a><a href="#/legal/responsible-use">Responsible use</a></div>
      </div>
    </div>`;
  $('#tz-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const res = await api('/api/settings', { method: 'PATCH', body: { timezone: $('#tz-input').value.trim() } });
      state.me = res.user;
      toast('Timezone saved.');
      renderRoute();
    } catch (err) {
      toast(err.message);
    }
  });
  $('#delete-account').addEventListener('click', async () => {
    if (!window.confirm('Delete your account and uploaded datasets? This cannot be undone.')) return;
    try {
      await api('/api/account', { method: 'DELETE' });
      state.me = null;
      renderAuthArea();
      toast('Account deleted.');
      location.hash = '#/overview';
    } catch (err) {
      toast(err.message);
    }
  });
}

async function viewAdmin() {
  const app = $('#app');
  if (!state.me) {
    app.innerHTML = requireLoginView('Sign in as an admin or auditor to view this page.');
    wireInlineAuth();
    return;
  }
  if (!['admin', 'auditor'].includes(state.me.role)) {
    app.innerHTML = '<div class="banner danger">You do not have permission to view this page.</div>';
    return;
  }
  if (!state.meta) state.meta = await api('/api/meta');
  const isAdmin = state.me.role === 'admin';
  let users = { users: [], roles: [] };
  if (isAdmin) users = await api('/api/admin/users');
  const { logs } = await api('/api/admin/audit');
  app.innerHTML = `
    <div class="page-head">
      <div><h1>Admin</h1><p>User roles, audit log, licence register and data ingestion.</p></div>
      ${['admin', 'data_steward'].includes(state.me.role) ? '<button class="btn" id="ingest-btn" type="button">Sync open data now</button>' : ''}
    </div>
    ${
      isAdmin
        ? `<div class="card"><h2>Users and roles</h2>
            <div class="table-wrap"><table><thead><tr><th>ID</th><th>Email</th><th>Role</th><th>Timezone</th><th>Age confirmed</th><th>Created</th><th>Change role</th></tr></thead><tbody>
              ${users.users
                .map(
                  (u) => `<tr><td>${u.id}</td><td>${e(u.email)}${u.deleted_at ? ' <span class="badge danger">deleted</span>' : ''}</td><td><span class="badge info">${e(u.role)}</span></td><td>${e(u.timezone)}</td><td>${e(fmtDate(u.age_confirmed_at, false))}</td><td>${e(fmtDate(u.created_at, false))}</td>
                    <td><div class="row" style="gap:4px"><select data-role-select="${u.id}" style="width:auto">${users.roles.map((r) => `<option value="${r}" ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select>
                      <button class="btn small" type="button" data-role-save="${u.id}">Save</button></div></td></tr>`,
                )
                .join('')}</tbody></table></div>
            <p class="muted small" style="margin-top:8px">Roles: user, analyst, data steward, ML engineer, admin, auditor. Every privileged action is written to the audit log. Two-person rule applies to model approval when more than one admin exists.</p>
          </div>`
        : ''
    }
    <div class="grid cols-2" style="margin-top:16px">
      <div class="card"><h2>Licence register</h2>
        ${state.meta.data.licences.map((l) => `<p class="small"><strong>${e(l.source)}</strong><br/><a href="${e(l.url)}" target="_blank" rel="noopener noreferrer">${e(l.url)}</a><br/>
          <span class="muted">Permitted uses:</span> ${e(l.permitted_uses)}<br/><span class="muted">Restrictions:</span> ${e(l.restrictions)}<br/><span class="muted">Attribution:</span> ${e(l.attribution)}</p>`).join('')}
      </div>
      <div class="card"><h2>Providers and freshness</h2>
        <div class="table-wrap"><table><thead><tr><th>Provider</th><th>Status</th><th>Last success</th><th class="num">Latency</th><th>Last error</th></tr></thead><tbody>
          ${state.meta.data.provider.map((p) => `<tr><td>${e(p.name)}</td><td><span class="badge ${p.status === 'ok' ? 'ok' : 'warn'}">${e(p.status)}</span></td><td>${e(fmtDate(p.last_success_at))}</td><td class="num">${p.latency_ms ?? '-'} ms</td><td>${e(p.last_error || '-')}</td></tr>`).join('')}
        </tbody></table></div>
        <p class="muted small" style="margin-top:8px">Live data: ${e(state.meta.data.liveData)}</p>
      </div>
    </div>
    <div class="card" style="margin-top:16px"><h2>Audit log (latest 100)</h2>
      <div class="table-wrap"><table><thead><tr><th>ID</th><th>Time</th><th>User</th><th>Action</th><th>Resource</th><th>Details</th><th>IP</th></tr></thead><tbody>
        ${logs.map((l) => `<tr><td>${l.id}</td><td>${e(fmtDate(l.created_at))}</td><td>${e(l.email || 'system/guest')}</td><td class="mono small">${e(l.action)}</td><td class="mono small">${e(l.resource || '')}</td><td class="small">${e((l.details || '').slice(0, 180))}</td><td class="mono small">${e(l.ip || '')}</td></tr>`).join('')}
      </tbody></table></div>
    </div>`;
  $$('[data-role-save]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const id = btn.dataset.roleSave;
      const role = $(`[data-role-select="${id}"]`).value;
      try {
        await api(`/api/admin/users/${id}/role`, { method: 'POST', body: { role } });
        toast('Role updated.');
        viewAdmin();
      } catch (err) {
        toast(err.message);
      }
    }),
  );
  $('#ingest-btn')?.addEventListener('click', async (btn) => {
    const b = btn.target;
    b.disabled = true;
    try {
      const res = await api('/api/admin/ingest', { method: 'POST' });
      toast(`Ingestion complete: ${res.summary.eventsInserted} new events, ${res.summary.eventsSkipped} already present.`);
      state.meta = await api('/api/meta');
      viewAdmin();
    } catch (err) {
      toast(err.message);
      b.disabled = false;
    }
  });
}
