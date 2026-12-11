(() => {
  'use strict';

  const SRV = [
    'AWS · Mumbai (ap-south-1)',
    'Azure · Central India',
    'GCP · asia-south1',
  ];

  const DEMO_PATHS = [
    '/index.html',
    '/products',
    '/cart',
    '/login',
    '/api/v1/items',
    '/static/app.js',
    '/blog',
    '/checkout',
    '/search?q=cloud',
    '/images/logo.png',
  ];

  const DEFAULT_MONITORS = [
    { id: 'm1', name: 'CloudPulse Health API', url: '/api/health', region: 0, history: [], lastStatus: null, lastRt: null, lastChecked: null },
    { id: 'm2', name: 'Example.com Homepage', url: 'https://example.com', region: 1, history: [], lastStatus: null, lastRt: null, lastChecked: null },
    { id: 'm3', name: 'HTTPBin Status Check', url: 'https://httpbin.org/status/200', region: 2, history: [], lastStatus: null, lastRt: null, lastChecked: null },
  ];

  const $ = (id) => document.getElementById(id);
  const rnd = (a, b) => a + Math.random() * (b - a);

  let state;
  let queue = [];
  let rtHistory = [];
  let recentLogs = [];
  let incidents = [];
  let manifestFiles = [];
  let monitors = loadMonitors();
  let paused = false;
  let uploaded = false;
  let backendAvailable = false;
  let demoIncident = { left: 0, srv: 0 };
  let chartRt = null;
  let chartStatus = null;

  function loadMonitors() {
    try {
      const saved = localStorage.getItem('cloudpulse_monitors_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length) return parsed;
      }
    } catch (_) {
      // Ignore storage errors
    }
    return DEFAULT_MONITORS.map((m) => ({ ...m, history: [] }));
  }

  function saveMonitors() {
    try {
      localStorage.setItem('cloudpulse_monitors_v1', JSON.stringify(monitors));
    } catch (_) {
      // Ignore storage errors
    }
  }

  function resetState() {
    state = {
      n: 0,
      f: 0,
      rtSum: 0,
      cls: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
      sv: SRV.map(() => ({ n: 0, f: 0, rtSum: 0, w: [], alert: false })),
      pathStats: new Map(),
      ipStats: new Map(),
    };
    rtHistory = [];
    recentLogs = [];
    incidents = [];
    demoIncident = { left: 0, srv: 0 };
    $('alertsList').innerHTML = '<li class="empty-item">No alerts yet.</li>';
    $('liveLogStream').innerHTML = '';
    renderIncidents();
    renderStatsTables();
  }

  function generateSyntheticRequest() {
    if (demoIncident.left > 0) {
      demoIncident.left -= 1;
    } else if (Math.random() < 0.006) {
      demoIncident = { left: 30, srv: Math.floor(Math.random() * 3) };
    }

    const srv = Math.floor(Math.random() * 3);
    const bad = demoIncident.left > 0 && srv === demoIncident.srv && Math.random() < 0.7;
    let status;
    if (bad) {
      status = [500, 502, 503][Math.floor(Math.random() * 3)];
    } else {
      const r = Math.random();
      status = r < 0.82 ? 200 : r < 0.9 ? 304 : r < 0.97 ? 404 : r < 0.99 ? 301 : 500;
    }

    return {
      srv,
      status,
      bytes: Math.floor(rnd(300, 60000)),
      path: DEMO_PATHS[Math.floor(Math.random() * DEMO_PATHS.length)],
      ip: `10.0.${srv}.${10 + Math.floor(Math.random() * 40)}`,
    };
  }

  function parseLogLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return null;
    const match = trimmed.match(/^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) (\d+|-)/);
    if (!match) return null;

    const ip = match[1];
    const lastOctet = parseInt(ip.split('.').pop(), 10);
    const srv = Number.isFinite(lastOctet) ? Math.abs(lastOctet) % 3 : 0;
    const status = Number(match[5]);
    const bytes = match[6] === '-' ? 0 : Number(match[6]) || 0;

    return {
      srv,
      status,
      bytes,
      path: match[4],
      ip,
      timestamp: match[2],
    };
  }

  function recordIncident(severity, source, message) {
    const now = new Date().toLocaleTimeString();
    incidents.unshift({
      time: now,
      severity,
      source,
      message,
      state: severity === 'ok' ? 'Resolved' : 'Open',
    });
    if (incidents.length > 100) incidents.pop();

    const ul = $('alertsList');
    if (ul.firstElementChild && ul.firstElementChild.classList.contains('empty-item')) {
      ul.innerHTML = '';
    }
    const li = document.createElement('li');
    li.className = severity;
    li.textContent = `${now} — ${message}`;
    ul.prepend(li);
    while (ul.children.length > 30) {
      ul.lastElementChild.remove();
    }
    $('navAlertCount').textContent = String(incidents.filter((i) => i.state === 'Open').length);
  }

  function processRequest(req) {
    const fail = req.status >= 500;
    let rt = 30 + req.bytes / 250 + rnd(0, 60);
    if (fail) rt = rt * 3 + rnd(400, 1800);
    rt = Math.round(rt);

    state.n += 1;
    if (fail) state.f += 1;
    state.rtSum += rt;

    const clsKey = `${Math.floor(req.status / 100)}xx`;
    if (state.cls[clsKey] !== undefined) {
      state.cls[clsKey] += 1;
    }

    const server = state.sv[req.srv];
    server.n += 1;
    if (fail) server.f += 1;
    server.rtSum += rt;
    server.w.push(fail);
    if (server.w.length > 50) server.w.shift();

    rtHistory.push(rt);
    if (rtHistory.length > 60) rtHistory.shift();

    const pStat = state.pathStats.get(req.path) || { hits: 0, errors: 0, rtSum: 0 };
    pStat.hits += 1;
    if (fail) pStat.errors += 1;
    pStat.rtSum += rt;
    state.pathStats.set(req.path, pStat);

    const ipStat = state.ipStats.get(req.ip) || { srv: req.srv, hits: 0, errors: 0 };
    ipStat.hits += 1;
    if (fail) ipStat.errors += 1;
    state.ipStats.set(req.ip, ipStat);

    const rollingUptime = 100 * (1 - server.w.filter(Boolean).length / server.w.length);
    if (!server.alert && server.w.length >= 20 && rollingUptime < 95) {
      server.alert = true;
      recordIncident('bad', SRV[req.srv], `🔴 ${SRV[req.srv]} – uptime dropped to ${rollingUptime.toFixed(0)}% (5xx errors)`);
    } else if (server.alert && rollingUptime >= 99) {
      server.alert = false;
      recordIncident('ok', SRV[req.srv], `🟢 ${SRV[req.srv]} – recovered, uptime ${rollingUptime.toFixed(0)}%`);
    } else if (rt > 1500 && !fail && Math.random() < 0.2) {
      recordIncident('warn', SRV[req.srv], `🟠 ${SRV[req.srv]} – slow response ${rt} ms on ${req.path}`);
    }

    recentLogs.unshift({
      time: new Date().toLocaleTimeString(),
      status: req.status,
      rt,
      path: req.path,
      ip: req.ip,
      srv: req.srv,
      fail,
    });
    if (recentLogs.length > 80) recentLogs.pop();
  }

  const healthClass = (pct) => (pct >= 99 ? 'ok' : pct >= 95 ? 'warn' : 'bad');

  function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return sorted[idx];
  }

  function renderLiveLog() {
    const query = ($('logSearch').value || '').trim().toLowerCase();
    const clsFilter = $('logClassFilter').value;
    const container = $('liveLogStream');
    container.innerHTML = '';

    const filtered = recentLogs.filter((entry) => {
      if (clsFilter !== 'all' && String(Math.floor(entry.status / 100)) !== clsFilter) {
        return false;
      }
      if (query) {
        return entry.path.toLowerCase().includes(query) || entry.ip.toLowerCase().includes(query);
      }
      return true;
    });

    for (const entry of filtered.slice(0, 40)) {
      const div = document.createElement('div');
      div.className = 'log-row';
      div.textContent = `${entry.time}  ${entry.status}  ${entry.rt}ms  ${entry.path}  (${entry.ip}) → S${entry.srv + 1}`;
      if (entry.fail) div.style.color = 'var(--bad)';
      else if (entry.status >= 400) div.style.color = 'var(--warn)';
      container.appendChild(div);
    }
  }

  function renderStatsTables() {
    const topPaths = [...state.pathStats.entries()]
      .sort((a, b) => b[1].hits - a[1].hits)
      .slice(0, 8);
    const pathBody = $('topPathsBody');
    pathBody.innerHTML = topPaths.length
      ? ''
      : '<tr><td colspan="4" class="muted-cell">Waiting for requests…</td></tr>';
    for (const [path, stat] of topPaths) {
      const tr = document.createElement('tr');
      const avg = Math.round(stat.rtSum / stat.hits);
      [path, stat.hits, stat.errors, `${avg} ms`].forEach((val) => {
        const td = document.createElement('td');
        td.textContent = String(val);
        tr.appendChild(td);
      });
      pathBody.appendChild(tr);
    }

    const topIps = [...state.ipStats.entries()]
      .sort((a, b) => b[1].hits - a[1].hits)
      .slice(0, 8);
    const ipBody = $('topIpsBody');
    ipBody.innerHTML = topIps.length
      ? ''
      : '<tr><td colspan="4" class="muted-cell">Waiting for requests…</td></tr>';
    for (const [ip, stat] of topIps) {
      const tr = document.createElement('tr');
      [ip, SRV[stat.srv], stat.hits, stat.errors].forEach((val) => {
        const td = document.createElement('td');
        td.textContent = String(val);
        tr.appendChild(td);
      });
      ipBody.appendChild(tr);
    }
  }

  function renderIncidents() {
    const tbody = $('incidentTableBody');
    tbody.innerHTML = incidents.length
      ? ''
      : '<tr><td colspan="5" class="muted-cell">No incidents recorded yet.</td></tr>';

    for (const inc of incidents.slice(0, 50)) {
      const tr = document.createElement('tr');
      const cells = [inc.time, inc.severity.toUpperCase(), inc.source, inc.message, inc.state];
      cells.forEach((txt, idx) => {
        const td = document.createElement('td');
        if (idx === 1) {
          const pill = document.createElement('span');
          pill.className = `pill ${inc.severity}`;
          pill.textContent = txt;
          td.appendChild(pill);
        } else {
          td.textContent = txt;
        }
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
  }

  function renderCharts() {
    if (chartRt && chartStatus) {
      chartRt.data.labels = rtHistory.map((_, idx) => idx + 1);
      chartRt.data.datasets[0].data = rtHistory;
      chartRt.update('none');

      chartStatus.data.datasets[0].data = Object.values(state.cls);
      chartStatus.update('none');
      return;
    }

    // Native Canvas fallback when Chart.js CDN is unavailable
    drawFallbackLineChart($('chartRt'), rtHistory);
    drawFallbackDoughnutChart($('chartStatus'), Object.values(state.cls));
  }

  function drawFallbackLineChart(canvas, data) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = Math.max(300, rect.width);
    canvas.height = Math.max(180, rect.height);
    const { width: w, height: h } = canvas;
    ctx.clearRect(0, 0, w, h);

    if (!data.length) return;
    const maxVal = Math.max(100, ...data);
    const pad = 24;
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2;
    ctx.beginPath();
    data.forEach((v, i) => {
      const x = pad + (i / Math.max(1, data.length - 1)) * (w - pad * 2);
      const y = h - pad - (v / maxVal) * (h - pad * 2);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  function drawFallbackDoughnutChart(canvas, values) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = Math.max(220, rect.width);
    canvas.height = Math.max(180, rect.height);
    const { width: w, height: h } = canvas;
    ctx.clearRect(0, 0, w, h);

    const total = values.reduce((a, b) => a + b, 0);
    if (!total) return;
    const colors = ['#12a150', '#2563eb', '#d98a00', '#d92d20'];
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) * 0.34;
    let angle = -Math.PI / 2;
    values.forEach((val, idx) => {
      const slice = (val / total) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, angle, angle + slice);
      ctx.closePath();
      ctx.fillStyle = colors[idx];
      ctx.fill();
      angle += slice;
    });
  }

  function initCharts() {
    if (typeof Chart === 'undefined') return;
    chartRt = new Chart($('chartRt'), {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'Response ms',
            data: [],
            borderColor: '#2563eb',
            backgroundColor: 'rgba(37, 99, 235, 0.14)',
            fill: true,
            tension: 0.3,
            pointRadius: 0,
          },
        ],
      },
      options: {
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { display: false } },
        scales: { x: { display: false }, y: { beginAtZero: true } },
      },
    });

    chartStatus = new Chart($('chartStatus'), {
      type: 'doughnut',
      data: {
        labels: ['2xx OK', '3xx Redirect', '4xx Client error', '5xx Server error'],
        datasets: [
          {
            data: [0, 0, 0, 0],
            backgroundColor: ['#12a150', '#2563eb', '#d98a00', '#d92d20'],
            borderWidth: 0,
          },
        ],
      },
      options: {
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { position: 'bottom' } },
      },
    });
  }

  function renderDashboard() {
    const uptime = state.n ? 100 * (1 - state.f / state.n) : 100;
    const avgRt = state.n ? state.rtSum / state.n : 0;
    const errRate = state.n ? (100 * state.f) / state.n : 0;
    const p95 = percentile(rtHistory, 95);
    const p99 = percentile(rtHistory, 99);

    const uCls = healthClass(uptime);
    $('kpiUptime').textContent = `${uptime.toFixed(2)}%`;
    $('kpiUptime').className = `kpi-val ${uCls}`;
    $('kpiUptimeMeta').textContent = uptime >= 99.9 ? 'Within 99.90% SLA target' : `Below 99.90% SLA (${(99.9 - uptime).toFixed(2)}% gap)`;

    $('kpiRt').textContent = `${Math.round(avgRt)} ms`;
    $('kpiRt').className = `kpi-val ${avgRt < 300 ? 'ok' : avgRt < 800 ? 'warn' : 'bad'}`;
    $('kpiRtMeta').textContent = `P95: ${p95} ms · P99: ${p99} ms`;

    $('kpiErr').textContent = `${errRate.toFixed(2)}%`;
    $('kpiErr').className = `kpi-val ${errRate < 1 ? 'ok' : errRate < 5 ? 'warn' : 'bad'}`;
    $('kpiErrMeta').textContent = `${state.f.toLocaleString()} server failures`;

    $('kpiTotal').textContent = state.n.toLocaleString();
    $('kpiTotalMeta').textContent = `2xx: ${state.cls['2xx']} · 3xx: ${state.cls['3xx']} · 4xx: ${state.cls['4xx']}`;

    // Global health pill
    const activeAlerts = state.sv.filter((s) => s.alert).length;
    const dot = $('globalHealthBadge').querySelector('.dot');
    if (activeAlerts > 0 || uCls === 'bad') {
      dot.className = 'dot bad';
      $('globalHealthText').textContent = `${activeAlerts || 1} Region Degraded`;
    } else if (uCls === 'warn') {
      dot.className = 'dot warn';
      $('globalHealthText').textContent = 'Elevated Latency';
    } else {
      dot.className = 'dot ok';
      $('globalHealthText').textContent = 'Operational';
    }

    // Cloud servers table
    const tbody = $('serversTableBody');
    tbody.innerHTML = '';
    state.sv.forEach((srv, idx) => {
      const up = srv.w.length ? 100 * (1 - srv.w.filter(Boolean).length / srv.w.length) : 100;
      const cls = healthClass(up);
      const tr = document.createElement('tr');
      const avg = srv.n ? Math.round(srv.rtSum / srv.n) : 0;

      [SRV[idx], srv.n.toLocaleString(), `${up.toFixed(1)}%`, `${avg} ms`, srv.f.toLocaleString()].forEach((txt) => {
        const td = document.createElement('td');
        td.textContent = txt;
        tr.appendChild(td);
      });

      const sparkTd = document.createElement('td');
      const bars = document.createElement('div');
      bars.className = 'mini-bars';
      srv.w.slice(-20).forEach((isFail) => {
        const b = document.createElement('span');
        b.className = `mini-bar${isFail ? ' fail' : ''}`;
        bars.appendChild(b);
      });
      sparkTd.appendChild(bars);
      tr.appendChild(sparkTd);

      const statusTd = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = `pill ${cls}`;
      pill.textContent = cls === 'ok' ? 'Healthy' : cls === 'warn' ? 'Degraded' : 'Down';
      statusTd.appendChild(pill);
      tr.appendChild(statusTd);

      tbody.appendChild(tr);
    });

    // SLA view metrics
    $('slaObserved').textContent = `${uptime.toFixed(2)}%`;
    $('slaObserved').className = `kpi-val ${uCls}`;
    const budgetUsed = Math.min(100, (errRate / 0.1) * 100);
    $('slaBudgetBar').style.width = `${budgetUsed.toFixed(1)}%`;
    $('slaBudgetBar').className = `budget-fill ${budgetUsed >= 100 ? 'bad' : budgetUsed >= 60 ? 'warn' : 'ok'}`;
    $('slaProgressLabel').textContent = `${budgetUsed.toFixed(0)}% of 0.10% error budget consumed`;
    $('slaBudgetText').textContent = budgetUsed >= 100 ? 'SLA error budget exhausted' : 'Error budget healthy';
    $('slaActiveCount').textContent = String(activeAlerts);
    $('slaTotalEvents').textContent = String(incidents.length);

    renderCharts();
    renderLiveLog();
    renderStatsTables();
    renderIncidents();
  }

  function renderManifest() {
    const tbody = $('uploadManifestBody');
    $('navFileCount').textContent = String(manifestFiles.length);
    if (!manifestFiles.length) {
      $('manifestSummary').textContent = 'No files uploaded yet.';
      tbody.innerHTML = '<tr><td colspan="5" class="muted-cell">Select a folder or drag files above to inspect and replay them.</td></tr>';
      return;
    }

    const totalLines = manifestFiles.reduce((acc, f) => acc + f.parsed, 0);
    $('manifestSummary').textContent = `${manifestFiles.length} file(s) · ${totalLines.toLocaleString()} valid log lines queued`;
    tbody.innerHTML = '';

    for (const item of manifestFiles) {
      const tr = document.createElement('tr');
      [item.name, formatBytes(item.size), item.parsed.toLocaleString(), item.skipped.toLocaleString(), item.status].forEach((txt, idx) => {
        const td = document.createElement('td');
        if (idx === 4) {
          const pill = document.createElement('span');
          pill.className = `pill ${item.parsed > 0 ? 'ok' : 'warn'}`;
          pill.textContent = txt;
          td.appendChild(pill);
        } else {
          td.textContent = txt;
        }
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function isSupportedLogFile(file) {
    const name = file.name.toLowerCase();
    return name.endsWith('.log') || name.endsWith('.txt') || name.endsWith('.csv') || !name.includes('.');
  }

  async function ingestFileList(fileList, sourceLabel) {
    const files = Array.from(fileList || []).filter((f) => f && f.size > 0 && isSupportedLogFile(f));
    if (!files.length) {
      $('srcText').textContent = 'No readable .log / .txt / .csv files were found in the selection.';
      return;
    }

    const maxTotalLines = 250000;
    const parsedQueue = [];
    const newManifest = [];

    for (const file of files) {
      const slice = file.slice(0, 15 * 1024 * 1024);
      const text = await slice.text();
      const lines = text.split(/\r?\n/);
      let parsedCount = 0;
      let skippedCount = 0;

      for (const line of lines) {
        if (!line.trim()) continue;
        if (parsedQueue.length >= maxTotalLines) break;
        const req = parseLogLine(line);
        if (req) {
          parsedQueue.push(req);
          parsedCount += 1;
        } else {
          skippedCount += 1;
        }
      }

      newManifest.push({
        name: file.webkitRelativePath || file.name,
        size: file.size,
        parsed: parsedCount,
        skipped: skippedCount,
        status: parsedCount > 0 ? 'Queued' : 'Unrecognized format',
      });
    }

    manifestFiles = newManifest;
    renderManifest();

    if (!parsedQueue.length) {
      $('srcText').textContent = 'Uploaded files did not match Apache/Nginx access.log format.';
      return;
    }

    resetState();
    queue = parsedQueue;
    uploaded = true;
    $('srcText').textContent = `Replaying ${sourceLabel}: ${files.length} file(s), ${queue.length.toLocaleString()} real log lines.`;
    renderDashboard();
  }

  async function readEntryFiles(entry, prefix = '') {
    if (entry.isFile) {
      return new Promise((resolve) => {
        entry.file((file) => {
          Object.defineProperty(file, 'webkitRelativePath', {
            value: prefix ? `${prefix}/${file.name}` : file.name,
            configurable: true,
          });
          resolve([file]);
        }, () => resolve([]));
      });
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const entries = await new Promise((resolve) => {
        const all = [];
        const readNext = () => {
          reader.readEntries((batch) => {
            if (!batch.length) resolve(all);
            else {
              all.push(...batch);
              readNext();
            }
          }, () => resolve(all));
        };
        readNext();
      });
      const nested = await Promise.all(
        entries.map((child) => readEntryFiles(child, prefix ? `${prefix}/${entry.name}` : entry.name))
      );
      return nested.flat();
    }
    return [];
  }

  async function loadSampleLog(url) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();
      const file = new File([text], url.split('/').pop(), { type: 'text/plain' });
      await ingestFileList([file], `sample "${file.name}"`);
      switchView('dashboard');
    } catch (err) {
      $('srcText').textContent = `Could not load sample ${url}: ${err.message}`;
    }
  }

  async function checkBackend() {
    try {
      const resp = await fetch('/api/health', { cache: 'no-store' });
      if (resp.ok) {
        backendAvailable = true;
        $('backendModePill').textContent = 'Local Python Backend Active';
        $('backendModePill').style.color = 'var(--ok)';
        return;
      }
    } catch (_) {
      // Static mode
    }
    backendAvailable = false;
    $('backendModePill').textContent = 'Static Browser Mode';
  }

  async function probeMonitor(monitor) {
    const start = performance.now();
    let statusCode = 0;
    let ok = false;
    let latency = 0;
    let detail = '';

    if (backendAvailable) {
      try {
        const resp = await fetch('/api/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: monitor.url }),
        });
        const data = await resp.json();
        ok = Boolean(data.ok);
        statusCode = data.status || 0;
        latency = Math.round(data.latency_ms || performance.now() - start);
        detail = data.error || (ok ? 'Healthy' : `HTTP ${statusCode}`);
      } catch (err) {
        ok = false;
        latency = Math.round(performance.now() - start);
        detail = err.message;
      }
    } else {
      try {
        await fetch(monitor.url, { mode: 'no-cors', cache: 'no-store' });
        latency = Math.round(performance.now() - start);
        ok = true;
        statusCode = 200;
        detail = 'Reachable (no-cors)';
      } catch (err) {
        latency = Math.round(performance.now() - start);
        ok = false;
        detail = 'Unreachable / Blocked';
      }
    }

    monitor.lastStatus = statusCode ? `${statusCode} · ${detail}` : detail;
    monitor.lastRt = latency;
    monitor.lastChecked = new Date().toLocaleTimeString();
    monitor.history = [...(monitor.history || []), ok].slice(-12);
    saveMonitors();
    renderMonitors();
  }

  async function probeAllMonitors() {
    $('lastProbeSummary').textContent = 'Running checks…';
    await Promise.all(monitors.map((m) => probeMonitor(m)));
    $('lastProbeSummary').textContent = `Last full sweep: ${new Date().toLocaleTimeString()}`;
  }

  function renderMonitors() {
    $('navMonitorCount').textContent = String(monitors.length);
    const tbody = $('monitorsTableBody');
    tbody.innerHTML = '';

    if (!monitors.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted-cell">No endpoint monitors configured.</td></tr>';
      return;
    }

    monitors.forEach((m) => {
      const tr = document.createElement('tr');
      const nameTd = document.createElement('td');
      nameTd.textContent = m.name;

      const urlTd = document.createElement('td');
      urlTd.textContent = m.url;

      const regTd = document.createElement('td');
      regTd.textContent = SRV[m.region] || SRV[0];

      const stTd = document.createElement('td');
      const lastOk = m.history && m.history.length ? m.history[m.history.length - 1] : null;
      const pill = document.createElement('span');
      pill.className = `pill ${lastOk === null ? '' : lastOk ? 'ok' : 'bad'}`;
      pill.textContent = m.lastStatus || 'Pending';
      stTd.appendChild(pill);

      const rtTd = document.createElement('td');
      rtTd.textContent = m.lastRt !== null ? `${m.lastRt} ms` : '–';

      const histTd = document.createElement('td');
      const bars = document.createElement('div');
      bars.className = 'mini-bars';
      (m.history || []).forEach((ok) => {
        const b = document.createElement('span');
        b.className = `mini-bar${ok ? '' : ' fail'}`;
        bars.appendChild(b);
      });
      histTd.appendChild(bars);

      const actTd = document.createElement('td');
      const btnCheck = document.createElement('button');
      btnCheck.className = 'btn sm';
      btnCheck.type = 'button';
      btnCheck.textContent = 'Check';
      btnCheck.onclick = () => probeMonitor(m);

      const btnDel = document.createElement('button');
      btnDel.className = 'btn sm';
      btnDel.type = 'button';
      btnDel.style.marginLeft = '6px';
      btnDel.textContent = 'Remove';
      btnDel.onclick = () => {
        monitors = monitors.filter((item) => item.id !== m.id);
        saveMonitors();
        renderMonitors();
      };

      actTd.append(btnCheck, btnDel);
      tr.append(nameTd, urlTd, regTd, stTd, rtTd, histTd, actTd);
      tbody.appendChild(tr);
    });
  }

  function switchView(viewName) {
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewName}`);
    });
    if (viewName === 'dashboard') {
      renderCharts();
    }
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportJsonReport() {
    const uptime = state.n ? 100 * (1 - state.f / state.n) : 100;
    const report = {
      generatedAt: new Date().toISOString(),
      requestsProcessed: state.n,
      failures5xx: state.f,
      overallUptimePct: Number(uptime.toFixed(2)),
      avgResponseMs: state.n ? Math.round(state.rtSum / state.n) : 0,
      statusClasses: state.cls,
      servers: state.sv.map((s, idx) => ({
        name: SRV[idx],
        requests: s.n,
        failures: s.f,
        avgResponseMs: s.n ? Math.round(s.rtSum / s.n) : 0,
      })),
      incidents,
    };
    downloadFile('cloudpulse-report.json', JSON.stringify(report, null, 2), 'application/json');
  }

  function exportCsvReport() {
    const rows = [['Time', 'Status', 'Latency_ms', 'Path', 'Client_IP', 'Cloud_Server']];
    recentLogs.forEach((l) => {
      rows.push([l.time, l.status, l.rt, `"${l.path.replace(/"/g, '""')}"`, l.ip, `"${SRV[l.srv]}"`]);
    });
    downloadFile('cloudpulse-requests.csv', rows.map((r) => r.join(',')).join('\n'), 'text/csv');
  }

  function toggleTheme() {
    const root = document.documentElement;
    const isDark = root.dataset.theme === 'dark' || (!root.dataset.theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const next = isDark ? 'light' : 'dark';
    root.dataset.theme = next;
    try {
      localStorage.setItem('cloudpulse_theme', next);
    } catch (_) {
      // Ignore
    }
    renderCharts();
  }

  function tick() {
    if (paused) return;
    const batchSize = Number($('speedSelect').value) || 8;
    for (let i = 0; i < batchSize; i += 1) {
      let req;
      if (uploaded) {
        if (!queue.length) {
          uploaded = false;
          $('srcText').textContent = 'Log replay finished – switched back to built-in demo stream.';
          req = generateSyntheticRequest();
        } else {
          req = queue.shift();
        }
      } else {
        req = generateSyntheticRequest();
      }
      processRequest(req);
    }
    renderDashboard();
  }

  function bindEvents() {
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    $('btnPause').addEventListener('click', () => {
      paused = !paused;
      $('btnPause').textContent = paused ? '▶ Resume' : '⏸ Pause';
      $('streamIndicator').classList.toggle('paused', paused);
    });

    $('btnReset').addEventListener('click', () => {
      resetState();
      renderDashboard();
    });

    $('btnTheme').addEventListener('click', toggleTheme);
    $('btnExportJson').addEventListener('click', exportJsonReport);
    $('btnExportCsv').addEventListener('click', exportCsvReport);

    $('logSearch').addEventListener('input', renderLiveLog);
    $('logClassFilter').addEventListener('change', renderLiveLog);

    $('btnClearAlerts').addEventListener('click', () => {
      $('alertsList').innerHTML = '<li class="empty-item">No alerts yet.</li>';
    });

    $('btnAckAllAlerts').addEventListener('click', () => {
      incidents = incidents.map((i) => ({ ...i, state: 'Acknowledged' }));
      $('navAlertCount').textContent = '0';
      renderIncidents();
    });

    // Single file, multi-file, and folder inputs
    $('fileInput').addEventListener('change', (e) => ingestFileList(e.target.files, 'uploaded file'));
    $('folderInput').addEventListener('change', (e) => ingestFileList(e.target.files, 'folder upload'));
    $('hubFilesInput').addEventListener('change', (e) => ingestFileList(e.target.files, 'uploaded files'));
    $('hubFolderInput').addEventListener('change', (e) => ingestFileList(e.target.files, 'folder upload'));

    // Drag & drop folder/files
    const dz = $('dropZone');
    ['dragenter', 'dragover'].forEach((ev) => {
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach((ev) => {
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.remove('drag-over');
      });
    });
    dz.addEventListener('drop', async (e) => {
      const items = e.dataTransfer?.items;
      if (items && items.length && typeof items[0].webkitGetAsEntry === 'function') {
        const entryPromises = Array.from(items)
          .map((item) => item.webkitGetAsEntry())
          .filter(Boolean)
          .map((entry) => readEntryFiles(entry));
        const nestedFiles = (await Promise.all(entryPromises)).flat();
        await ingestFileList(nestedFiles, 'dropped folder/files');
      } else if (e.dataTransfer?.files?.length) {
        await ingestFileList(e.dataTransfer.files, 'dropped files');
      }
    });

    document.querySelectorAll('[data-sample]').forEach((btn) => {
      btn.addEventListener('click', () => loadSampleLog(btn.dataset.sample));
    });

    $('btnUseDemoStream').addEventListener('click', () => {
      uploaded = false;
      queue = [];
      resetState();
      $('srcText').textContent = 'Data source: built-in demo stream (synthetic Kaggle-format access logs).';
      renderDashboard();
      switchView('dashboard');
    });

    $('addMonitorForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('monitorNameInput').value.trim();
      const url = $('monitorUrlInput').value.trim();
      const region = Number($('monitorRegionInput').value) || 0;
      if (!name || !url) return;

      const monitor = {
        id: `m-${Date.now()}`,
        name,
        url,
        region,
        history: [],
        lastStatus: null,
        lastRt: null,
        lastChecked: null,
      };
      monitors.push(monitor);
      saveMonitors();
      renderMonitors();
      $('addMonitorForm').reset();
      probeMonitor(monitor);
    });

    $('btnCheckAllMonitors').addEventListener('click', probeAllMonitors);
  }

  function initTheme() {
    try {
      const saved = localStorage.getItem('cloudpulse_theme');
      if (saved === 'dark' || saved === 'light') {
        document.documentElement.dataset.theme = saved;
      }
    } catch (_) {
      // Ignore
    }
  }

  function bootstrap() {
    initTheme();
    resetState();
    initCharts();
    bindEvents();
    renderManifest();
    renderMonitors();
    renderDashboard();
    checkBackend().then(() => {
      probeAllMonitors();
    });

    setInterval(tick, 1000);
    setInterval(() => {
      if ($('autoProbeToggle').checked) {
        probeAllMonitors();
      }
    }, 30000);
  }

  // Expose pure helpers for testing if loaded in a test runner
  if (typeof window !== 'undefined') {
    window.CloudPulse = { parseLogLine };
    document.addEventListener('DOMContentLoaded', bootstrap);
  }
})();
