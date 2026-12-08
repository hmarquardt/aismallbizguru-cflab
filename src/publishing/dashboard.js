// CFLab — Publishing Operations Console page (/publishing).
//
// Plain JavaScript module (no bundler, no framework, no CDN) matching CFLab's
// UI Engineering Standard (`docs/UI-ENGINEERING-STANDARD.md`).
// Empty-shell security boundary: zero private hostnames, repo names, emails, or
// registry entries appear in the static HTML. All data loads dynamically from
// authenticated `/api/admin/publishing/*` routes using the human admin session.

// Shared CFLab inline flask favicon (byte-identical to src/ui.ts & src/console/page.js).
const FAVICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#F38020" d="M12.5 5v7.5L6.6 24.2A2.6 2.6 0 0 0 9 28h14a2.6 2.6 0 0 0 2.4-3.8L19.5 12.5V5z"/><path fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M11.4 23.4h2.3m7.9-.9 2.2-2.2"/><circle cx="16" cy="23.4" r="3" fill="#FFFFFF"/><circle cx="21.4" cy="20.3" r="1.5" fill="#FFFFFF"/></svg>';
const PUB_FAVICON = '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,'
  + encodeURIComponent(FAVICON_SVG).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/'/g, '%27') + '">';

const PUB_STYLE = `
:root{
  color-scheme:light;
  --bg:#f5f6f8;
  --surface:#ffffff;
  --surface-subtle:#f9fafb;
  --surface-hover:#f3f5f8;
  --text:#101828;
  --text-secondary:#344054;
  --muted:#667085;
  --border:#e4e7ec;
  --border-strong:#d0d5dd;
  --accent:#2563eb;
  --accent-hover:#1d4ed8;
  --accent-soft:#eff4ff;
  --accent-border:#c7d7fe;
  --success:#067647;
  --success-dot:#12b76a;
  --success-soft:#ecfdf3;
  --success-border:#abefc6;
  --warning:#b54708;
  --warning-dot:#f79009;
  --warning-soft:#fffaeb;
  --warning-border:#fedf89;
  --danger:#b42318;
  --danger-dot:#f04438;
  --danger-soft:#fef3f2;
  --danger-border:#fecdca;
  --neutral-dot:#98a2b3;
  --radius:8px;
  --radius-sm:6px;
  --shadow:0 1px 2px rgba(16,24,40,.04);
  --shadow-drawer:-8px 0 28px rgba(16,24,40,.14);
}
*{box-sizing:border-box}
[hidden]{display:none !important}
html,body{margin:0;padding:0;max-width:100%;overflow-x:clip}
body{background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.45;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
h1{font-size:20px;line-height:1.25;margin:0;font-weight:650;letter-spacing:-.01em}
h2{font-size:15px;line-height:1.3;margin:0;font-weight:600;color:var(--text)}
h3{font-size:13px;line-height:1.35;margin:0 0 8px;font-weight:600;color:var(--text)}
p{margin:0 0 8px}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
code{background:var(--surface-subtle);border:1px solid var(--border);border-radius:4px;padding:1px 5px;word-break:break-all}
pre{background:var(--surface-subtle);border:1px solid var(--border);border-radius:6px;padding:10px;overflow-x:auto;margin:6px 0 0;white-space:pre-wrap;word-break:break-word}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.skip{position:absolute;left:-999px;top:0;background:var(--surface);padding:8px 12px;border:1px solid var(--border-strong);border-radius:6px;z-index:50}
.skip:focus{left:12px;top:12px}
.muted{color:var(--muted)}
.num{font-variant-numeric:tabular-nums}
.lede{color:var(--muted);font-size:13px;margin:3px 0 0}
.hint{font-size:12px;color:var(--muted);margin:3px 0 0;line-height:1.45}

/* Header & Navigation */
.app-header{background:var(--surface);border-bottom:1px solid var(--border)}
.app-header-inner{max-width:1360px;margin:0 auto;padding:10px 24px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.brand{font-weight:700;font-size:15px;color:var(--text);letter-spacing:-.01em}
.nav{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.nav a,.nav button.link{color:var(--muted);font-size:13.5px;background:none;border:none;padding:2px 0;font:inherit;cursor:pointer;white-space:nowrap}
.nav a:hover,.nav button.link:hover{color:var(--text);text-decoration:underline}
.nav a.active{color:var(--accent-hover);font-weight:600}
.nav-user{font-size:13px;color:var(--muted);padding-right:8px;border-right:1px solid var(--border)}

/* Tabs */
.tabs{background:var(--surface);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:15}
.tabs-inner{max-width:1360px;margin:0 auto;padding:0 24px;display:flex;gap:4px;overflow-x:auto;scrollbar-width:none}
.tabs-inner::-webkit-scrollbar{display:none}
.tab{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:13.5px;font-weight:500;padding:11px 12px;border:none;border-bottom:2px solid transparent;background:transparent;color:var(--muted);cursor:pointer;white-space:nowrap}
.tab:hover{color:var(--text)}
.tab[aria-selected=true]{color:var(--accent-hover);border-bottom-color:var(--accent);font-weight:600}
.tab-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;background:var(--surface-subtle);border:1px solid var(--border);color:var(--muted)}
.tab-count:empty{display:none}

/* Layout */
.container{max-width:1360px;margin:0 auto;padding:20px 24px 64px}
.page-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:16px}
.panel{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow);padding:16px;margin-bottom:16px}
.panel-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.panel-head p{margin:2px 0 0;font-size:12.5px;color:var(--muted)}

/* KPI Grid & Cards */
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:16px}
.kpi{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:12px 14px;box-shadow:var(--shadow)}
.kpi-label{font-size:11.5px;font-weight:600;text-transform:uppercase;letter-spacing:.03em;color:var(--muted)}
.kpi-val{font-size:24px;font-weight:650;font-variant-numeric:tabular-nums;margin-top:2px;line-height:1.2}
.kpi-sub{font-size:12px;color:var(--muted);margin-top:3px;font-variant-numeric:tabular-nums}
.two-col{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-bottom:16px}
.three-col{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-bottom:16px}

/* Status pills (dot + text, never color alone) */
.status{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600;line-height:1.5;border:1px solid var(--border);background:var(--surface-subtle);color:var(--text-secondary);white-space:nowrap}
.dot{width:7px;height:7px;border-radius:50%;background:var(--neutral-dot);flex:none}
.status-healthy{background:var(--success-soft);border-color:var(--success-border);color:var(--success)}
.status-healthy .dot{background:var(--success-dot)}
.status-stale{background:var(--warning-soft);border-color:var(--warning-border);color:var(--warning)}
.status-stale .dot{background:var(--warning-dot)}
.status-failed{background:var(--danger-soft);border-color:var(--danger-border);color:var(--danger)}
.status-failed .dot{background:var(--danger-dot)}
.status-unknown{background:var(--surface-subtle);border-color:var(--border-strong);color:var(--text-secondary)}
.status-not_applicable{background:var(--surface-subtle);border-color:var(--border);color:var(--muted)}
.pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:500;border:1px solid var(--border);background:var(--surface-subtle);color:var(--text-secondary);white-space:nowrap}
.pill-accent{background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-hover)}

/* Controls & Forms */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 12px;font:inherit;font-size:13px;font-weight:600;line-height:1.2;border-radius:6px;border:1px solid transparent;cursor:pointer;background:var(--surface);color:var(--text);white-space:nowrap}
.btn:disabled{opacity:.55;cursor:not-allowed}
.btn-primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn-primary:hover:not(:disabled){background:var(--accent-hover)}
.btn-secondary{background:var(--surface);border-color:var(--border-strong);color:var(--text)}
.btn-secondary:hover:not(:disabled){background:var(--surface-subtle)}
.btn-small{padding:5px 9px;font-size:12px}
.btn-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.toolbar{display:grid;grid-template-columns:minmax(200px,1.5fr) repeat(4,minmax(130px,1fr));gap:10px;margin-bottom:12px}
input[type=search],input[type=text],select,textarea{width:100%;padding:7px 10px;font:inherit;font-size:13.5px;color:var(--text);background:var(--surface);border:1px solid var(--border-strong);border-radius:6px}
textarea{min-height:110px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;resize:vertical}
label{display:block;font-size:12.5px;font-weight:600;margin-bottom:4px;color:var(--text-secondary)}
.field{margin-bottom:10px}
.msg{font-size:13px;margin:8px 0 0;padding:8px 10px;border-radius:6px;border:1px solid var(--border);background:var(--surface-subtle);color:var(--text-secondary)}
.msg:empty{display:none}
.msg-ok{background:var(--success-soft);border-color:var(--success-border);color:var(--success)}
.msg-error{background:var(--danger-soft);border-color:var(--danger-border);color:var(--danger)}
.msg-info{background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-hover)}

/* Compact Operational Table (6 columns, 48-72px target row height, 0px overflow >= 1024px) */
.table-wrap{width:100%;overflow-x:auto}
.table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:13px}
.table th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted);font-weight:600;padding:8px;border-bottom:1px solid var(--border);white-space:nowrap}
.table td{padding:8px;border-bottom:1px solid var(--border);vertical-align:middle;overflow:hidden;text-overflow:ellipsis}
.table tbody tr.clickable{cursor:pointer}
.table tbody tr.clickable:hover{background:var(--surface-hover)}
.table tbody tr:last-child td{border-bottom:none}
.cell-primary{font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}
.cell-sub{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block;margin-top:1px}
.col-dest{width:21%}
.col-cat{width:16%}
.col-host{width:16%}
.col-cad{width:13%}
.col-obs{width:17%}
.col-stat{width:17%}

/* Mobile Stacked Cards (<= 768px) */
.cards-mobile{display:none}
.m-card{border:1px solid var(--border);border-radius:var(--radius);padding:11px 12px;background:var(--surface);margin-bottom:10px;cursor:pointer}
.m-card:hover{background:var(--surface-hover)}
.m-card-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px}
.m-card-title{font-weight:600;font-size:14px;color:var(--text);line-height:1.3}
.m-card-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 10px;font-size:12px;color:var(--muted)}
.m-card-meta span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* Routing Cards */
.route-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}
.route-card{border:1px solid var(--border);border-radius:var(--radius);padding:14px;background:var(--surface);display:flex;flex-direction:column;gap:8px}
.route-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.route-tags{display:flex;flex-wrap:wrap;gap:5px}

/* Accessible Slide-over Detail Drawer */
.drawer-backdrop{position:fixed;inset:0;background:rgba(16,24,40,.35);z-index:40}
.drawer{position:fixed;top:0;right:0;bottom:0;width:min(600px,100vw);background:var(--surface);border-left:1px solid var(--border);box-shadow:var(--shadow-drawer);z-index:45;display:flex;flex-direction:column}
.drawer-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:16px 18px;border-bottom:1px solid var(--border)}
.drawer-body{flex:1;overflow-y:auto;padding:16px 18px 28px}
.detail-sec{margin-bottom:16px;padding-bottom:14px;border-bottom:1px solid var(--border)}
.detail-sec:last-child{border-bottom:none;margin-bottom:0}
.kv-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px;font-size:13px}
.kv-k{font-size:11px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted);font-weight:600}
.kv-v{color:var(--text);word-break:break-word;margin-top:2px}
.list-clean{margin:4px 0 0;padding-left:18px;font-size:13px;color:var(--text-secondary)}
.list-clean li{margin-bottom:4px}

/* Responsive Breakpoints (7-viewport matrix) */
@media (max-width:1100px){
  .toolbar{grid-template-columns:repeat(2,minmax(0,1fr))}
  .three-col{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (max-width:768px){
  .app-header-inner,.tabs-inner,.container{padding-left:14px;padding-right:14px}
  .two-col,.three-col,.toolbar,.kv-grid{grid-template-columns:1fr}
  .desktop-table{display:none}
  .cards-mobile{display:block}
  .route-grid{grid-template-columns:1fr}
  .kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}
`;

