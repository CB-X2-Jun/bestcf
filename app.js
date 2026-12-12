/* app.js */
(function () {
  'use strict';

  const OFFICIAL_PORTS = [443, 2053, 2083, 2087, 2096, 8443];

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

  // ---------- Theme ----------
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

  // ---------- Editor line numbers ----------
  function updateGutter() {
    const value = els.domainInput.value;
    const lines = value.length ? value.split('\n').length : 1;
    let html = '';
    for (let i = 1; i <= lines; i++) html += i + '\n';
    els.gutterInner.textContent = html;
    const validLines = value.trim()
      ? value.split('\n').filter(l => l.trim() && !l.trim().startsWith('#') && !l.trim().startsWith('//')).length
      : 0;
    els.lineCount.textContent = validLines + ' 个域名';
    syncGutterScroll();
  }
  function syncGutterScroll() {
    els.gutterInner.style.transform = `translateY(${-els.domainInput.scrollTop}px)`;
  }
  els.domainInput.addEventListener('input', updateGutter);
  els.domainInput.addEventListener('scroll', syncGutterScroll);

  // ---------- Toast ----------
  let toastTimer = null;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3000);
  }

  // ---------- Parsing ----------
  function parseLine(line) {
    let s = line.trim();
    if (!s) return null;
    // remove comments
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
    const text = els.domainInput.value;
    const items = parseInput(text);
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

  // ---------- Measurement ----------
  async function measureAddress(item, timeout, signal) {
    const base = `https://${item.host}:${item.port}`;
    const traceUrl = `${base}/cdn-cgi/trace?_t=${Date.now()}`;
    const start = performance.now();

    // Primary: CORS fetch to /cdn-cgi/trace
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      const onAbort = () => controller.abort();
      signal.addEventListener('abort', onAbort);
      try {
        const res = await fetch(traceUrl, { cache: 'no-store', mode: 'cors', signal: controller.signal });
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (res.ok) {
          const text = await res.text();
          const latency = Math.max(1, Math.round(performance.now() - start));
          const map = {};
          text.split(/\r?\n/).forEach(line => {
            const idx = line.indexOf('=');
            if (idx > 0) map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
          });
          return {
            address: item.address,
            host: item.host,
            port: item.port,
            country: (map.loc || 'XX').toUpperCase(),
            colo: (map.colo || 'UNK').toUpperCase(),
            latency
          };
        }
      } catch (e) {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) throw e;
      }
    } catch (e) {
      if (signal.aborted) throw e;
    }

    // Fallback: no-cors fetch to root
    if (signal.aborted) throw new Error('aborted');
    const fallbackStart = performance.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      const onAbort = () => controller.abort();
      signal.addEventListener('abort', onAbort);
      try {
        await fetch(`${base}/?_t=${Date.now()}`, {
          cache: 'no-store',
          mode: 'no-cors',
          signal: controller.signal
        });
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        const latency = Math.max(1, Math.round(performance.now() - fallbackStart));
        return {
          address: item.address,
          host: item.host,
          port: item.port,
          country: 'XX',
          colo: 'UNK',
          latency
        };
      } catch (e) {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        throw e;
      }
    } catch (e) {
      return null;
    }
  }

  // ---------- Worker pool ----------
  async function runPool(items, concurrency, worker, onProgress) {
    let index = 0;
    let completed = 0;
    const total = items.length;
    const workers = [];
    const size = Math.min(Math.max(1, concurrency), total);
    for (let i = 0; i < size; i++) {
      workers.push((async () => {
        while (true) {
          const current = index++;
          if (current >= total) break;
          const item = items[current];
          try {
            const res = await worker(item);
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

  // ---------- Test runner ----------
  async function startTest() {
    if (running) {
      if (abortController) abortController.abort();
      running = false;
      els.runBtn.textContent = '开始测速';
      els.runBtn.classList.remove('btn-danger');
      els.runBtn.classList.add('btn-primary');
      return;
    }

    const addresses = prepareAddresses();
    if (!addresses) return;

    const timeout = Math.max(500, Math.min(20000, Number(els.timeoutInput.value) || 4000));
    const concurrency = Math.max(1, Math.min(64, Number(els.concurrencyInput.value) || 16));
    els.timeoutInput.value = timeout;
    els.concurrencyInput.value = concurrency;

    results = [];
    selectedIds.clear();
    renderResults();
    setProgress(0, addresses.length);
    els.progressText.textContent = `0 / ${addresses.length}`;

    running = true;
    els.runBtn.textContent = '停止测速';
    els.runBtn.classList.remove('btn-primary');
    els.runBtn.classList.add('btn-danger');

    const globalController = new AbortController();
    const stopped = { value: false };
    const stopTest = () => {
      stopped.value = true;
      globalController.abort();
    };
    abortController = { abort: stopTest };

    await runPool(addresses, concurrency, async (item) => {
      if (stopped.value) return null;
      try {
        const res = await measureAddress(item, timeout, globalController.signal);
        if (stopped.value) return null;
        return res;
      } catch (e) {
        return null;
      }
    }, (done, total) => {
      if (!stopped.value) setProgress(done, total);
    });

    running = false;
    abortController = null;
    els.runBtn.textContent = '开始测速';
    els.runBtn.classList.remove('btn-danger');
    els.runBtn.classList.add('btn-primary');

    sortResults();
    renderResults();

    if (stopped.value) {
      els.progressText.textContent = `已停止：${results.length} 个可用 / ${addresses.length} 个测试`;
    } else {
      els.progressText.textContent = `完成：${results.length} 个可用 / ${addresses.length} 个测试`;
      setProgress(addresses.length, addresses.length);
    }
  }

  // ---------- Sorting & rendering ----------
  function sortResults() {
    results.sort((a, b) => {
      let av = a[sortKey];
      let bv = b[sortKey];
      if (sortKey === 'latency') {
        av = av || 0;
        bv = bv || 0;
      } else {
        av = String(av || '');
        bv = String(bv || '');
      }
      let cmp = 0;
      if (typeof av === 'number' && typeof bv === 'number') {
        cmp = av - bv;
      } else {
        cmp = av.localeCompare(bv);
      }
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
      const flag = r.country && r.country.length === 2 && r.country !== 'XX'
        ? `<span class="fi fi-${r.country.toLowerCase()}"></span>`
        : '';
      const countryText = r.country && r.country !== 'XX' ? r.country : '未知';
      const coloText = r.colo && r.colo !== 'UNK' ? r.colo : '未知';
      html += `<tr data-address="${escapeHtml(r.address)}">
        <td class="col-check"><input type="checkbox" class="row-check" data-address="${escapeHtml(r.address)}" ${checked}></td>
        <td class="mono">${escapeHtml(r.address)}</td>
        <td>${flag} ${escapeHtml(countryText)}</td>
        <td class="mono">${escapeHtml(coloText)}</td>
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

  // ---------- Selection events ----------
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
    const checks = els.resultBody.querySelectorAll('.row-check');
    checks.forEach(c => {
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

  // ---------- Sort headers ----------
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

  // ---------- Export ----------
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
      const country = r.country && r.country !== 'XX' ? r.country : '';
      const colo = r.colo && r.colo !== 'UNK' ? r.colo : '';
      lines.push([csvEscape(r.address), csvEscape(country), csvEscape(colo), csvEscape(r.latency + 'ms')].join(','));
    }
    return lines.join('\r\n');
  }

  function buildTxt(rows) {
    return rows.map(r => {
      const country = r.country && r.country !== 'XX' ? r.country : 'XX';
      const colo = r.colo && r.colo !== 'UNK' ? r.colo : 'UNK';
      return `${r.address}#优选域名${country}-${colo}-${r.latency}ms`;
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
    const csv = buildCsv(rows);
    download(`cf-opt-${timestamp()}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
    toast(`已导出 ${rows.length} 条 CSV`);
  });

  els.txtBtn.addEventListener('click', () => {
    const rows = getSelectedResults();
    if (!rows.length) return toast('没有可导出的结果');
    const txt = buildTxt(rows);
    download(`cf-opt-${timestamp()}.txt`, txt, 'text/plain;charset=utf-8');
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

  // ---------- Load / upload / clear ----------
  els.loadDefaultBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('domains.txt?_t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#') && !l.startsWith('//'));
      if (!lines.length) throw new Error('文件为空');
      els.domainInput.value = lines.join('\n');
      updateGutter();
      toast(`已导入 ${lines.length} 个默认域名`);
    } catch (e) {
      toast('默认域名库加载失败，请确认 domains.txt 存在');
    }
  });

  els.uploadBtn.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#') && !l.startsWith('//'));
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

  // ---------- Run ----------
  els.runBtn.addEventListener('click', startTest);

  // ---------- Init ----------
  initTheme();
  updateGutter();
  const latencyHeader = document.querySelector('.sortable[data-sort="latency"] .arrow');
  if (latencyHeader) latencyHeader.textContent = ' ▲';
})();
