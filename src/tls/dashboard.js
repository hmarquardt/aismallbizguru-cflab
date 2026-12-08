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
code{background:var(--surface-subtle);border:1px solid var(--border);border-radius:4px;padding:1px 5px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.skip{position:absolute;left:-999px;top:0;background:var(--surface);padding:8px 12px;border:1px solid var(--border-strong);border-radius:6px;z-index:50}
.skip:focus{left:12px;top:12px}
.muted{color:var(--muted)}
.num{font-variant-numeric:tabular-nums}
.nowrap{white-space:nowrap}
.lede{color:var(--muted);font-size:13px;margin:3px 0 0}
.hint{font-size:12px;color:var(--muted);margin:3px 0 0;line-height:1.45}

/* Header & Navigation */
.app-header{background:var(--surface);border-bottom:1px solid var(--border)}
.app-header-inner{max-width:1360px;margin:0 auto;padding:10px 24px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.brand{font-weight:700;font-size:15px;color:var(--text);letter-spacing:-.01em}
.nav{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.nav a,.nav button.link{color:var(--muted);font-size:13.5px;background:none;border:none;padding:2px 0;font:inherit;cursor:pointer;white-space:nowrap}
.nav a:hover,.nav button.link:hover{color:var(--text);text-decoration:underline}
.nav a.active{color:var(--accent-hover);font-weight:600}
.nav-user{font-size:13px;color:var(--muted);padding-right:4px;border-right:1px solid var(--border)}

/* Section Tabs */
.tabs{background:var(--surface);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:15}
.tabs-inner{max-width:1360px;margin:0 auto;padding:0 24px;display:flex;gap:4px;overflow-x:auto;scrollbar-width:none}
.tabs-inner::-webkit-scrollbar{display:none}
.tab{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:13.5px;font-weight:500;padding:11px 12px;border:none;border-bottom:2px solid transparent;background:transparent;color:var(--muted);cursor:pointer;white-space:nowrap;transition:color .12s,border-color .12s}
.tab:hover{color:var(--text)}
.tab[aria-selected=true]{color:var(--accent-hover);border-bottom-color:var(--accent);font-weight:600}
.tab-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;background:var(--surface-subtle);border:1px solid var(--border);color:var(--muted)}
.tab-count.warn{background:var(--warning-soft);border-color:var(--warning-border);color:var(--warning)}
.tab-count.bad{background:var(--danger-soft);border-color:var(--danger-border);color:var(--danger)}
.tab-count:empty{display:none}

/* Main container & page header */
.container{max-width:1360px;margin:0 auto;padding:20px 24px 56px}
.page-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:16px}
.page-head-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.policy-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:11.5px;font-weight:600;background:var(--surface);border:1px solid var(--border);color:var(--text-secondary);white-space:nowrap}

/* Panels & Layouts */
.panel{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow);padding:16px 18px;margin-bottom:16px}
.panel-tight{padding:0;overflow:hidden}
.panel-section{padding:14px 18px}
.panel-section+.panel-section{border-top:1px solid var(--border)}
.panel-head{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.panel-head-tight{margin-bottom:0}
.panel-head p{margin:2px 0 0;color:var(--muted);font-size:12.5px}
.grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-bottom:16px}
.grid-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:16px}
.section-label{font-size:11.5px;font-weight:650;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin:18px 0 10px;display:flex;align-items:center;gap:8px}
.section-label::after{content:"";flex:1;height:1px;background:var(--border)}

/* Buttons */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 12px;font:inherit;font-size:13px;font-weight:600;line-height:1.2;border-radius:var(--radius-sm);border:1px solid transparent;cursor:pointer;background:var(--surface);color:var(--text);white-space:nowrap;transition:background .12s,border-color .12s}
.btn:disabled{opacity:.55;cursor:not-allowed}
.btn-primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn-primary:hover:not(:disabled){background:var(--accent-hover)}
.btn-secondary{background:var(--surface);border-color:var(--border-strong);color:var(--text-secondary)}
.btn-secondary:hover:not(:disabled){background:var(--surface-hover);color:var(--text)}
.btn-ghost{background:transparent;border-color:transparent;color:var(--text-secondary)}
.btn-ghost:hover:not(:disabled){background:var(--surface-hover);color:var(--text)}
.btn-warn{background:var(--warning-soft);border-color:var(--warning-border);color:var(--warning)}
.btn-warn:hover:not(:disabled){background:#fef0c7}
.btn-danger{background:var(--danger-soft);border-color:var(--danger-border);color:var(--danger)}
.btn-danger:hover:not(:disabled){background:#fee4e2}
.btn-xs{padding:4px 8px;font-size:12px}
.btn-small{padding:5px 10px;font-size:12.5px}
.btn-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}

/* Status Indicators & Badges */
.status{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:500;color:var(--text-secondary);white-space:nowrap;line-height:1.3}
.status-dot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--neutral-dot)}
.status-ok{color:var(--success)}.status-ok .status-dot{background:var(--success-dot)}
.status-warn{color:var(--warning)}.status-warn .status-dot{background:var(--warning-dot)}
.status-bad{color:var(--danger);font-weight:600}.status-bad .status-dot{background:var(--danger-dot)}
.status-info{color:var(--accent-hover)}.status-info .status-dot{background:var(--accent)}
.status-muted{color:var(--muted)}

.pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600;line-height:1.45;border:1px solid var(--border);background:var(--surface-subtle);color:var(--text-secondary);white-space:nowrap}
.pill-ok{background:var(--success-soft);border-color:var(--success-border);color:var(--success)}
.pill-warn{background:var(--warning-soft);border-color:var(--warning-border);color:var(--warning)}
.pill-bad{background:var(--danger-soft);border-color:var(--danger-border);color:var(--danger)}
.pill-info{background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-hover)}
.tag-mini{display:inline-flex;align-items:center;padding:1px 6px;border-radius:4px;font-size:10.5px;font-weight:600;line-height:1.4;border:1px solid var(--border);background:var(--surface-subtle);color:var(--muted);white-space:nowrap;vertical-align:middle}
.tag-mini.warn{background:var(--warning-soft);border-color:var(--warning-border);color:var(--warning)}
.tag-mini.info{background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-hover)}
.tag-mini.retired{background:#f2f4f7;border-color:#d0d5dd;color:#475467}
/* Endpoint lifecycle (retire / pause / reactivate) controls */
.lc-card{border:1px solid var(--border);border-radius:var(--radius-sm);padding:12px 14px;background:var(--surface-subtle);margin-bottom:10px}
.lc-card.lc-retired{border-color:#d0d5dd;background:#f9fafb}
.lc-card.lc-paused{border-color:var(--warning-border);background:var(--warning-soft)}
.lc-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px}
.lc-meta{font-size:12px;color:var(--text-secondary);line-height:1.5}
.lc-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.lc-confirm{border:1px solid var(--warning-border);border-radius:var(--radius-sm);padding:12px 14px;background:var(--warning-soft);margin-top:10px}
.lc-confirm h4{margin:0 0 6px;font-size:13px}
.lc-confirm .field{margin-bottom:8px}
.lc-audit{margin:0;padding-left:18px}
.lc-audit li{font-size:12px;color:var(--text-secondary);margin-bottom:4px;line-height:1.5}

/* Messages & Callouts */
.msg{font-size:13px;margin:0 0 12px}.msg:empty{display:none}
.msg-err{color:var(--danger);background:var(--danger-soft);border:1px solid var(--danger-border);padding:8px 12px;border-radius:var(--radius-sm)}
.msg-ok{color:var(--success);background:var(--success-soft);border:1px solid var(--success-border);padding:8px 12px;border-radius:var(--radius-sm)}
.msg-info{color:var(--text-secondary);background:var(--surface);border:1px solid var(--border);padding:8px 12px;border-radius:var(--radius-sm)}

.callout{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:11px 14px;border-radius:var(--radius);border:1px solid var(--border);background:var(--surface-subtle);margin-bottom:14px;font-size:13px}
.callout-warn{background:var(--warning-soft);border-color:var(--warning-border);color:#7a2e0e}
.callout-bad{background:var(--danger-soft);border-color:var(--danger-border);color:#7a271a}
.callout-info{background:var(--accent-soft);border-color:var(--accent-border);color:#1e3a8a}
.callout-body{flex:1;min-width:220px}
.callout-title{font-weight:650;font-size:13px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.callout-detail{font-size:12.5px;margin-top:2px;opacity:.92}

/* Executive Summary KPIs */
.kpi-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:12px}
.kpi-card{display:flex;flex-direction:column;justify-content:space-between;text-align:left;width:100%;border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;background:var(--surface);box-shadow:var(--shadow);font:inherit;color:inherit;transition:border-color .12s,box-shadow .12s}
button.kpi-card{cursor:pointer}
button.kpi-card:hover{border-color:var(--accent-border);box-shadow:0 2px 6px rgba(37,99,235,.08)}
.kpi-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px}
.kpi-label{font-size:11.5px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.kpi-value{font-size:22px;font-weight:650;line-height:1.2;font-variant-numeric:tabular-nums;color:var(--text)}
.kpi-sub{font-size:12px;color:var(--muted);margin-top:5px;line-height:1.35;font-variant-numeric:tabular-nums}
.kpi-card.accent-ok{border-top:2px solid var(--success-dot)}
.kpi-card.accent-warn{border-top:2px solid var(--warning-dot)}
.kpi-card.accent-bad{border-top:2px solid var(--danger-dot)}
.kpi-card.accent-info{border-top:2px solid var(--accent)}

/* Separate Observability / Experimental strip */
.obs-strip{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-bottom:16px}
.obs-card{border:1px dashed var(--border-strong);border-radius:var(--radius);padding:11px 14px;background:var(--surface-subtle);display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.obs-card-title{font-size:12px;font-weight:600;color:var(--text-secondary);display:flex;align-items:center;gap:6px}
.obs-card-val{font-size:15px;font-weight:650;font-variant-numeric:tabular-nums;color:var(--text)}
.obs-card-sub{font-size:12px;color:var(--muted);margin-top:2px;font-variant-numeric:tabular-nums}

/* Compact 5-question readiness rows */
.q-table{width:100%;border-collapse:collapse}
.q-table tr{border-bottom:1px solid var(--border)}
.q-table tr:last-child{border-bottom:none}
.q-table th{text-align:left;padding:9px 12px 9px 0;font-size:13px;font-weight:600;color:var(--text);width:34%;vertical-align:middle}
.q-table td{padding:9px 0;font-size:13px;color:var(--text-secondary);vertical-align:middle}
.q-table td.q-st{width:110px;padding-right:12px;white-space:nowrap}

/* Inventory Toolbar & Filters */
.toolbar{padding:14px 18px;border-bottom:1px solid var(--border);background:var(--surface)}
.toolbar-top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px}
.quick-pills{display:flex;align-items:center;gap:4px;flex-wrap:wrap;background:var(--surface-subtle);border:1px solid var(--border);border-radius:var(--radius-sm);padding:3px}
.qpill{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border:none;border-radius:4px;background:transparent;color:var(--text-secondary);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;font-variant-numeric:tabular-nums}
.qpill:hover{color:var(--text);background:rgba(16,24,40,.04)}
.qpill[aria-pressed=true]{background:var(--surface);color:var(--accent-hover);font-weight:600;box-shadow:0 1px 2px rgba(16,24,40,.08)}
.qpill-n{font-size:11px;color:var(--muted)}
.qpill[aria-pressed=true] .qpill-n{color:var(--accent-hover)}

.toolbar-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.search-wrap{position:relative;flex:1.6 1 200px;min-width:170px;max-width:290px}
.search-wrap input{width:100%;padding:6px 10px;font:inherit;font-size:13px;color:var(--text);background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--radius-sm)}
.filter-sel{padding:6px 8px;font:inherit;font-size:13px;color:var(--text);background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--radius-sm);flex:1 1 120px;min-width:118px;max-width:185px}
.view-seg{display:inline-flex;border:1px solid var(--border-strong);border-radius:var(--radius-sm);overflow:hidden;background:var(--surface)}
.view-seg button{border:none;background:transparent;padding:5px 10px;font:inherit;font-size:12px;font-weight:600;color:var(--muted);cursor:pointer;white-space:nowrap}
.view-seg button+button{border-left:1px solid var(--border)}
.view-seg button[aria-pressed=true]{background:var(--accent-soft);color:var(--accent-hover)}
.toolbar-meta{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:10px;font-size:12.5px;color:var(--muted)}
.active-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.fchip{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:500;background:var(--accent-soft);border:1px solid var(--accent-border);color:var(--accent-hover)}
.fchip button{background:none;border:none;color:inherit;font:inherit;font-weight:700;cursor:pointer;padding:0 2px;line-height:1}

/* Data Tables */
.table-wrap{overflow-x:auto;max-width:100%}
.table{width:100%;border-collapse:collapse;font-size:13px}
.table th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);font-weight:600;padding:9px 12px;border-bottom:1px solid var(--border);background:var(--surface-subtle);white-space:nowrap}
.table th button.sort-btn{display:inline-flex;align-items:center;gap:4px;background:none;border:none;padding:0;font:inherit;color:inherit;text-transform:inherit;letter-spacing:inherit;cursor:pointer;white-space:nowrap}
.table th button.sort-btn:hover{color:var(--text)}
.table th button.sort-btn.active{color:var(--accent-hover)}
.table td{padding:9px 12px;border-bottom:1px solid var(--border);vertical-align:middle;font-variant-numeric:tabular-nums;color:var(--text-secondary)}
.table tbody tr:hover{background:var(--surface-hover)}
.table tbody tr:last-child td{border-bottom:none}
.table tbody tr.row-selected{background:var(--accent-soft)}

/* Compact 7-column Endpoint Table — fixed proportions, ~54px rows, zero awkward wrapping */
.ep-table{table-layout:fixed;width:100%;min-width:860px}
.ep-table .col-host{width:28%}
.ep-table .col-prov{width:14%}
.ep-table .col-ca{width:16%}
.ep-table .col-val{width:10%}
.ep-table .col-pol{width:14%}
.ep-table .col-pq{width:10%}
.ep-table .col-act{width:8%}
.ep-table td{padding:8px 10px;height:54px}
.ep-table th{padding:9px 10px}
.ep-table td.cell-act,.ep-table th.cell-act{text-align:right}
.cell-primary{display:flex;align-items:center;gap:6px;min-width:0}
.host-btn{background:none;border:none;padding:0;color:var(--text);font:inherit;font-size:13px;font-weight:600;cursor:pointer;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;display:block}
.host-btn:hover{color:var(--accent);text-decoration:underline}
.cell-sub{font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px;line-height:1.35}
.ca-name{font-weight:600;color:var(--text);font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.exp-ok{color:var(--muted)}.exp-warn{color:var(--warning);font-weight:600}.exp-bad{color:var(--danger);font-weight:600}

/* Wide Technical Columns Table (opt-in view with sticky hostname) */
.tech-table{min-width:1480px;table-layout:auto}
.tech-table th:first-child,.tech-table td:first-child{position:sticky;left:0;z-index:2;background:var(--surface);border-right:1px solid var(--border);min-width:230px;max-width:260px}
.tech-table thead th:first-child{background:var(--surface-subtle);z-index:3}
.tech-table tbody tr:hover td:first-child{background:var(--surface-hover)}
.tech-table td{white-space:nowrap}
.tech-table td.tech-action{white-space:normal;min-width:260px;max-width:340px;font-size:12px;color:var(--muted)}

/* Mobile Endpoint Cards (shown <= 768px instead of shrunken table) */
.ep-cards{display:none;padding:10px 12px}
.ep-card{border:1px solid var(--border);border-radius:var(--radius);padding:11px 12px;margin-bottom:8px;background:var(--surface)}
.ep-card:last-child{margin-bottom:0}
.ep-card-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.ep-card-host{min-width:0;flex:1}
.ep-card-host .host-btn{white-space:normal;word-break:break-word;overflow:visible}
.ep-card-meta{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:8px;padding-top:8px;border-top:1px solid var(--border);font-size:12px;color:var(--text-secondary)}
.ep-card-statuses{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:7px}

/* Accessible Slide-Over Endpoint Detail Drawer */
.drawer-backdrop{position:fixed;inset:0;background:rgba(16,24,40,.36);z-index:40}
.drawer-backdrop[hidden]{display:none}
.drawer{position:fixed;top:0;right:0;bottom:0;width:min(760px,100vw);background:var(--surface);border-left:1px solid var(--border);box-shadow:var(--shadow-drawer);z-index:45;display:flex;flex-direction:column;overflow:hidden}
.drawer[hidden]{display:none}
.drawer-head{padding:16px 20px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:flex-start;gap:12px;background:var(--surface)}
.drawer-body{padding:18px 20px 32px;overflow-y:auto;flex:1}
.drawer-section{margin-top:18px;padding-top:16px;border-top:1px solid var(--border)}
.drawer-section:first-child{margin-top:0;padding-top:0;border-top:none}
.kv-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;padding:12px 14px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface-subtle);margin:12px 0}
.kv-label{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.03em;color:var(--muted)}
.kv-val{font-size:12.5px;font-weight:600;color:var(--text);margin-top:3px;word-break:break-word}
.kv-val code{font-size:11.5px;word-break:break-all}
.chain-card{border:1px solid var(--border);border-radius:var(--radius-sm);padding:10px 12px;margin-bottom:8px;background:var(--surface-subtle)}
.chain-card.bad{border-color:var(--danger-border);background:var(--danger-soft)}
.chain-card.warn{border-color:var(--warning-border);background:var(--warning-soft)}
details.evidence{border:1px solid var(--border);border-radius:var(--radius-sm);padding:6px 10px;margin-top:8px;background:var(--surface)}
details.evidence>summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--text-secondary)}