const PUB_BODY = `
<a class="skip" href="#main">Skip to content</a>
<header class="app-header">
  <div class="app-header-inner">
    <a class="brand" href="/">CFLab operations</a>
    <nav class="nav" aria-label="CFLab navigation">
      <span class="nav-user" id="who">Checking session…</span>
      <a href="/">Control Center</a>
      <a href="/publishing" class="active" aria-current="page">Publishing</a>
      <a href="/tls-readiness">TLS &amp; Cryptographic Readiness</a>
      <a href="/bitcoin-signals">Bitcoin Signals</a>
      <a href="/admin/users">Users</a>
      <a href="/account">Account</a>
      <button type="button" class="link" id="logout">Sign out</button>
    </nav>
  </div>
</header>
<div class="tabs" role="tablist" aria-label="Publishing Console sections">
  <div class="tabs-inner">
    <button class="tab" role="tab" id="tabbtn-overview" aria-controls="tab-overview" aria-selected="true" data-tab="overview">Overview</button>
    <button class="tab" role="tab" id="tabbtn-destinations" aria-controls="tab-destinations" aria-selected="false" data-tab="destinations">Destinations <span class="tab-count" id="count-dest"></span></button>
    <button class="tab" role="tab" id="tabbtn-routing" aria-controls="tab-routing" aria-selected="false" data-tab="routing">Where to Publish</button>
    <button class="tab" role="tab" id="tabbtn-monitoring" aria-controls="tab-monitoring" aria-selected="false" data-tab="monitoring">Monitoring &amp; Snapshots</button>
  </div>
</div>
<main id="main" class="container">
  <div class="page-head">
    <div>
      <h1>Publishing Operations Console</h1>
      <p class="lede">Authoritative destination registry, routing reference, and read-only operational health. Coordination only — never publishes or posts automatically.</p>
    </div>
    <div class="btn-row">
      <button type="button" class="btn btn-primary" id="btn-run-monitor" disabled>Run read-only check</button>
      <button type="button" class="btn btn-secondary" id="btn-refresh">Refresh</button>
    </div>
  </div>
  <div id="global-msg" class="msg" role="status" aria-live="polite"></div>

  <section id="tab-overview" role="tabpanel" aria-labelledby="tabbtn-overview">
    <div id="overview-body"><p class="muted">Loading publishing overview…</p></div>
  </section>

  <section id="tab-destinations" role="tabpanel" aria-labelledby="tabbtn-destinations" hidden>
    <div class="panel">
      <div class="panel-head">
        <div>
          <h2>Destination inventory</h2>
          <p id="dest-caption">Search and filter destinations; select any row for full workflow, approvals, history, and verification evidence.</p>
        </div>
      </div>
      <div class="toolbar">
        <div>
          <label for="f-q">Search</label>
          <input type="search" id="f-q" placeholder="Name, brand, host, repo, tag…">
        </div>
        <div>
          <label for="f-class">Classification</label>
          <select id="f-class"><option value="">All classifications</option></select>
        </div>
        <div>
          <label for="f-brand">Brand</label>
          <select id="f-brand"><option value="">All brands</option></select>
        </div>
        <div>
          <label for="f-status">Observation state</label>
          <select id="f-status">
            <option value="">All states</option>
            <option value="healthy">Healthy</option>
            <option value="stale">Stale</option>
            <option value="failed">Failed</option>
            <option value="unknown">Unknown</option>
            <option value="not_applicable">Not applicable</option>
          </select>
        </div>
        <div>
          <label for="f-cadence">Cadence</label>
          <select id="f-cadence">
            <option value="">All cadences</option>
            <option value="scheduled">Scheduled</option>
            <option value="continuous">Continuous</option>
            <option value="on_demand">On demand</option>
            <option value="none">None</option>
            <option value="unverified">Unverified</option>
          </select>
        </div>
      </div>
      <div class="table-wrap desktop-table">
        <table class="table" aria-label="Publishing destinations">
          <thead>
            <tr>
              <th scope="col" class="col-dest">Destination</th>
              <th scope="col" class="col-cat">Classification</th>
              <th scope="col" class="col-host">Host &amp; Repo</th>
              <th scope="col" class="col-cad">Cadence</th>
              <th scope="col" class="col-obs">Latest Pub / Deploy</th>
              <th scope="col" class="col-stat">Health / Analytics</th>
            </tr>
          </thead>
          <tbody id="dest-tbody"><tr><td colspan="6" class="muted">Loading destinations…</td></tr></tbody>
        </table>
      </div>
      <div class="cards-mobile" id="dest-mobile" aria-label="Publishing destinations mobile list"></div>
    </div>
  </section>

  <section id="tab-routing" role="tabpanel" aria-labelledby="tabbtn-routing" hidden>
    <div class="panel">
      <div class="panel-head">
        <div>
          <h2>Where should I publish this?</h2>
          <p>Advisory routing guide backed by the active reviewed registry snapshot. Never publishes or posts automatically.</p>
        </div>
      </div>
      <div class="toolbar" style="grid-template-columns:minmax(220px,2fr) minmax(180px,1fr)">
        <div>
          <label for="r-q">Describe topic, format, or audience</label>
          <input type="search" id="r-q" placeholder="e.g. engineering essay, calculator, astronomy, weekly, music…">
        </div>
        <div>
          <label for="r-cat">Category</label>
          <select id="r-cat">
            <option value="">All active categories</option>
            <option value="editorial_publication">Editorial publication</option>
            <option value="research_publication">Research publication</option>
            <option value="artifact_library">Artifact library</option>
            <option value="application">Application</option>
            <option value="social_channel">Social channel</option>
            <option value="media_channel">Media channel</option>
          </select>
        </div>
      </div>
      <div id="routing-body"><p class="muted">Loading routing guide…</p></div>
    </div>
  </section>

  <section id="tab-monitoring" role="tabpanel" aria-labelledby="tabbtn-monitoring" hidden>
    <div id="monitoring-body"><p class="muted">Loading monitoring runs and snapshots…</p></div>
  </section>
</main>

<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
<aside id="detail-drawer" class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" hidden>
  <div class="drawer-head">
    <div>
      <h2 id="drawer-title">Destination detail</h2>
      <p id="drawer-sub" class="hint"></p>
    </div>
    <button type="button" class="btn btn-secondary btn-small" id="drawer-close" aria-label="Close detail drawer">Close</button>
  </div>
  <div id="drawer-body" class="drawer-body"></div>
</aside>
`;

