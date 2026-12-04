// CF Lab — TLS & Cryptographic Readiness Observatory dashboard page.
//
// Plain JavaScript module (no bundler, no framework, no CDN) matching CFLab's
// existing UI architecture (`src/console/page.js`, `src/bitcoin-signals/dashboard.js`).
// The shell contains no data; every figure is loaded from authenticated
// `/api/admin/tls/*` routes using the existing human administrator session token.

// Shared CFLab inline flask favicon (kept byte-identical to src/ui.ts & src/console/page.js).
const FAVICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#F38020" d="M12.5 5v7.5L6.6 24.2A2.6 2.6 0 0 0 9 28h14a2.6 2.6 0 0 0 2.4-3.8L19.5 12.5V5z"/><path fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M11.4 23.4h2.3m7.9-.9 2.2-2.2"/><circle cx="16" cy="23.4" r="3" fill="#FFFFFF"/><circle cx="21.4" cy="20.3" r="1.5" fill="#FFFFFF"/></svg>';
const TLS_FAVICON = '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,'
  + encodeURIComponent(FAVICON_SVG).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/'/g, '%27') + '">';

const TLS_STYLE = `
:root{color-scheme:light;--bg:#f6f7f9;--surface:#fff;--surface-muted:#f9fafb;--muted:#5f6b7a;--text:#1f2933;--border:#e4e7ec;--border-strong:#d0d5dd;--accent:#2563eb;--accent-hover:#1d4ed8;--accent-soft:#eff4ff;--success:#067647;--success-soft:#ecfdf3;--warning:#b54708;--warning-soft:#fffaeb;--danger:#b42318;--danger-soft:#fef3f2;--radius:8px;--shadow:0 1px 2px rgba(16,24,40,.05)}
*{box-sizing:border-box}html,body{margin:0;padding:0}body{background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
h1{font-size:22px;line-height:1.25;margin:0 0 4px;font-weight:650}h2{font-size:16px;margin:0 0 2px;font-weight:600}h3{font-size:14px;margin:0 0 8px;font-weight:600}p{margin:0 0 10px}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.skip{position:absolute;left:-999px;top:0;background:var(--surface);padding:8px 12px;border:1px solid var(--border-strong);border-radius:6px;z-index:10}.skip:focus{left:12px;top:12px}
.muted{color:var(--muted)}.lede{color:var(--muted);font-size:14px;margin:0}.hint{font-size:12.5px;color:var(--muted);margin:4px 0 0}
.app-header{background:var(--surface);border-bottom:1px solid var(--border)}
.app-header-inner{max-width:1280px;margin:0 auto;padding:10px 20px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.brand{font-weight:700;font-size:16px;color:var(--text)}
.nav{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.nav a,.nav button.link{color:var(--muted);font-size:14px;background:none;border:none;padding:0;font:inherit;cursor:pointer}
.nav a:hover,.nav button.link:hover{color:var(--text);text-decoration:underline}
.nav a.active{color:var(--accent-hover);font-weight:600}
.tabs{background:var(--surface);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:5}
.tabs-inner{max-width:1280px;margin:0 auto;padding:6px 20px;display:flex;gap:6px;overflow-x:auto}
.tab{font:inherit;font-size:13.5px;font-weight:600;padding:8px 12px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--muted);cursor:pointer;white-space:nowrap}
.tab[aria-selected=true]{background:var(--accent-soft);border-color:#c7d7fe;color:var(--accent-hover)}
.container{max-width:1280px;margin:0 auto;padding:24px 20px 64px}
.page-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:18px}
.panel{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow);padding:18px;margin-bottom:18px}
.panel-head{display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap;margin-bottom:12px}
.panel-head p{margin:0;color:var(--muted);font-size:13px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:14px;margin-bottom:18px}
.grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin-bottom:18px}
.card{border:1px solid var(--border);border-radius:var(--radius);padding:14px;background:var(--surface)}
.card-title{font-size:11.5px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.03em;margin-bottom:4px}
.value{font-size:22px;font-weight:650;font-variant-numeric:tabular-nums;word-break:break-word}
.sub{font-size:12.5px;color:var(--muted);margin-top:4px;font-variant-numeric:tabular-nums}
.badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;line-height:1.6;border:1px solid var(--border);background:var(--surface-muted);color:var(--muted);white-space:nowrap}
.badge-ok{background:var(--success-soft);border-color:#abefc6;color:var(--success)}
.badge-warn{background:var(--warning-soft);border-color:#fedf89;color:var(--warning)}
.badge-bad{background:var(--danger-soft);border-color:#fecdca;color:var(--danger)}
.badge-info{background:var(--accent-soft);border-color:#c7d7fe;color:var(--accent-hover)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:8px 12px;font:inherit;font-size:13px;font-weight:600;line-height:1.2;border-radius:6px;border:1px solid transparent;cursor:pointer;background:var(--surface);color:var(--text);white-space:nowrap}
.btn:disabled{opacity:.55;cursor:not-allowed}
.btn-primary{background:var(--accent);border-color:var(--accent);color:#fff}.btn-primary:hover:not(:disabled){background:var(--accent-hover)}
.btn-secondary{background:var(--surface);border-color:var(--border-strong);color:var(--text)}.btn-secondary:hover:not(:disabled){background:var(--surface-muted)}
.btn-small{padding:5px 9px;font-size:12px}
.btn-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:14px}
label{display:block;font-size:12px;font-weight:600;margin-bottom:4px;color:var(--text)}
input[type=search],input[type=text],input[type=email],input[type=number],input[type=date],select,textarea{width:100%;padding:8px 10px;font:inherit;font-size:13.5px;color:var(--text);background:var(--surface);border:1px solid var(--border-strong);border-radius:6px}
textarea{min-height:76px;resize:vertical}
.field{margin-bottom:12px}
.checkbox{display:flex;align-items:center;gap:8px;font-size:13.5px;font-weight:500}.checkbox input{width:auto}
.msg{font-size:13px;margin:10px 0}.msg:empty{display:none}
.msg-err{color:var(--danger);background:var(--danger-soft);border:1px solid #fecdca;padding:8px 10px;border-radius:6px}
.msg-ok{color:var(--success);background:var(--success-soft);border:1px solid #abefc6;padding:8px 10px;border-radius:6px}
.msg-info{color:var(--muted);background:var(--surface-muted);border:1px solid var(--border);padding:8px 10px;border-radius:6px}
.q-list{display:grid;gap:8px;margin-bottom:16px}
.q-item{border:1px solid var(--border);border-left:4px solid var(--accent);border-radius:6px;padding:10px 12px;background:var(--surface);font-size:13.5px}
.q-item.warn{border-left-color:#dc6803}.q-item.bad{border-left-color:var(--danger)}.q-item.ok{border-left-color:var(--success)}
.q-item strong{display:block;font-size:12.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.02em;margin-bottom:2px}
.table-wrap{overflow-x:auto}
.table{width:100%;min-width:860px;border-collapse:collapse;font-size:13px}
.table th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted);font-weight:600;padding:8px;border-bottom:1px solid var(--border);white-space:nowrap}
.table th button{background:none;border:none;padding:0;font:inherit;color:inherit;text-transform:inherit;letter-spacing:inherit;cursor:pointer}
.table td{padding:9px 8px;border-bottom:1px solid var(--border);vertical-align:top;word-break:break-word;font-variant-numeric:tabular-nums}
.table tbody tr:hover{background:var(--surface-muted)}
.table tbody tr:last-child td{border-bottom:none}
.host-btn{background:none;border:none;padding:0;color:var(--accent);font:inherit;font-weight:600;cursor:pointer;text-align:left}.host-btn:hover{text-decoration:underline}
.chain-card{border:1px solid var(--border);border-radius:6px;padding:10px 12px;margin-bottom:8px;background:var(--surface-muted)}
.chain-card.bad{border-color:#fecdca;background:var(--danger-soft)}
.timeline-item{border:1px solid var(--border);border-left:4px solid var(--accent);border-radius:6px;padding:12px 14px;margin-bottom:10px;background:var(--surface)}
.timeline-item.confirmed_deadline{border-left-color:var(--danger)}
.timeline-item.internal_target{border-left-color:#dc6803}
.timeline-item.provider_milestone{border-left-color:var(--accent)}
.intel-card{border:1px solid var(--border);border-radius:var(--radius);padding:14px;margin-bottom:12px;background:var(--surface)}
.chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.chip{display:inline-flex;align-items:center;border:1px solid var(--border);background:var(--surface-muted);border-radius:999px;padding:1px 8px;font-size:11.5px;color:var(--text)}
.chart-svg{width:100%;height:180px;display:block;border:1px solid var(--border);border-radius:6px;background:var(--surface-muted)}
pre.report-box{white-space:pre-wrap;word-break:break-word;background:var(--surface-muted);border:1px solid var(--border);border-radius:6px;padding:12px;max-height:360px;overflow:auto}
details.evidence{border:1px solid var(--border);border-radius:6px;padding:8px 10px;margin-top:8px;background:var(--surface)}
details.evidence>summary{cursor:pointer;font-size:12.5px;font-weight:600;color:var(--muted)}
@media (max-width:860px){
  .table{min-width:0}.table thead{display:none}.table,.table tbody,.table tr,.table td{display:block;width:100%}
  .table tr{border:1px solid var(--border);border-radius:var(--radius);padding:10px;margin-bottom:10px;background:var(--surface)}
  .table td{border:none;padding:3px 0}.table td::before{content:attr(data-label);display:block;font-size:10.5px;text-transform:uppercase;color:var(--muted);font-weight:600}
}
@media (max-width:640px){.container{padding:18px 14px 48px}.app-header-inner{padding:10px 14px}}
`;