/* Timeline & Trends */
.timeline-rail{position:relative;padding-left:20px;margin-top:8px}
.timeline-rail::before{content:"";position:absolute;left:5px;top:6px;bottom:6px;width:2px;background:var(--border)}
.tl-row{position:relative;padding:10px 14px;border:1px solid var(--border);border-radius:var(--radius-sm);margin-bottom:8px;background:var(--surface)}
.tl-row::before{content:"";position:absolute;left:-20px;top:15px;width:12px;height:12px;border-radius:50%;background:var(--surface);border:2.5px solid var(--accent)}
.tl-row.confirmed_deadline{border-left:3px solid var(--danger-dot)}
.tl-row.confirmed_deadline::before{border-color:var(--danger-dot);background:var(--danger-soft)}
.tl-row.internal_target{border-left:3px solid var(--warning-dot)}
.tl-row.internal_target::before{border-color:var(--warning-dot);background:var(--warning-soft)}
.tl-row.provider_milestone{border-left:3px solid var(--accent)}
.tl-row.tl-past{opacity:.76;background:var(--surface-subtle)}
.tl-row.tl-past::before{border-color:var(--neutral-dot)}
.tl-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.tl-date{font-weight:700;font-size:13px;font-variant-numeric:tabular-nums;color:var(--text)}
.tl-title{font-weight:600;font-size:13.5px;color:var(--text);margin-top:4px}

.bar-track{height:10px;border-radius:999px;background:var(--surface-subtle);border:1px solid var(--border);overflow:hidden;display:flex;margin:8px 0}
.bar-seg{height:100%}
.bar-legend{display:flex;flex-wrap:wrap;gap:10px 16px;font-size:12px;color:var(--text-secondary)}
.bar-legend-item{display:inline-flex;align-items:center;gap:6px;font-variant-numeric:tabular-nums}
.swatch{width:9px;height:9px;border-radius:2px;flex:none}
.chart-svg{width:100%;height:190px;display:block;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface-subtle)}

/* Provider Intelligence Inbox */
.inbox-row{border-bottom:1px solid var(--border);padding:11px 16px;background:var(--surface)}
.inbox-row:last-child{border-bottom:none}
.inbox-row.is-pending{background:#fffdf7}
.inbox-summary{display:grid;grid-template-columns:148px minmax(0,1fr) 98px 98px 124px 218px;gap:10px;align-items:center}
.inbox-actions{display:flex;align-items:center;justify-content:flex-end;gap:6px;white-space:nowrap}
.inbox-title{font-weight:600;font-size:13px;color:var(--text)}
.inbox-rel{font-size:12px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inbox-details{margin-top:10px;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface-subtle);font-size:12.5px}
.inbox-details[hidden]{display:none}
.chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.chip{display:inline-flex;align-items:center;border:1px solid var(--border);background:var(--surface);border-radius:999px;padding:2px 8px;font-size:11.5px;color:var(--text-secondary);white-space:nowrap}

/* Forms & Settings */
label{display:block;font-size:12px;font-weight:600;margin-bottom:4px;color:var(--text-secondary)}
input[type=search],input[type=text],input[type=email],input[type=number],input[type=date],select,textarea{width:100%;padding:7px 10px;font:inherit;font-size:13px;color:var(--text);background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--radius-sm)}
textarea{min-height:76px;resize:vertical}
.field{margin-bottom:11px}
.form-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.checkbox{display:flex;align-items:flex-start;gap:8px;font-size:13px;font-weight:500;color:var(--text-secondary);cursor:pointer}
.checkbox input{width:auto;margin-top:2px}
pre.report-box{white-space:pre-wrap;word-break:break-word;background:var(--surface-subtle);border:1px solid var(--border);border-radius:var(--radius-sm);padding:12px;max-height:320px;overflow:auto;margin:0}

/* Responsive Breakpoints */
@media (max-width:1100px){
  .kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .inbox-summary{grid-template-columns:126px minmax(0,1fr) 96px 110px 212px}
  .inbox-col-eff{display:none}
}
@media (max-width:960px){
  .grid-2,.obs-strip{grid-template-columns:1fr}
  .q-table th{width:40%}
  .inbox-summary{grid-template-columns:minmax(0,1fr) auto;gap:6px}
  .inbox-col-pub,.inbox-col-eff,.inbox-col-prov{display:none}
  .inbox-mobile-meta{display:flex !important}
}
.inbox-mobile-meta{display:none;flex-wrap:wrap;gap:6px;margin-bottom:4px;font-size:11.5px;color:var(--muted)}
@media (max-width:768px){
  .kv-grid{grid-template-columns:1fr}
  .container{padding:16px 14px 44px}
  .app-header-inner{padding:10px 14px}
  .tabs-inner{padding:0 10px}
  .nav-user{display:none}
  .kpi-grid{grid-template-columns:1fr}
  .form-grid-2{grid-template-columns:1fr}
  .toolbar{padding:12px 14px}
  .search-wrap{max-width:none;flex:1 1 100%}
  .filter-sel{flex:1 1 calc(50% - 4px);max-width:none;min-width:130px}
  .ep-table-mode-compact .table-wrap{display:none}
  .ep-table-mode-compact .ep-cards{display:block}
  .q-table,.q-table tbody,.q-table tr,.q-table th,.q-table td{display:block;width:100%}
  .q-table tr{padding:8px 0}
  .q-table th{padding:0 0 3px}
  .q-table td{padding:2px 0}
  .q-table td.q-st{width:auto;padding-right:0}
  .drawer{width:100vw}
}
`;

const TLS_BODY = `
<a class="skip" href="#main">Skip to content</a>
<header class="app-header">
  <div class="app-header-inner">
    <a class="brand" href="/">CFLab</a>
    <nav class="nav" aria-label="Primary">
      <span class="nav-user" id="who">Checking session…</span>
      <a href="/">Operations</a>
      <a href="/publishing">Publishing</a>
      <a href="/tls-readiness" class="active" aria-current="page">TLS Readiness</a>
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
    <button class="tab" role="tab" id="tabbtn-endpoints" aria-controls="tab-endpoints" aria-selected="false" tabindex="-1" data-tab="endpoints">Endpoint Inventory <span class="tab-count" id="tabcount-endpoints"></span></button>
    <button class="tab" role="tab" id="tabbtn-timeline" aria-controls="tab-timeline" aria-selected="false" tabindex="-1" data-tab="timeline">Migration Timeline &amp; Trends</button>
    <button class="tab" role="tab" id="tabbtn-intel" aria-controls="tab-intel" aria-selected="false" tabindex="-1" data-tab="intel">Provider Intelligence &amp; Policies <span class="tab-count warn" id="tabcount-intel"></span></button>
    <button class="tab" role="tab" id="tabbtn-settings" aria-controls="tab-settings" aria-selected="false" tabindex="-1" data-tab="settings">Alerts &amp; Settings <span class="tab-count warn" id="tabcount-alerts"></span></button>
  </div>
</div>
<main id="main" class="container">
  <div class="page-head">
    <div>
      <h1>TLS &amp; Cryptographic Readiness</h1>
      <p class="lede">Portfolio observability for certificate validity, browser trust policies, post-quantum key exchange, and Merkle Tree Certificates. Measured facts only; no automated remediation.</p>
    </div>
    <div class="page-head-meta">
      <span class="policy-pill" id="policy-badge">Policy loading…</span>
      <button type="button" class="btn btn-primary btn-small" id="btn-rescan" hidden>Trigger rescan</button>
      <span class="policy-pill" id="rescan-mode-pill" title="Automated scans run via GitHub Actions on the configured schedule. Configure TLS_GITHUB_DISPATCH_TOKEN to enable one-click UI dispatch.">Scheduled scan</span>
      <button type="button" class="btn btn-secondary btn-small" id="btn-export-json">Export JSON</button>
      <button type="button" class="btn btn-secondary btn-small" id="btn-export-csv">Export CSV</button>
      <button type="button" class="btn btn-secondary btn-small" id="btn-reload">Reload</button>
    </div>
  </div>
  <div id="global-msg" class="msg" role="status" aria-live="polite"></div>

  <!-- TAB 1: EXECUTIVE SUMMARY -->
  <section id="tab-overview" role="tabpanel" aria-labelledby="tabbtn-overview" tabindex="0">
    <div id="summary-cards">
      <div class="kpi-grid"><div class="kpi-card"><div class="kpi-label">Loading summary…</div></div></div>
    </div>

    <section class="panel" aria-labelledby="fiveq-title">
      <div class="panel-head">
        <div><h2 id="fiveq-title">Portfolio readiness checklist</h2><p>Direct answers to the five core observatory questions from the latest verified probe run.</p></div>
      </div>
      <div id="five-questions"><p class="muted">Loading…</p></div>
    </section>

    <section class="panel" aria-labelledby="open-alerts-title">
      <div class="panel-head">
        <div><h2 id="open-alerts-title">Open correlated incidents</h2><p>Provider-wide and endpoint-level findings grouped by shared dependency.</p></div>
        <button type="button" class="btn btn-ghost btn-xs" data-goto-tab="settings">Manage alerts &amp; settings &rarr;</button>
      </div>
      <div id="open-alerts"><p class="muted">Loading…</p></div>
    </section>

    <div class="grid-2">
      <section class="panel" aria-labelledby="exp-title">
        <div class="panel-head"><div><h2 id="exp-title">Upcoming certificate expirations</h2><p>Monitored certificates expiring within 45 days.</p></div></div>
        <div id="expirations" class="table-wrap"><p class="muted">Loading…</p></div>
      </section>
      <section class="panel" aria-labelledby="probe-title">
        <div class="panel-head"><div><h2 id="probe-title">Probe execution health</h2><p>Recent scan runs, reachability, and freshness.</p></div></div>
        <div id="probe-health"><p class="muted">Loading…</p></div>
      </section>
    </div>
  </section>

  <!-- TAB 2: ENDPOINT INVENTORY -->
  <section id="tab-endpoints" role="tabpanel" aria-labelledby="tabbtn-endpoints" tabindex="0" hidden>
    <div id="incident-banner"></div>
    <section class="panel panel-tight ep-table-mode-compact" id="inventory-panel">
      <div class="toolbar">
        <div class="toolbar-top">
          <div class="quick-pills" role="group" aria-label="Quick status filters" id="quick-filters">
            <button type="button" class="qpill" data-qf="all" aria-pressed="true">All <span class="qpill-n" id="qf-n-all"></span></button>
            <button type="button" class="qpill" data-qf="exposed" aria-pressed="false">Exposed <span class="qpill-n" id="qf-n-exposed"></span></button>
            <button type="button" class="qpill" data-qf="compliant" aria-pressed="false">Compliant <span class="qpill-n" id="qf-n-compliant"></span></button>
            <button type="button" class="qpill" data-qf="unreachable" aria-pressed="false">Unreachable <span class="qpill-n" id="qf-n-unreachable"></span></button>
            <button type="button" class="qpill" data-qf="stale" aria-pressed="false">Stale <span class="qpill-n" id="qf-n-stale"></span></button>
            <button type="button" class="qpill" data-qf="paused" aria-pressed="false">Paused <span class="qpill-n" id="qf-n-paused"></span></button>
            <button type="button" class="qpill" data-qf="retired" aria-pressed="false">Retired <span class="qpill-n" id="qf-n-retired"></span></button>
          </div>
          <div class="btn-row">
            <div class="view-seg" role="group" aria-label="Table column density">
              <button type="button" id="view-compact" aria-pressed="true">Compact</button>
              <button type="button" id="view-technical" aria-pressed="false">All columns</button>
            </div>
            <button type="button" class="btn btn-secondary btn-xs" id="btn-reset-filters" hidden>Reset filters</button>
          </div>
        </div>
        <div class="toolbar-controls">
          <div class="search-wrap">
            <label class="sr-only" for="f-search">Search endpoints</label>
            <input id="f-search" type="search" placeholder="Search hostname, application, CA…">
          </div>
          <label class="sr-only" for="f-provider">Provider</label>
          <select id="f-provider" class="filter-sel" aria-label="Filter by provider"><option value="">All providers</option></select>
          <label class="sr-only" for="f-ca">Certificate authority</label>
          <select id="f-ca" class="filter-sel" aria-label="Filter by certificate authority"><option value="">All CAs</option></select>
          <label class="sr-only" for="f-app">Application</label>
          <select id="f-app" class="filter-sel" aria-label="Filter by application"><option value="">All applications</option></select>
          <label class="sr-only" for="f-policy">Policy compliance</label>
          <select id="f-policy" class="filter-sel" aria-label="Filter by policy compliance">
            <option value="">All policy states</option>
            <option value="noncompliant">Exposed / Noncompliant</option>
            <option value="compliant">Compliant</option>
            <option value="at_risk">At risk</option>
            <option value="insufficient_evidence">Insufficient evidence</option>
            <option value="not_applicable">Not applicable</option>
          </select>
          <label class="sr-only" for="f-sort">Sort by</label>
          <select id="f-sort" class="filter-sel" aria-label="Sort endpoints">
            <option value="hostname">Sort: Hostname</option>
            <option value="policy">Sort: Future policy</option>
            <option value="expiry">Sort: Expiration</option>
            <option value="validity">Sort: TLS validity</option>
            <option value="provider">Sort: Provider</option>
            <option value="ca">Sort: CA</option>
            <option value="last_scan">Sort: Last scan</option>
          </select>
        </div>
        <div class="toolbar-meta">
          <div id="endpoints-count" class="num">Loading inventory…</div>
          <div id="active-filter-chips" class="active-chips"></div>
        </div>
      </div>
      <div id="endpoints-table" class="table-wrap"><p class="muted" style="padding:18px">Loading…</p></div>
      <div id="endpoints-cards" class="ep-cards" aria-label="Endpoint inventory cards"></div>
    </section>
  </section>

  <!-- TAB 3: MIGRATION TIMELINE & TRENDS -->
  <section id="tab-timeline" role="tabpanel" aria-labelledby="tabbtn-timeline" tabindex="0" hidden>
    <section class="panel" aria-labelledby="trends-title">
      <div class="panel-head">
        <div><h2 id="trends-title">Portfolio readiness &amp; historical trends</h2><p>Measured compliance, post-quantum key exchange coverage, and CA distribution over time.</p></div>
      </div>
      <div id="trends-charts"><p class="muted">Loading…</p></div>
      <div id="trends-table" class="table-wrap" style="margin-top:14px"></div>
    </section>

    <section class="panel" aria-labelledby="timeline-title">
      <div class="panel-head">
        <div><h2 id="timeline-title">Operational escalation &amp; browser policy timeline</h2><p>Confirmed browser deadlines are visually separated from internal escalation checkpoints and provider commitments.</p></div>
        <div class="quick-pills" role="group" aria-label="Filter timeline items" id="timeline-filters">
          <button type="button" class="qpill" data-tlf="all" aria-pressed="true">All</button>
          <button type="button" class="qpill" data-tlf="upcoming" aria-pressed="false">Upcoming</button>
          <button type="button" class="qpill" data-tlf="internal_target" aria-pressed="false">Escalation schedule</button>
          <button type="button" class="qpill" data-tlf="confirmed_deadline" aria-pressed="false">Browser deadlines</button>
          <button type="button" class="qpill" data-tlf="provider_milestone" aria-pressed="false">Provider milestones</button>
        </div>
      </div>
      <div id="timeline-list"><p class="muted">Loading…</p></div>
    </section>
  </section>

  <!-- TAB 4: PROVIDER INTELLIGENCE & POLICIES -->
  <section id="tab-intel" role="tabpanel" aria-labelledby="tabbtn-intel" tabindex="0" hidden>
    <section class="panel panel-tight" aria-labelledby="intel-list-title">
      <div class="toolbar">
        <div class="panel-head" style="margin-bottom:10px">
          <div>
            <h2 id="intel-list-title">Provider intelligence inbox</h2>
            <p>Collected provider announcements and standards updates. Informational only — human review is required before updating policy rules.</p>
          </div>
          <span class="pill pill-info" id="intel-review-summary">Loading…</span>
        </div>
        <div class="toolbar-top" style="margin-bottom:0">
          <div class="quick-pills" role="group" aria-label="Filter intelligence by review status" id="intel-status-filters">
            <button type="button" class="qpill" data-isf="pending_review" aria-pressed="true">Pending review <span class="qpill-n" id="isf-n-pending"></span></button>
            <button type="button" class="qpill" data-isf="all" aria-pressed="false">All <span class="qpill-n" id="isf-n-all"></span></button>
            <button type="button" class="qpill" data-isf="reviewed" aria-pressed="false">Reviewed <span class="qpill-n" id="isf-n-reviewed"></span></button>
            <button type="button" class="qpill" data-isf="dismissed" aria-pressed="false">Dismissed <span class="qpill-n" id="isf-n-dismissed"></span></button>
          </div>
          <div class="btn-row" style="gap:8px">
            <label class="sr-only" for="intel-search">Search intelligence</label>
            <input id="intel-search" type="search" placeholder="Search title, provider…" style="width:210px;padding:6px 10px">
            <select id="intel-provider-filter" style="width:165px;padding:6px 8px" aria-label="Filter intelligence by provider"><option value="">All providers</option></select>
          </div>
        </div>
      </div>
      <div id="intel-list"><p class="muted" style="padding:18px">Loading…</p></div>
    </section>

    <section class="panel" aria-labelledby="policy-reg-title">
      <div class="panel-head">
        <div><h2 id="policy-reg-title">Executable versioned policy registry</h2><p>Authoritative rules evaluated by the compliance engine. Separate from informational provider announcements above.</p></div>
        <span class="pill pill-ok" id="policy-registry-version"></span>
      </div>
      <div id="policy-rules" class="table-wrap"><p class="muted">Loading…</p></div>
    </section>
  </section>

  <!-- TAB 5: ALERTS & SETTINGS -->
  <section id="tab-settings" role="tabpanel" aria-labelledby="tabbtn-settings" tabindex="0" hidden>
    <div class="section-label" style="margin-top:0">Operational Alerts &amp; Incident History</div>
    <section class="panel" aria-labelledby="alerts-mgmt-title">
      <div class="panel-head">
        <div><h2 id="alerts-mgmt-title">Active correlated incidents &amp; alerts</h2><p>Correlated dependency incidents and endpoint alerts with first/last seen timestamps and acknowledgment state.</p></div>
        <span class="pill" id="alerts-open-pill">Loading…</span>
      </div>
      <div id="settings-alerts-open"><p class="muted">Loading…</p></div>
    </section>

    <section class="panel" aria-labelledby="alerts-hist-title">
      <div class="panel-head">
        <div><h2 id="alerts-hist-title">Recovery history</h2><p>Previously resolved operational alerts and cleared exposures.</p></div>
      </div>
      <div id="settings-alerts-resolved"><p class="muted">Loading…</p></div>
    </section>

    <div class="section-label">Configuration &amp; Delivery Controls</div>
    <div class="grid-2">
      <section class="panel">
        <div class="panel-head">
          <div><h2>Notification settings</h2><p>Email alerts and weekly digests remain off until explicitly enabled by an administrator.</p></div>
          <span class="pill" id="notif-status-pill">Loading…</span>
        </div>
        <div id="notif-disabled-banner"></div>
        <form id="notif-form">
          <div class="field"><label class="checkbox"><input type="checkbox" id="s-enabled"> Enable email notifications</label></div>
          <div class="field"><label for="s-email">Recipient email</label><input type="email" id="s-email" placeholder="operator@example.com"></div>
          <div class="field">
            <label for="s-day">Weekly report day (UTC)</label>
            <select id="s-day">
              <option value="0">Sunday (0)</option>
              <option value="1">Monday (1)</option>
              <option value="2">Tuesday (2)</option>
              <option value="3">Wednesday (3)</option>
              <option value="4">Thursday (4)</option>
              <option value="5">Friday (5)</option>
              <option value="6">Saturday (6)</option>
            </select>
          </div>
          <div class="field"><label class="checkbox"><input type="checkbox" id="s-imm"> Immediate alerts (invalid certs, noncompliance, regressions, expiry)</label></div>
          <div class="field"><label class="checkbox"><input type="checkbox" id="s-rec"> Recovery notifications when conditions clear</label></div>
          <div class="btn-row">
            <button type="submit" class="btn btn-primary btn-small">Save notification settings</button>
            <button type="button" class="btn btn-secondary btn-small" id="btn-test-email">Send test email</button>
          </div>
        </form>
        <div id="notif-msg" class="msg" role="status" aria-live="polite" style="margin-top:10px"></div>
      </section>

      <section class="panel">
        <div class="panel-head"><div><h2>Thresholds &amp; retention</h2><p>Deterministic expiration, staleness, failure streak, and observation retention settings.</p></div></div>
        <form id="thresh-form">
          <div class="form-grid-2">
            <div class="field"><label for="t-warn">Expiry warning (days)</label><input type="number" id="t-warn" min="1" max="90"></div>
            <div class="field"><label for="t-crit">Expiry critical (days)</label><input type="number" id="t-crit" min="1" max="90"></div>
            <div class="field"><label for="t-stale">Stale threshold (hours)</label><input type="number" id="t-stale" min="2" max="168"></div>
            <div class="field"><label for="t-streak">Failure streak alert</label><input type="number" id="t-streak" min="1" max="20"></div>
            <div class="field"><label for="t-ret">Detailed retention (days)</label><input type="number" id="t-ret" min="7" max="3650"></div>
            <div class="field"><label for="t-target">Internal target date</label><input type="date" id="t-target"></div>
          </div>
          <button type="submit" class="btn btn-primary btn-small">Save thresholds</button>
        </form>
        <div id="thresh-msg" class="msg" role="status" aria-live="polite" style="margin-top:10px"></div>
      </section>
    </div>

    <section class="panel" aria-labelledby="rescan-cfg-title">
      <div class="panel-head">
        <div><h2 id="rescan-cfg-title">Probe scheduling &amp; on-demand rescan</h2><p>Cloudflare Workers cannot inspect raw TLS handshakes; probes execute in pinned GitHub Actions runners.</p></div>
        <span class="pill" id="rescan-dispatch-pill">Checking…</span>
      </div>
      <div id="rescan-status-body"><p class="muted">Loading…</p></div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <div><h2>Weekly operational report preview</h2><p>Subject: CF Lab — TLS &amp; Cryptographic Readiness Report</p></div>
        <button type="button" class="btn btn-secondary btn-small" id="btn-send-weekly">Send weekly report now</button>
      </div>
      <pre id="weekly-preview" class="report-box">Loading…</pre>
    </section>

    <section class="panel">
      <div class="panel-head"><div><h2>Notification delivery &amp; rescan log</h2><p>Deduplicated email delivery attempts and audited on-demand rescan requests.</p></div></div>
      <div id="notif-history" class="table-wrap"><p class="muted">Loading…</p></div>
    </section>
  </section>
