(function () {
  'use strict';

  const OFFICIAL_PORTS = [443, 2053, 2083, 2087, 2096, 8443];
  const LOCAL_BASE = 'http://127.0.0.1:25880';
  const PROBE_API = LOCAL_BASE + '/api/probe';
  const DOMAINS_API = LOCAL_BASE + '/api/domains';
  const IATA_MAP_URL = 'https://cdn.jsdelivr.net/gh/LufsX/Cloudflare-Data-Center-IATA-Code-list/cloudflare-iata-full.json';

  const els = {
    domainInput: document.getElementById('domainInput'),
    gutterInner: document.getElementById('gutterInner'),
    lineCount: document.getElementById('lineCount'),
    timeoutInput: document.getElementById('timeoutInput'),
    concurrencyInput: document.getElementById('concurrencyInput'),
    portSelect: document.getElementById('portSelect'),
    runBtn: document.getElementById('runBtn'),
    progressFill: document.getElementById('progressFill'),
    progressText: document.getElementById('progressText'),
    resultBody: document.getElementById('resultBody'),
    resultCount: document.getElementById('resultCount'),
    selectAllCheck: document.getElementById('selectAllCheck'),
    selectAllBtn: document.getElementById('selectAllBtn'),
    invertBtn: document.getElementById('invertBtn'),
    unselectBtn: document.getElementById('unselectBtn'),
    selectedCount: document.getElementById('selectedCount'),
    copyBtn: document.getElementById('copyBtn'),
    csvBtn: document.getElementById('csvBtn'),
    txtBtn: document.getElementById('txtBtn'),
    loadDefaultBtn: document.getElementById('loadDefaultBtn'),
    uploadBtn: document.getElementById('uploadBtn'),
    clearBtn: document.getElementById('clearBtn'),
    fileInput: document.getElementById('fileInput'),
    themeBtn: document.getElementById('themeBtn'),
    toast: document.getElementById('toast'),
    sortHeaders: document.querySelectorAll('.sortable')
  };

  let results = [];
  let selectedIds = new Set();
  let sortKey = 'latency';
  let sortDir = 'asc';
  let running = false;
  let abortController = null;

  // ============ IATA 机房映射 ============
  let COLO_MAP = {};
  const regionNames = (typeof Intl !== 'undefined' && Intl.DisplayNames)
    ? new Intl.DisplayNames(['zh-CN'], { type: 'region' })
    : null;

  async function loadIataMap() {
    try {
      const res = await fetch(IATA_MAP_URL, { cache: 'force-cache' });
      if (res.ok) COLO_MAP = await res.json();
    } catch (e) {
      console.warn('IATA 映射加载失败，机房将只显示代码', e);
    }
  }

  function getLocation(colo) {
    if (!colo) return { country: '', countryCode: '', city: '' };
    const entry = COLO_MAP[String(colo).toUpperCase()];
    if (!entry) return { country: '', countryCode: '', city: '' };

    let countryCode = '';
    let country = '';
    let city = '';

    if (typeof entry === 'string') {
      city = entry;
    } else {
      countryCode = String(entry.cca2 || '').toUpperCase();
      if (countryCode && regionNames) {
        try { country = regionNames.of(countryCode); } catch (_) { /* ignore */ }
      }
      let rawPlace = entry.place_zh || entry.place || '';
      if (country && rawPlace.startsWith(country)) {
        rawPlace = rawPlace.slice(country.length).trim();
      }
      city = rawPlace;
    }

    return { country, countryCode, city };
  }

  // ============ 主题 ============
  function initTheme() {
    const saved = localStorage.getItem('cf-opt-theme');
    if (saved === 'dark' || saved === 'light') {
      document.documentElement.setAttribute('data-theme', saved);
    } else {
      const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
    }
    updateThemeBtn();
  }
  function updateThemeBtn() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    els.themeBtn.textContent = isDark ? '☀️' : '🌙';
    els.themeBtn.title = isDark ? '切换到亮色主题' : '切换到暗色主题';
  }
  els.themeBtn.addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const next = isDark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('cf-opt-theme', next);
    updateThemeBtn();
  });

  // ============ 行号 ============
  function updateGutter() {
    const value = els.domainInput.value;
    const lines = value.length ? value.split('\n').length : 1;
    let html = '';
    for (let i = 1; i <= lines; i++) html += i + '\n';
    els.gutterInner.textContent = html;
    const validLines = value.trim()
      ? value.split('\n').filter(l => {
          const t = l.trim();
          return t && !t.startsWith('#') && !t.startsWith('//');
        }).length
      : 0;
    els.lineCount.textContent = validLines + ' 个域名';
    syncGutterScroll();
  }
  function syncGutterScroll() {
    els.gutterInner.style.transform = `translateY(${-els.domainInput.scrollTop}px)`;
  }
  els.domainInput.addEventListener('input', updateGutter);
  els.domainInput.addEventListener('scroll', syncGutterScroll);

  // ============ Toast ============
  let toastTimer = null;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3000);
  }

  // ============ 解析 ============
  function parseLine(line) {
    let s = line.trim();
    if (!s) return null;
    const hashIdx = s.indexOf('#');
    if (hashIdx !== -1) s = s.slice(0, hashIdx).trim();
    const slashIdx = s.indexOf('//');
    if (slashIdx !== -1) s = s.slice(0, slashIdx).trim();
    if (!s) return null;
    s = s.replace(/^https?:\/\//i, '');
    const pathIdx = s.indexOf('/');
    if (pathIdx !== -1) s = s.slice(0, pathIdx);
    let host = s;
    let port = null;
    const lastColon = s.lastIndexOf(':');
    if (lastColon !== -1 && lastColon !== s.length - 1) {
      const maybePort = s.slice(lastColon + 1);
      if (/^\d{1,5}$/.test(maybePort)) {
        const p = Number(maybePort);
        if (p >= 1 && p <= 65535) {
          host = s.slice(0, lastColon);
          port = p;
        }
      }
    }
    host = host.toLowerCase();
    if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)) {
      return null;
    }
    return { host, port };
  }

  function parseInput(text) {
    const lines = text.split(/\r?\n/);
    const items = [];
    const seen = new Set();
    for (const line of lines) {
      const item = parseLine(line);
      if (!item) continue;
      const key = item.host + (item.port ? ':' + item.port : '');
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    return items;
  }

  function choosePort() {
    const val = els.portSelect.value;
    if (val === 'random') {
      return OFFICIAL_PORTS[Math.floor(Math.random() * OFFICIAL_PORTS.length)];
    }
    return Number(val);
  }

  function prepareAddresses() {
    const items = parseInput(els.domainInput.value);
    if (!items.length) {
      toast('请输入至少一个有效域名');
      return null;
    }
    const seenAddr = new Set();
    const addresses = [];
    for (const item of items) {
      let port = item.port;
      if (!port) port = choosePort();
      const address = `${item.host}:${port}`;
      if (seenAddr.has(address)) continue;
      seenAddr.add(address);
      addresses.push({ host: item.host, port, address });
    }
    els.domainInput.value = addresses.map(a => a.address).join('\n');
    updateGutter();
    return addresses;
  }

  // ============ 测速（走本地 API） ============
  async function measureAddress(item, timeout, signal) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout+15000);
      const onAbort = () => controller.abort();
      if (signal) signal.addEventListener('abort', onAbort);

      let res;
      try {
        res = await fetch(
          `${PROBE_API}?host=${encodeURIComponent(item.host)}&port=${item.port}`,
          { signal: controller.signal, cache: 'no-store' }
        );
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }

      if (!res.ok) return null;
      const data = await res.json();
      if (!data || !data.ok) return null;

      return {
        address: item.address,
        host: item.host,
        port: item.port,
        latency: data.latency,
        colo: String(data.colo || '').toUpperCase()
      };
    } catch (e) {
      return null;
    }
  }

  // ============ 并发池 ============
  async function runPool(items, concurrency, worker, onProgress) {
    let index = 0;
    let completed = 0;
    const total = items.length;
    const size = Math.min(Math.max(1, concurrency), total);
    const workers = [];
    for (let i = 0; i < size; i++) {
      workers.push((async () => {
        while (true) {
          const current = index++;
          if (current >= total) break;
          try {
            const res = await worker(items[current]);
            if (res) results.push(res);
          } catch (e) { /* ignore */ }
          completed++;
          onProgress(completed, total);
        }
      })());
    }
    await Promise.all(workers);
  }

  function setProgress(done, total) {
    const pct = total ? Math.round(done / total * 100) : 0;
    els.progressFill.style.width = pct + '%';
    els.progressText.textContent = `${done} / ${total}`;
  }

  // ============ 测试主流程 ============
  async function startTest() {
    if (running) {
      if (abortController) abortController.abort();
      return;
    }

    const addresses = prepareAddresses();
    if (!addresses) return;

    const timeout = Math.max(500, Math.min(20000, Number(els.timeoutInput.value) || 5000));
    const concurrency = Math.max(1, Math.min(64, Number(els.concurrencyInput.value) || 16));
    els.timeoutInput.value = timeout;
    els.concurrencyInput.value = concurrency;

    results = [];
    selectedIds.clear();
    renderResults();
    setProgress(0, addresses.length);

    running = true;
    els.runBtn.textContent = '停止测速';
    els.runBtn.classList.remove('btn-primary');
    els.runBtn.classList.add('btn-danger');

    const globalController = new AbortController();
    let stopped = false;
    abortController = {
      abort() {
        stopped = true;
        globalController.abort();
      }
    };

    await runPool(addresses, concurrency, async (item) => {
      if (stopped) return null;
      try {
        return await measureAddress(item, timeout, globalController.signal);
      } catch (e) {
        return null;
      }
    }, (done, total) => {
      if (!stopped) setProgress(done, total);
    });

    running = false;
    abortController = null;
    els.runBtn.textContent = '开始测速';
    els.runBtn.classList.remove('btn-danger');
    els.runBtn.classList.add('btn-primary');

    sortResults();
    renderResults();

    if (stopped) {
      els.progressText.textContent = `已停止：${results.length} 个可用 / ${addresses.length} 个测试`;
    } else {
      els.progressText.textContent = `完成：${results.length} 个可用 / ${addresses.length} 个测试`;
      setProgress(addresses.length, addresses.length);
    }
  }

  // ============ 排序 & 渲染 ============
  function sortValue(r, key) {
    if (key === 'country') {
      const loc = getLocation(r.colo);
      return loc.country || '';
    }
    if (key === 'colo') return r.colo || '';
    if (key === 'latency') return r.latency == null ? Number.MAX_SAFE_INTEGER : r.latency;
    if (key === 'address') return r.address || '';
    return r[key];
  }

  function sortResults() {
    results.sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      let cmp;
      if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
      else cmp = String(av).localeCompare(String(bv), 'zh-CN');
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function renderResults() {
    els.resultCount.textContent = results.length + ' 个可用';
    if (!results.length) {
      els.resultBody.innerHTML = '<tr><td colspan="5" class="empty">暂无结果，点击上方「开始测速」</td></tr>';
      updateSelectedCount();
      updateSelectAllCheck();
      return;
    }
    let html = '';
    for (const r of results) {
      const checked = selectedIds.has(r.address) ? 'checked' : '';
      const loc = getLocation(r.colo);
      const flagHtml = loc.countryCode
        ? `<span class="fi fi-${loc.countryCode.toLowerCase()}"></span>`
        : '';
      const countryText = loc.country ? escapeHtml(loc.country) : '—';
      const coloText = r.colo
        ? escapeHtml(r.colo + (loc.city ? ' ' + loc.city : ''))
        : '—';

      html += `<tr data-address="${escapeHtml(r.address)}">
        <td class="col-check"><input type="checkbox" class="row-check" data-address="${escapeHtml(r.address)}" ${checked}></td>
        <td class="mono">${escapeHtml(r.address)}</td>
        <td>${flagHtml} ${countryText}</td>
        <td class="mono">${coloText}</td>
        <td class="mono">${r.latency}ms</td>
      </tr>`;
    }
    els.resultBody.innerHTML = html;
    updateSelectedCount();
    updateSelectAllCheck();
  }

  function updateSelectedCount() {
    els.selectedCount.textContent = `已选 ${selectedIds.size} 个`;
  }

  function updateSelectAllCheck() {
    const checks = els.resultBody.querySelectorAll('.row-check');
    if (!checks.length) {
      els.selectAllCheck.checked = false;
      els.selectAllCheck.indeterminate = false;
      return;
    }
    let checked = 0;
    checks.forEach(c => { if (c.checked) checked++; });
    els.selectAllCheck.checked = checked === checks.length;
    els.selectAllCheck.indeterminate = checked > 0 && checked < checks.length;
  }

  // ============ 选择 ============
  els.resultBody.addEventListener('change', (e) => {
    if (e.target.classList.contains('row-check')) {
      const addr = e.target.dataset.address;
      if (e.target.checked) selectedIds.add(addr);
      else selectedIds.delete(addr);
      updateSelectedCount();
      updateSelectAllCheck();
    }
  });

  els.selectAllCheck.addEventListener('change', () => {
    const checked = els.selectAllCheck.checked;
    els.resultBody.querySelectorAll('.row-check').forEach(c => {
      c.checked = checked;
      const addr = c.dataset.address;
      if (checked) selectedIds.add(addr);
      else selectedIds.delete(addr);
    });
    updateSelectedCount();
  });

  els.selectAllBtn.addEventListener('click', () => {
    els.resultBody.querySelectorAll('.row-check').forEach(c => {
      c.checked = true;
      selectedIds.add(c.dataset.address);
    });
    updateSelectedCount();
    updateSelectAllCheck();
  });

  els.invertBtn.addEventListener('click', () => {
    els.resultBody.querySelectorAll('.row-check').forEach(c => {
      c.checked = !c.checked;
      const addr = c.dataset.address;
      if (c.checked) selectedIds.add(addr);
      else selectedIds.delete(addr);
    });
    updateSelectedCount();
    updateSelectAllCheck();
  });

  els.unselectBtn.addEventListener('click', () => {
    els.resultBody.querySelectorAll('.row-check').forEach(c => { c.checked = false; });
    selectedIds.clear();
    updateSelectedCount();
    updateSelectAllCheck();
  });

  // ============ 排序头 ============
  els.sortHeaders.forEach(th => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (!key) return;
      if (sortKey === key) {
        sortDir = sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        sortKey = key;
        sortDir = 'asc';
      }
      els.sortHeaders.forEach(h => {
        const arrow = h.querySelector('.arrow');
        if (h.dataset.sort === sortKey) {
          arrow.textContent = sortDir === 'asc' ? ' ▲' : ' ▼';
        } else {
          arrow.textContent = '';
        }
      });
      sortResults();
      renderResults();
    });
  });

  // ============ 导出 ============
  function getSelectedResults() {
    if (!selectedIds.size) return results;
    return results.filter(r => selectedIds.has(r.address));
  }

  function csvEscape(s) {
    s = String(s);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function buildCsv(rows) {
    const header = ['域名:端口', '国家代码', '机房代码', '延迟'];
    const lines = [header.map(csvEscape).join(',')];
    for (const r of rows) {
      const loc = getLocation(r.colo);
      lines.push([
        csvEscape(r.address),
        csvEscape(loc.countryCode || ''),
        csvEscape(r.colo || ''),
        csvEscape(r.latency + 'ms')
      ].join(','));
    }
    return lines.join('\r\n');
  }

  function buildTxt(rows) {
    return rows.map(r => {
      const loc = getLocation(r.colo);
      const countryCode = loc.countryCode || 'XX';
      const coloCode = r.colo || 'UNK';
      return `${r.address}#优选域名${countryCode}-${coloCode}-${r.latency}ms`;
    }).join('\n');
  }

  function download(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function timestamp() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  }

  els.csvBtn.addEventListener('click', () => {
    const rows = getSelectedResults();
    if (!rows.length) return toast('没有可导出的结果');
    download(`cf-opt-${timestamp()}.csv`, '\uFEFF' + buildCsv(rows), 'text/csv;charset=utf-8');
    toast(`已导出 ${rows.length} 条 CSV`);
  });

  els.txtBtn.addEventListener('click', () => {
    const rows = getSelectedResults();
    if (!rows.length) return toast('没有可导出的结果');
    download(`cf-opt-${timestamp()}.txt`, buildTxt(rows), 'text/plain;charset=utf-8');
    toast(`已导出 ${rows.length} 条 TXT`);
  });

  els.copyBtn.addEventListener('click', async () => {
    const rows = getSelectedResults();
    if (!rows.length) return toast('没有可复制的结果');
    const txt = buildTxt(rows);
    try {
      await navigator.clipboard.writeText(txt);
      toast(`已复制 ${rows.length} 条配置`);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = txt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      toast(`已复制 ${rows.length} 条配置`);
    }
  });

  // ============ 默认域名 / 上传 / 清空 ============
  function normalizeDomainList(text) {
    return text.split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#') && !l.startsWith('//'));
  }

  els.loadDefaultBtn.addEventListener('click', async () => {
    try {
      const res = await fetch(`${DOMAINS_API}?_t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      const lines = normalizeDomainList(text);
      if (!lines.length) throw new Error('文件为空');
      els.domainInput.value = lines.join('\n');
      updateGutter();
      toast(`已导入 ${lines.length} 个默认域名`);
    } catch (e) {
      toast('默认域名库加载失败，请确认本地服务已运行');
    }
  });

  els.uploadBtn.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const lines = normalizeDomainList(String(reader.result || ''));
      if (!lines.length) {
        toast('文件内容为空');
        return;
      }
      els.domainInput.value = lines.join('\n');
      updateGutter();
      toast(`已导入 ${lines.length} 个域名`);
    };
    reader.readAsText(file);
    els.fileInput.value = '';
  });

  els.clearBtn.addEventListener('click', () => {
    if (els.domainInput.value && !confirm('确定清空域名列表？')) return;
    els.domainInput.value = '';
    updateGutter();
    results = [];
    selectedIds.clear();
    renderResults();
    setProgress(0, 0);
    els.progressText.textContent = '等待开始';
  });

  els.runBtn.addEventListener('click', startTest);

  // ============ 初始化 ============
  initTheme();
  updateGutter();
  loadIataMap();
  const latencyArrow = document.querySelector('.sortable[data-sort="latency"] .arrow');
  if (latencyArrow) latencyArrow.textContent = ' ▲';
})();