const TLS_BODY = `
<a class="skip" href="#main">Skip to content</a>
<header class="app-header">
  <div class="app-header-inner">
    <a class="brand" href="/">CFLab</a>
    <nav class="nav" aria-label="Primary">
      <span class="muted" id="who">Checking session…</span>
      <a href="/">Operations</a>
      <a href="/tls-readiness" class="active" aria-current="page">TLS &amp; Cryptographic Readiness</a>
      <a href="/bitcoin-signals">Bitcoin Signals</a>
      <a href="/admin/users">Users</a>
      <a href="/account">Account</a>
      <button type="button" class="link" id="logout">Sign out</button>
    </nav>
  </div>
</header>
<div class="tabs" role="tablist" aria-label="Observatory sections">
  <div class="tabs-inner">
    <button class="tab" role="tab" id="tabbtn-overview" aria-controls="tab-overview" aria-selected="true" data-tab="overview">Executive Summary</button>
    <button class="tab" role="tab" id="tabbtn-endpoints" aria-controls="tab-endpoints" aria-selected="false" tabindex="-1" data-tab="endpoints">Endpoint Inventory</button>
    <button class="tab" role="tab" id="tabbtn-timeline" aria-controls="tab-timeline" aria-selected="false" tabindex="-1" data-tab="timeline">Migration Timeline &amp; Trends</button>
    <button class="tab" role="tab" id="tabbtn-intel" aria-controls="tab-intel" aria-selected="false" tabindex="-1" data-tab="intel">Provider Intelligence &amp; Policies</button>
    <button class="tab" role="tab" id="tabbtn-settings" aria-controls="tab-settings" aria-selected="false" tabindex="-1" data-tab="settings">Alerts &amp; Settings</button>
  </div>
</div>
<main id="main" class="container">
  <div class="page-head">
    <div>
      <h1>TLS &amp; Cryptographic Readiness</h1>
      <p class="lede">Permanent portfolio observability for TLS validity, browser certificate policies, post-quantum key exchange, and Merkle Tree Certificates. Measured facts only; no automated remediation.</p>
    </div>
    <div class="btn-row">
      <span class="badge badge-info" id="policy-badge">policy loading…</span>
      <button type="button" class="btn btn-primary btn-small" id="btn-rescan">Trigger rescan</button>
      <button type="button" class="btn btn-secondary btn-small" id="btn-export-json">Export JSON</button>
      <button type="button" class="btn btn-secondary btn-small" id="btn-export-csv">Export CSV</button>
      <button type="button" class="btn btn-secondary btn-small" id="btn-reload">Reload</button>
    </div>
  </div>
  <div id="global-msg" class="msg" role="status" aria-live="polite"></div>

  <section id="tab-overview" role="tabpanel" aria-labelledby="tabbtn-overview" tabindex="0">
    <div id="five-questions" class="q-list"></div>
    <div id="summary-cards" class="grid"></div>
    <div class="grid-2">
      <section class="panel" aria-labelledby="exp-title">
        <div class="panel-head"><div><h2 id="exp-title">Upcoming certificate expirations</h2><p>Certificates expiring within 45 days.</p></div></div>
        <div id="expirations" class="table-wrap"><p class="muted">Loading…</p></div>
      </section>
      <section class="panel" aria-labelledby="probe-title">
        <div class="panel-head"><div><h2 id="probe-title">Probe execution health</h2><p>Recent scan runs and freshness.</p></div></div>
        <div id="probe-health"><p class="muted">Loading…</p></div>
      </section>
    </div>
    <section class="panel" aria-labelledby="open-alerts-title">
      <div class="panel-head"><div><h2 id="open-alerts-title">Open operational alerts</h2><p>Deterministic findings requiring attention or acknowledgment.</p></div></div>
      <div id="open-alerts"><p class="muted">Loading…</p></div>
    </section>
  </section>

  <section id="tab-endpoints" role="tabpanel" aria-labelledby="tabbtn-endpoints" tabindex="0" hidden>
    <section class="panel">
      <div class="panel-head"><div><h2>Monitored endpoints</h2><p id="endpoints-count">Loading inventory…</p></div></div>
      <div class="filters">
        <div><label for="f-search">Search</label><input id="f-search" type="search" placeholder="Hostname, app, CA, action…"></div>
        <div><label for="f-provider">Provider</label><select id="f-provider"><option value="">All providers</option></select></div>
        <div><label for="f-policy">Policy compliance</label><select id="f-policy"><option value="">All statuses</option><option value="compliant">Compliant</option><option value="at_risk">At risk</option><option value="noncompliant">Noncompliant</option><option value="insufficient_evidence">Insufficient evidence</option><option value="not_applicable">Not applicable</option></select></div>
        <div><label for="f-ca">Certificate authority</label><select id="f-ca"><option value="">All CAs</option></select></div>
        <div><label for="f-app">Application</label><select id="f-app"><option value="">All applications</option></select></div>
        <div><label for="f-sort">Sort by</label><select id="f-sort"><option value="hostname">Hostname</option><option value="policy">Policy compliance</option><option value="expiry">Expiration</option><option value="validity">Validity</option><option value="provider">Provider</option><option value="ca">Certificate authority</option><option value="last_scan">Last scan</option></select></div>
      </div>
      <div id="endpoints-table" class="table-wrap"><p class="muted">Loading…</p></div>
    </section>
    <section id="endpoint-detail-panel" class="panel" hidden aria-live="polite">
      <div class="panel-head">
        <div><h2 id="detail-title">Endpoint detail</h2><p id="detail-subtitle"></p></div>
        <div class="btn-row">
          <button type="button" class="btn btn-secondary btn-small" id="btn-rescan-single">Rescan endpoint</button>
          <button type="button" class="btn btn-secondary btn-small" id="btn-close-detail">Close</button>
        </div>
      </div>
      <div id="detail-body"></div>
    </section>
  </section>

  <section id="tab-timeline" role="tabpanel" aria-labelledby="tabbtn-timeline" tabindex="0" hidden>
    <section class="panel" aria-labelledby="timeline-title">
      <div class="panel-head"><div><h2 id="timeline-title">Migration timeline</h2><p>Confirmed browser enforcement deadlines are visually separated from our internal target (2027-02-15) and provider milestones.</p></div></div>
      <div id="timeline-list"><p class="muted">Loading…</p></div>
    </section>
    <section class="panel" aria-labelledby="trends-title">
      <div class="panel-head"><div><h2 id="trends-title">Historical trends</h2><p>Daily compliance, post-quantum adoption, unverified/unhealthy endpoints, and CA distribution.</p></div></div>
      <div id="trends-charts" class="grid-2"><p class="muted">Loading…</p></div>
      <div id="trends-table" class="table-wrap"></div>
    </section>
  </section>

  <section id="tab-intel" role="tabpanel" aria-labelledby="tabbtn-intel" tabindex="0" hidden>
    <section class="panel" aria-labelledby="policy-reg-title">
      <div class="panel-head"><div><h2 id="policy-reg-title">Versioned policy registry</h2><p>Authoritative rules distinguishing mandatory requirements from recommendations and experimental standards.</p></div></div>
      <div id="policy-rules" class="table-wrap"><p class="muted">Loading…</p></div>
    </section>
    <section class="panel" aria-labelledby="intel-list-title">
      <div class="panel-head"><div><h2 id="intel-list-title">Curated provider intelligence</h2><p>Provider announcements never automatically become executable compliance rules.</p></div></div>
      <div id="intel-list"><p class="muted">Loading…</p></div>
    </section>
  </section>

  <section id="tab-settings" role="tabpanel" aria-labelledby="tabbtn-settings" tabindex="0" hidden>
    <div class="grid-2">
      <section class="panel">
        <div class="panel-head"><div><h2>Notification settings</h2><p>Email alerts and weekly digests stay off until explicitly enabled by an administrator.</p></div></div>
        <form id="notif-form">
          <div class="field"><label class="checkbox"><input type="checkbox" id="s-enabled"> Enable email notifications</label></div>
          <div class="field"><label for="s-email">Recipient email</label><input type="email" id="s-email" placeholder="operator@example.com"></div>
          <div class="field"><label for="s-day">Weekly report day (UTC, 0=Sun..6=Sat)</label><input type="number" id="s-day" min="0" max="6"></div>
          <div class="field"><label class="checkbox"><input type="checkbox" id="s-imm"> Immediate alerts (invalid certs, noncompliance, regressions, expiry)</label></div>
          <div class="field"><label class="checkbox"><input type="checkbox" id="s-rec"> Recovery notifications when conditions clear</label></div>
          <button type="submit" class="btn btn-primary">Save notification settings</button>
        </form>
        <div id="notif-msg" class="msg" role="status"></div>
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>Thresholds &amp; retention</h2><p>Deterministic expiration, staleness, retry, and observation retention thresholds.</p></div></div>
        <form id="thresh-form">
          <div class="field"><label for="t-warn">Expiry warning (days)</label><input type="number" id="t-warn" min="1" max="90"></div>
          <div class="field"><label for="t-crit">Expiry critical (days)</label><input type="number" id="t-crit" min="1" max="90"></div>
          <div class="field"><label for="t-stale">Stale observation threshold (hours)</label><input type="number" id="t-stale" min="2" max="168"></div>
          <div class="field"><label for="t-streak">Consecutive probe failure alert threshold</label><input type="number" id="t-streak" min="1" max="20"></div>
          <div class="field"><label for="t-ret">Detailed observation retention (days)</label><input type="number" id="t-ret" min="7" max="3650"></div>
          <div class="field"><label for="t-target">Internal remediation target date</label><input type="date" id="t-target"></div>
          <button type="submit" class="btn btn-primary">Save thresholds</button>
        </form>
        <div id="thresh-msg" class="msg" role="status"></div>
      </section>
    </div>
    <section class="panel">
      <div class="panel-head">
        <div><h2>Weekly operational report preview</h2><p>Subject: CF Lab — TLS &amp; Cryptographic Readiness Report</p></div>
        <button type="button" class="btn btn-secondary btn-small" id="btn-send-weekly">Send report now</button>
      </div>
      <pre id="weekly-preview" class="report-box">Loading…</pre>
    </section>
    <section class="panel">
      <div class="panel-head"><div><h2>Notification history &amp; rescan log</h2><p>Deduplicated email attempts and audited rescan dispatches.</p></div></div>
      <div id="notif-history" class="table-wrap"><p class="muted">Loading…</p></div>
    </section>
  </section>
</main>
`;