export const PUBLISHING_SCRIPT = `(function(){
  'use strict';
  var TOKEN_KEY = 'cflab_session';
  var token = sessionStorage.getItem(TOKEN_KEY);
  if (!token) {
    location.replace('/admin/login?next=' + encodeURIComponent('/publishing'));
    return;
  }

  var state = {
    tab: 'overview',
    overview: null,
    destinations: null,
    routing: null,
    runs: null,
    snapshots: null,
    drawerTrigger: null
  };

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHref(url) {
    if (typeof url !== 'string') return null;
    try {
      var parsed = new URL(url);
      return parsed.protocol === 'https:' ? parsed.toString() : null;
    } catch (e) {
      return null;
    }
  }

  function shortDate(iso) {
    if (!iso) return '—';
    return String(iso).slice(0, 10);
  }

  function shortDateTime(iso) {
    if (!iso) return '—';
    return String(iso).replace('T', ' ').slice(0, 16) + 'Z';
  }

  function shortHost(url) {
    if (!url) return '—';
    try {
      var u = new URL(url);
      return u.host + (u.pathname && u.pathname !== '/' ? u.pathname : '');
    } catch (e) {
      return url;
    }
  }

  function shortClass(cls) {
    var map = {
      'Active editorial publication': 'Editorial',
      'Active research publication': 'Research',
      'Active artifact library': 'Artifact library',
      'Active application': 'Application',
      'Social distribution channel': 'Social / Media',
      'Internal infrastructure': 'Infrastructure',
      'Development or preview environment': 'Preview',
      'Dormant project': 'Dormant',
      'Retired property': 'Retired',
      'Unverified candidate': 'Candidate'
    };
    return map[cls] || cls;
  }

  function statusBadge(st) {
    var labels = {
      healthy: 'Healthy',
      stale: 'Stale',
      failed: 'Failed',
      unknown: 'Unknown',
      not_applicable: 'N/A'
    };
    var s = labels[st] ? st : 'unknown';
    return '<span class="status status-' + s + '"><span class="dot" aria-hidden="true"></span>' + labels[s] + '</span>';
  }

  function setMsg(text, kind) {
    var el = document.getElementById('global-msg');
    if (!el) return;
    el.className = 'msg' + (kind ? ' msg-' + kind : '');
    el.textContent = text || '';
  }

  async function api(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ Authorization: 'Bearer ' + token }, opts.headers || {});
    if (opts.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    var res = await fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    if (res.status === 401) {
      sessionStorage.removeItem(TOKEN_KEY);
      location.replace('/admin/login?next=' + encodeURIComponent('/publishing'));
      throw new Error('unauthorized');
    }
    if (res.status === 403) {
      location.replace('/account');
      throw new Error('forbidden');
    }
    var txt = await res.text();
    var data = null;
    try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
    if (!res.ok) {
      var msg = (data && data.error && data.error.message) || ('Request failed (HTTP ' + res.status + ')');
      throw new Error(msg);
    }
    return data;
  }

  function renderOverview(data) {
    var el = document.getElementById('overview-body');
    var t = data.totals;
    var ph = data.publication_health;
    var dh = data.deployment_health;
    var snap = data.active_snapshot;
    var rev = data.outstanding_editorial_reviews;
    var ana = data.analytics_coverage;

    var btnRun = document.getElementById('btn-run-monitor');
    if (btnRun) btnRun.disabled = !snap;
    var cnt = document.getElementById('count-dest');
    if (cnt) cnt.textContent = t.total_destinations ? String(t.total_destinations) : '';

    var html = '';
    if (!snap) {
      html += '<div class="panel"><div class="panel-head"><div><h2>No reviewed registry snapshot loaded</h2><p>Ingest a validated <code>publishing-registry.json</code> snapshot from the private registry repository via the Monitoring &amp; Snapshots tab or CLI sync tool.</p></div></div>'
        + '<p class="hint">Because the CFLab repository is public, private registry entries are never embedded in static HTML or committed migrations. Snapshots are stored strictly inside authenticated D1 with SHA-256 provenance.</p></div>';
    }

    html += '<div class="kpi-grid">'
      + '<div class="kpi"><div class="kpi-label">Registered</div><div class="kpi-val">' + esc(t.total_destinations) + '</div><div class="kpi-sub">Total destinations</div></div>'
      + '<div class="kpi"><div class="kpi-label">Editorial</div><div class="kpi-val">' + esc(t.active_editorial) + '</div><div class="kpi-sub">Active publications</div></div>'
      + '<div class="kpi"><div class="kpi-label">Research</div><div class="kpi-val">' + esc(t.active_research) + '</div><div class="kpi-sub">Observatories &amp; data</div></div>'
      + '<div class="kpi"><div class="kpi-label">Artifact Libraries</div><div class="kpi-val">' + esc(t.active_artifact_library) + '</div><div class="kpi-sub">Curated tool catalogs</div></div>'
      + '<div class="kpi"><div class="kpi-label">Applications</div><div class="kpi-val">' + esc(t.active_applications) + '</div><div class="kpi-sub">Web apps &amp; studio sites</div></div>'
      + '<div class="kpi"><div class="kpi-label">Social &amp; Media</div><div class="kpi-val">' + esc(t.social_channels) + '</div><div class="kpi-sub">Manual-only channels</div></div>'
      + '<div class="kpi"><div class="kpi-label">Unverified</div><div class="kpi-val">' + esc(t.unverified_destinations) + '</div><div class="kpi-sub">Explicit unknowns</div></div>'
      + '</div>';

    html += '<div class="three-col">'
      + '<div class="panel"><div class="panel-head"><div><h2>Publication health</h2><p>Denominator: ' + esc(ph.denominator) + ' destination(s)</p></div></div>'
      + '<div class="kv-grid">'
      + '<div><div class="kv-k">Healthy</div><div class="kv-v num">' + esc(ph.healthy) + ' / ' + esc(ph.denominator) + '</div></div>'
      + '<div><div class="kv-k">Stale</div><div class="kv-v num">' + esc(ph.stale) + '</div></div>'
      + '<div><div class="kv-k">Failed</div><div class="kv-v num">' + esc(ph.failed) + '</div></div>'
      + '<div><div class="kv-k">Unknown / N/A</div><div class="kv-v num">' + esc(ph.unknown) + ' unknown · ' + esc(ph.not_applicable) + ' N/A</div></div>'
      + '</div></div>'

      + '<div class="panel"><div class="panel-head"><div><h2>Deployment health</h2><p>Separate from editorial publications</p></div></div>'
      + '<div class="kv-grid">'
      + '<div><div class="kv-k">Observed</div><div class="kv-v num">' + esc(dh.observed) + ' (' + esc(dh.with_revision) + ' with rev)</div></div>'
      + '<div><div class="kv-k">Failed</div><div class="kv-v num">' + esc(dh.failed) + '</div></div>'
      + '<div><div class="kv-k">Unknown</div><div class="kv-v num">' + esc(dh.unknown) + '</div></div>'
      + '<div><div class="kv-k">Not applicable</div><div class="kv-v num">' + esc(dh.not_applicable) + '</div></div>'
      + '</div></div>'

      + '<div class="panel"><div class="panel-head"><div><h2>Editorial reviews &amp; analytics</h2><p>Honest observability boundaries</p></div></div>'
      + '<div class="kv-grid">'
      + '<div><div class="kv-k">Outstanding reviews</div><div class="kv-v num">' + (rev.total_outstanding === null ? 'Unobservable (' + esc(rev.unknown_destinations) + ' unknown)' : esc(rev.total_outstanding)) + '</div></div>'
      + '<div><div class="kv-k">Analytics sites</div><div class="kv-v num">' + esc(ana.registered) + ' registered (' + esc(ana.verified_live) + ' verified live)</div></div>'
      + '</div><p class="hint" style="margin-top:8px">' + esc(rev.note) + '</p></div>'
      + '</div>';

    html += '<div class="two-col">'
      + '<div class="panel"><div class="panel-head"><div><h2>Active registry snapshot</h2><p>Single source of truth with content digest</p></div></div>';
    if (snap) {
      html += '<div class="kv-grid">'
        + '<div><div class="kv-k">Revision</div><div class="kv-v num">' + esc(snap.registry_revision) + ' (schema v' + esc(snap.schema_version) + ')</div></div>'
        + '<div><div class="kv-k">Source</div><div class="kv-v"><code>' + esc(snap.source_repo) + '@' + esc(snap.source_branch) + '</code></div></div>'
        + '<div><div class="kv-k">Commit</div><div class="kv-v"><code>' + esc(snap.source_commit.slice(0, 12)) + '</code></div></div>'
        + '<div><div class="kv-k">SHA-256</div><div class="kv-v"><code title="' + esc(snap.content_sha256) + '">' + esc(snap.content_sha256.slice(0, 16)) + '…</code></div></div>'
        + '<div><div class="kv-k">Ingested</div><div class="kv-v num">' + esc(shortDateTime(snap.ingested_at)) + '</div></div>'
        + '<div><div class="kv-k">Ingested by</div><div class="kv-v">' + esc(snap.ingested_by) + '</div></div>'
        + '</div>';
    } else {
      html += '<p class="muted">None loaded yet.</p>';
    }
    html += '</div>';

    html += '<div class="panel"><div class="panel-head"><div><h2>Latest read-only monitoring run</h2><p>Allowlisted endpoints only · Notifications disabled</p></div></div>';
    if (data.last_run) {
      var r = data.last_run;
      html += '<div class="kv-grid">'
        + '<div><div class="kv-k">Status</div><div class="kv-v">' + esc(r.status) + ' (' + esc(r.trigger) + ')</div></div>'
        + '<div><div class="kv-k">Started</div><div class="kv-v num">' + esc(shortDateTime(r.started_at)) + '</div></div>'
        + '<div><div class="kv-k">Probed</div><div class="kv-v num">' + esc(r.targets_probed) + ' / ' + esc(r.targets_total) + '</div></div>'
        + '<div><div class="kv-k">Outcomes</div><div class="kv-v num">' + esc(r.targets_healthy) + ' ok · ' + esc(r.targets_stale) + ' stale · ' + esc(r.targets_failed) + ' fail · ' + esc(r.targets_unknown) + ' unk · ' + esc(r.targets_not_applicable) + ' N/A</div></div>'
        + '</div>';
    } else {
      html += '<p class="muted">No monitoring run recorded yet. Click “Run read-only check” to probe declared public endpoints.</p>';
    }
    html += '</div></div>';

    el.innerHTML = html;
  }

  function populateFilters(avail) {
    var selC = document.getElementById('f-class');
    var selB = document.getElementById('f-brand');
    if (selC && selC.options.length <= 1 && avail.classifications) {
      avail.classifications.forEach(function(c) {
        var o = document.createElement('option');
        o.value = c;
        o.textContent = c;
        selC.appendChild(o);
      });
    }
    if (selB && selB.options.length <= 1 && avail.brands) {
      avail.brands.forEach(function(b) {
        var o = document.createElement('option');
        o.value = b;
        o.textContent = b;
        selB.appendChild(o);
      });
    }
  }

  function renderDestinations(data) {
    populateFilters(data.filters_available || {});
    var cap = document.getElementById('dest-caption');
    if (cap) {
      cap.textContent = 'Showing ' + data.total_filtered + ' of ' + data.total_registered + ' registered destination(s). Select any entry for full authoring workflow, approvals, history, and verification evidence.';
    }

    var tbody = document.getElementById('dest-tbody');
    var mobile = document.getElementById('dest-mobile');
    if (!data.destinations.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">No destinations match the current filters.</td></tr>';
      mobile.innerHTML = '<p class="muted">No destinations match the current filters.</p>';
      return;
    }

    var rowsHtml = '';
    var cardsHtml = '';
    data.destinations.forEach(function(d) {
      var obs = d.observation;
      var pubLine = obs.latest_editorial_published_at
        ? 'Pub ' + shortDate(obs.latest_editorial_published_at)
        : (obs.latest_data_refresh_at ? 'Data ' + shortDate(obs.latest_data_refresh_at) : 'Pub —');
      var depLine = obs.latest_deployment_revision
        ? 'Rev ' + obs.latest_deployment_revision.slice(0, 7)
        : (obs.latest_deployment_at ? 'Dep ' + shortDate(obs.latest_deployment_at) : 'Dep —');
      var cadSub = obs.expected_next_publication_at
        ? 'Next ' + shortDate(obs.expected_next_publication_at)
        : (obs.expected_next_prep_at ? 'Prep ' + shortDate(obs.expected_next_prep_at) : (d.cadence_mode === 'on_demand' ? 'Quiet ok' : '—'));
      var anaLabel = d.analytics.status === 'registered'
        ? (d.analytics.verified_in_cflab_analytics === true ? 'CFLab ✓' : 'CFLab reg')
        : d.analytics.status;
      var hostText = shortHost(d.canonical_url);
      var repoText = d.repository ? d.repository.full_name.split('/').pop() : 'No repo';

      rowsHtml += '<tr class="clickable" tabindex="0" data-dest-id="' + esc(d.id) + '" aria-label="Inspect ' + esc(d.name) + '">'
        + '<td><span class="cell-primary" title="' + esc(d.name) + '">' + esc(d.name) + '</span><span class="cell-sub" title="' + esc(d.parent_brand) + '">' + esc(d.parent_brand) + '</span></td>'
        + '<td><span class="cell-primary" title="' + esc(d.classification) + '">' + esc(shortClass(d.classification)) + '</span><span class="cell-sub">' + esc(d.visibility) + ' · ' + esc(d.evidence_status) + '</span></td>'
        + '<td><span class="cell-primary" title="' + esc(d.canonical_url || 'None') + '">' + esc(hostText) + '</span><span class="cell-sub" title="' + esc(d.repository ? d.repository.full_name : 'None') + '">' + esc(repoText) + '</span></td>'
        + '<td><span class="cell-primary">' + esc(d.cadence_mode.replace('_', ' ')) + '</span><span class="cell-sub num">' + esc(cadSub) + '</span></td>'
        + '<td><span class="cell-primary num">' + esc(pubLine) + '</span><span class="cell-sub num">' + esc(depLine) + '</span></td>'
        + '<td>' + statusBadge(obs.status) + '<span class="cell-sub">' + esc(anaLabel) + '</span></td>'
        + '</tr>';

      cardsHtml += '<article class="m-card" tabindex="0" data-dest-id="' + esc(d.id) + '" aria-label="Inspect ' + esc(d.name) + '">'
        + '<div class="m-card-top"><div><div class="m-card-title">' + esc(d.name) + '</div><div class="hint">' + esc(d.parent_brand) + ' · ' + esc(shortClass(d.classification)) + '</div></div>' + statusBadge(obs.status) + '</div>'
        + '<div class="m-card-meta"><span>' + esc(hostText) + '</span><span class="num">' + esc(pubLine) + ' · ' + esc(depLine) + '</span><span>' + esc(d.cadence_mode.replace('_', ' ')) + '</span><span>Analytics: ' + esc(anaLabel) + '</span></div>'
        + '</article>';
    });
    tbody.innerHTML = rowsHtml;
    mobile.innerHTML = cardsHtml;
  }

  function renderDetailDrawer(detail) {
    var d = detail.destination;
    var s = detail.summary;
    var obs = detail.latest_observation;
    document.getElementById('drawer-title').textContent = d.name;
    document.getElementById('drawer-sub').textContent = d.parent_brand + ' · ' + d.classification + ' (' + d.id + ')';

    var canonLink = safeHref(d.canonical_url);
    var html = '<div class="detail-sec"><div class="btn-row" style="margin-bottom:10px">'
      + statusBadge(s.observation.status)
      + '<span class="pill">' + esc(d.visibility) + '</span>'
      + '<span class="pill">Evidence: ' + esc(d.evidence.status) + '</span>'
      + '<button type="button" class="btn btn-secondary btn-small" id="drawer-probe-btn">Probe this target</button>'
      + '</div>'
      + '<p>' + esc(d.purpose) + '</p>'
      + '<p class="hint"><strong>Routing guidance:</strong> ' + esc(d.routing_guidance) + '</p>'
      + '</div>';

    html += '<div class="detail-sec"><h3>Identity &amp; Hosting</h3><div class="kv-grid">'
      + '<div><div class="kv-k">Canonical URL</div><div class="kv-v">' + (canonLink ? '<a href="' + esc(canonLink) + '" target="_blank" rel="noopener noreferrer">' + esc(canonLink) + '</a>' : 'None') + '</div></div>'
      + '<div><div class="kv-k">Repository</div><div class="kv-v">' + (d.repository ? '<code>' + esc(d.repository.full_name) + '</code> (' + esc(d.repository.default_branch) + ', ' + esc(d.repository.visibility) + ')' : 'None') + '</div></div>'
      + '<div><div class="kv-k">Platform &amp; Target</div><div class="kv-v">' + esc(d.deployment_workflow.platform) + (d.deployment_workflow.target ? ' · <code>' + esc(d.deployment_workflow.target) + '</code>' : '') + '</div></div>'
      + '<div><div class="kv-k">Workflow &amp; Gate</div><div class="kv-v">' + (d.deployment_workflow.workflow_path ? '<code>' + esc(d.deployment_workflow.workflow_path) + '</code> — ' : '') + esc(d.deployment_workflow.gate) + '</div></div>'
      + '<div><div class="kv-k">Publishing cadence</div><div class="kv-v">' + esc(d.publishing_cadence.mode) + (d.publishing_cadence.schedule ? ' — ' + esc(d.publishing_cadence.schedule) : '') + '</div></div>'
      + '<div><div class="kv-k">Editorial prep cadence</div><div class="kv-v">' + esc(d.editorial_preparation_cadence.mode) + (d.editorial_preparation_cadence.schedule ? ' — ' + esc(d.editorial_preparation_cadence.schedule) : '') + '</div></div>'
      + '<div><div class="kv-k">Analytics</div><div class="kv-v">' + esc(d.analytics.status) + (d.analytics.site_id ? ' · <code>' + esc(d.analytics.site_id) + '</code>' : '') + (s.analytics.verified_in_cflab_analytics === true ? ' (verified live)' : '') + '</div></div>'
      + '<div><div class="kv-k">Approvals</div><div class="kv-v">' + esc(d.approval_requirements) + '</div></div>'
      + '</div></div>';

    html += '<div class="detail-sec"><h3>Authoring, Content Sources &amp; Validation</h3>'
      + '<p>' + esc(d.authoring_workflow) + '</p>'
      + '<p class="hint"><strong>Publishing mechanism:</strong> ' + esc(d.publishing_mechanism) + '</p>';
    if (d.content_source_paths.length) {
      html += '<p class="hint"><strong>Content sources:</strong> ' + d.content_source_paths.map(function(p) { return '<code>' + esc(p) + '</code>'; }).join(', ') + '</p>';
    }
    if (d.validation_commands.length) {
      html += '<pre>' + esc(d.validation_commands.join('\\n')) + '</pre>';
    }
    html += '</div>';

    html += '<div class="detail-sec"><h3>Latest Observation &amp; History</h3>';
    if (obs) {
      html += '<p>' + esc(obs.evidence_summary) + '</p>'
        + '<div class="kv-grid" style="margin-top:8px">'
        + '<div><div class="kv-k">Observed at</div><div class="kv-v num">' + esc(shortDateTime(obs.observed_at)) + '</div></div>'
        + '<div><div class="kv-k">Latest editorial pub</div><div class="kv-v num">' + esc(shortDateTime(obs.latest_editorial_published_at)) + '</div></div>'
        + '<div><div class="kv-k">Latest deployment rev</div><div class="kv-v">' + (obs.latest_deployment_revision ? '<code>' + esc(obs.latest_deployment_revision) + '</code>' : '—') + '</div></div>'
        + '<div><div class="kv-k">Latest data refresh</div><div class="kv-v num">' + esc(shortDateTime(obs.latest_data_refresh_at)) + '</div></div>'
        + '</div>';
    } else {
      html += '<p class="muted">No live observation recorded yet.</p>';
    }
    if (detail.publication_history.length) {
      html += '<h3 style="margin-top:12px">Publication history</h3><ul class="list-clean">';
      detail.publication_history.slice(0, 5).forEach(function(h) {
        html += '<li class="num">' + esc(shortDateTime(h.published_at || h.data_refresh_at)) + (h.title ? ' — ' + esc(h.title) : '') + ' <span class="muted">(' + esc(h.source_type) + ')</span></li>';
      });
      html += '</ul>';
    }
    if (detail.deployment_history.length) {
      html += '<h3 style="margin-top:12px">Deployment history</h3><ul class="list-clean">';
      detail.deployment_history.slice(0, 5).forEach(function(h) {
        html += '<li class="num">' + esc(shortDateTime(h.observed_at)) + ' — <code>' + esc(h.revision || 'observed') + '</code></li>';
      });
      html += '</ul>';
    }
    html += '</div>';

    html += '<div class="detail-sec"><h3>Distribution &amp; Documentation</h3>';
    if (detail.distribution_relationships.targets.length) {
      html += '<p class="hint"><strong>Social targets (manual only):</strong> ' + detail.distribution_relationships.targets.map(function(t) { return esc(t.name); }).join(', ') + '</p>';
    }
    if (detail.distribution_relationships.inbound_sources.length) {
      html += '<p class="hint"><strong>Distributes for:</strong> ' + detail.distribution_relationships.inbound_sources.map(function(t) { return esc(t.name); }).join(', ') + '</p>';
    }
    if (d.documentation_refs.length) {
      html += '<ul class="list-clean">';
      d.documentation_refs.forEach(function(ref) {
        var href = safeHref(ref.url);
        html += '<li>' + (href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(ref.title) + '</a>' : esc(ref.title)) + '</li>';
      });
      html += '</ul>';
    }
    if (d.evidence.notes) {
      html += '<p class="hint" style="margin-top:8px"><strong>Verification evidence:</strong> ' + esc(d.evidence.notes) + ' (' + esc(d.evidence.sources.join(', ')) + ')</p>';
    }
    html += '</div>';

    if (detail.known_limitations.length) {
      html += '<div class="detail-sec"><h3>Known limitations</h3><ul class="list-clean">';
      detail.known_limitations.forEach(function(l) { html += '<li>' + esc(l) + '</li>'; });
      html += '</ul></div>';
    }

    document.getElementById('drawer-body').innerHTML = html;
    var probeBtn = document.getElementById('drawer-probe-btn');
    if (probeBtn) {
      probeBtn.addEventListener('click', function() { runMonitor(d.id); });
    }
  }

  async function openDetail(destId, triggerEl) {
    state.drawerTrigger = triggerEl || document.activeElement;
    document.getElementById('drawer-backdrop').hidden = false;
    document.getElementById('detail-drawer').hidden = false;
    document.getElementById('drawer-title').textContent = 'Loading…';
    document.getElementById('drawer-sub').textContent = '';
    document.getElementById('drawer-body').innerHTML = '<p class="muted">Loading destination details…</p>';
    document.getElementById('drawer-close').focus();
    try {
      var detail = await api('/api/admin/publishing/destinations/' + encodeURIComponent(destId));
      renderDetailDrawer(detail);
    } catch (e) {
      document.getElementById('drawer-body').innerHTML = '<p class="msg msg-error">' + esc(e.message) + '</p>';
    }
  }

  function closeDrawer() {
    document.getElementById('drawer-backdrop').hidden = true;
    document.getElementById('detail-drawer').hidden = true;
    if (state.drawerTrigger && typeof state.drawerTrigger.focus === 'function') {
      state.drawerTrigger.focus();
    }
    state.drawerTrigger = null;
  }

  function renderRouting(data) {
    var el = document.getElementById('routing-body');
    var html = '<div class="msg msg-info" style="margin-bottom:12px">' + esc(data.advisory_notice) + '</div>';
    if (!data.matches.length) {
      html += '<p class="muted">No active publishing destinations matched your query.</p>';
    } else {
      html += '<div class="route-grid">';
      data.matches.forEach(function(m) {
        var href = safeHref(m.canonical_url);
        html += '<article class="route-card">'
          + '<div class="route-head"><div><h3>' + esc(m.name) + '</h3><div class="hint">' + esc(m.parent_brand) + ' · ' + esc(shortClass(m.classification)) + '</div></div>'
          + '<span class="pill pill-accent">' + esc(m.visibility) + '</span></div>'
          + '<p style="font-size:13px">' + esc(m.routing_guidance) + '</p>'
          + '<p class="hint"><strong>Workflow:</strong> ' + esc(m.authoring_workflow) + '</p>'
          + '<p class="hint"><strong>Approvals:</strong> ' + esc(m.approval_requirements) + '</p>'
          + (href ? '<p class="hint"><a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(shortHost(href)) + '</a></p>' : '')
          + '<div class="route-tags">' + m.tags.slice(0, 5).map(function(t) { return '<span class="pill">' + esc(t) + '</span>'; }).join('') + '</div>'
          + '</article>';
      });
      html += '</div>';
    }
    if (data.do_not_publish_destinations && data.do_not_publish_destinations.length) {
      html += '<div style="margin-top:16px"><h3>Non-publishing / excluded destinations (' + esc(data.do_not_publish_destinations.length) + ')</h3><p class="hint">'
        + data.do_not_publish_destinations.map(function(x) { return esc(x.name) + ' (' + esc(x.lifecycle_status) + ')'; }).join(' · ')
        + '</p></div>';
    }
    el.innerHTML = html;
  }

  function renderMonitoring(runsData, snapsData, overview) {
    var el = document.getElementById('monitoring-body');
    var settings = overview ? overview.settings : null;
    var html = '<div class="two-col">'
      + '<div class="panel"><div class="panel-head"><div><h2>Monitoring configuration</h2><p>Bounded read-only probing on allowlisted public URLs only</p></div></div>';
    if (settings) {
      html += '<div class="kv-grid">'
        + '<div><div class="kv-k">Daily cron monitoring</div><div class="kv-v">' + (settings.monitoring_enabled ? 'Enabled (06:41 UTC daily)' : 'Disabled (manual runs only)') + '</div></div>'
        + '<div><div class="kv-k">Notification delivery</div><div class="kv-v">Disabled by policy (Phase 4)</div></div>'
        + '<div><div class="kv-k">Concurrency / Timeout</div><div class="kv-v num">' + esc(settings.max_concurrency) + ' workers · ' + esc(settings.probe_timeout_ms) + 'ms</div></div>'
        + '<div><div class="kv-k">Max response size</div><div class="kv-v num">' + esc(Math.round(settings.max_response_bytes / 1024)) + ' KiB</div></div>'
        + '</div>'
        + '<div class="btn-row" style="margin-top:12px">'
        + '<button type="button" class="btn btn-secondary btn-small" id="btn-toggle-cron">' + (settings.monitoring_enabled ? 'Disable daily cron' : 'Enable daily cron') + '</button>'
        + '</div>';
    }
    html += '</div>'

      + '<div class="panel"><div class="panel-head"><div><h2>Import reviewed registry snapshot</h2><p>Validates schema v2, rejects secrets/dynamic fields, pins SHA-256 provenance (up to 256 KiB JSON)</p></div></div>'
      + '<form id="snap-form">'
      + '<div class="kv-grid">'
      + '<div class="field"><label for="s-repo">Source repository</label><input type="text" id="s-repo" placeholder="owner/repo" required></div>'
      + '<div class="field"><label for="s-branch">Branch</label><input type="text" id="s-branch" value="main" required></div>'
      + '</div>'
      + '<div class="field"><label for="s-commit">Commit SHA (or local)</label><input type="text" id="s-commit" value="local" required></div>'
      + '<div class="field"><label for="s-json">Validated publishing-registry.json</label><textarea id="s-json" placeholder="{ &quot;schema_version&quot;: 2, ... }" required></textarea></div>'
      + '<button type="submit" class="btn btn-primary btn-small">Validate &amp; ingest snapshot</button>'
      + '<div id="snap-msg" class="msg"></div>'
      + '</form></div></div>';

    html += '<div class="panel"><div class="panel-head"><div><h2>Recent monitoring runs</h2><p>Timestamped execution log</p></div></div>';
    if (runsData.runs.length) {
      html += '<div class="table-wrap"><table class="table" style="table-layout:auto"><thead><tr><th scope="col">Started</th><th scope="col">Trigger</th><th scope="col">Status</th><th scope="col">Probed</th><th scope="col">Healthy</th><th scope="col">Stale</th><th scope="col">Failed</th><th scope="col">Unknown</th><th scope="col">N/A</th></tr></thead><tbody>';
      runsData.runs.forEach(function(r) {
        html += '<tr><td class="num">' + esc(shortDateTime(r.started_at)) + '</td><td>' + esc(r.trigger) + '</td><td>' + esc(r.status) + '</td><td class="num">' + esc(r.targets_probed) + '/' + esc(r.targets_total) + '</td><td class="num">' + esc(r.targets_healthy) + '</td><td class="num">' + esc(r.targets_stale) + '</td><td class="num">' + esc(r.targets_failed) + '</td><td class="num">' + esc(r.targets_unknown) + '</td><td class="num">' + esc(r.targets_not_applicable) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    } else {
      html += '<p class="muted">No monitoring runs recorded yet.</p>';
    }
    html += '</div>';

    html += '<div class="panel"><div class="panel-head"><div><h2>Snapshot provenance history</h2><p>Reviewed snapshots ingested into D1</p></div></div>';
    if (snapsData.snapshots.length) {
      html += '<div class="table-wrap"><table class="table" style="table-layout:auto"><thead><tr><th scope="col">Active</th><th scope="col">Revision</th><th scope="col">Source</th><th scope="col">Commit</th><th scope="col">Destinations</th><th scope="col">SHA-256</th><th scope="col">Ingested</th></tr></thead><tbody>';
      snapsData.snapshots.forEach(function(s) {
        html += '<tr><td>' + (s.is_active ? '<span class="pill pill-accent">Active</span>' : '—') + '</td><td class="num">' + esc(s.registry_revision) + '</td><td><code>' + esc(s.source_repo) + '</code></td><td><code>' + esc(s.source_commit.slice(0, 12)) + '</code></td><td class="num">' + esc(s.destination_count) + '</td><td><code>' + esc(s.content_sha256.slice(0, 16)) + '…</code></td><td class="num">' + esc(shortDateTime(s.ingested_at)) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    } else {
      html += '<p class="muted">No registry snapshots ingested yet.</p>';
    }
    html += '</div>';

    el.innerHTML = html;

    var toggleBtn = document.getElementById('btn-toggle-cron');
    if (toggleBtn && settings) {
      toggleBtn.addEventListener('click', async function() {
        try {
          await api('/api/admin/publishing/settings', { method: 'PATCH', body: { monitoring_enabled: !settings.monitoring_enabled } });
          setMsg('Updated daily cron monitoring setting.', 'ok');
          await loadOverview();
          await loadMonitoring();
        } catch (e) {
          setMsg(e.message, 'error');
        }
      });
    }

    var form = document.getElementById('snap-form');
    if (form) {
      form.addEventListener('submit', async function(ev) {
        ev.preventDefault();
        var sm = document.getElementById('snap-msg');
        sm.className = 'msg msg-info';
        sm.textContent = 'Validating and ingesting snapshot…';
        try {
          var parsedDoc = JSON.parse(document.getElementById('s-json').value);
          var res = await api('/api/admin/publishing/snapshot', {
            method: 'POST',
            body: {
              source_repo: document.getElementById('s-repo').value.trim(),
              source_branch: document.getElementById('s-branch').value.trim(),
              source_commit: document.getElementById('s-commit').value.trim(),
              document: parsedDoc
            }
          });
          sm.className = 'msg msg-ok';
          sm.textContent = 'Ingested snapshot (' + res.snapshot.destination_count + ' destinations, sha256 ' + res.snapshot.content_sha256.slice(0, 12) + '…).';
          await loadOverview();
          await loadDestinations();
          await loadMonitoring();
        } catch (e) {
          sm.className = 'msg msg-error';
          sm.textContent = e.message;
        }
      });
    }
  }

  async function loadOverview() {
    var data = await api('/api/admin/publishing/overview');
    state.overview = data;
    document.getElementById('who').textContent = data.caller.email;
    renderOverview(data);
  }

  async function loadDestinations() {
    var params = new URLSearchParams();
    var q = document.getElementById('f-q').value.trim();
    var cls = document.getElementById('f-class').value;
    var brand = document.getElementById('f-brand').value;
    var st = document.getElementById('f-status').value;
    var cad = document.getElementById('f-cadence').value;
    if (q) params.set('q', q);
    if (cls) params.set('classification', cls);
    if (brand) params.set('brand', brand);
    if (st) params.set('status', st);
    if (cad) params.set('cadence_mode', cad);
    var qs = params.toString();
    var data = await api('/api/admin/publishing/destinations' + (qs ? '?' + qs : ''));
    state.destinations = data;
    renderDestinations(data);
  }

  async function loadRouting() {
    var params = new URLSearchParams();
    var q = document.getElementById('r-q').value.trim();
    var cat = document.getElementById('r-cat').value;
    if (q) params.set('q', q);
    if (cat) params.set('category', cat);
    var qs = params.toString();
    var data = await api('/api/admin/publishing/routing' + (qs ? '?' + qs : ''));
    state.routing = data;
    renderRouting(data);
  }

  async function loadMonitoring() {
    var results = await Promise.all([
      api('/api/admin/publishing/runs'),
      api('/api/admin/publishing/snapshots')
    ]);
    state.runs = results[0];
    state.snapshots = results[1];
    renderMonitoring(results[0], results[1], state.overview);
  }

  async function runMonitor(destId) {
    var btn = document.getElementById('btn-run-monitor');
    if (btn) btn.disabled = true;
    setMsg(destId ? 'Running bounded read-only probe for ' + destId + '…' : 'Running bounded read-only probe across allowlisted destinations…', 'info');
    try {
      var res = await api('/api/admin/publishing/monitor/run', {
        method: 'POST',
        body: destId ? { destination_id: destId } : {}
      });
      setMsg('Read-only check finished (' + res.run.status + '): ' + res.run.targets_healthy + ' healthy, ' + res.run.targets_stale + ' stale, ' + res.run.targets_failed + ' failed, ' + res.run.targets_unknown + ' unknown, ' + res.run.targets_not_applicable + ' not applicable (' + res.run.targets_probed + '/' + res.run.targets_total + ' probed).', 'ok');
      await loadOverview();
      if (state.destinations) await loadDestinations();
      if (state.runs) await loadMonitoring();
      if (destId && !document.getElementById('detail-drawer').hidden) {
        var detail = await api('/api/admin/publishing/destinations/' + encodeURIComponent(destId));
        renderDetailDrawer(detail);
      }
    } catch (e) {
      setMsg(e.message, 'error');
    } finally {
      if (btn && state.overview && state.overview.active_snapshot) btn.disabled = false;
    }
  }

  function selectTab(tab) {
    state.tab = tab;
    var tabs = document.querySelectorAll('.tab');
    tabs.forEach(function(b) {
      var active = b.getAttribute('data-tab') === tab;
      b.setAttribute('aria-selected', active ? 'true' : 'false');
      b.tabIndex = active ? 0 : -1;
    });
    ['overview', 'destinations', 'routing', 'monitoring'].forEach(function(name) {
      document.getElementById('tab-' + name).hidden = name !== tab;
    });
    if (tab === 'destinations' && !state.destinations) loadDestinations().catch(function(e) { setMsg(e.message, 'error'); });
    if (tab === 'routing' && !state.routing) loadRouting().catch(function(e) { setMsg(e.message, 'error'); });
    if (tab === 'monitoring' && !state.runs) loadMonitoring().catch(function(e) { setMsg(e.message, 'error'); });
  }

  var tabButtons = Array.prototype.slice.call(document.querySelectorAll('.tab'));
  tabButtons.forEach(function(btn, idx) {
    btn.addEventListener('click', function() { selectTab(btn.getAttribute('data-tab')); });
    btn.addEventListener('keydown', function(ev) {
      var next = null;
      if (ev.key === 'ArrowRight') next = (idx + 1) % tabButtons.length;
      else if (ev.key === 'ArrowLeft') next = (idx - 1 + tabButtons.length) % tabButtons.length;
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = tabButtons.length - 1;
      if (next !== null) {
        ev.preventDefault();
        tabButtons[next].focus();
        selectTab(tabButtons[next].getAttribute('data-tab'));
      }
    });
  });

  ['f-q', 'f-class', 'f-brand', 'f-status', 'f-cadence'].forEach(function(id) {
    var el = document.getElementById(id);
    el.addEventListener(id === 'f-q' ? 'input' : 'change', function() {
      loadDestinations().catch(function(e) { setMsg(e.message, 'error'); });
    });
  });

  ['r-q', 'r-cat'].forEach(function(id) {
    var el = document.getElementById(id);
    el.addEventListener(id === 'r-q' ? 'input' : 'change', function() {
      loadRouting().catch(function(e) { setMsg(e.message, 'error'); });
    });
  });

  function handleDestClick(ev) {
    var row = ev.target.closest('[data-dest-id]');
    if (!row) return;
    openDetail(row.getAttribute('data-dest-id'), row);
  }
  function handleDestKey(ev) {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    var row = ev.target.closest('[data-dest-id]');
    if (!row) return;
    ev.preventDefault();
    openDetail(row.getAttribute('data-dest-id'), row);
  }
  document.getElementById('dest-tbody').addEventListener('click', handleDestClick);
  document.getElementById('dest-tbody').addEventListener('keydown', handleDestKey);
  document.getElementById('dest-mobile').addEventListener('click', handleDestClick);
  document.getElementById('dest-mobile').addEventListener('keydown', handleDestKey);

  document.getElementById('drawer-close').addEventListener('click', closeDrawer);
  document.getElementById('drawer-backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function(ev) {
    if (ev.key === 'Escape' && !document.getElementById('detail-drawer').hidden) closeDrawer();
  });

  document.getElementById('btn-run-monitor').addEventListener('click', function() { runMonitor(null); });
  document.getElementById('btn-refresh').addEventListener('click', async function() {
    setMsg('');
    try {
      await loadOverview();
      if (state.tab === 'destinations') await loadDestinations();
      if (state.tab === 'routing') await loadRouting();
      if (state.tab === 'monitoring') await loadMonitoring();
    } catch (e) {
      setMsg(e.message, 'error');
    }
  });

  document.getElementById('logout').addEventListener('click', async function() {
    try { await fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) {}
    sessionStorage.removeItem(TOKEN_KEY);
    location.replace('/admin/login');
  });

  loadOverview().catch(function(e) {
    if (e.message !== 'unauthorized' && e.message !== 'forbidden') setMsg(e.message, 'error');
  });
})();`;

export function publishingPage() {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Publishing Operations — CFLab</title>'
    + PUB_FAVICON
    + '<style>' + PUB_STYLE + '</style></head><body>'
    + PUB_BODY
    + '<script>' + PUBLISHING_SCRIPT + '</script></body></html>';
}