</main>

<!-- Accessible Slide-Over Endpoint Detail Drawer -->
<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
<aside id="endpoint-detail-panel" class="drawer" role="dialog" aria-modal="true" aria-labelledby="detail-title" hidden>
  <div class="drawer-head">
    <div style="min-width:0">
      <h2 id="detail-title" style="word-break:break-word">Endpoint detail</h2>
      <p id="detail-subtitle" class="hint"></p>
    </div>
    <div class="btn-row" style="flex:none">
      <button type="button" class="btn btn-secondary btn-xs" id="btn-rescan-single" hidden>Rescan</button>
      <button type="button" class="btn btn-secondary btn-xs" id="btn-close-detail" aria-label="Close endpoint detail">Close (Esc)</button>
    </div>
  </div>
  <div id="detail-body" class="drawer-body"></div>
</aside>
`;

export const TLS_SCRIPT = `
(function(){
  var SESSION_KEY='cflab_session';
  var UI_STATE_KEY='cflab_tls_ui_state_v1';
  var state={
    summary:null,
    allEndpoints:null,
    endpoints:null,
    trends:null,
    intel:null,
    settings:null,
    alerts:null,
    selectedEndpointId:null,
    lastFocusEl:null,
    loaded:{},
    ui:{
      tab:'overview',
      qf:'all',
      viewMode:'compact',
      sort:'hostname',
      dir:'asc',
      incidentFilter:null,
      timelineFilter:'all',
      intelStatus:'pending_review',
      intelProvider:'',
      intelSearch:''
    }
  };

  function loadUiState(){
    try{
      var raw=sessionStorage.getItem(UI_STATE_KEY);
      if(!raw)return;
      var parsed=JSON.parse(raw);
      if(parsed&&typeof parsed==='object'){
        ['tab','qf','viewMode','sort','dir','timelineFilter','intelStatus','intelProvider','intelSearch'].forEach(function(k){
          if(typeof parsed[k]==='string')state.ui[k]=parsed[k];
        });
        if(parsed.filters&&typeof parsed.filters==='object'){
          ['f-search','f-provider','f-policy','f-ca','f-app'].forEach(function(id){
            var el=document.getElementById(id);
            if(el&&typeof parsed.filters[id]==='string')el.value=parsed.filters[id];
          });
        }
      }
    }catch(e){}
  }

  function saveUiState(){
    try{
      var filters={};
      ['f-search','f-provider','f-policy','f-ca','f-app'].forEach(function(id){
        var el=document.getElementById(id);
        if(el)filters[id]=el.value||'';
      });
      sessionStorage.setItem(UI_STATE_KEY,JSON.stringify({
        tab:state.ui.tab,
        qf:state.ui.qf,
        viewMode:state.ui.viewMode,
        sort:state.ui.sort,
        dir:state.ui.dir,
        timelineFilter:state.ui.timelineFilter,
        intelStatus:state.ui.intelStatus,
        intelProvider:state.ui.intelProvider,
        intelSearch:state.ui.intelSearch,
        filters:filters
      }));
    }catch(e){}
  }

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

  // Concise presentation formatters (originals always preserved in title/detail/exports)
  var MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  function fmtShortDate(iso){
    if(!iso)return '—';
    var m=/^(\\d{4})-(\\d{2})-(\\d{2})/.exec(String(iso));
    if(!m)return String(iso).slice(0,10);
    var mo=parseInt(m[2],10)-1;
    return (MONTHS[mo]||m[2])+' '+parseInt(m[3],10)+', '+m[1];
  }
  function fmtDateTime(iso){return iso?String(iso).slice(0,16).replace('T',' ')+'Z':'—'}
  function fmtPct(v){return v==null?'n/a':v+'%'}

  function fmtProvider(p){
    var map={
      'cloudflare-workers':'Cloudflare Workers',
      'cloudflare-pages':'Cloudflare Pages',
      'cloudflare-r2':'Cloudflare R2',
      'cloudflare':'Cloudflare',
      'github-pages':'GitHub Pages',
      'external':'External',
      'unknown':'Unknown'
    };
    return map[p]||String(p||'Unknown');
  }

  function fmtCA(ca){
    if(!ca)return '—';
    var s=String(ca).trim();
    if(/^Google Trust Services(?: LLC)?\\s+/i.test(s))return 'GTS '+s.replace(/^Google Trust Services(?: LLC)?\\s+/i,'');
    if(/^Let's Encrypt\\s+/i.test(s))return 'LE '+s.replace(/^Let's Encrypt\\s+/i,'');
    if(/^DigiCert\\s+/i.test(s)&&s.length>22)return s.slice(0,21)+'…';
    return s;
  }

  function statusDot(tone,label,title){
    return '<span class="status status-'+tone+'"'+(title?' title="'+esc(title)+'"':'')+'><span class="status-dot" aria-hidden="true"></span><span>'+esc(label)+'</span></span>';
  }

  function pill(tone,label,title){
    return '<span class="pill'+(tone?' pill-'+tone:'')+'"'+(title?' title="'+esc(title)+'"':'')+'>'+esc(label)+'</span>';
  }

  function fmtValidity(v){
    if(v==='valid')return statusDot('ok','Valid','Certificate valid and trusted today');
    if(v==='expiring_soon')return statusDot('warn','Expiring','Certificate expiring within warning threshold');
    if(v==='invalid')return statusDot('bad','Invalid','Certificate chain or hostname validation failed');
    if(v==='unreachable')return statusDot('bad','Unreachable','TLS handshake or DNS lookup failed');
    if(v==='not_monitored')return statusDot('muted','Not monitored','Excluded from monitoring by an operator (paused or retired). Historical observations are retained but are not an actionable health signal');
    return statusDot('muted','Unverified','No current verification available');
  }

  // Acknowledgment / paused / retired are three distinct operational states and
  // must never be presented as interchangeable.
  function fmtLifecycleTag(e){
    var st=e&&(e.lifecycle_state||e.monitoring_status)||'active';
    if(st==='retired')return ' <span class="tag-mini retired" title="Retirement confirmed: excluded from scheduled probes, alerting, and compliance denominators">Retired</span>';
    if(st==='paused')return ' <span class="tag-mini warn" title="Monitoring paused: excluded from scheduled probes, alerting, and compliance denominators until reactivated">Paused</span>';
    return '';
  }

  function fmtPolicy(ep){
    if(ep.future_policy_exposure)return statusDot('warn','Exposed (Mar \\'27)','Valid today; chains to ECDSA P-256 CA affected by Chrome March 15, 2027 cutoff');
    var s=ep.policy_status;
    if(s==='compliant')return statusDot('ok','Compliant','Complies with all evaluated policy rules');
    if(s==='at_risk')return statusDot('warn','At risk','Approaching policy threshold');
    if(s==='noncompliant')return statusDot('bad','Active fail','Fails an active mandatory policy rule');
    if(s==='not_applicable')return statusDot('muted','Excluded','Excluded from policy enforcement');
    return statusDot('muted','Unverified','Insufficient evidence to evaluate policy');
  }

  function fmtPqKex(s,group){
    var tip=group?'Negotiated group: '+group:undefined;
    if(s==='verified_hybrid_pq')return statusDot('ok','Hybrid PQ',tip||'Verified hybrid post-quantum key exchange');
    if(s==='classical_only')return statusDot('warn','Classical',tip||'Classical key exchange only');
    if(s==='unsupported_by_probe')return statusDot('muted','Probe n/a','Probe client could not negotiate hybrid PQ');
    return statusDot('muted','Unknown',tip||'Key exchange group not observed');
  }

  function fmtPqAuth(s){
    if(s==='verified')return statusDot('ok','Verified PQ');
    if(s==='classical_only')return statusDot('muted','Classical');
    return statusDot('muted','Unknown');
  }

  function fmtMtc(s){
    if(s==='verified')return statusDot('ok','Verified');
    if(s==='not_observed')return statusDot('muted','Not observed');
    if(s==='probe_insufficient')return statusDot('info','Probe limited','Standard TLS probe cannot yet verify Merkle Tree Certificates');
    return statusDot('muted','Unknown');
  }

  function fmtExpirySub(ep){
    if(!ep.leaf_not_after)return '<span class="muted">No cert observed</span>';
    var d=ep.days_until_expiry;
    var dStr=d!=null?(Math.round(d)+'d'):'';
    var cls=d==null?'exp-ok':d<=7?'exp-bad':d<=21?'exp-warn':'exp-ok';
    return '<span class="'+cls+'">'+esc(fmtShortDate(ep.leaf_not_after))+(dStr?' · '+esc(dStr):'')+'</span>';
  }

  function getScanSchedule(){
    return (state.settings&&state.settings.scan_schedule)||{cron:'',label:'Configured schedule',workflow_file:'configured GitHub Actions workflow',workflow_name:'TLS readiness workflow'};
  }

  function syncRescanControls(){
    var enabled=Boolean(state.settings&&state.settings.github_dispatch_configured);
    var topBtn=document.getElementById('btn-rescan');
    var topPill=document.getElementById('rescan-mode-pill');
    var singleBtn=document.getElementById('btn-rescan-single');
    if(topBtn)topBtn.hidden=!enabled;
    if(topPill){
      topPill.hidden=enabled;
      var sched=state.settings&&state.settings.scan_schedule;
      if(sched&&sched.label){
        topPill.textContent='Scheduled scan · '+sched.label;
        topPill.title='Automated scan schedule ('+(sched.cron||sched.label)+') via '+(sched.workflow_file||'GitHub Actions')+'. Configure TLS_GITHUB_DISPATCH_TOKEN to enable one-click UI dispatch.';
      }
    }
    if(singleBtn)singleBtn.hidden=!enabled;
  }

  function nextEscalationText(s){
    var ms=(s&&s.deadlines&&s.deadlines.operational_milestones)||[];
    for(var i=0;i<ms.length;i++){
      if(ms[i].days_remaining>=0)return fmtShortDate(ms[i].date)+' ('+ms[i].title+')';
    }
    return s&&s.deadlines?fmtShortDate(s.deadlines.internal_target_date):'Feb 15, 2027';
  }

  // --- TAB 1: EXECUTIVE SUMMARY ---
  function exclusionNote(s){
    var t=s.totals||{};
    var retired=Number(t.retired_endpoints||0);
    var paused=Number(t.paused_endpoints||0);
    var other=Math.max(0,Number(t.excluded_ineligible||0)-retired-paused);
    if(!(retired||paused||other))return '';
    return '<p class="hint" style="margin:10px 0 0" id="exclusion-note">Monitoring exclusions: <strong>'+retired+'</strong> retired · <strong>'+paused+'</strong> paused'
      +(other?' · <strong>'+other+'</strong> other':'')
      +' — excluded from every denominator above. Historical observations and audit records are retained.</p>';
  }

  function renderSummary(s){
    state.summary=s;
    document.getElementById('policy-badge').textContent='Policy '+s.policy_version+' · verified '+String(s.policy_verified_at||'').slice(0,10);
    var tcEp=document.getElementById('tabcount-endpoints');
    if(tcEp)tcEp.textContent=String(s.totals.monitored_eligible);
    var tcAl=document.getElementById('tabcount-alerts');
    if(tcAl){
      var openN=(s.open_alerts||[]).length;
      tcAl.textContent=openN?String(openN):'';
      tcAl.className='tab-count'+(openN?(s.open_alerts.some(function(a){return a.severity==='critical'})?' bad':' warn'):'');
    }

    var c=s.coverage;
    var activeFail=Math.max(0,(s.compliance.noncompliant||0)-(s.compliance.future_policy_exposure||0));
    var futureExp=s.compliance.future_policy_exposure||0;
    var openCount=(s.open_alerts||[]).length;
    var corrAffected=(s.open_alerts||[]).reduce(function(acc,a){return acc+Number(a.affected_count||1)},0);
    var ph=s.probe_health||{};

    var kpis=[
      {
        label:'Current TLS validity',
        val:s.validity.valid+' / '+c.denominator,
        sub:s.validity.invalid+' invalid · '+s.validity.unreachable+' unreachable · '+s.validity.expiring_soon+' expiring',
        accent:s.validity.invalid>0?'bad':s.validity.unreachable>0||s.validity.expiring_soon>0?'warn':'ok',
        badge:s.validity.invalid>0?pill('bad','Action needed'):s.validity.unreachable>0?pill('warn',s.validity.unreachable+' unreachable'):pill('ok','Healthy'),
        action:s.validity.unreachable>0?'filter:unreachable':'filter:all'
      },
      {
        label:'Future browser policy',
        val:s.compliance.compliant+' / '+c.denominator,
        sub:futureExp+' Mar 2027 exposure · '+activeFail+' active fail · '+s.compliance.insufficient_evidence+' unverified',
        accent:activeFail>0?'bad':futureExp>0?'warn':'ok',
        badge:activeFail>0?pill('bad',activeFail+' active fail'):futureExp>0?pill('warn',futureExp+' exposed'):pill('ok','Compliant'),
        action:futureExp>0?'filter:exposed':'filter:compliant'
      },
      {
        label:'Hybrid PQ key exchange',
        val:c.pq_kex.verified+' / '+c.denominator+' ('+fmtPct(c.pq_kex.verified_pct)+')',
        sub:c.pq_kex.classical_only+' classical · '+c.pq_kex.unknown_total+' unknown/unsupported',
        accent:c.pq_kex.classical_only>0?'warn':'ok',
        badge:pill('ok','ML-KEM'),
        action:'filter:all'
      },
      {
        label:'Endpoints requiring attention',
        val:String(s.totals.requiring_attention),
        sub:'Internal target '+fmtShortDate(s.deadlines.internal_target_date)+' ('+s.deadlines.days_to_internal_target+'d) · Chrome cutoff '+s.deadlines.days_to_google_enforcement+'d',
        accent:s.totals.requiring_attention>0?'warn':'ok',
        badge:s.totals.requiring_attention>0?pill('warn','Monitor'):pill('ok','Clear'),
        action:futureExp>0?'filter:exposed':'filter:all'
      },
      {
        label:'Open correlated incidents',
        val:String(openCount),
        sub:openCount?(corrAffected+' affected endpoint(s) · Next checkpoint: '+nextEscalationText(s)):'No open operational incidents',
        accent:openCount?'warn':'ok',
        badge:openCount?pill('warn','Open'):pill('ok','None'),
        action:'tab:settings'
      },
      {
        label:'Last successful scan',
        val:ph.last_successful_scan_at?(ph.stale?'Stale':'Fresh'):'Never',
        sub:(ph.last_successful_scan_at?fmtDateTime(ph.last_successful_scan_at)+(ph.age_hours!=null?' ('+ph.age_hours+'h ago)':''):'No probe runs recorded')+' · '+s.totals.monitored_eligible+' monitored',
        accent:ph.stale?'warn':'info',
        badge:ph.stale?pill('warn','Stale'):pill('ok','Active'),
        action:'tab:timeline'
      }
    ];

    var kpiHtml='<div class="kpi-grid">'+kpis.map(function(k){
      return '<button type="button" class="kpi-card accent-'+k.accent+'" data-summary-action="'+esc(k.action)+'">'
        +'<div class="kpi-head"><span class="kpi-label">'+esc(k.label)+'</span>'+k.badge+'</div>'
        +'<div class="kpi-value">'+esc(k.val)+'</div>'
        +'<div class="kpi-sub">'+esc(k.sub)+'</div>'
        +'</button>';
    }).join('')+'</div>';

    // Explicitly separate unverified/experimental capabilities (PQ Auth & MTC) so MTC is never mistaken for failure
    var obsHtml='<div class="obs-strip" aria-label="Emerging cryptographic capabilities (informational)">'
      +'<div class="obs-card"><div><div class="obs-card-title">Post-quantum authentication '+pill('','Emerging standard')+'</div>'
      +'<div class="obs-card-sub">'+c.pq_auth.classical_only+' classical · '+c.pq_auth.unknown_total+' unknown · Absence is expected today</div></div>'
      +'<div class="obs-card-val">'+c.pq_auth.verified+' / '+c.denominator+' ('+fmtPct(c.pq_auth.verified_pct)+')</div></div>'
      +'<div class="obs-card"><div><div class="obs-card-title">Merkle Tree Certificates (MTC) '+pill('info','Probe-limited')+'</div>'
      +'<div class="obs-card-sub">'+c.mtc.probe_insufficient+' probe-insufficient · '+c.mtc.not_observed+' not observed · '+c.mtc.unknown+' unknown · Not a TLS failure</div></div>'
      +'<div class="obs-card-val">'+c.mtc.verified+' / '+c.denominator+' ('+fmtPct(c.mtc.verified_pct)+')</div></div>'
      +'</div>';

    document.getElementById('summary-cards').innerHTML=kpiHtml+obsHtml+exclusionNote(s);

    var fq=s.five_questions||{};
    var qs=[
      {t:'1. Valid & trusted today?',v:fq.q1_valid_now,st:s.validity.invalid?statusDot('bad','Invalid'):s.validity.unreachable||s.validity.expiring_soon?statusDot('warn','1 issue'):statusDot('ok','All valid')},
      {t:'2. Future browser policies?',v:fq.q2_browser_policies,st:activeFail>0?statusDot('bad','Active fail'):futureExp>0?statusDot('warn','Mar \\'27 exposure'):statusDot('ok','Compliant')},
      {t:'3. Hybrid PQ key exchange?',v:fq.q3_pq_kex,st:c.pq_kex.verified===c.denominator&&c.denominator>0?statusDot('ok','100%'):statusDot('ok',fmtPct(c.pq_kex.verified_pct))},
      {t:'4. PQ authentication & MTCs?',v:fq.q4_pq_auth_mtc,st:statusDot('info','Observing')},
      {t:'5. Operator action required?',v:fq.q5_operator_action,st:s.totals.requiring_attention?statusDot('warn','Monitoring'):statusDot('ok','None')}
    ];
    document.getElementById('five-questions').innerHTML='<table class="q-table"><tbody>'+qs.map(function(q){
      return '<tr><th scope="row">'+esc(q.t)+'</th><td class="q-st">'+q.st+'</td><td>'+esc(q.v||'')+'</td></tr>';
    }).join('')+'</tbody></table>';

    var alEl=document.getElementById('open-alerts');
    if(!s.open_alerts||!s.open_alerts.length){
      alEl.innerHTML='<p class="muted" style="margin:0">No open operational alerts.</p>';
    }else{
      alEl.innerHTML=s.open_alerts.map(function(a){
        var affected=(a.affected_endpoints&&a.affected_endpoints.length)?a.affected_endpoints:[];
        var cnt=a.affected_count||affected.length||1;
        var tone=a.severity==='critical'?'callout-bad':'callout-warn';
        return '<div class="callout '+tone+'" style="margin-bottom:8px">'
          +'<div class="callout-body">'
          +'<div class="callout-title">'
          +pill(a.severity==='critical'?'bad':'warn',a.severity)+' '
          +(cnt>1?pill('info',cnt+' correlated endpoints')+' ':'')
          +'<span>'+esc(a.title)+'</span>'
          +'</div>'
          +'<div class="callout-detail">'+esc(a.detail)+'</div>'
          +'</div>'
          +'<div class="btn-row">'
          +(affected.length?'<button type="button" class="btn btn-secondary btn-xs" data-filter-alert="'+esc(a.id)+'">View '+cnt+' affected</button>':'')
          +(a.status==='open'?'<button type="button" class="btn btn-secondary btn-xs" data-ack-alert="'+esc(a.id)+'">Acknowledge</button>':'')
          +'</div></div>';
      }).join('');
    }

    var expEl=document.getElementById('expirations');
    if(!s.upcoming_expirations||!s.upcoming_expirations.length){
      expEl.innerHTML='<p class="muted" style="margin:0">No monitored certificates expire within 45 days.</p>';
    }else{
      expEl.innerHTML='<table class="table"><thead><tr><th>Hostname</th><th>Expires</th><th>Days</th><th>CA</th></tr></thead><tbody>'
        +s.upcoming_expirations.map(function(e){
          var tone=e.days_remaining<=7?'bad':e.days_remaining<=21?'warn':'ok';
          return '<tr><td><button type="button" class="host-btn" data-open-ep="'+esc(e.endpoint_id||e.hostname)+'">'+esc(e.hostname)+'</button></td>'
            +'<td class="nowrap">'+esc(fmtShortDate(e.not_after))+'</td>'
            +'<td class="nowrap">'+pill(tone,Math.round(e.days_remaining)+'d')+'</td>'
            +'<td class="nowrap" title="'+esc(e.issuing_ca||'')+'">'+esc(fmtCA(e.issuing_ca))+'</td></tr>';
        }).join('')+'</tbody></table>';
    }

    var phHtml='<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">'
      +statusDot(ph.stale?'warn':'ok',ph.stale?'Stale or missing':'Fresh')
      +'<span class="muted">Last successful scan: <strong style="color:var(--text)">'+esc(fmtDateTime(ph.last_successful_scan_at))+'</strong>'+(ph.age_hours!=null?' ('+ph.age_hours+'h ago)':'')+'</span></div>';
    if(ph.recent_runs&&ph.recent_runs.length){
      phHtml+='<div class="table-wrap"><table class="table"><thead><tr><th>Started</th><th>Location</th><th>Status</th><th>Reachable</th></tr></thead><tbody>'
        +ph.recent_runs.slice(0,5).map(function(r){
          var stTone=r.status==='ok'?'ok':r.status==='partial'?'warn':'bad';
          return '<tr><td class="nowrap">'+esc(fmtDateTime(r.started_at))+'</td><td class="nowrap">'+esc(r.probe_location)+'</td><td class="nowrap">'+statusDot(stTone,r.status)+'</td><td class="nowrap num">'+esc(r.targets_succeeded+'/'+r.targets_total)+'</td></tr>';
        }).join('')+'</tbody></table></div>';
    }else{
      phHtml+='<p class="muted" style="margin:0">No probe runs ingested yet.</p>';
    }
    document.getElementById('probe-health').innerHTML=phHtml;
  }

  // --- TAB 2: ENDPOINT INVENTORY ---
  function populateFilterOptions(av){
    function fill(id,vals,allLabel,fmt){
      var sel=document.getElementById(id);if(!sel)return;
      var cur=sel.value;
      sel.innerHTML='<option value="">'+esc(allLabel)+'</option>'+vals.map(function(v){
        return '<option value="'+esc(v)+'">'+esc(fmt?fmt(v):v)+'</option>';
      }).join('');
      if(cur)sel.value=cur;
    }
    fill('f-provider',av.providers||[],'All providers',fmtProvider);
    fill('f-ca',av.certificate_authorities||[],'All CAs',fmtCA);
    fill('f-app',av.applications||[],'All applications');
  }

  function incidentTargetLabel(a){
    if(a.dependency_key)return fmtCA(String(a.dependency_key).replace(/^ca:/,''));
    var m=/via\\s+(.+?)\\s*\\(/i.exec(String(a.title||''));
    if(m)return fmtCA(m[1]);
    return String(a.title||'shared dependency');
  }

  function renderIncidentBanner(){
    var el=document.getElementById('incident-banner');
    if(!el)return;
    var alerts=(state.summary&&state.summary.open_alerts)||[];
    var corr=alerts.filter(function(a){return (a.affected_count||0)>1||(a.affected_endpoints&&a.affected_endpoints.length>1)});
    if(!corr.length){el.innerHTML='';return}
    var nextStep=nextEscalationText(state.summary);
    el.innerHTML=corr.map(function(a){
      var ids=a.affected_endpoints||[];
      var cnt=a.affected_count||ids.length;
      var active=state.ui.incidentFilter&&state.ui.incidentFilter.id===a.id;
      var target=incidentTargetLabel(a);
      return '<div class="callout callout-warn">'
        +'<div class="callout-body">'
        +'<div class="callout-title">'+pill('warn','Correlated incident')+' <span>Future Chrome policy exposure · '+cnt+' endpoints affected by '+esc(target)+'</span></div>'
        +'<div class="callout-detail">Current TLS remains valid today. Next escalation checkpoint: <strong>'+esc(nextStep)+'</strong>.</div>'
        +'</div>'
        +'<div class="btn-row">'
        +'<button type="button" class="btn '+(active?'btn-primary':'btn-warn')+' btn-small" data-toggle-incident="'+esc(a.id)+'">'+(active?'Showing '+cnt+' affected (Clear)':'Filter to '+cnt+' affected')+'</button>'
        +'<button type="button" class="btn btn-secondary btn-small" data-goto-tab="settings">Incident details</button>'
        +'</div></div>';
    }).join('');
  }

  function updateQuickCounts(list){
    var all=list.length;
    var exposed=0,compliant=0,unreachable=0,stale=0,paused=0,retired=0;
    for(var i=0;i<list.length;i++){
      var e=list[i];
      if(e.monitored===false){ if(e.lifecycle_state==='retired'||e.retired)retired++; else paused++; continue; }
      if(e.future_policy_exposure||e.policy_status==='noncompliant')exposed++;
      if(e.policy_status==='compliant')compliant++;
      if(e.validity_status==='unreachable'||e.validity_status==='invalid')unreachable++;
      if(e.stale)stale++;
    }
    var map={all:all,exposed:exposed,compliant:compliant,unreachable:unreachable,stale:stale,paused:paused,retired:retired};
    Object.keys(map).forEach(function(k){
      var el=document.getElementById('qf-n-'+k);
      if(el)el.textContent='('+map[k]+')';
    });
    var tc=document.getElementById('tabcount-endpoints');
    if(tc)tc.textContent=String(all);
  }

  function applyClientFiltersAndSort(all){
    var search=(document.getElementById('f-search').value||'').trim().toLowerCase();
    var prov=document.getElementById('f-provider').value||'';
    var ca=document.getElementById('f-ca').value||'';
    var app=document.getElementById('f-app').value||'';
    var pol=document.getElementById('f-policy').value||'';
    var qf=state.ui.qf||'all';
    var inc=state.ui.incidentFilter;
    var incSet=inc&&inc.ids?inc.ids:null;

    var out=all.filter(function(e){
      if(incSet&&incSet.indexOf(e.id)===-1&&incSet.indexOf(e.hostname)===-1)return false;
      if(qf==='retired'&&!(e.monitored===false&&(e.lifecycle_state==='retired'||e.retired)))return false;
      if(qf==='paused'&&!(e.monitored===false&&!(e.lifecycle_state==='retired'||e.retired)))return false;
      if(qf==='exposed'&&!(e.monitored!==false&&(e.future_policy_exposure||e.policy_status==='noncompliant')))return false;
      if(qf==='compliant'&&e.policy_status!=='compliant')return false;
      if(qf==='unreachable'&&!(e.monitored!==false&&(e.validity_status==='unreachable'||e.validity_status==='invalid')))return false;
      if(qf==='stale'&&!e.stale)return false;
      if(prov&&e.provider!==prov)return false;
      if(ca&&e.issuing_ca!==ca)return false;
      if(app&&(!e.applications||e.applications.indexOf(app)===-1))return false;
      if(pol&&e.policy_status!==pol)return false;
      if(search){
        var hay=[e.hostname,e.provider,fmtProvider(e.provider),e.issuing_ca||'',fmtCA(e.issuing_ca||''),(e.applications||[]).join(' '),e.recommended_action||''].join(' ').toLowerCase();
        if(hay.indexOf(search)===-1)return false;
      }
      return true;
    });

    var sf=state.ui.sort||'hostname';
    var dir=state.ui.dir==='desc'?-1:1;
    out.sort(function(a,b){
      if(sf==='expiry'){
        var ad=a.days_until_expiry==null?999999:a.days_until_expiry;
        var bd=b.days_until_expiry==null?999999:b.days_until_expiry;
        return (ad-bd)*dir;
      }
      if(sf==='policy')return String(a.policy_status||'').localeCompare(String(b.policy_status||''))*dir;
      if(sf==='validity')return String(a.validity_status||'').localeCompare(String(b.validity_status||''))*dir;
      if(sf==='provider')return fmtProvider(a.provider).localeCompare(fmtProvider(b.provider))*dir;
      if(sf==='ca')return fmtCA(a.issuing_ca||'').localeCompare(fmtCA(b.issuing_ca||''))*dir;
      if(sf==='pq')return String(a.pq_kex_status||'').localeCompare(String(b.pq_kex_status||''))*dir;
      if(sf==='last_scan')return String(a.last_scan_at||'').localeCompare(String(b.last_scan_at||''))*dir;
      return String(a.hostname||'').localeCompare(String(b.hostname||''))*dir;
    });
    return out;
  }

  function renderActiveChips(){
    var chips=[];
    var qf=state.ui.qf;
    if(qf&&qf!=='all')chips.push({k:'qf',label:'Status: '+qf});
    if(state.ui.incidentFilter)chips.push({k:'incident',label:'Incident: '+state.ui.incidentFilter.label});
    var search=(document.getElementById('f-search').value||'').trim();
    if(search)chips.push({k:'f-search',label:'Search: "'+search+'"'});
    var prov=document.getElementById('f-provider').value;
    if(prov)chips.push({k:'f-provider',label:'Provider: '+fmtProvider(prov)});
    var ca=document.getElementById('f-ca').value;
    if(ca)chips.push({k:'f-ca',label:'CA: '+fmtCA(ca)});
    var app=document.getElementById('f-app').value;
    if(app)chips.push({k:'f-app',label:'App: '+app});
    var pol=document.getElementById('f-policy').value;
    if(pol)chips.push({k:'f-policy',label:'Policy: '+pol.replace(/_/g,' ')});

    var resetBtn=document.getElementById('btn-reset-filters');
    if(resetBtn)resetBtn.hidden=!chips.length;
    var el=document.getElementById('active-filter-chips');
    if(!el)return;
    el.innerHTML=chips.map(function(c){
      return '<span class="fchip">'+esc(c.label)+' <button type="button" data-clear-chip="'+esc(c.k)+'" aria-label="Remove '+esc(c.label)+'">&times;</button></span>';
    }).join('');
  }

  function sortHeader(key,label){
    var active=state.ui.sort===key;
    var arrow=active?(state.ui.dir==='asc'?' ↑':' ↓'):'';
    return '<button type="button" class="sort-btn'+(active?' active':'')+'" data-sort-col="'+esc(key)+'">'+esc(label)+(arrow?'<span aria-hidden="true">'+arrow+'</span>':'')+'</button>';
  }

  function renderEndpointsView(){
    var all=state.allEndpoints||[];
    updateQuickCounts(all);
    renderIncidentBanner();
    renderActiveChips();

    var list=applyClientFiltersAndSort(all);
    var countEl=document.getElementById('endpoints-count');
    countEl.textContent='Showing '+list.length+' of '+all.length+' unique TLS endpoint'+(all.length===1?'':'s');

    // Sync quick filter pill states
    var qbtns=document.querySelectorAll('#quick-filters .qpill');
    for(var i=0;i<qbtns.length;i++){
      qbtns[i].setAttribute('aria-pressed',qbtns[i].getAttribute('data-qf')===state.ui.qf?'true':'false');
    }
    var panel=document.getElementById('inventory-panel');
    var isTech=state.ui.viewMode==='technical';
    if(panel)panel.className='panel panel-tight '+(isTech?'ep-table-mode-tech':'ep-table-mode-compact');
    document.getElementById('view-compact').setAttribute('aria-pressed',isTech?'false':'true');
    document.getElementById('view-technical').setAttribute('aria-pressed',isTech?'true':'false');
    var sortSel=document.getElementById('f-sort');
    if(sortSel&&sortSel.querySelector('option[value="'+state.ui.sort+'"]'))sortSel.value=state.ui.sort;

    var host=document.getElementById('endpoints-table');
    var cardsEl=document.getElementById('endpoints-cards');
    if(!list.length){
      host.innerHTML='<div style="padding:28px 18px;text-align:center"><p class="muted" style="margin-bottom:8px">No endpoints match the current filters.</p><button type="button" class="btn btn-secondary btn-xs" id="btn-empty-reset">Reset filters</button></div>';
      cardsEl.innerHTML='<p class="muted" style="padding:14px;text-align:center">No endpoints match the current filters.</p>';
      var er=document.getElementById('btn-empty-reset');
      if(er)er.addEventListener('click',resetAllFilters);
      return;
    }

    if(!isTech){
      // Compact 7-column operational table (desktop target row height ~52-60px)
      var rows=list.map(function(e){
        var apps=e.applications||[];
        var appPrimary=apps.length?apps[0]:'Unmapped';
        var appExtra=apps.length>1?' +'+(apps.length-1):'';
        var tags=(e.stale?' <span class="tag-mini warn">Stale</span>':'')+fmtLifecycleTag(e)+(e.potentially_retired?' <span class="tag-mini info">Retired?</span>':'');
        var selCls=state.selectedEndpointId===e.id?' class="row-selected"':'';
        return '<tr'+selCls+'>'
          +'<td><div class="cell-primary"><button type="button" class="host-btn" data-endpoint="'+esc(e.id)+'" title="'+esc(e.hostname)+'">'+esc(e.hostname)+'</button>'+tags+'</div>'
          +'<div class="cell-sub" title="'+esc(apps.join(', ')||'Unmapped')+'">'+esc(appPrimary)+esc(appExtra)+'</div></td>'
          +'<td class="nowrap" title="'+esc(e.provider)+'">'+esc(fmtProvider(e.provider))+'</td>'
          +'<td><div class="ca-name" title="'+esc(e.issuing_ca||'None observed')+'">'+esc(fmtCA(e.issuing_ca))+'</div><div class="cell-sub">'+fmtExpirySub(e)+'</div></td>'
          +'<td class="nowrap">'+fmtValidity(e.monitored===false?'not_monitored':e.validity_status)+'</td>'
          +'<td class="nowrap">'+fmtPolicy(e)+'</td>'
          +'<td class="nowrap">'+fmtPqKex(e.pq_kex_status,e.key_exchange_group)+'</td>'
          +'<td class="cell-act nowrap"><button type="button" class="btn btn-secondary btn-xs" data-endpoint="'+esc(e.id)+'" aria-label="Inspect '+esc(e.hostname)+'">Inspect</button></td>'
          +'</tr>';
      }).join('');
      host.innerHTML='<table class="table ep-table"><colgroup>'
        +'<col class="col-host"><col class="col-prov"><col class="col-ca"><col class="col-val"><col class="col-pol"><col class="col-pq"><col class="col-act">'
        +'</colgroup><thead><tr>'
        +'<th aria-sort="'+(state.ui.sort==='hostname'?(state.ui.dir==='asc'?'ascending':'descending'):'none')+'">'+sortHeader('hostname','Endpoint & App')+'</th>'
        +'<th aria-sort="'+(state.ui.sort==='provider'?(state.ui.dir==='asc'?'ascending':'descending'):'none')+'">'+sortHeader('provider','Provider')+'</th>'
        +'<th aria-sort="'+(state.ui.sort==='expiry'?(state.ui.dir==='asc'?'ascending':'descending'):'none')+'">'+sortHeader('expiry','CA & Expiry')+'</th>'
        +'<th aria-sort="'+(state.ui.sort==='validity'?(state.ui.dir==='asc'?'ascending':'descending'):'none')+'">'+sortHeader('validity','TLS Validity')+'</th>'
        +'<th aria-sort="'+(state.ui.sort==='policy'?(state.ui.dir==='asc'?'ascending':'descending'):'none')+'">'+sortHeader('policy','Future Policy')+'</th>'
        +'<th aria-sort="'+(state.ui.sort==='pq'?(state.ui.dir==='asc'?'ascending':'descending'):'none')+'">'+sortHeader('pq','PQ KEX')+'</th>'
        +'<th class="cell-act">Details</th>'
        +'</tr></thead><tbody>'+rows+'</tbody></table>';
    }else{
      // Optional All Technical Columns view with sticky hostname & contained scroll
      var trows=list.map(function(e){
        var apps=(e.applications||[]).join(', ');
        return '<tr>'
          +'<td><button type="button" class="host-btn" data-endpoint="'+esc(e.id)+'" title="'+esc(e.hostname)+'">'+esc(e.hostname)+'</button></td>'
          +'<td>'+esc(apps||'—')+'</td>'
          +'<td>'+esc(fmtProvider(e.provider))+'</td>'
          +'<td>'+esc(e.issuing_ca||'—')+'</td>'
          +'<td>'+fmtExpirySub(e)+'</td>'
          +'<td>'+fmtValidity(e.validity_status)+'</td>'
          +'<td>'+fmtPolicy(e)+'</td>'
          +'<td>'+fmtPqKex(e.pq_kex_status,e.key_exchange_group)+'</td>'
          +'<td>'+fmtPqAuth(e.pq_auth_status)+'</td>'
          +'<td>'+fmtMtc(e.mtc_status)+'</td>'
          +'<td><code>'+esc(e.tls_version||'—')+(e.key_exchange_group?' · '+esc(e.key_exchange_group):'')+'</code></td>'
          +'<td>'+esc(fmtDateTime(e.last_scan_at))+'</td>'
          +'<td class="tech-action">'+esc(e.recommended_action||'—')+'</td>'
          +'</tr>';
      }).join('');
      host.innerHTML='<table class="table tech-table"><thead><tr>'
        +'<th>'+sortHeader('hostname','Hostname')+'</th><th>Applications</th><th>'+sortHeader('provider','Provider')+'</th><th>'+sortHeader('ca','Certificate Authority')+'</th>'
        +'<th>'+sortHeader('expiry','Expiration')+'</th><th>'+sortHeader('validity','TLS Validity')+'</th><th>'+sortHeader('policy','Future Policy')+'</th>'
        +'<th>PQ KEX</th><th>PQ Auth</th><th>MTC</th><th>Handshake</th><th>'+sortHeader('last_scan','Last Scan')+'</th><th>Operator Guidance</th>'
        +'</tr></thead><tbody>'+trows+'</tbody></table>';
    }

    // Intentional stacked mobile cards (shown at <= 768px in compact mode)
    cardsEl.innerHTML=list.map(function(e){
      var apps=e.applications||[];
      var appLabel=apps.length?(apps[0]+(apps.length>1?' +'+(apps.length-1):'')):'Unmapped';
      return '<article class="ep-card">'
        +'<div class="ep-card-top">'
        +'<div class="ep-card-host"><button type="button" class="host-btn" data-endpoint="'+esc(e.id)+'">'+esc(e.hostname)+'</button>'
        +'<div class="cell-sub">'+esc(appLabel)+' · '+esc(fmtProvider(e.provider))+(e.lifecycle_state==='retired'?' · Retired':e.lifecycle_state==='paused'?' · Paused':'')+(e.potentially_retired?' · Retired?':'')+'</div></div>'
        +'<button type="button" class="btn btn-secondary btn-xs" data-endpoint="'+esc(e.id)+'">Inspect</button>'
        +'</div>'
        +'<div class="ep-card-statuses">'+fmtValidity(e.validity_status)+fmtPolicy(e)+fmtPqKex(e.pq_kex_status,e.key_exchange_group)+'</div>'
        +'<div class="ep-card-meta"><span><strong>CA:</strong> '+esc(fmtCA(e.issuing_ca))+'</span><span><strong>Exp:</strong> '+fmtExpirySub(e)+'</span></div>'
        +'</article>';
    }).join('');
  }

  function loadEndpoints(forceFetch){
    if(state.allEndpoints&&!forceFetch){
      renderEndpointsView();
      return Promise.resolve();
    }
    return api('/api/admin/tls/endpoints').then(function(data){
      state.endpoints=data;
      state.allEndpoints=data.endpoints||[];
      populateFilterOptions(data.filters_available||{});
      renderEndpointsView();
    });
  }

  function resetAllFilters(){
    state.ui.qf='all';
    state.ui.incidentFilter=null;
    ['f-search','f-provider','f-policy','f-ca','f-app'].forEach(function(id){
      var el=document.getElementById(id);if(el)el.value='';
    });
    saveUiState();
    renderEndpointsView();
  }

  // --- ENDPOINT DETAIL DRAWER ---
  function renderChainList(title,certs){
    if(!certs||!certs.length)return '<h3>'+esc(title)+'</h3><p class="muted">None observed.</p>';
    return '<h3>'+esc(title)+' ('+certs.length+')</h3>'+certs.map(function(c,i){
      var key=c.public_key_curve?(c.public_key_algorithm+'/'+c.public_key_curve):(c.public_key_bits?(c.public_key_algorithm+'-'+c.public_key_bits):c.public_key_algorithm);
      var isBadCa=i>0&&c.public_key_algorithm==='EC'&&c.public_key_curve==='P-256';
      return '<div class="chain-card'+(isBadCa?' warn':'')+'">'
        +'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><strong>['+i+'] '+esc(c.subject_cn||c.subject_o||c.subject_dn)+'</strong> '
        +(c.is_ca?pill('info','CA'):pill('ok','Leaf'))
        +(isBadCa?' '+pill('warn','ECDSA P-256 CA · Chrome Mar 2027 cutoff'):'')+'</div>'
        +'<div class="hint">Key: <code>'+esc(key)+'</code> · Sig: <code>'+esc(c.signature_algorithm)+'</code> · Valid: '+esc(fmtShortDate(c.not_before))+' – '+esc(fmtShortDate(c.not_after))+' ('+esc(c.validity_days)+'d) · SCTs: '+esc(c.sct_count)+'</div>'
        +'<details class="evidence"><summary>Certificate evidence (DN, SAN, EKU, SHA-256)</summary>'
        +'<div class="hint">Subject: <code>'+esc(c.subject_dn)+'</code></div>'
        +'<div class="hint">Issuer: <code>'+esc(c.issuer_dn)+'</code></div>'
        +'<div class="hint">EKU: <code>'+esc((c.eku||[]).join(', ')||'none')+'</code></div>'
        +'<div class="hint">SANs: <code>'+esc((c.san||[]).slice(0,12).join(', ')||'none')+'</code></div>'
        +'<div class="hint">SHA-256: <code>'+esc(c.fingerprint_sha256)+'</code></div>'
        +'</details></div>';
    }).join('');
  }

  function closeEndpointDetail(){
    var panel=document.getElementById('endpoint-detail-panel');
    var bd=document.getElementById('drawer-backdrop');
    if(panel)panel.hidden=true;
    if(bd)bd.hidden=true;
    state.selectedEndpointId=null;
    if(state.allEndpoints)renderEndpointsView();
    if(state.lastFocusEl&&typeof state.lastFocusEl.focus==='function'){
      try{state.lastFocusEl.focus()}catch(e){}
      state.lastFocusEl=null;
    }
  }

  function lifecycleCopy(action){
    if(action==='retired'){
      return {
        label:'Confirm retirement',
        verb:'Confirm retirement',
        tone:'lc-retired',
        confirmClass:'btn-danger',
        consequence:'The endpoint stops being probed, stops producing alerts, and leaves compliance denominators and actionable reporting. Outstanding endpoint alerts are closed as administrative retirement — not as a TLS recovery, so no recovery notification is sent. Historical observations, certificates, and audit records are preserved.',
        reasonHint:'e.g., Domain intentionally expired 2026-12-05; permanently retired.'
      };
    }
    if(action==='paused'){
      return {
        label:'Temporarily pause monitoring',
        verb:'Pause monitoring',
        tone:'lc-paused',
        confirmClass:'btn-warn',
        consequence:'The endpoint stops being probed and leaves alert evaluation and compliance denominators until reactivated. Outstanding alerts are closed as paused monitoring (not a TLS recovery). History is preserved.',
        reasonHint:'e.g., Site offline for planned migration until 2026-12-12.'
      };
    }
    return {
      label:'Reactivate monitoring',
      verb:'Reactivate monitoring',
      tone:'',
      confirmClass:'btn-primary',
      consequence:'The endpoint re-enters scheduled probes, alert evaluation, and compliance denominators on the next scan. Alerts closed administratively are not restored; they re-open only if the condition is observed again.',
      reasonHint:'e.g., Domain re-registered and serving traffic again.'
    };
  }

  function lcActionLabel(action){
    if(action==='retire')return 'Retired';
    if(action==='pause')return 'Paused';
    if(action==='reactivate')return 'Reactivated';
    if(action==='rediscovery_preserved')return 'Discovery attempt blocked';
    return String(action||'Changed');
  }

  function renderLifecycleSection(d){
    var st=d.endpoint.monitoring_status||d.endpoint.lifecycle_state||(d.endpoint.monitoring_eligible===false?'paused':'active');
    var copy=lifecycleCopy(st);
    var pillHtml=st==='retired'?pill('','Retired — excluded'):st==='paused'?pill('warn','Paused — excluded'):pill('ok','Monitored');
    var html='<div class="drawer-section"><h3>Monitoring lifecycle</h3>'
      +'<div class="lc-card '+copy.tone+'">'
      +'<div class="lc-head">'+pillHtml
      +(d.endpoint.monitoring_eligible===false?pill('info','Not probed · not alerted · not counted'):pill('','Included in portfolio denominators'))
      +'</div>'
      +'<div class="lc-meta">'+esc(d.endpoint.lifecycle_guidance||'')+'</div>'
      +(d.endpoint.lifecycle_changed_at
        ?'<div class="lc-meta">Last changed <strong>'+esc(fmtDateTime(d.endpoint.lifecycle_changed_at))+'</strong>'+(d.endpoint.lifecycle_changed_by?' by '+esc(d.endpoint.lifecycle_changed_by):'')+'</div>'
        :'')
      +'<div class="lc-actions">'
      +(st==='active'
        ?'<button type="button" class="btn btn-secondary btn-small" data-lc-action="paused">Temporarily pause monitoring</button>'
          +'<button type="button" class="btn btn-danger btn-small" data-lc-action="retired">Confirm retirement</button>'
        :st==='paused'
          ?'<button type="button" class="btn btn-primary btn-small" data-lc-action="active">Reactivate monitoring</button>'
            +'<button type="button" class="btn btn-danger btn-small" data-lc-action="retired">Confirm retirement</button>'
          :'<button type="button" class="btn btn-secondary btn-small" data-lc-action="active">Reactivate monitoring</button>')
      +'</div>'
      +'<div id="lc-confirm-host"></div>'
      +'</div>';

    if(d.lifecycle_events&&d.lifecycle_events.length){
      html+='<div style="margin-top:12px"><h4 style="font-size:12.5px;margin:0 0 6px">Lifecycle audit trail</h4><ul class="lc-audit">'
        +d.lifecycle_events.map(function(ev){
          return '<li><strong>'+esc(lcActionLabel(ev.action))+'</strong> · '+esc(ev.previous_lifecycle_state)+' → '+esc(ev.new_lifecycle_state)
            +' · <span class="num">'+esc(fmtDateTime(ev.created_at))+'</span>'
            +(ev.actor_email?' · '+esc(ev.actor_email):'')
            +(ev.alerts_resolved?' · '+esc(ev.alerts_resolved)+' alert(s) closed administratively':'')
            +'<div class="hint">'+esc(ev.reason||'No reason recorded')+'</div></li>';
        }).join('')+'</ul></div>';
    }else{
      html+='<p class="hint" style="margin:10px 0 0">No lifecycle changes recorded for this endpoint.</p>';
    }

    return html+'</div>';
  }

  function showLifecycleConfirm(endpoint, action){
    var host=document.getElementById('lc-confirm-host');
    if(!host)return;
    var copy=lifecycleCopy(action);
    host.innerHTML='<div class="lc-confirm" role="group" aria-label="'+esc(copy.label)+'">'
      +'<h4>'+esc(copy.label)+' · '+esc(endpoint.hostname)+'</h4>'
      +'<p class="hint" style="margin:0 0 8px">'+esc(copy.consequence)+'</p>'
      +'<div class="field"><label for="lc-reason">Operator reason (required)</label>'
      +'<input id="lc-reason" type="text" maxlength="500" required placeholder="'+esc(copy.reasonHint)+'"></div>'
      +'<div class="btn-row"><button type="button" class="btn '+copy.confirmClass+' btn-small" id="lc-confirm-btn">'+esc(copy.verb)+'</button>'
      +'<button type="button" class="btn btn-secondary btn-small" id="lc-cancel-btn">Cancel</button></div>'
      +'<div id="lc-msg" class="msg" style="margin-top:8px" role="status" aria-live="polite"></div></div>';
    var reasonEl=document.getElementById('lc-reason');
    if(reasonEl)try{reasonEl.focus()}catch(e){}
    document.getElementById('lc-cancel-btn').addEventListener('click',function(){host.innerHTML=''});
    document.getElementById('lc-confirm-btn').addEventListener('click',function(){
      var reason=(reasonEl.value||'').trim();
      if(reason.length<4){
        setMsg('lc-msg','Enter an operator reason of at least 4 characters.','err');
        try{reasonEl.focus()}catch(e){}
        return;
      }
      setMsg('lc-msg','Applying monitoring change…','info');
      api('/api/admin/tls/endpoints/'+encodeURIComponent(endpoint.id),'PATCH',{monitoring_status:action,reason:reason})
        .then(function(res){
          var note=res.changed
            ? 'Monitoring status is now "'+res.monitoring_status+'". Probes, alerting and denominators updated for this endpoint.'
            : 'Monitoring status was already "'+res.monitoring_status+'".';
          if(res.alerts_resolved){
            note+=' '+res.alerts_resolved+' alert(s) closed administratively — not reported as a TLS recovery.';
          }
          setMsg('global-msg',note,'ok');
          return refreshAfterLifecycleChange();
        })
        .catch(function(err){setMsg('lc-msg',err.message,'err')});
    });
  }

  // A lifecycle change must refresh every affected surface immediately: the
  // inventory table, the executive summary denominators, the alert displays
  // (when visible), and this drawer.
  function refreshAfterLifecycleChange(){
    state.allEndpoints=null;
    var tasks=[
      api('/api/admin/tls/summary').then(renderSummary).catch(function(){}),
      loadEndpoints(true).catch(function(){})
    ];
    if(state.ui.tab==='settings')tasks.push(loadSettings().catch(function(){}));
    return Promise.all(tasks).then(function(){
      if(state.selectedEndpointId)openEndpointDetail(state.selectedEndpointId);
    });
  }

  function openEndpointDetail(id,triggerEl){
    state.selectedEndpointId=id;
    if(triggerEl)state.lastFocusEl=triggerEl;
    var panel=document.getElementById('endpoint-detail-panel');
    var bd=document.getElementById('drawer-backdrop');
    panel.hidden=false;
    if(bd)bd.hidden=false;
    syncRescanControls();
    if(state.allEndpoints)renderEndpointsView();
    document.getElementById('detail-title').textContent='Loading…';
    document.getElementById('detail-subtitle').textContent='';
    document.getElementById('detail-body').innerHTML='<p class="muted">Loading endpoint technical details…</p>';
    var closeBtn=document.getElementById('btn-close-detail');
    if(closeBtn)try{closeBtn.focus()}catch(e){}

    api('/api/admin/tls/endpoints/'+encodeURIComponent(id)).then(function(d){
      document.getElementById('detail-title').textContent=d.endpoint.hostname+':'+d.endpoint.port;
      document.getElementById('detail-subtitle').textContent=fmtProvider(d.endpoint.provider)+' ('+d.endpoint.provider+') · '+d.endpoint.proxy_status+' · Apps: '+((d.endpoint.applications||[]).join(', ')||'Unmapped');
      var obs=d.latest_observation;
      if(!obs){
        document.getElementById('detail-body').innerHTML='<p class="muted">No probe observations recorded for this endpoint yet.</p>';
        return;
      }
      var ass=obs.assessment||{};
      var epCompat={policy_status:obs.policy_status,future_policy_exposure:Boolean(ass.future_policy_exposure)};
      // Retired/paused endpoints keep their last recorded evidence, but it must
      // never read as a current, actionable TLS failure.
      var excluded=d.endpoint.monitoring_eligible===false;
      var actionTone=excluded?'callout-info':obs.validity_status==='invalid'||obs.validity_status==='unreachable'?'callout-bad':ass.requires_operator_action?'callout-warn':'callout-info';

      var html='<div class="chips" style="margin-bottom:12px">'
        +(excluded?pill('','Not monitored')+pill('','Policy: not applicable')
          :pill(obs.validity_status==='valid'?'ok':obs.validity_status==='expiring_soon'?'warn':'bad','Validity: '+obs.validity_status.replace(/_/g,' '))
            +pill(ass.future_policy_exposure?'warn':obs.policy_status==='compliant'?'ok':obs.policy_status==='noncompliant'?'bad':'','Policy: '+(ass.future_policy_exposure?'future-policy exposure':obs.policy_status.replace(/_/g,' '))))
        +pill(obs.pq_kex_status==='verified_hybrid_pq'?'ok':'','PQ KEX: '+(obs.pq_kex_status==='verified_hybrid_pq'?'Hybrid PQ':obs.pq_kex_status.replace(/_/g,' ')))
        +pill('','PQ Auth: '+obs.pq_auth_status.replace(/_/g,' '))
        +pill('info','MTC: '+obs.mtc_status.replace(/_/g,' '))
        +'</div>';
      if(excluded){
        html+='<p class="hint" style="margin:-4px 0 12px">The evidence below was recorded before monitoring was excluded and is retained for history only; it is not an actionable health signal.</p>';
      }

      html+='<div class="callout '+actionTone+'"><div class="callout-body">'
        +'<div class="callout-title">'+(excluded?'Monitoring status':'Recommended operator guidance')+'</div>'
        +'<div class="callout-detail">'+esc(excluded?(d.endpoint.lifecycle_guidance||ass.recommended_action||''):(ass.recommended_action||'No operator action currently required.'))+'</div>'
        +'</div></div>';

      if(d.endpoint.eligibility_reason==='potentially_retired_asset'){
        html+='<div class="callout callout-info"><div class="callout-body"><div class="callout-title">Potentially retired asset</div>'
          +'<div class="callout-detail">Flagged for operator verification before any DNS or registrar changes.</div></div></div>';
      }

      html+=renderLifecycleSection(d);

      html+='<div class="kv-grid">'
        +'<div><div class="kv-label">TLS / Cipher</div><div class="kv-val">'+esc(obs.tls_version||'—')+'<div style="margin-top:2px"><code>'+esc(obs.cipher_suite||'—')+'</code></div></div></div>'
        +'<div><div class="kv-label">Key Exchange Group</div><div class="kv-val"><code>'+esc(obs.key_exchange_group||'—')+'</code></div></div>'
        +'<div><div class="kv-label">Last Observed</div><div class="kv-val num">'+esc(fmtDateTime(obs.observed_at))+'</div></div>'
        +'<div><div class="kv-label">Probe &amp; Policy</div><div class="kv-val">'+esc(obs.probe_location)+' · v'+esc(obs.probe_version)+' · '+esc(obs.policy_version)+'</div></div>'
        +'<div><div class="kv-label">Connectivity</div><div class="kv-val">IPv4: '+(obs.ipv4_available?'yes':'no')+' · IPv6: '+(obs.ipv6_available?'yes':'no')+'</div></div>'
        +'<div><div class="kv-label">Discovery Source</div><div class="kv-val">'+esc(d.endpoint.discovery_source||d.endpoint.ownership||'Portfolio inventory')+'</div></div>'
        +'</div>';

      if(obs.tls_error||obs.dns_error){
        html+= excluded
          ? '<div class="msg"><strong>Historical connection diagnostic:</strong> '+esc(obs.tls_error||obs.dns_error)+' (recorded before monitoring was excluded)</div>'
          : '<div class="msg msg-err"><strong>Connection diagnostic:</strong> '+esc(obs.tls_error||obs.dns_error)+'</div>';
      }

      var rulesHtml=(ass.rules||[]).map(function(r){
        var tone=excluded?'':(r.status==='fail'?(ass.future_policy_exposure?'warn':'bad'):'');
        return '<div class="chain-card'+(tone?' '+tone:'')+'">'
          +'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">'
          +pill(r.status==='pass'?'ok':r.status==='fail'?(excluded?'':ass.future_policy_exposure?'warn':'bad'):'info',r.status)
          +pill('',r.kind)
          +'<strong>'+esc(r.title)+'</strong>'
          +(r.effective_date?'<span class="muted">effective '+esc(r.effective_date)+'</span>':'')
          +'</div>'
          +'<p class="hint">'+esc(r.reason)+'</p>'
          +(r.evidence&&r.evidence.length?'<div class="hint"><code>'+esc(r.evidence.join(' | '))+'</code></div>':'')
          +(r.source_url?'<div class="hint"><a href="'+esc(r.source_url)+'" target="_blank" rel="noopener noreferrer">Primary source: '+esc(r.source_name||r.source_url)+'</a></div>':'')
          +'</div>';
      }).join('');
      html+='<div class="drawer-section"><h3>Applicable policy rules &amp; evidence</h3>'+(rulesHtml||'<p class="muted">No rule details recorded.</p>')+'</div>';

      html+='<div class="drawer-section">'
        +renderChainList('Validated certificate chain (client trust path)',d.validated_chain)
        +'<div style="margin-top:12px">'+renderChainList('Server-presented certificate chain (wire)',d.presented_chain)+'</div>'
        +'</div>';

      if(d.alternate_chains&&d.alternate_chains.length){
        html+='<div class="drawer-section"><h3>Alternate observed certificate chains</h3>'+d.alternate_chains.map(function(alt){
          return renderChainList('Alternate ('+alt.probe_label+')',alt.chain);
        }).join('')+'</div>';
      }

      if(ass.limitations&&ass.limitations.length){
        html+='<div class="drawer-section"><h3>Probe capabilities &amp; observation limitations</h3><ul style="margin:0;padding-left:18px">'+ass.limitations.map(function(l){return '<li class="hint">'+esc(l)+'</li>'}).join('')+'</ul></div>';
      }

      // Relevant provider intelligence if cached
      if(state.intel&&state.intel.provider_intel){
        var provKey=d.endpoint.provider.indexOf('cloudflare')===0?'cloudflare':d.endpoint.provider.indexOf('github')===0?'github':'';
        var relIntel=state.intel.provider_intel.filter(function(it){
          var p=String(it.provider||'').toLowerCase();
          return (provKey&&p.indexOf(provKey)!==-1)||p.indexOf('google')!==-1||p.indexOf('chrome')!==-1;
        }).slice(0,3);
        if(relIntel.length){
          html+='<div class="drawer-section"><h3>Relevant provider intelligence</h3>'+relIntel.map(function(it){
            return '<div class="hint" style="margin-bottom:6px"><strong>'+esc(it.provider)+'</strong>: <a href="'+esc(it.source_url)+'" target="_blank" rel="noopener noreferrer">'+esc(it.title)+'</a> <span class="muted">('+esc(it.published_at)+')</span></div>';
          }).join('')+'</div>';
        }
      }

      html+='<div class="drawer-section"><div class="grid-2" style="margin-bottom:0">'
        +'<div><h3>Certificate history</h3>'+(d.certificate_changes&&d.certificate_changes.length?d.certificate_changes.map(function(c){return '<div class="hint">'+esc(fmtDateTime(c.at))+': '+esc(fmtCA(c.from_ca))+' &rarr; '+esc(fmtCA(c.to_ca))+'</div>'}).join(''):'<p class="muted">No certificate changes recorded yet.</p>')+'</div>'
        +'<div><h3>Compliance history</h3>'+(d.compliance_changes&&d.compliance_changes.length?d.compliance_changes.map(function(c){return '<div class="hint">'+esc(fmtDateTime(c.at))+': '+esc(c.from_status)+' &rarr; '+esc(c.to_status)+'</div>'}).join(''):'<p class="muted">No compliance transitions recorded yet.</p>')+'</div>'
        +'</div></div>';

      if(d.acknowledgments&&d.acknowledgments.length){
        html+='<div class="drawer-section"><h3>Recorded acknowledgments</h3>'+d.acknowledgments.map(function(ak){
          return '<div class="chain-card"><div><strong>'+esc(ak.rule_id)+'</strong> '+pill('',ak.kind)+'</div><div class="hint">'+esc(ak.reason)+' · '+esc(ak.created_by_email||'')+' · '+esc(fmtDateTime(ak.created_at))+'</div></div>';
        }).join('')+'</div>';
      }

      html+='<div class="drawer-section"><h3>Advisory acknowledgment <span class="tag-mini info">Does not change monitoring</span></h3>'
        +'<p class="hint" style="margin:0 0 8px">An acknowledgment records a note against a rule only. It does <strong>not</strong> stop scheduled probes, suppress open alerts, or remove this endpoint from compliance denominators, and it never confirms retirement. Use the monitoring lifecycle controls above for those decisions.</p>'
        +'<form id="ack-form">'
        +'<div class="form-grid-2">'
        +'<div class="field"><label for="ack-rule">Rule ID</label><input id="ack-rule" type="text" value="policy-noncompliant" required></div>'
        +'<div class="field"><label for="ack-reason">Reason</label><input id="ack-reason" type="text" placeholder="e.g., Tracking GTS WE1 rotation ahead of Feb 15" required></div>'
        +'</div>'
        +'<button type="submit" class="btn btn-secondary btn-small">Record advisory acknowledgment</button></form><div id="ack-msg" class="msg" style="margin-top:8px" role="status" aria-live="polite"></div></div>';

      if(!(state.settings&&state.settings.github_dispatch_configured)){
        var sched=getScanSchedule();
        html+='<div class="drawer-section"><h3>Manual single-endpoint rescan</h3>'
          +'<p class="hint">Run via GitHub Actions <code>'+esc(sched.workflow_file)+'</code> (<code>workflow_dispatch</code> with hostname <code>'+esc(d.endpoint.hostname)+'</code>) or CLI:</p>'
          +'<pre class="report-box" style="padding:8px 10px;margin-top:6px">node scripts/tls/probe.mjs --host '+esc(d.endpoint.hostname)+' --api-url '+esc(location.origin)+' --submit</pre></div>';
      }

      document.getElementById('detail-body').innerHTML=html;
      // Delegated lifecycle action handler (assignment, not addEventListener, so
      // re-rendering the drawer never stacks duplicate listeners).
      document.getElementById('detail-body').onclick=function(ev){
        var lcBtn=ev.target.closest('button[data-lc-action]');
        if(!lcBtn)return;
        showLifecycleConfirm(d.endpoint,lcBtn.getAttribute('data-lc-action'));
      };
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
    },function(err){
      document.getElementById('detail-body').innerHTML='<p class="msg msg-err">'+esc(err.message)+'</p>';
    });
  }

  // --- TAB 3: MIGRATION TIMELINE & TRENDS ---
  function renderSnapshotBars(pt){
    var total=Math.max(1,Number(pt.total_eligible||0));
    var comp=Number(pt.policy_compliant||0);
    var nonc=Number(pt.policy_noncompliant||0);
    var risk=Number(pt.policy_at_risk||0);
    var other=Math.max(0,total-comp-nonc-risk);

    var pqV=Number(pt.pq_kex_verified||0);
    var pqO=Math.max(0,total-pqV);

    var caDist=pt.ca_distribution||{};
    var caKeys=Object.keys(caDist).sort(function(a,b){return caDist[b]-caDist[a]});
    var caColors=['#f79009','#12b76a','#2563eb','#7c3aed','#667085'];

    function seg(n,color){return n>0?'<div class="bar-seg" style="width:'+((n/total)*100).toFixed(2)+'%;background:'+color+'"></div>':''}
    var caBar=caKeys.map(function(k,i){return seg(caDist[k],caColors[i%caColors.length])}).join('');
    var caLegend=caKeys.map(function(k,i){
      return '<span class="bar-legend-item" title="'+esc(k)+'"><span class="swatch" style="background:'+caColors[i%caColors.length]+'"></span>'+esc(fmtCA(k))+': <strong>'+caDist[k]+'</strong></span>';
    }).join('');

    return '<div class="callout callout-info"><div class="callout-body">'
      +'<div class="callout-title">Baseline snapshot ('+esc(pt.summary_day)+') · Multi-day trend lines pending</div>'
      +'<div class="callout-detail">Only 1 daily observation day is currently recorded. Time-series trend charts will activate automatically once 2 or more daily probe runs accumulate.</div>'
      +'</div></div>'
      +'<div class="grid-3">'
      +'<div class="kpi-card" style="box-shadow:none"><div class="kpi-label">Future Policy Distribution</div>'
      +'<div class="bar-track">'+seg(comp,'#12b76a')+seg(nonc,'#f79009')+seg(risk,'#dc6803')+seg(other,'#98a2b3')+'</div>'
      +'<div class="bar-legend">'
      +'<span class="bar-legend-item"><span class="swatch" style="background:#12b76a"></span>Compliant: <strong>'+comp+'</strong></span>'
      +'<span class="bar-legend-item"><span class="swatch" style="background:#f79009"></span>Exposed: <strong>'+nonc+'</strong></span>'
      +(other?'<span class="bar-legend-item"><span class="swatch" style="background:#98a2b3"></span>Unverified: <strong>'+other+'</strong></span>':'')
      +'</div></div>'
      +'<div class="kpi-card" style="box-shadow:none"><div class="kpi-label">Hybrid PQ Key Exchange</div>'
      +'<div class="bar-track">'+seg(pqV,'#2563eb')+seg(pqO,'#98a2b3')+'</div>'
      +'<div class="bar-legend">'
      +'<span class="bar-legend-item"><span class="swatch" style="background:#2563eb"></span>Verified ML-KEM: <strong>'+pqV+' / '+total+'</strong></span>'
      +(pqO?'<span class="bar-legend-item"><span class="swatch" style="background:#98a2b3"></span>Unknown: <strong>'+pqO+'</strong></span>':'')
      +'</div></div>'
      +'<div class="kpi-card" style="box-shadow:none"><div class="kpi-label">Issuing CA Breakdown</div>'
      +'<div class="bar-track">'+caBar+'</div>'
      +'<div class="bar-legend">'+(caLegend||'<span class="muted">None recorded</span>')+'</div></div>'
      +'</div>';
  }

  function svgTrendChart(title,points,series){
    var w=520,h=180,padL=34,padR=16,padT=16,padB=28;
    var maxV=1;
    for(var i=0;i<points.length;i++){
      for(var j=0;j<series.length;j++){
        var val=Number(points[i][series[j].key]||0);
        if(val>maxV)maxV=val;
      }
    }
    var plotW=w-padL-padR,plotH=h-padT-padB;
    var grid=[0,0.5,1].map(function(f){
      var y=padT+plotH*(1-f);
      var lbl=Math.round(maxV*f);
      return '<line x1="'+padL+'" y1="'+y.toFixed(1)+'" x2="'+(w-padR)+'" y2="'+y.toFixed(1)+'" stroke="#e4e7ec" stroke-dasharray="'+(f===0?'':'3,3')+'"/>'
        +'<text x="'+(padL-6)+'" y="'+(y+4).toFixed(1)+'" text-anchor="end" font-size="10" fill="#667085">'+lbl+'</text>';
    }).join('');
    var xLabels='<text x="'+padL+'" y="'+(h-8)+'" font-size="10" fill="#667085">'+esc(points[0].summary_day)+'</text>'
      +'<text x="'+(w-padR)+'" y="'+(h-8)+'" text-anchor="end" font-size="10" fill="#667085">'+esc(points[points.length-1].summary_day)+'</text>';
    var paths=series.map(function(s){
      var pts=points.map(function(pt,idx){
        var x=padL+(idx/(points.length-1))*plotW;
        var y=padT+plotH-(Number(pt[s.key]||0)/maxV)*plotH;
        return {x:x,y:y};
      });
      var d=pts.map(function(p){return p.x.toFixed(1)+','+p.y.toFixed(1)}).join(' ');
      var dots=pts.map(function(p){return '<circle cx="'+p.x.toFixed(1)+'" cy="'+p.y.toFixed(1)+'" r="2.8" fill="'+s.color+'"/>'}).join('');
      return '<polyline fill="none" stroke="'+s.color+'" stroke-width="2" points="'+d+'"/>'+dots;
    }).join('');
    var legend=series.map(function(s){
      return '<span class="bar-legend-item"><span class="swatch" style="background:'+s.color+'"></span>'+esc(s.label)+': <strong>'+esc(points[points.length-1][s.key]||0)+'</strong></span>';
    }).join('');
    return '<div class="kpi-card" style="box-shadow:none"><div class="kpi-label" style="margin-bottom:8px">'+esc(title)+'</div>'
      +'<svg class="chart-svg" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="'+esc(title)+'">'+grid+xLabels+paths+'</svg>'
      +'<div class="bar-legend" style="margin-top:8px">'+legend+'</div></div>';
  }

  function renderTimelineList(){
    var intel=state.intel;
    if(!intel)return;
    var tf=state.ui.timelineFilter||'all';
    var btns=document.querySelectorAll('#timeline-filters .qpill');
    for(var i=0;i<btns.length;i++){
      btns[i].setAttribute('aria-pressed',btns[i].getAttribute('data-tlf')===tf?'true':'false');
    }
    var items=(intel.timeline||[]).filter(function(m){
      if(tf==='upcoming')return m.days_remaining>=0;
      if(tf==='all')return true;
      return m.kind===tf;
    });
    if(!items.length){
      document.getElementById('timeline-list').innerHTML='<p class="muted">No milestones match this filter.</p>';
      return;
    }
    document.getElementById('timeline-list').innerHTML='<div class="timeline-rail">'+items.map(function(m){
      var isPast=m.days_remaining<0;
      var kindLabel=m.kind==='confirmed_deadline'?'Confirmed browser deadline':m.kind==='internal_target'?'Operational escalation':'Provider commitment (informational)';
      var kindTone=m.kind==='confirmed_deadline'?'bad':m.kind==='internal_target'?'warn':'info';
      var dayBadge=isPast?pill('',Math.abs(m.days_remaining)+'d ago'):pill(m.days_remaining<=30?'warn':'info','In '+m.days_remaining+'d');
      return '<div class="tl-row '+esc(m.kind)+(isPast?' tl-past':'')+'">'
        +'<div class="tl-head"><div class="chips"><span class="tl-date">'+esc(fmtShortDate(m.date))+'</span>'+pill(kindTone,kindLabel)+'</div>'+dayBadge+'</div>'
        +'<div class="tl-title">'+esc(m.provider)+' — '+esc(m.title)+'</div>'
        +'<p class="hint">'+esc(m.detail)+'</p>'
        +'<div class="hint"><a href="'+esc(m.source_url)+'" target="_blank" rel="noopener noreferrer">Primary source</a> · verified '+esc(m.verified_at)+'</div>'
        +'</div>';
    }).join('')+'</div>';
  }

  function loadTimelineAndTrends(){
    return Promise.all([api('/api/admin/tls/intel'),api('/api/admin/tls/trends?days=90')]).then(function(res){
      state.intel=res[0];state.trends=res[1];
      renderTimelineList();
      var pts=state.trends.points||[];
      var chartsEl=document.getElementById('trends-charts');
      if(!pts.length){
        chartsEl.innerHTML='<p class="muted">No daily trend observations recorded yet. Daily summaries populate automatically after each probe run.</p>';
      }else if(pts.length===1){
        chartsEl.innerHTML=renderSnapshotBars(pts[0]);
      }else{
        chartsEl.innerHTML='<div class="grid-2" style="margin-bottom:0">'
          +svgTrendChart('Policy compliance over time',pts,[{key:'policy_compliant',label:'Compliant',color:'#12b76a'},{key:'policy_noncompliant',label:'Exposed / Noncompliant',color:'#f79009'},{key:'policy_at_risk',label:'At risk',color:'#dc6803'}])
          +svgTrendChart('Post-quantum & MTC adoption',pts,[{key:'pq_kex_verified',label:'Hybrid PQ KEX',color:'#2563eb'},{key:'pq_auth_verified',label:'PQ Auth',color:'#12b76a'},{key:'mtc_verified',label:'MTC Verified',color:'#7c3aed'}])
          +'</div>';
      }

      var tEl=document.getElementById('trends-table');
      if(!pts.length){tEl.innerHTML='';return}
      tEl.innerHTML='<table class="table"><thead><tr><th>Day</th><th>Eligible</th><th>Valid</th><th>Compliant</th><th>Exposed / Fail</th><th>PQ KEX</th><th>PQ Auth</th><th>MTC</th><th>Unhealthy</th></tr></thead><tbody>'
        +pts.slice(-14).reverse().map(function(r){
          var bad=(r.validity_invalid||0)+(r.validity_unreachable||0)+(r.validity_unverified||0);
          return '<tr><td class="nowrap">'+esc(r.summary_day)+'</td><td>'+r.total_eligible+'</td><td>'+r.validity_valid+'</td><td>'+r.policy_compliant+'</td><td>'+r.policy_noncompliant+'</td><td>'+r.pq_kex_verified+'</td><td>'+r.pq_auth_verified+'</td><td>'+r.mtc_verified+'</td><td>'+bad+'</td></tr>';
        }).join('')+'</tbody></table>';
    });
  }

  // --- TAB 4: PROVIDER INTELLIGENCE & POLICIES ---
  function renderIntelInbox(){
    var intel=state.intel;
    if(!intel)return;
    var items=intel.provider_intel||[];
    var counts={all:items.length,pending_review:0,reviewed:0,dismissed:0};
    var providers={};
    for(var i=0;i<items.length;i++){
      var st=items[i].review_status||'reviewed';
      if(counts[st]!==undefined)counts[st]++;
      if(items[i].provider)providers[items[i].provider]=true;
    }
    document.getElementById('isf-n-pending').textContent='('+counts.pending_review+')';
    document.getElementById('isf-n-all').textContent='('+counts.all+')';
    document.getElementById('isf-n-reviewed').textContent='('+counts.reviewed+')';
    document.getElementById('isf-n-dismissed').textContent='('+counts.dismissed+')';

    var tcIntel=document.getElementById('tabcount-intel');
    if(tcIntel)tcIntel.textContent=counts.pending_review?String(counts.pending_review):'';
    document.getElementById('intel-review-summary').textContent=counts.pending_review+' pending review · '+counts.reviewed+' reviewed';

    // Default to All if 0 pending items
    if(state.ui.intelStatus==='pending_review'&&counts.pending_review===0)state.ui.intelStatus='all';

    var provSel=document.getElementById('intel-provider-filter');
    if(provSel&&provSel.options.length<=1){
      Object.keys(providers).sort().forEach(function(p){
        var opt=document.createElement('option');opt.value=p;opt.textContent=p;provSel.appendChild(opt);
      });
    }
    if(provSel)provSel.value=state.ui.intelProvider||'';
    var searchEl=document.getElementById('intel-search');
    if(searchEl&&searchEl.value!==state.ui.intelSearch)searchEl.value=state.ui.intelSearch||'';

    var sbtns=document.querySelectorAll('#intel-status-filters .qpill');
    for(var j=0;j<sbtns.length;j++){
      sbtns[j].setAttribute('aria-pressed',sbtns[j].getAttribute('data-isf')===state.ui.intelStatus?'true':'false');
    }

    var q=(state.ui.intelSearch||'').trim().toLowerCase();
    var filtered=items.filter(function(it){
      var st=it.review_status||'reviewed';
      if(state.ui.intelStatus!=='all'&&st!==state.ui.intelStatus)return false;
      if(state.ui.intelProvider&&it.provider!==state.ui.intelProvider)return false;
      if(q){
        var hay=[it.provider,it.title,it.summary,it.portfolio_applicability].join(' ').toLowerCase();
        if(hay.indexOf(q)===-1)return false;
      }
      return true;
    });

    // Prioritize pending_review first, then newest publication date
    filtered.sort(function(a,b){
      var pa=(a.review_status==='pending_review')?0:1;
      var pb=(b.review_status==='pending_review')?0:1;
      if(pa!==pb)return pa-pb;
      return String(b.published_at||'').localeCompare(String(a.published_at||''));
    });

    var host=document.getElementById('intel-list');
    if(!filtered.length){
      host.innerHTML='<p class="muted" style="padding:18px;margin:0">No provider intelligence items match this filter.</p>';
      return;
    }

    var header='<div class="inbox-row" style="background:var(--surface-subtle);padding:8px 16px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)">'
      +'<div class="inbox-summary"><div class="inbox-col-prov">Provider</div><div>Announcement &amp; Portfolio Relevance</div><div class="inbox-col-pub">Published</div><div class="inbox-col-eff">Effective</div><div>Review Status</div><div style="text-align:right">Actions</div></div></div>';

    host.innerHTML=header+filtered.map(function(it){
      var st=it.review_status||'reviewed';
      var isPending=st==='pending_review';
      var stPill=isPending?pill('warn','Pending review'):st==='dismissed'?pill('','Dismissed'):pill('ok','Reviewed');
      var eff=it.effective_date?fmtShortDate(it.effective_date):'<span class="muted">Not specified</span>';
      var techs=(it.affected_technologies||[]).map(function(t){return '<span class="chip">'+esc(t)+'</span>'}).join('');
      return '<article class="inbox-row'+(isPending?' is-pending':'')+'">'
        +'<div class="inbox-summary">'
        +'<div class="inbox-col-prov nowrap" style="font-weight:600;font-size:12.5px;overflow:hidden;text-overflow:ellipsis" title="'+esc(it.provider)+'">'+esc(it.provider)+'</div>'
        +'<div style="min-width:0">'
        +'<div class="inbox-mobile-meta"><strong>'+esc(it.provider)+'</strong><span>Published '+esc(fmtShortDate(it.published_at))+'</span></div>'
        +'<div class="inbox-title">'+esc(it.title)+'</div>'
        +'<div class="inbox-rel" title="'+esc(it.portfolio_applicability||'')+'">'+esc(it.portfolio_applicability||'Pending human relevance assessment')+'</div>'
        +'</div>'
        +'<div class="inbox-col-pub nowrap num" style="font-size:12.5px">'+esc(fmtShortDate(it.published_at))+'</div>'
        +'<div class="inbox-col-eff nowrap num" style="font-size:12.5px">'+eff+'</div>'
        +'<div class="nowrap">'+stPill+'</div>'
        +'<div class="inbox-actions">'
        +(isPending?'<button type="button" class="btn btn-primary btn-xs" data-intel-review="'+esc(it.id)+'" data-status="reviewed">Mark reviewed</button><button type="button" class="btn btn-secondary btn-xs" data-intel-review="'+esc(it.id)+'" data-status="dismissed">Dismiss</button>':'')
        +'<button type="button" class="btn btn-ghost btn-xs" data-toggle-intel="'+esc(it.id)+'" aria-expanded="false">Details</button>'
        +'</div></div>'
        +'<div class="inbox-details" id="intel-det-'+esc(it.id)+'" hidden>'
        +'<p>'+esc(it.summary)+'</p>'
        +'<p class="hint"><strong>Portfolio applicability:</strong> '+esc(it.portfolio_applicability||'—')+'</p>'
        +'<p class="hint"><strong>Recommended operator action:</strong> '+esc(it.recommended_action||'Review before changing policy rules.')+'</p>'
        +'<div class="chips" style="margin-top:8px">'
        +pill('info',String(it.capability_state||'announced').replace(/_/g,' '))
        +pill('',String(it.confidence||'provider_commitment').replace(/_/g,' '))
        +techs
        +'<a href="'+esc(it.source_url)+'" target="_blank" rel="noopener noreferrer" style="font-size:12px;font-weight:600;margin-left:auto">Open primary source &rarr;</a>'
        +'</div></div></article>';
    }).join('');
  }

  function loadIntel(){
    return api('/api/admin/tls/intel').then(function(intel){
      state.intel=intel;
      var polVer=(intel.active_policy&&intel.active_policy.version)||'';
      var prVer=document.getElementById('policy-registry-version');
      if(prVer)prVer.textContent=polVer?'Active policy '+polVer:'';

      var rules=(intel.active_policy&&intel.active_policy.rules)||[];
      document.getElementById('policy-rules').innerHTML='<table class="table"><thead><tr><th>Policy Rule</th><th>Kind</th><th>Enforcement</th><th>Effective Date</th><th>Verified</th><th>Primary Source</th></tr></thead><tbody>'
        +rules.map(function(r){
          var kTone=r.kind==='mandatory'?'warn':r.kind==='experimental'?'info':'';
          return '<tr><td><strong>'+esc(r.title)+'</strong><div class="hint">'+esc(r.summary)+'</div></td>'
            +'<td class="nowrap">'+pill(kTone,r.kind)+'</td>'
            +'<td class="nowrap">'+pill('',String(r.enforcement_status||'').replace(/_/g,' '))+'</td>'
            +'<td class="nowrap num">'+esc(fmtShortDate(r.effective_date))+(r.internal_target_date?'<div class="hint">Target: '+esc(fmtShortDate(r.internal_target_date))+'</div>':'')+'</td>'
            +'<td class="nowrap num">'+esc(fmtShortDate(r.verified_at))+'</td>'
            +'<td class="nowrap"><a href="'+esc(r.source_url)+'" target="_blank" rel="noopener noreferrer">'+esc(r.source_name)+'</a></td></tr>';
        }).join('')+'</tbody></table>';

      renderIntelInbox();
    });
  }

  // --- TAB 5: ALERTS & SETTINGS ---
  function renderAlertsManagement(al){
    var allAlerts=(al&&al.alerts)||[];
    var activeAlerts=allAlerts.filter(function(a){return a.status==='open'||a.status==='acknowledged'});
    var resolvedAlerts=allAlerts.filter(function(a){return a.status==='resolved'});

    var openPill=document.getElementById('alerts-open-pill');
    if(openPill){
      openPill.textContent=activeAlerts.length+' active · '+resolvedAlerts.length+' resolved';
      openPill.className='pill '+(activeAlerts.length?'pill-warn':'pill-ok');
    }

    var openHost=document.getElementById('settings-alerts-open');
    if(!activeAlerts.length){
      openHost.innerHTML='<p class="muted" style="margin:0">No open or acknowledged operational alerts.</p>';
    }else{
      var ms=(state.summary&&state.summary.deadlines&&state.summary.deadlines.operational_milestones)||[];
      var nextMs=null;
      for(var mi=0;mi<ms.length;mi++){if(ms[mi].days_remaining>=0){nextMs=ms[mi];break}}
      var nextDateStr=nextMs?fmtShortDate(nextMs.date):'Feb 15, 2027';
      var nextTitleStr=nextMs?nextMs.title:'Internal remediation target';
      openHost.innerHTML='<div class="table-wrap"><table class="table"><thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>Affected</th><th>First / Last Seen</th><th>Next Escalation</th><th>Action</th></tr></thead><tbody>'
        +activeAlerts.map(function(a){
          var affected=[];
          try{affected=a.affected_endpoints||JSON.parse(a.affected_endpoints_json||'[]')}catch(e){}
          var cnt=a.affected_count||affected.length||1;
          var firstAt=a.first_detected_at||a.first_seen_at||a.opened_at||a.created_at;
          return '<tr>'
            +'<td style="min-width:260px"><strong>'+esc(a.title)+'</strong><div class="hint">'+esc(a.detail)+'</div></td>'
            +'<td class="nowrap">'+pill(a.severity==='critical'?'bad':'warn',a.severity)+'</td>'
            +'<td class="nowrap">'+pill(a.status==='open'?'warn':'info',a.status)+(a.acknowledged_by?'<div class="hint">by '+esc(a.acknowledged_by)+'</div>':'')+'</td>'
            +'<td class="nowrap num"><strong>'+cnt+'</strong>'+(affected.length?'<div><button type="button" class="btn btn-ghost btn-xs" style="padding:2px 0" data-filter-alert="'+esc(a.id)+'">Filter list &rarr;</button></div>':'')+'</td>'
            +'<td class="nowrap num"><div>'+esc(fmtDateTime(firstAt))+'</div><div class="hint">Last: '+esc(fmtDateTime(a.last_seen_at))+'</div></td>'
            +'<td style="min-width:150px"><strong class="nowrap">'+esc(nextDateStr)+'</strong><div class="hint">'+esc(nextTitleStr)+'</div></td>'
            +'<td class="nowrap">'+(a.status==='open'?'<button type="button" class="btn btn-secondary btn-xs" data-ack-alert="'+esc(a.id)+'">Acknowledge</button>':'<span class="muted">Acknowledged</span>')+'</td>'
            +'</tr>';
        }).join('')+'</tbody></table></div>';
    }

    var resHost=document.getElementById('settings-alerts-resolved');
    if(!resolvedAlerts.length){
      resHost.innerHTML='<p class="muted" style="margin:0">No resolved incidents in recovery history yet.</p>';
    }else{
      resHost.innerHTML='<div class="table-wrap"><table class="table"><thead><tr><th>Resolved Incident</th><th>Severity</th><th>Affected</th><th>First Seen</th><th>Resolved</th></tr></thead><tbody>'
        +resolvedAlerts.slice(0,25).map(function(a){
          return '<tr><td><strong>'+esc(a.title)+'</strong><div class="hint">'+esc(a.detail)+'</div>'
            +'<div class="hint">'+resolutionLabel(a)+(a.resolution_note?' · '+esc(a.resolution_note):'')+'</div></td>'
            +'<td class="nowrap">'+pill('',a.severity)+'</td>'
            +'<td class="nowrap num">'+esc(a.affected_count||1)+'</td>'
            +'<td class="nowrap num">'+esc(fmtDateTime(a.first_detected_at||a.first_seen_at||a.opened_at||a.created_at))+'</td>'
            +'<td class="nowrap num">'+esc(fmtDateTime(a.resolved_at||a.last_seen_at))+'</td></tr>';
        }).join('')+'</tbody></table></div>';
    }
  }

  // A closed alert must say why it closed: a real TLS recovery is materially
  // different from an administrative retirement or a paused endpoint.
  function resolutionLabel(a){
    var k=a.resolution_kind;
    if(k==='administrative_retirement')return pill('','Closed · administrative retirement');
    if(k==='monitoring_paused')return pill('','Closed · monitoring paused');
    if(k==='monitoring_disabled')return pill('','Closed · monitoring disabled');
    return pill('ok','Closed · recovered');
  }

  function renderRescanStatus(st){
    var pillEl=document.getElementById('rescan-dispatch-pill');
    var bodyEl=document.getElementById('rescan-status-body');
    if(!pillEl||!bodyEl)return;
    var sched=(st&&st.scan_schedule)||getScanSchedule();
    if(st.github_dispatch_configured){
      pillEl.textContent='GitHub dispatch enabled';
      pillEl.className='pill pill-ok';
      bodyEl.innerHTML='<div class="btn-row"><button type="button" class="btn btn-primary btn-small" id="btn-settings-rescan">Trigger full portfolio rescan</button>'
        +'<span class="hint">Dispatches <code>'+esc(sched.workflow_file)+'</code> via GitHub Actions (rate-limited to 4/hour). Scheduled cadence: <strong>'+esc(sched.label)+'</strong>'+(sched.cron?' (<code>'+esc(sched.cron)+'</code>)':'')+'.</span></div>';
      document.getElementById('btn-settings-rescan').addEventListener('click',function(){triggerRescan(null)});
    }else{
      pillEl.textContent='Scheduled · Manual via GH Actions';
      pillEl.className='pill pill-info';
      bodyEl.innerHTML='<div class="callout callout-info" style="margin-bottom:0"><div class="callout-body">'
        +'<div class="callout-title">One-click UI rescan dispatch is not configured (optional)</div>'
        +'<div class="callout-detail">Scheduled scans run automatically on cadence <strong>'+esc(sched.label)+'</strong>'+(sched.cron?' (cron <code>'+esc(sched.cron)+'</code>)':'')+' via GitHub Actions. '
        +'To run an immediate scan without configuring a Worker-to-GitHub token, trigger <code>'+esc(sched.workflow_file)+'</code> via GitHub Actions <strong>Run workflow</strong> (<code>workflow_dispatch</code>), or execute locally:<br>'
        +'<code>node scripts/tls/probe.mjs --api-url '+esc(location.origin)+' --submit</code></div>'
        +'</div></div>';
    }
  }

  function loadSettings(){
    return Promise.all([api('/api/admin/tls/settings'),api('/api/admin/tls/report/weekly'),api('/api/admin/tls/alerts')]).then(function(res){
      var st=res[0],rep=res[1],al=res[2];
      state.settings=st;state.alerts=al;
      syncRescanControls();
      renderAlertsManagement(al);
      renderRescanStatus(st);

      var enabled=Boolean(st.notifications.enabled);
      document.getElementById('s-enabled').checked=enabled;
      document.getElementById('s-email').value=st.notifications.email_to||'';
      document.getElementById('s-day').value=String(st.notifications.weekly_digest_day_utc);
      document.getElementById('s-imm').checked=Boolean(st.notifications.immediate_alerts);
      document.getElementById('s-rec').checked=Boolean(st.notifications.recovery_alerts);

      var nsPill=document.getElementById('notif-status-pill');
      nsPill.textContent=enabled?'Enabled':'Disabled';
      nsPill.className='pill '+(enabled?'pill-ok':'pill-warn');
      document.getElementById('notif-disabled-banner').innerHTML=enabled
        ?''
        :'<div class="callout callout-info" style="margin-bottom:12px"><div class="callout-body"><div class="callout-title">Email notifications are currently off</div><div class="callout-detail">Alerts are recorded in the observatory but no outbound emails will be sent until you enable notifications and save a recipient email.</div></div></div>';

      document.getElementById('t-warn').value=st.thresholds.expiry_warning_days;
      document.getElementById('t-crit').value=st.thresholds.expiry_critical_days;
      document.getElementById('t-stale').value=st.thresholds.stale_after_hours;
      document.getElementById('t-streak').value=st.thresholds.failure_streak_threshold;
      document.getElementById('t-ret').value=st.thresholds.detailed_retention_days;
      document.getElementById('t-target').value=st.thresholds.internal_target_date;
      document.getElementById('weekly-preview').textContent=rep.text||'';

      var notifs=al.notifications||[];
      var nh=document.getElementById('notif-history');
      if(!notifs.length){
        nh.innerHTML='<p class="muted" style="margin:0">No email notifications delivered yet.</p>';
      }else{
        nh.innerHTML='<table class="table"><thead><tr><th>Attempted</th><th>Kind</th><th>Status</th><th>Recipient</th><th>Subject</th></tr></thead><tbody>'
          +notifs.map(function(n){
            return '<tr><td class="nowrap num">'+esc(fmtDateTime(n.attempted_at))+'</td>'
              +'<td class="nowrap">'+pill('info',String(n.kind||'').replace(/_/g,' '))+'</td>'
              +'<td class="nowrap">'+pill(n.status==='sent'?'ok':'bad',n.status)+'</td>'
              +'<td class="nowrap">'+esc(n.recipient)+'</td>'
              +'<td>'+esc(n.subject)+'</td></tr>';
          }).join('')+'</tbody></table>';
      }
    });
  }

  // --- NAVIGATION & ACTIONS ---
  function switchTab(name,opts){
    state.ui.tab=name;
    saveUiState();
    var tabs=document.querySelectorAll('.tab');
    for(var i=0;i<tabs.length;i++){
      var active=tabs[i].getAttribute('data-tab')===name;
      tabs[i].setAttribute('aria-selected',active?'true':'false');
      tabs[i].setAttribute('tabindex',active?'0':'-1');
    }
    var panels=document.querySelectorAll('[role=tabpanel]');
    for(var j=0;j<panels.length;j++){panels[j].hidden=panels[j].id!=='tab-'+name}
    var force=Boolean(opts&&opts.force);
    if(name==='overview')api('/api/admin/tls/summary').then(renderSummary).catch(function(e){setMsg('global-msg',e.message,'err')});
    else if(name==='endpoints')loadEndpoints(force).catch(function(e){setMsg('global-msg',e.message,'err')});
    else if(name==='timeline')loadTimelineAndTrends().catch(function(e){setMsg('global-msg',e.message,'err')});
    else if(name==='intel')loadIntel().catch(function(e){setMsg('global-msg',e.message,'err')});
    else if(name==='settings')loadSettings().catch(function(e){setMsg('global-msg',e.message,'err')});
  }

  function filterToAlert(alertId){
    var pool=((state.summary&&state.summary.open_alerts)||[]).concat((state.alerts&&state.alerts.alerts)||[]);
    var found=null;
    for(var i=0;i<pool.length;i++){if(pool[i].id===alertId){found=pool[i];break}}
    if(!found)return;
    var ids=found.affected_endpoints||[];
    if(!ids.length&&found.affected_endpoints_json){try{ids=JSON.parse(found.affected_endpoints_json)}catch(e){}}
    if(state.ui.incidentFilter&&state.ui.incidentFilter.id===alertId){
      state.ui.incidentFilter=null;
    }else{
      var lbl=found.dependency_key?fmtCA(found.dependency_key.replace(/^ca:/,'')):found.title;
      state.ui.incidentFilter={id:alertId,label:lbl,ids:ids};
      state.ui.qf='all';
    }
    saveUiState();
    switchTab('endpoints');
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

  // Event bindings
  var tabEls=Array.prototype.slice.call(document.querySelectorAll('.tab'));
  tabEls.forEach(function(tab,idx){
    tab.addEventListener('click',function(){switchTab(this.getAttribute('data-tab'))});
    tab.addEventListener('keydown',function(ev){
      var next=-1;
      if(ev.key==='ArrowRight')next=(idx+1)%tabEls.length;
      else if(ev.key==='ArrowLeft')next=(idx-1+tabEls.length)%tabEls.length;
      else if(ev.key==='Home')next=0;
      else if(ev.key==='End')next=tabEls.length-1;
      if(next>=0){ev.preventDefault();tabEls[next].focus();switchTab(tabEls[next].getAttribute('data-tab'))}
    });
  });

  // Summary clickable KPI cards & alerts
  document.getElementById('summary-cards').addEventListener('click',function(e){
    var btn=e.target.closest('button[data-summary-action]');
    if(!btn)return;
    var act=btn.getAttribute('data-summary-action')||'';
    if(act.indexOf('filter:')===0){
      state.ui.qf=act.slice(7);
      state.ui.incidentFilter=null;
      saveUiState();
      switchTab('endpoints');
    }else if(act.indexOf('tab:')===0){
      switchTab(act.slice(4));
    }
  });

  document.getElementById('expirations').addEventListener('click',function(e){
    var b=e.target.closest('button[data-open-ep]');
    if(b)openEndpointDetail(b.getAttribute('data-open-ep'),b);
  });

  // Delegated tab jump, alert filter, and acknowledge buttons
  document.getElementById('main').addEventListener('click',function(e){
    var gt=e.target.closest('button[data-goto-tab]');
    if(gt){switchTab(gt.getAttribute('data-goto-tab'));return}
    var fa=e.target.closest('button[data-filter-alert],button[data-toggle-incident]');
    if(fa){filterToAlert(fa.getAttribute('data-filter-alert')||fa.getAttribute('data-toggle-incident'));return}
    var ack=e.target.closest('button[data-ack-alert]');
    if(ack){
      api('/api/admin/tls/alerts/'+encodeURIComponent(ack.getAttribute('data-ack-alert'))+'/acknowledge','POST',{})
        .then(function(){
          setMsg('global-msg','Alert acknowledged.','ok');
          return Promise.all([api('/api/admin/tls/summary').then(renderSummary),state.ui.tab==='settings'?loadSettings():Promise.resolve()]);
        }).catch(function(err){setMsg('global-msg',err.message,'err')});
    }
  });

  // Inventory filters, quick pills, sorting, view mode, active chip removal
  document.getElementById('quick-filters').addEventListener('click',function(e){
    var b=e.target.closest('button[data-qf]');if(!b)return;
    state.ui.qf=b.getAttribute('data-qf');
    state.ui.incidentFilter=null;
    saveUiState();
    renderEndpointsView();
  });

  ['f-search','f-provider','f-policy','f-ca','f-app'].forEach(function(id){
    var el=document.getElementById(id);
    if(el)el.addEventListener(id==='f-search'?'input':'change',function(){saveUiState();renderEndpointsView()});
  });

  document.getElementById('f-sort').addEventListener('change',function(){
    state.ui.sort=this.value;
    state.ui.dir='asc';
    saveUiState();
    renderEndpointsView();
  });

  document.getElementById('view-compact').addEventListener('click',function(){state.ui.viewMode='compact';saveUiState();renderEndpointsView()});
  document.getElementById('view-technical').addEventListener('click',function(){state.ui.viewMode='technical';saveUiState();renderEndpointsView()});
  document.getElementById('btn-reset-filters').addEventListener('click',resetAllFilters);

  document.getElementById('active-filter-chips').addEventListener('click',function(e){
    var b=e.target.closest('button[data-clear-chip]');if(!b)return;
    var k=b.getAttribute('data-clear-chip');
    if(k==='qf')state.ui.qf='all';
    else if(k==='incident')state.ui.incidentFilter=null;
    else{var el=document.getElementById(k);if(el)el.value=''}
    saveUiState();
    renderEndpointsView();
  });

  function onEndpointContainerClick(e){
    var sc=e.target.closest('button[data-sort-col]');
    if(sc){
      var col=sc.getAttribute('data-sort-col');
      if(state.ui.sort===col)state.ui.dir=state.ui.dir==='asc'?'desc':'asc';
      else{state.ui.sort=col;state.ui.dir='asc'}
      saveUiState();
      renderEndpointsView();
      return;
    }
    var b=e.target.closest('button[data-endpoint]');
    if(b)openEndpointDetail(b.getAttribute('data-endpoint'),b);
  }
  document.getElementById('endpoints-table').addEventListener('click',onEndpointContainerClick);
  document.getElementById('endpoints-cards').addEventListener('click',onEndpointContainerClick);

  // Timeline filters
  document.getElementById('timeline-filters').addEventListener('click',function(e){
    var b=e.target.closest('button[data-tlf]');if(!b)return;
    state.ui.timelineFilter=b.getAttribute('data-tlf');
    saveUiState();
    renderTimelineList();
  });

  // Intel inbox filters & review actions
  document.getElementById('intel-status-filters').addEventListener('click',function(e){
    var b=e.target.closest('button[data-isf]');if(!b)return;
    state.ui.intelStatus=b.getAttribute('data-isf');
    saveUiState();
    renderIntelInbox();
  });
  document.getElementById('intel-provider-filter').addEventListener('change',function(){state.ui.intelProvider=this.value;saveUiState();renderIntelInbox()});
  document.getElementById('intel-search').addEventListener('input',function(){state.ui.intelSearch=this.value;saveUiState();renderIntelInbox()});
  document.getElementById('intel-list').addEventListener('click',function(e){
    var tg=e.target.closest('button[data-toggle-intel]');
    if(tg){
      var det=document.getElementById('intel-det-'+tg.getAttribute('data-toggle-intel'));
      if(det){
        det.hidden=!det.hidden;
        tg.setAttribute('aria-expanded',det.hidden?'false':'true');
        tg.textContent=det.hidden?'Details':'Hide';
      }
      return;
    }
    var rv=e.target.closest('button[data-intel-review]');
    if(!rv)return;
    api('/api/admin/tls/intel/'+encodeURIComponent(rv.getAttribute('data-intel-review'))+'/review','POST',{review_status:rv.getAttribute('data-status')})
      .then(function(){setMsg('global-msg','Provider intelligence review status updated.','ok');loadIntel()})
      .catch(function(err){setMsg('global-msg',err.message,'err')});
  });

  // Drawer close controls + Escape key
  document.getElementById('btn-close-detail').addEventListener('click',closeEndpointDetail);
  document.getElementById('drawer-backdrop').addEventListener('click',closeEndpointDetail);
  document.addEventListener('keydown',function(ev){
    if(ev.key==='Escape'){
      var panel=document.getElementById('endpoint-detail-panel');
      if(panel&&!panel.hidden)closeEndpointDetail();
    }
  });

  // Global actions & settings forms
  document.getElementById('btn-rescan').addEventListener('click',function(){triggerRescan(null)});
  document.getElementById('btn-rescan-single').addEventListener('click',function(){if(state.selectedEndpointId)triggerRescan(state.selectedEndpointId)});
  document.getElementById('btn-export-json').addEventListener('click',function(){triggerExport('json')});
  document.getElementById('btn-export-csv').addEventListener('click',function(){triggerExport('csv')});
  document.getElementById('btn-reload').addEventListener('click',function(){
    state.allEndpoints=null;
    switchTab(state.ui.tab||'overview',{force:true});
  });

  document.getElementById('btn-test-email').addEventListener('click',function(){
    setMsg('notif-msg','Sending test email…','info');
    api('/api/admin/tls/report/test-email','POST',{})
      .then(function(r){setMsg('notif-msg','Test email sent to '+r.recipient+'.','ok');loadSettings()})
      .catch(function(e){setMsg('notif-msg',e.message,'err')});
  });
  document.getElementById('btn-send-weekly').addEventListener('click',function(){
    setMsg('notif-msg','Sending weekly report…','info');
    api('/api/admin/tls/report/weekly/send','POST',{})
      .then(function(r){setMsg('notif-msg','Weekly report sent to '+r.recipient+'.','ok');loadSettings()})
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

  // Bootstrap
  loadUiState();
  api('/api/auth/me').then(function(me){
    if(!me||!me.user||!me.user.is_admin){location.href='/account';return}
    document.getElementById('who').textContent=me.user.email;
    // Load lightweight summary + settings + intel count in background so badges & rescan mode are accurate immediately
    Promise.all([
      api('/api/admin/tls/summary').then(renderSummary).catch(function(e){setMsg('global-msg',e.message,'err')}),
      api('/api/admin/tls/settings').then(function(st){state.settings=st;syncRescanControls()}).catch(function(){}),
      api('/api/admin/tls/intel').then(function(intel){
        state.intel=intel;
        var p=Number(intel.pending_review_count||0);
        var el=document.getElementById('tabcount-intel');
        if(el)el.textContent=p?String(p):'';
      }).catch(function(){})
    ]).then(function(){
      var initialTab=state.ui.tab||'overview';
      if(initialTab!=='overview')switchTab(initialTab);
    });
  },function(){clearSession();location.href='/admin/login?next='+encodeURIComponent(location.pathname)});
})();
`;

export function tlsReadinessPage() {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + TLS_FAVICON + '<title>TLS &amp; Cryptographic Readiness - CFLab</title><style>' + TLS_STYLE + '</style></head><body>'
    + TLS_BODY + '<script>' + TLS_SCRIPT + '</script></body></html>';
}