export const TLS_SCRIPT = `
(function(){
  var SESSION_KEY='cflab_session';
  var state={summary:null,endpoints:null,trends:null,intel:null,settings:null,selectedEndpointId:null,loaded:{}};
  function token(){return sessionStorage.getItem(SESSION_KEY)}
  function clearSession(){sessionStorage.removeItem(SESSION_KEY)}
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
  function setMsg(id,text,kind){var el=document.getElementById(id);if(!el)return;el.textContent=text||'';el.className='msg'+(kind==='err'?' msg-err':kind==='ok'?' msg-ok':kind?' msg-info':'')}
  function api(path,method,body){
    var headers={};
    if(body!==undefined)headers['Content-Type']='application/json';
    var t=token();if(t)headers['Authorization']='Bearer '+t;
    return fetch(path,{method:method||'GET',headers:headers,body:body===undefined?undefined:JSON.stringify(body)}).then(function(res){
      return res.text().then(function(txt){
        var data=null;try{data=txt?JSON.parse(txt):null}catch(e){}
        if(!res.ok){var err=new Error((data&&data.error&&data.error.message)||('HTTP '+res.status));err.status=res.status;throw err}
        return data;
      });
    });
  }
  function badge(status,label){
    var s=String(status||'unknown');
    var cls='badge';
    if(s==='valid'||s==='compliant'||s==='verified_hybrid_pq'||s==='verified'||s==='pass'||s==='ok')cls+=' badge-ok';
    else if(s==='expiring_soon'||s==='at_risk'||s==='partial'||s==='warning'||s==='internal_target'||s==='scheduled'||s==='advisory')cls+=' badge-warn';
    else if(s==='invalid'||s==='unreachable'||s==='noncompliant'||s==='fail'||s==='critical'||s==='failed'||s==='confirmed_deadline'||s==='mandatory_deadline')cls+=' badge-bad';
    else if(s==='provider_milestone'||s==='announced'||s==='experimental'||s==='deployed'||s==='probe_insufficient')cls+=' badge-info';
    return '<span class="'+cls+'">'+esc(label||s.replace(/_/g,' '))+'</span>';
  }
  function fmtDate(iso){return iso?String(iso).slice(0,16).replace('T',' ')+'Z':'—'}
  function fmtPct(v){return v==null?'n/a':v+'%'}

  function renderSummary(s){
    state.summary=s;
    document.getElementById('policy-badge').textContent='Policy '+s.policy_version+' (verified '+String(s.policy_verified_at||'').slice(0,10)+')';
    var fq=s.five_questions||{};
    var qs=[
      {t:'1. Valid & trusted today?',v:fq.q1_valid_now,cls:(s.validity.invalid)?'bad':(s.validity.unreachable||s.validity.expiring_soon)?'warn':'ok'},
      {t:'2. Future browser policy compliance?',v:fq.q2_browser_policies,cls:(s.compliance.noncompliant-(s.compliance.future_policy_exposure||0))>0?'bad':(s.compliance.future_policy_exposure||s.compliance.at_risk)?'warn':'ok'},
      {t:'3. Hybrid post-quantum key exchange?',v:fq.q3_pq_kex,cls:s.coverage.pq_kex.verified===s.coverage.denominator&&s.coverage.denominator>0?'ok':'warn'},
      {t:'4. Post-quantum authentication & MTCs?',v:fq.q4_pq_auth_mtc,cls:''},
      {t:'5. Operator action required?',v:fq.q5_operator_action,cls:s.totals.requiring_attention?'warn':'ok'}
    ];
    document.getElementById('five-questions').innerHTML=qs.map(function(q){
      return '<div class="q-item '+q.cls+'"><strong>'+esc(q.t)+'</strong>'+esc(q.v||'')+'</div>';
    }).join('');

    var c=s.coverage;
    var cards=[
      {t:'Monitored endpoints',v:String(s.totals.monitored_eligible),sub:s.totals.excluded_ineligible+' excluded · '+s.totals.unverified_or_stale+' unverified/stale'},
      {t:'Current TLS validity',v:s.validity.valid+' / '+c.denominator,sub:s.validity.expiring_soon+' expiring · '+s.validity.invalid+' invalid · '+s.validity.unreachable+' unreachable'},
      {t:'Future browser policy',v:s.compliance.compliant+' / '+c.denominator,sub:(s.compliance.future_policy_exposure||0)+' future-policy exposure · '+(s.compliance.noncompliant-(s.compliance.future_policy_exposure||0))+' active fail · '+s.compliance.insufficient_evidence+' insufficient'},
      {t:'Requiring attention',v:String(s.totals.requiring_attention),sub:'Internal target '+s.deadlines.internal_target_date+' ('+s.deadlines.days_to_internal_target+'d)'},
      {t:'Hybrid PQ key exchange',v:c.pq_kex.verified+' / '+c.denominator+' ('+fmtPct(c.pq_kex.verified_pct)+')',sub:c.pq_kex.classical_only+' classical · '+c.pq_kex.unknown_total+' unknown/unsupported'},
      {t:'PQ authentication',v:c.pq_auth.verified+' / '+c.denominator+' ('+fmtPct(c.pq_auth.verified_pct)+')',sub:c.pq_auth.classical_only+' classical · '+c.pq_auth.unknown_total+' unknown'},
      {t:'Merkle Tree Certificates',v:c.mtc.verified+' / '+c.denominator+' ('+fmtPct(c.mtc.verified_pct)+')',sub:c.mtc.probe_insufficient+' probe-insufficient · '+c.mtc.not_observed+' not observed · '+c.mtc.unknown+' unknown'},
      {t:'Google Mar 15, 2027 cutoff',v:s.deadlines.days_to_google_enforcement+'d',sub:'Last scan: '+(s.probe_health.last_successful_scan_at?fmtDate(s.probe_health.last_successful_scan_at):'never')}
    ];
    document.getElementById('summary-cards').innerHTML=cards.map(function(card){
      return '<div class="card"><div class="card-title">'+esc(card.t)+'</div><div class="value">'+esc(card.v)+'</div><div class="sub">'+esc(card.sub)+'</div></div>';
    }).join('');

    var expEl=document.getElementById('expirations');
    if(!s.upcoming_expirations.length){expEl.innerHTML='<p class="muted">No monitored certificates expire within 45 days.</p>';}
    else{
      expEl.innerHTML='<table class="table" style="min-width:420px"><thead><tr><th>Hostname</th><th>Expires</th><th>Days</th><th>CA</th></tr></thead><tbody>'
        +s.upcoming_expirations.map(function(e){
          return '<tr><td data-label="Hostname">'+esc(e.hostname)+'</td><td data-label="Expires">'+esc(String(e.not_after).slice(0,10))+'</td><td data-label="Days">'+badge(e.days_remaining<=7?'critical':e.days_remaining<=21?'warning':'ok',e.days_remaining+'d')+'</td><td data-label="CA">'+esc(e.issuing_ca||'—')+'</td></tr>';
        }).join('')+'</tbody></table>';
    }

    var ph=s.probe_health;
    var phHtml='<p>Status: '+badge(ph.stale?'warning':'ok',ph.stale?'stale or missing':'fresh')+' · Last successful scan: <strong>'+esc(fmtDate(ph.last_successful_scan_at))+'</strong>'+(ph.age_hours!=null?' ('+ph.age_hours+'h ago)':'')+'</p>';
    if(ph.recent_runs&&ph.recent_runs.length){
      phHtml+='<table class="table" style="min-width:420px"><thead><tr><th>Started</th><th>Location</th><th>Status</th><th>Reachable</th></tr></thead><tbody>'
        +ph.recent_runs.map(function(r){
          return '<tr><td data-label="Started">'+esc(fmtDate(r.started_at))+'</td><td data-label="Location">'+esc(r.probe_location)+'</td><td data-label="Status">'+badge(r.status)+'</td><td data-label="Reachable">'+esc(r.targets_succeeded+'/'+r.targets_total)+'</td></tr>';
        }).join('')+'</tbody></table>';
    }else{phHtml+='<p class="muted">No probe runs ingested yet. Run scripts/tls/probe.mjs or enable the scheduled GitHub Actions workflow.</p>';}
    document.getElementById('probe-health').innerHTML=phHtml;

    var alEl=document.getElementById('open-alerts');
    if(!s.open_alerts.length){alEl.innerHTML='<p class="muted">No open alerts.</p>';}
    else{
      alEl.innerHTML=s.open_alerts.map(function(a){
        var countChip=(a.affected_count&&a.affected_count>1)?' '+badge('info',a.affected_count+' correlated endpoints'):'';
        return '<div class="chain-card'+(a.severity==='critical'?' bad':'')+'"><div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><div>'+badge(a.severity)+' '+badge(a.status)+countChip+' <strong>'+esc(a.title)+'</strong></div>'
          +(a.status==='open'?'<button type="button" class="btn btn-secondary btn-small" data-ack-alert="'+esc(a.id)+'">Acknowledge</button>':'')
          +'</div><p class="hint">'+esc(a.detail)+'</p></div>';
      }).join('');
    }
  }

  function populateFilterOptions(av){
    function fill(id,vals,allLabel){
      var sel=document.getElementById(id);if(!sel)return;
      var cur=sel.value;
      sel.innerHTML='<option value="">'+esc(allLabel)+'</option>'+vals.map(function(v){return '<option value="'+esc(v)+'">'+esc(v)+'</option>'}).join('');
      sel.value=cur;
    }
    fill('f-provider',av.providers||[],'All providers');
    fill('f-ca',av.certificate_authorities||[],'All CAs');
    fill('f-app',av.applications||[],'All applications');
  }

  function loadEndpoints(){
    var q=new URLSearchParams();
    var map=[['f-search','search'],['f-provider','provider'],['f-policy','policy_status'],['f-ca','ca'],['f-app','application'],['f-sort','sort']];
    for(var i=0;i<map.length;i++){var v=document.getElementById(map[i][0]).value;if(v)q.set(map[i][1],v)}
    return api('/api/admin/tls/endpoints'+(q.toString()?'?'+q.toString():'')).then(function(data){
      state.endpoints=data;
      if(!state.loaded.filters){populateFilterOptions(data.filters_available||{});state.loaded.filters=true}
      document.getElementById('endpoints-count').textContent=data.total+' unique TLS endpoint(s) shown.';
      var host=document.getElementById('endpoints-table');
      if(!data.endpoints.length){host.innerHTML='<p class="muted">No endpoints match the current filters.</p>';return}
      var rows=data.endpoints.map(function(e){
        var expStr=e.leaf_not_after?(String(e.leaf_not_after).slice(0,10)+(e.days_until_expiry!=null?' ('+e.days_until_expiry+'d)':'')):'—';
        var apps=(e.applications||[]).slice(0,3).join(', ')+(e.applications&&e.applications.length>3?' +'+(e.applications.length-3)+' more':'');
        var policyBadge=e.future_policy_exposure?badge('warning','future-policy exposure'):badge(e.policy_status);
        var retiredBadge=e.potentially_retired?' '+badge('info','potentially retired'):'';
        return '<tr>'
          +'<td data-label="Hostname"><button type="button" class="host-btn" data-endpoint="'+esc(e.id)+'">'+esc(e.hostname)+'</button>'+(e.stale?' '+badge('warning','stale'):'')+retiredBadge+'</td>'
          +'<td data-label="Applications">'+esc(apps||'—')+'</td>'
          +'<td data-label="Provider">'+esc(e.provider)+'</td>'
          +'<td data-label="CA">'+esc(e.issuing_ca||'—')+'</td>'
          +'<td data-label="Expiration">'+esc(expStr)+'</td>'
          +'<td data-label="Validity">'+badge(e.validity_status)+'</td>'
          +'<td data-label="Policy">'+policyBadge+'</td>'
          +'<td data-label="PQ KEX">'+badge(e.pq_kex_status)+'</td>'
          +'<td data-label="PQ Auth">'+badge(e.pq_auth_status)+'</td>'
          +'<td data-label="MTC">'+badge(e.mtc_status)+'</td>'
          +'<td data-label="Last scan">'+esc(fmtDate(e.last_scan_at))+'</td>'
          +'<td data-label="Required action">'+esc(e.recommended_action)+'</td>'
          +'</tr>';
      }).join('');
      host.innerHTML='<table class="table"><thead><tr><th>Hostname</th><th>Applications</th><th>Provider</th><th>CA</th><th>Expiration</th><th>Validity</th><th>Policy</th><th>PQ KEX</th><th>PQ Auth</th><th>MTC</th><th>Last scan</th><th>Operator action</th></tr></thead><tbody>'+rows+'</tbody></table>';
    });
  }

  function renderChainList(title,certs){
    if(!certs||!certs.length)return '<h3>'+esc(title)+'</h3><p class="muted">None observed.</p>';
    return '<h3>'+esc(title)+' ('+certs.length+')</h3>'+certs.map(function(c,i){
      var key=c.public_key_curve?(c.public_key_algorithm+'/'+c.public_key_curve):(c.public_key_bits?(c.public_key_algorithm+'-'+c.public_key_bits):c.public_key_algorithm);
      var isBadCa=i>0&&c.public_key_algorithm==='EC'&&c.public_key_curve==='P-256';
      return '<div class="chain-card'+(isBadCa?' bad':'')+'">'
        +'<div><strong>['+i+'] '+esc(c.subject_cn||c.subject_o||c.subject_dn)+'</strong> '
        +(c.is_ca?badge('info','CA'):badge('ok','Leaf'))+' '
        +(isBadCa?badge('fail','ECDSA P-256 CA — Chrome Mar 2027 cutoff'):'')+'</div>'
        +'<div class="hint">Public key: <code>'+esc(key)+'</code> · Signature: <code>'+esc(c.signature_algorithm)+'</code> · Valid: '+esc(String(c.not_before).slice(0,10))+' to '+esc(String(c.not_after).slice(0,10))+' ('+esc(c.validity_days)+'d) · SCTs: '+esc(c.sct_count)+'</div>'
        +'<details class="evidence"><summary>Technical evidence (DN, SAN, EKU, SHA-256)</summary>'
        +'<div class="hint">Subject: <code>'+esc(c.subject_dn)+'</code></div>'
        +'<div class="hint">Issuer: <code>'+esc(c.issuer_dn)+'</code></div>'
        +'<div class="hint">EKU: <code>'+esc((c.eku||[]).join(', ')||'none')+'</code></div>'
        +'<div class="hint">SANs: <code>'+esc((c.san||[]).slice(0,12).join(', ')||'none')+'</code></div>'
        +'<div class="hint">SHA-256: <code>'+esc(c.fingerprint_sha256)+'</code></div>'
        +'</details></div>';
    }).join('');
  }

  function openEndpointDetail(id){
    state.selectedEndpointId=id;
    var panel=document.getElementById('endpoint-detail-panel');
    panel.hidden=false;
    document.getElementById('detail-body').innerHTML='<p class="muted">Loading endpoint detail…</p>';
    api('/api/admin/tls/endpoints/'+encodeURIComponent(id)).then(function(d){
      document.getElementById('detail-title').textContent=d.endpoint.hostname+':'+d.endpoint.port;
      document.getElementById('detail-subtitle').textContent=d.endpoint.provider+' · '+d.endpoint.proxy_status+' · Apps: '+(d.endpoint.applications||[]).join(', ');
      var obs=d.latest_observation;
      if(!obs){
        document.getElementById('detail-body').innerHTML='<p class="muted">No probe observations recorded for this endpoint yet.</p>';
        return;
      }
      var ass=obs.assessment||{};
      var rulesHtml=(ass.rules||[]).map(function(r){
        return '<div class="chain-card'+(r.status==='fail'?' bad':'')+'">'
          +'<div>'+badge(r.status)+' '+badge(r.kind)+' <strong>'+esc(r.title)+'</strong>'+(r.effective_date?' <span class="muted">(effective '+esc(r.effective_date)+')</span>':'')+'</div>'
          +'<p class="hint">'+esc(r.reason)+'</p>'
          +(r.evidence&&r.evidence.length?'<div class="hint"><code>'+esc(r.evidence.join(' | '))+'</code></div>':'')
          +(r.source_url?'<div class="hint"><a href="'+esc(r.source_url)+'" target="_blank" rel="noopener noreferrer">Primary source: '+esc(r.source_name||r.source_url)+'</a></div>':'')
          +'</div>';
      }).join('');

      var html='<div class="chips" style="margin-bottom:12px">'
        +badge(obs.validity_status,'Validity: '+obs.validity_status)+' '
        +badge(obs.policy_status,'Policy: '+obs.policy_status)+' '
        +badge(obs.pq_kex_status,'PQ KEX: '+obs.pq_kex_status)+' '
        +badge(obs.pq_auth_status,'PQ Auth: '+obs.pq_auth_status)+' '
        +badge(obs.mtc_status,'MTC: '+obs.mtc_status)
        +'</div>'
        +'<p><strong>Recommended operator action:</strong> '+esc(ass.recommended_action||'None')+'</p>'
        +'<p class="hint">Observed '+esc(fmtDate(obs.observed_at))+' from <code>'+esc(obs.probe_location)+'</code> (probe v'+esc(obs.probe_version)+', policy '+esc(obs.policy_version)+') · TLS: '+esc(obs.tls_version||'—')+' · Cipher: <code>'+esc(obs.cipher_suite||'—')+'</code> · KEX: <code>'+esc(obs.key_exchange_group||'—')+'</code> · IPv4: '+(obs.ipv4_available?'yes':'no')+' / IPv6: '+(obs.ipv6_available?'yes':'no')+'</p>'
        +'<h3>Applicable compliance rules &amp; evidence</h3>'+rulesHtml
        +'<div class="grid-2"><div>'+renderChainList('Validated certificate chain (client trust path)',d.validated_chain)+'</div>'
        +'<div>'+renderChainList('Server-presented certificate chain (wire)',d.presented_chain)+'</div></div>';

      if(d.alternate_chains&&d.alternate_chains.length){
        html+='<h3>Alternate observed certificate chains</h3>'+d.alternate_chains.map(function(alt){
          return renderChainList('Alternate ('+alt.probe_label+')',alt.chain);
        }).join('');
      }
      if(ass.limitations&&ass.limitations.length){
        html+='<h3>Probe capabilities &amp; observation limitations</h3><ul>'+ass.limitations.map(function(l){return '<li class="hint">'+esc(l)+'</li>'}).join('')+'</ul>';
      }
      html+='<div class="grid-2">'
        +'<div><h3>Historical certificate changes</h3>'+(d.certificate_changes.length?d.certificate_changes.map(function(c){return '<div class="hint">'+esc(fmtDate(c.at))+': '+esc(c.from_ca||'—')+' &rarr; '+esc(c.to_ca||'—')+'</div>'}).join(''):'<p class="muted">No certificate changes recorded yet.</p>')+'</div>'
        +'<div><h3>Historical compliance changes</h3>'+(d.compliance_changes.length?d.compliance_changes.map(function(c){return '<div class="hint">'+esc(fmtDate(c.at))+': '+esc(c.from_status)+' &rarr; '+esc(c.to_status)+' ('+esc(c.policy_version)+')</div>'}).join(''):'<p class="muted">No compliance state changes recorded yet.</p>')+'</div>'
        +'</div>';

      html+='<h3>Operator acknowledgment / exception</h3>'
        +'<form id="ack-form" style="max-width:560px">'
        +'<div class="field"><label for="ack-rule">Rule ID</label><input id="ack-rule" type="text" value="policy-noncompliant" required></div>'
        +'<div class="field"><label for="ack-reason">Reason</label><input id="ack-reason" type="text" placeholder="e.g., Monitoring Cloudflare GTS WE1 rotation ahead of 2027-02-15" required></div>'
        +'<button type="submit" class="btn btn-secondary btn-small">Record acknowledgment</button></form><div id="ack-msg" class="msg"></div>';

      document.getElementById('detail-body').innerHTML=html;
      panel.scrollIntoView({behavior:'smooth',block:'nearest'});
      document.getElementById('ack-form').addEventListener('submit',function(ev){
        ev.preventDefault();
        api('/api/admin/tls/acknowledgments','POST',{
          endpoint_id:d.endpoint.id,
          rule_id:document.getElementById('ack-rule').value.trim(),
          reason:document.getElementById('ack-reason').value.trim(),
          kind:'acknowledged'
        }).then(function(){setMsg('ack-msg','Acknowledgment recorded.','ok');openEndpointDetail(d.endpoint.id)})
          .catch(function(err){setMsg('ack-msg',err.message,'err')});
      });
    },function(err){document.getElementById('detail-body').innerHTML='<p class="msg msg-err">'+esc(err.message)+'</p>'});
  }

  function svgTrend(title,points,series){
    if(!points.length)return '<div class="card"><div class="card-title">'+esc(title)+'</div><p class="muted">No daily trend points yet.</p></div>';
    var w=420,h=150,pad=24;
    var maxV=1;
    for(var i=0;i<points.length;i++){for(var j=0;j<series.length;j++){var val=Number(points[i][series[j].key]||0);if(val>maxV)maxV=val}}
    var paths=series.map(function(s){
      var coords=points.map(function(pt,idx){
        var x=points.length===1?w/2:pad+(idx/(points.length-1))*(w-2*pad);
        var y=h-pad-(Number(pt[s.key]||0)/maxV)*(h-2*pad);
        return x.toFixed(1)+','+y.toFixed(1);
      }).join(' ');
      return '<polyline fill="none" stroke="'+s.color+'" stroke-width="2" points="'+coords+'"/>';
    }).join('');
    var legend=series.map(function(s){return '<span class="chip" style="border-color:'+s.color+'">'+esc(s.label)+': '+esc(points[points.length-1][s.key]||0)+'</span>'}).join(' ');
    return '<div class="card"><div class="card-title">'+esc(title)+'</div><svg class="chart-svg" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="'+esc(title)+'"><line x1="'+pad+'" y1="'+(h-pad)+'" x2="'+(w-pad)+'" y2="'+(h-pad)+'" stroke="#d0d5dd"/>'+paths+'</svg><div class="chips" style="margin-top:8px">'+legend+'</div></div>';
  }

  function loadTimelineAndTrends(){
    return Promise.all([api('/api/admin/tls/intel'),api('/api/admin/tls/trends?days=90')]).then(function(res){
      var intel=res[0],trends=res[1];
      state.intel=intel;state.trends=trends;
      document.getElementById('timeline-list').innerHTML=(intel.timeline||[]).map(function(m){
        var kindLabel=m.kind==='confirmed_deadline'?'Confirmed browser deadline':m.kind==='internal_target'?'Internal remediation target':'Provider milestone';
        return '<div class="timeline-item '+esc(m.kind)+'">'
          +'<div><strong>'+esc(m.date)+'</strong> '+badge(m.kind,kindLabel)+' '+badge('info',m.days_remaining>=0?(m.days_remaining+'d remaining'):(Math.abs(m.days_remaining)+'d ago'))+'</div>'
          +'<div style="font-weight:600;margin:4px 0">'+esc(m.provider)+' — '+esc(m.title)+'</div>'
          +'<p class="hint">'+esc(m.detail)+'</p>'
          +'<div class="hint"><a href="'+esc(m.source_url)+'" target="_blank" rel="noopener noreferrer">Primary source</a> · verified '+esc(m.verified_at)+'</div>'
          +'</div>';
      }).join('');

      var pts=trends.points||[];
      document.getElementById('trends-charts').innerHTML=
        svgTrend('Policy compliance trend',pts,[{key:'policy_compliant',label:'Compliant',color:'#067647'},{key:'policy_noncompliant',label:'Noncompliant',color:'#b42318'},{key:'policy_at_risk',label:'At risk',color:'#b54708'}])
        +svgTrend('Post-quantum & MTC adoption',pts,[{key:'pq_kex_verified',label:'Hybrid PQ KEX',color:'#2563eb'},{key:'pq_auth_verified',label:'PQ Auth',color:'#067647'},{key:'mtc_verified',label:'MTC Verified',color:'#7c3aed'}]);

      var tEl=document.getElementById('trends-table');
      if(!pts.length){tEl.innerHTML='<p class="muted">Daily summaries populate automatically after each probe run.</p>';}
      else{
        var last=pts[pts.length-1];
        var caChips=Object.keys(last.ca_distribution||{}).map(function(k){return '<span class="chip">'+esc(k)+': '+esc(last.ca_distribution[k])+'</span>'}).join(' ');
        tEl.innerHTML='<div style="margin:12px 0"><strong>Latest CA distribution ('+esc(last.summary_day)+'):</strong> <div class="chips" style="margin-top:6px">'+(caChips||'<span class="muted">none</span>')+'</div></div>'
          +'<table class="table" style="min-width:640px"><thead><tr><th>Day</th><th>Eligible</th><th>Valid</th><th>Compliant</th><th>Noncompliant</th><th>PQ KEX</th><th>PQ Auth</th><th>MTC</th><th>Unhealthy/Unverified</th></tr></thead><tbody>'
          +pts.slice(-14).reverse().map(function(r){
            var bad=(r.validity_invalid||0)+(r.validity_unreachable||0)+(r.validity_unverified||0);
            return '<tr><td data-label="Day">'+esc(r.summary_day)+'</td><td data-label="Eligible">'+r.total_eligible+'</td><td data-label="Valid">'+r.validity_valid+'</td><td data-label="Compliant">'+r.policy_compliant+'</td><td data-label="Noncompliant">'+r.policy_noncompliant+'</td><td data-label="PQ KEX">'+r.pq_kex_verified+'</td><td data-label="PQ Auth">'+r.pq_auth_verified+'</td><td data-label="MTC">'+r.mtc_verified+'</td><td data-label="Unhealthy">'+bad+'</td></tr>';
          }).join('')+'</tbody></table>';
      }
    });
  }

  function loadIntel(){
    return api('/api/admin/tls/intel').then(function(intel){
      state.intel=intel;
      var rules=(intel.active_policy&&intel.active_policy.rules)||[];
      document.getElementById('policy-rules').innerHTML='<table class="table"><thead><tr><th>Rule</th><th>Kind</th><th>Status</th><th>Effective</th><th>Verified</th><th>Source</th></tr></thead><tbody>'
        +rules.map(function(r){
          return '<tr><td data-label="Rule"><strong>'+esc(r.title)+'</strong><div class="hint">'+esc(r.summary)+'</div></td>'
            +'<td data-label="Kind">'+badge(r.kind)+'</td>'
            +'<td data-label="Status">'+badge(r.enforcement_status)+'</td>'
            +'<td data-label="Effective">'+esc(r.effective_date||'—')+(r.internal_target_date?'<div class="hint">Target: '+esc(r.internal_target_date)+'</div>':'')+'</td>'
            +'<td data-label="Verified">'+esc(r.verified_at)+'</td>'
            +'<td data-label="Source"><a href="'+esc(r.source_url)+'" target="_blank" rel="noopener noreferrer">'+esc(r.source_name)+'</a></td></tr>';
        }).join('')+'</tbody></table>';

      document.getElementById('intel-list').innerHTML=(intel.provider_intel||[]).map(function(item){
        var revBadge=item.review_status==='pending_review'?' '+badge('warning','pending review'):'';
        var revBtns=item.review_status==='pending_review'
          ?' <button type="button" class="btn btn-secondary btn-small" data-intel-review="'+esc(item.id)+'" data-status="reviewed">Mark reviewed</button> <button type="button" class="btn btn-secondary btn-small" data-intel-review="'+esc(item.id)+'" data-status="dismissed">Dismiss</button>'
          :'';
        return '<article class="intel-card">'
          +'<div class="chips">'+badge(item.capability_state)+' '+badge('info',item.provider)+' '+badge('ok',item.confidence)+revBadge+' <span class="muted">Published '+esc(item.published_at)+(item.effective_date?' · Effective '+esc(item.effective_date):'')+'</span>'+revBtns+'</div>'
          +'<h3 style="margin-top:6px">'+esc(item.title)+'</h3>'
          +'<p>'+esc(item.summary)+'</p>'
          +'<p class="hint"><strong>Portfolio applicability:</strong> '+esc(item.portfolio_applicability)+'</p>'
          +'<p class="hint"><strong>Recommended action:</strong> '+esc(item.recommended_action)+'</p>'
          +'<div class="hint"><a href="'+esc(item.source_url)+'" target="_blank" rel="noopener noreferrer">Primary source</a> · Verified '+esc(fmtDate(item.verified_at))+'</div>'
          +'</article>';
      }).join('');
    });
  }

  function loadSettings(){
    return Promise.all([api('/api/admin/tls/settings'),api('/api/admin/tls/report/weekly'),api('/api/admin/tls/alerts')]).then(function(res){
      var st=res[0],rep=res[1],al=res[2];
      state.settings=st;
      document.getElementById('s-enabled').checked=Boolean(st.notifications.enabled);
      document.getElementById('s-email').value=st.notifications.email_to||'';
      document.getElementById('s-day').value=st.notifications.weekly_digest_day_utc;
      document.getElementById('s-imm').checked=Boolean(st.notifications.immediate_alerts);
      document.getElementById('s-rec').checked=Boolean(st.notifications.recovery_alerts);
      document.getElementById('t-warn').value=st.thresholds.expiry_warning_days;
      document.getElementById('t-crit').value=st.thresholds.expiry_critical_days;
      document.getElementById('t-stale').value=st.thresholds.stale_after_hours;
      document.getElementById('t-streak').value=st.thresholds.failure_streak_threshold;
      document.getElementById('t-ret').value=st.thresholds.detailed_retention_days;
      document.getElementById('t-target').value=st.thresholds.internal_target_date;
      document.getElementById('weekly-preview').textContent=rep.text||'';

      var notifs=al.notifications||[];
      var nh=document.getElementById('notif-history');
      if(!notifs.length){nh.innerHTML='<p class="muted">No notifications delivered yet.</p>';}
      else{
        nh.innerHTML='<table class="table" style="min-width:600px"><thead><tr><th>Attempted</th><th>Kind</th><th>Status</th><th>Recipient</th><th>Subject</th></tr></thead><tbody>'
          +notifs.map(function(n){
            return '<tr><td data-label="Attempted">'+esc(fmtDate(n.attempted_at))+'</td><td data-label="Kind">'+badge('info',n.kind)+'</td><td data-label="Status">'+badge(n.status==='sent'?'ok':'bad',n.status)+'</td><td data-label="Recipient">'+esc(n.recipient)+'</td><td data-label="Subject">'+esc(n.subject)+'</td></tr>';
          }).join('')+'</tbody></table>';
      }
    });
  }

  function switchTab(name){
    var tabs=document.querySelectorAll('.tab');
    for(var i=0;i<tabs.length;i++){
      var active=tabs[i].getAttribute('data-tab')===name;
      tabs[i].setAttribute('aria-selected',active?'true':'false');
      tabs[i].setAttribute('tabindex',active?'0':'-1');
    }
    var panels=document.querySelectorAll('[role=tabpanel]');
    for(var j=0;j<panels.length;j++){panels[j].hidden=panels[j].id!=='tab-'+name}
    if(name==='overview')api('/api/admin/tls/summary').then(renderSummary).catch(function(e){setMsg('global-msg',e.message,'err')});
    else if(name==='endpoints')loadEndpoints().catch(function(e){setMsg('global-msg',e.message,'err')});
    else if(name==='timeline')loadTimelineAndTrends().catch(function(e){setMsg('global-msg',e.message,'err')});
    else if(name==='intel')loadIntel().catch(function(e){setMsg('global-msg',e.message,'err')});
    else if(name==='settings')loadSettings().catch(function(e){setMsg('global-msg',e.message,'err')});
  }

  function triggerExport(format){
    var t=token();
    fetch('/api/admin/tls/export?format='+encodeURIComponent(format),{headers:t?{Authorization:'Bearer '+t}:{}})
      .then(function(res){if(!res.ok)throw new Error('Export failed (HTTP '+res.status+')');return res.blob()})
      .then(function(blob){
        var url=URL.createObjectURL(blob);
        var a=document.createElement('a');a.href=url;a.download='cflab-tls-readiness.'+format;
        document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
      }).catch(function(e){setMsg('global-msg',e.message,'err')});
  }

  function triggerRescan(endpointId){
    setMsg('global-msg','Requesting rescan…','info');
    api('/api/admin/tls/rescan','POST',endpointId?{endpoint_id:endpointId}:{})
      .then(function(r){setMsg('global-msg',r.detail||'Rescan queued.','ok')})
      .catch(function(e){setMsg('global-msg',e.message,'err')});
  }

  var tabEls=document.querySelectorAll('.tab');
  for(var ti=0;ti<tabEls.length;ti++){tabEls[ti].addEventListener('click',function(){switchTab(this.getAttribute('data-tab'))})}
  ['f-search','f-provider','f-policy','f-ca','f-app','f-sort'].forEach(function(id){
    var el=document.getElementById(id);
    if(el)el.addEventListener(id==='f-search'?'input':'change',function(){loadEndpoints().catch(function(e){setMsg('global-msg',e.message,'err')})});
  });
  document.getElementById('endpoints-table').addEventListener('click',function(e){
    var b=e.target.closest('button[data-endpoint]');if(b)openEndpointDetail(b.getAttribute('data-endpoint'));
  });
  document.getElementById('open-alerts').addEventListener('click',function(e){
    var b=e.target.closest('button[data-ack-alert]');if(!b)return;
    api('/api/admin/tls/alerts/'+encodeURIComponent(b.getAttribute('data-ack-alert'))+'/acknowledge','POST',{})
      .then(function(){setMsg('global-msg','Alert acknowledged.','ok');switchTab('overview')})
      .catch(function(err){setMsg('global-msg',err.message,'err')});
  });
  document.getElementById('intel-list').addEventListener('click',function(e){
    var b=e.target.closest('button[data-intel-review]');if(!b)return;
    api('/api/admin/tls/intel/'+encodeURIComponent(b.getAttribute('data-intel-review'))+'/review','POST',{review_status:b.getAttribute('data-status')})
      .then(function(){setMsg('global-msg','Intelligence item updated.','ok');loadIntel()})
      .catch(function(err){setMsg('global-msg',err.message,'err')});
  });
  document.getElementById('btn-close-detail').addEventListener('click',function(){document.getElementById('endpoint-detail-panel').hidden=true});
  document.getElementById('btn-rescan').addEventListener('click',function(){triggerRescan(null)});
  document.getElementById('btn-rescan-single').addEventListener('click',function(){if(state.selectedEndpointId)triggerRescan(state.selectedEndpointId)});
  document.getElementById('btn-export-json').addEventListener('click',function(){triggerExport('json')});
  document.getElementById('btn-export-csv').addEventListener('click',function(){triggerExport('csv')});
  document.getElementById('btn-reload').addEventListener('click',function(){
    var cur=document.querySelector('.tab[aria-selected=true]');
    switchTab(cur?cur.getAttribute('data-tab'):'overview');
  });
  document.getElementById('btn-send-weekly').addEventListener('click',function(){
    api('/api/admin/tls/report/weekly/send','POST',{})
      .then(function(r){setMsg('notif-msg','Weekly report sent to '+r.recipient,'ok');loadSettings()})
      .catch(function(e){setMsg('notif-msg',e.message,'err')});
  });
  document.getElementById('notif-form').addEventListener('submit',function(e){
    e.preventDefault();
    api('/api/admin/tls/settings','PUT',{notifications:{
      enabled:document.getElementById('s-enabled').checked,
      email_to:document.getElementById('s-email').value.trim(),
      weekly_digest_day_utc:Number(document.getElementById('s-day').value),
      immediate_alerts:document.getElementById('s-imm').checked,
      recovery_alerts:document.getElementById('s-rec').checked
    }}).then(function(){setMsg('notif-msg','Notification settings saved.','ok');loadSettings()})
      .catch(function(err){setMsg('notif-msg',err.message,'err')});
  });
  document.getElementById('thresh-form').addEventListener('submit',function(e){
    e.preventDefault();
    api('/api/admin/tls/settings','PUT',{thresholds:{
      expiry_warning_days:Number(document.getElementById('t-warn').value),
      expiry_critical_days:Number(document.getElementById('t-crit').value),
      stale_after_hours:Number(document.getElementById('t-stale').value),
      failure_streak_threshold:Number(document.getElementById('t-streak').value),
      detailed_retention_days:Number(document.getElementById('t-ret').value),
      internal_target_date:document.getElementById('t-target').value
    }}).then(function(){setMsg('thresh-msg','Thresholds saved.','ok');loadSettings()})
      .catch(function(err){setMsg('thresh-msg',err.message,'err')});
  });
  document.getElementById('logout').addEventListener('click',function(){
    api('/api/auth/logout','POST',{}).then(function(){clearSession();location.href='/admin/login'},function(){clearSession();location.href='/admin/login'});
  });

  api('/api/auth/me').then(function(me){
    if(!me||!me.user||!me.user.is_admin){location.href='/account';return}
    document.getElementById('who').textContent=me.user.email;
    switchTab('overview');
  },function(){clearSession();location.href='/admin/login?next='+encodeURIComponent(location.pathname)});
})();
`;

export function tlsReadinessPage() {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + TLS_FAVICON + '<title>TLS &amp; Cryptographic Readiness - CFLab</title><style>' + TLS_STYLE + '</style></head><body>'
    + TLS_BODY + '<script>' + TLS_SCRIPT + '</script></body></html>';
}
