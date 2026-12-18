(() => {
  'use strict';

  const UNKNOWN = '未知';
  const DAY = 86400000;
  const HISTORY_LIMIT = 500;
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  const localDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const metrics = [
    ['input_tokens', '输入 Token'], ['output_tokens', '输出 Token'], ['cached_tokens', '缓存输入 Token'],
    ['reasoning_tokens', '推理 Token'], ['total_tokens', '总 Token']
  ];
  const statuses = {
    available: '额度可用', unavailable: '额度不可用', stale: '数据已过时',
    unsupported_auth: '认证类型不支持额度查询', error: '额度读取失败'
  };
  const reasons = {
    not_checked: '等待 Gateway 首次检查', not_signed_in: 'Codex 尚未登录',
    account_changed: '账户已切换，等待重新确认', authentication_mode_unsupported: '当前账户未提供订阅额度',
    cli_not_found: '找不到 Codex CLI', cli_path_unusable: '配置的 Codex CLI 路径不可用',
    rpc_unsupported: '当前 Codex CLI 不支持额度查询', quota_unavailable: '当前账户没有可读取的额度',
    auth_expired: '账户认证可能已过期', timeout: '连接超时', rate_limited: '请求过于频繁，Gateway 将稍后重试',
    upstream_error: '上游服务暂时不可用', app_server_exited: 'Codex App Server 已退出'
  };
  const sourceName = source => source === 'chatgpt_plan' ? 'ChatGPT 套餐' : source === 'open_yachiyo' ? 'Yachiyo Luna' : source === 'codex' ? 'Codex' : source === 'claude_code' ? 'Claude Code' : source === 'gemini_cli' ? 'Gemini CLI' : source || UNKNOWN;
  const finite = Number.isFinite;
  const show = value => value ?? UNKNOWN;
  const numeric = value => finite(value) ? number.format(value) : UNKNOWN;
  const percent = value => finite(value) ? numeric(value) + '%' : UNKNOWN;
  const date = value => value == null ? NaN : new Date(value).getTime();
  const local = value => finite(date(value)) ? localDate.format(date(value)) : UNKNOWN;
  const utc = value => finite(date(value)) ? new Date(date(value)).toISOString().replace('T', ' ').replace('.000Z', ' UTC') : UNKNOWN;

  function countdown(value, now = Date.now()) {
    const reset = date(value);
    if (!finite(reset)) return UNKNOWN;
    if (reset <= now) return '已到重置时间';
    const minutes = Math.ceil((reset - now) / 60000);
    return [minutes >= 1440 ? Math.floor(minutes / 1440) + ' 天' : '',
      minutes >= 60 ? Math.floor(minutes / 60) % 24 + ' 小时' : '', minutes % 60 + ' 分钟'].filter(Boolean).join(' ');
  }

  function sum(rows, key) {
    const values = rows.map(row => row[key]).filter(finite);
    return values.length ? values.reduce((total, value) => total + value, 0) : null;
  }

  function tokenOverview(rows, sessions, source) {
    const attempts = rows ? sum(rows, 'api_attempts') : null;
    const incomplete = rows ? sum(rows, 'incomplete_usage_records') : null;
    const codexRecords = rows ? sum(rows, 'codex_usage_records') : null;
    const claudeRecords = rows ? sum(rows, 'claude_code_usage_records') : null;
    const geminiRecords = rows ? sum(rows, 'gemini_cli_usage_records') : null;
    const requests = source === 'claude_code' ? claudeRecords : rows && !['codex', 'gemini_cli'].includes(source) && (source || attempts || sum(rows, 'logical_requests'))
      ? sum(rows, 'logical_requests') : null;
    return {
      cards: metrics.map(([key, label]) => {
        const value = rows ? sum(rows, key) : null;
        const samples = rows ? sum(rows, key + '_samples') : null;
        const expected = (attempts ?? 0) + (codexRecords ?? 0) + (claudeRecords ?? 0) + (geminiRecords ?? 0);
        return [label, numeric(value), samples > 0 && samples < expected ? '部分记录' : ''];
      }).concat(source === 'claude_code' || claudeRecords ? [['缓存写入 Token', numeric(rows ? sum(rows, 'cache_write_tokens') : null), '']] : []).concat(
        source === 'gemini_cli' || geminiRecords ? [['工具提示 Token', numeric(rows ? sum(rows, 'tool_prompt_tokens') : null), '已计入输入 Token']] : []
      ).concat([
        ['总请求数', numeric(requests), ['codex', 'gemini_cli'].includes(source) ? '日志记录无法推断请求数' : source === 'claude_code' ? '已识别的响应' : source ? '逻辑请求' : 'Yachiyo Luna 逻辑请求'],
        ['总会话数', sessions?.length ? numeric(new Set(sessions.filter(row => row.session_id)
          .map(row => JSON.stringify([row.source, row.session_id]))).size || null) : UNKNOWN, '按来源统计已识别会话']
      ]),
      attempts, incomplete, codexRecords, claudeRecords, geminiRecords
    };
  }

  function chartPoints(rows, time, value, name) {
    return rows.flatMap(row => {
      const x = time(row);
      const y = value(row);
      return finite(x) && finite(y) ? [{ x, y, name: name(row) }] : [];
    });
  }

  function quotaMessage(state) {
    const previous = state?.snapshot?.capturedAt;
    return [Object.hasOwn(statuses, state?.status) ? statuses[state.status] : '额度状态未知',
      state?.reason ? (Object.hasOwn(reasons, state.reason) ? reasons[state.reason] : 'Gateway 未能完成额度查询') : '',
      typeof state?.authMode === 'string' && /^[a-zA-Z]{1,32}$/.test(state.authMode) ? '认证 ' + state.authMode : '',
      previous ? '最后更新 ' + local(previous) : '最后更新未知'].filter(Boolean).join(' · ');
  }

  function queryRange(days, now = Date.now()) {
    return { from: now - Number(days) * DAY, to: now + 1 };
  }

  const displayMoney = (value, currency, factor) => {
    if (!finite(value) || !finite(factor)) return UNKNOWN;
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 8 }).format(value * factor);
  };

  if (typeof module === 'object') {
    module.exports = { countdown, chartPoints, tokenOverview, queryRange, utc, local, percent, quotaMessage, displayMoney };
    return;
  }

  const $ = id => document.getElementById(id);
  function node(tag, text, css) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (css) el.className = css;
    return el;
  }
  function card(title) {
    const el = node('section', null, 'usage-card');
    el.append(node('h3', title));
    return el;
  }
  const note = text => node('p', text, 'usage-note');
  function status(id, text, state = '') {
    $(id).textContent = text;
    $(id).dataset.state = state;
  }
  function stats(rows) {
    const grid = node('div', null, 'usage-stats');
    for (const [name, value, detail] of rows) {
      const item = node('dl', null, 'usage-stat');
      item.style.margin = '0';
      item.append(node('dt', name), node('dd', value));
      if (detail) item.append(node('small', detail));
      grid.append(item);
    }
    return grid;
  }
  function details(fields) {
    const list = node('dl', null, 'usage-meta');
    for (const [field, value] of fields) {
      const dd = node('dd');
      if (value instanceof HTMLElement) dd.append(value);
      else dd.textContent = show(value);
      list.append(node('dt', field), dd);
    }
    return list;
  }

  function table(columns, rows, label) {
    if (!rows.length) return note('所选时间范围内暂无记录。');
    const root = node('div');
    const wrap = node('div', null, 'usage-table-wrapper');
    const grid = node('table', null, 'usage-table');
    grid.setAttribute('aria-label', label);
    const header = grid.createTHead().insertRow();
    for (const column of columns) {
      const th = node('th', column);
      th.scope = 'col';
      header.append(th);
    }
    const body = grid.createTBody();
    wrap.append(grid);
    root.append(wrap);
    const controls = node('div', null, 'usage-pages');
    const previous = node('button', '上一页', 'btn');
    const next = node('button', '下一页', 'btn');
    previous.type = next.type = 'button';
    const indicator = node('span');
    indicator.setAttribute('aria-live', 'polite');
    controls.append(previous, indicator, next);
    const pageSize = 12;
    const pages = Math.ceil(rows.length / pageSize);
    let page = 0;
    function renderPage() {
      body.replaceChildren();
      for (const row of rows.slice(page * pageSize, (page + 1) * pageSize)) {
        const tr = body.insertRow();
        for (const value of row) tr.insertCell().textContent = show(value);
      }
      previous.disabled = page === 0;
      next.disabled = page === pages - 1;
      indicator.textContent = `${page + 1} / ${pages}`;
    }
    previous.onclick = () => { page--; renderPage(); };
    next.onclick = () => { page++; renderPage(); };
    if (pages > 1) root.append(controls);
    renderPage();
    return root;
  }

  const palette = ['--primary', '--accent', '#8f70e6', '#258976', '#b97918', '#8794bf'];
  const canvases = new Map();
  const resize = new ResizeObserver(entries => {
    for (const { target } of entries) canvases.get(target)?.();
  });
  function clearCharts(root) {
    for (const canvas of root.querySelectorAll('canvas')) {
      resize.unobserve(canvas);
      canvases.delete(canvas);
    }
  }
  function chart(title, series, range, mode = 'dots') {
    const figure = node('figure', null, 'usage-figure');
    const points = series.flatMap(item => item.points);
    if (!points.length) {
      figure.append(note('该指标暂无已知观测。'));
      return figure;
    }
    const canvas = node('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', title + '，精确值见下方数据表');
    const legend = node('figcaption', null, 'usage-legend');
    series.filter(item => item.points.length).forEach(item => {
      const key = node('span', item.name);
      key.style.setProperty('--swatch', item.color.startsWith('--') ? `var(${item.color})` : item.color);
      legend.append(key);
    });
    figure.append(canvas, legend);
    function draw() {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(ratio, ratio);
      const css = getComputedStyle(canvas);
      const left = 49;
      const bottom = height - 32;
      const right = width - 13;
      const top = 15;
      const max = points.reduce((value, point) => Math.max(value, point.y), mode === 'dots' ? 100 : 1);
      const x = stamp => left + (stamp - range.from) / (range.to - range.from) * (right - left);
      const y = value => bottom - value / max * (bottom - top);
      const compact = new Intl.NumberFormat(undefined, { notation: 'compact' });
      const dateLabel = new Intl.DateTimeFormat(undefined, range.to - range.from <= DAY + 1
        ? { hour: 'numeric', minute: '2-digit' } : { month: 'numeric', day: 'numeric' });
      ctx.font = '11px system-ui';
      ctx.strokeStyle = css.getPropertyValue('--line');
      ctx.fillStyle = css.getPropertyValue('--muted');
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const fraction of [0, 0.5, 1]) {
        const h = y(max * fraction);
        ctx.beginPath(); ctx.moveTo(left, h); ctx.lineTo(right, h); ctx.stroke();
        const value = max * fraction;
        ctx.fillText(mode === 'dots' ? percent(value) : compact.format(value), left - 6, h);
      }
      ctx.textAlign = 'center';
      for (const fraction of [0, 0.5, 1]) {
        const time = range.from + (range.to - range.from) * fraction;
        ctx.fillText(dateLabel.format(time), Math.min(right - 12, Math.max(left + 8, x(time))), bottom + 16);
      }
      ctx.save();
      ctx.beginPath(); ctx.rect(left - 4, top - 4, right - left + 8, bottom - top + 8); ctx.clip();
      series.forEach((item, index) => {
        ctx.fillStyle = item.color.startsWith('--') ? css.getPropertyValue(item.color) : item.color;
        for (const point of item.points) {
          if (mode === 'bars') {
            const bar = Math.max(2, Math.min(12, (right - left) / points.length * 0.72));
            ctx.fillRect(x(point.x) + (index - series.length / 2) * bar, y(point.y), bar, Math.max(1, bottom - y(point.y)));
          } else {
            ctx.beginPath();
            ctx.arc(x(point.x), y(point.y), 3 + (index % 2), 0, 2 * Math.PI);
            ctx.fill();
          }
        }
      });
      ctx.restore();
    }
    canvases.set(canvas, draw);
    resize.observe(canvas);
    return figure;
  }
  function applyTheme() {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const key = 'yachiyo_theme_v1';
    const picker = $('usage-theme');
    function render() {
      document.documentElement.dataset.theme = picker.value === 'auto' ? (media.matches ? 'dark' : 'light') : picker.value;
      for (const draw of canvases.values()) draw();
    }
    const saved = localStorage.getItem(key);
    picker.value = ['dark', 'light'].includes(saved) ? saved : 'auto';
    picker.onchange = () => { localStorage.setItem(key, picker.value); render(); };
    media.addEventListener('change', render);
    render();
  }

  const inFlight = new Map();
  async function load(key, task) {
    inFlight.get(key)?.abort();
    const controller = new AbortController();
    inFlight.set(key, controller);
    try { return await task(controller.signal); }
    finally { if (inFlight.get(key) === controller) inFlight.delete(key); }
  }
  async function json(path, signal, method = 'GET') {
    const response = await fetch(path, { signal, method, cache: 'no-store' });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error('usage_request_failed');
    return data;
  }
  const query = (path, parameters) => path + '?' + new URLSearchParams(parameters);

  let tokenLoaded = false;
  async function loadTokens() {
    return load('tokens', async signal => {
      const source = $('token-source').value;
      const range = queryRange($('token-days').value);
      $('usage-tokens').setAttribute('aria-busy', 'true');
      $('token-refresh').disabled = true;
      status('token-status', '正在加载用量…');
      try {
        const model = $('token-model').value.trim();
        const sessionId = $('token-session').value.trim();
        const params = { ...range, ...(source ? { source } : {}), ...(model ? { model } : {}), ...(sessionId ? { sessionId } : {}) };
        const groups = ['day', 'hour', 'model', 'session'];
        const results = await Promise.allSettled(groups.map(groupBy =>
          json(query('/api/usage/aggregate', { ...params, groupBy }), signal)));
        if (signal.aborted) return;
        const datasets = results.map(result => result.status === 'fulfilled' && Array.isArray(result.value.data) ? result.value.data : null);
        renderTokens(datasets, source, range);
        const imported = results[0].value?.codex_import;
        const { attempts, incomplete, codexRecords, claudeRecords, geminiRecords } = tokenOverview(datasets[0], datasets[3], source);
        const messages = [];
        if (results.some(result => result.status === 'rejected')) messages.push('部分用量无法加载，请重试。');
        if (attempts) messages.push(`API 尝试 ${numeric(attempts)} 次`);
        const geminiImport = results[0].value?.gemini_cli_import;
        if (geminiRecords) messages.push(`Gemini CLI 用量消息 ${numeric(geminiRecords)} 条`);
        if (geminiImport?.has_more) messages.push('Gemini CLI 仍在导入历史');
        if (geminiImport?.errors) messages.push('部分 Gemini CLI 日志未能导入');
        const claudeImport = results[0].value?.claude_code_import;
        if (claudeRecords) messages.push(`Claude Code 已识别响应 ${numeric(claudeRecords)} 条`);
        if (claudeImport?.has_more) messages.push('Claude Code 仍在导入历史');
        if (claudeImport?.errors) messages.push('部分 Claude Code 日志未能导入');
        if (codexRecords) messages.push(`Codex 日志记录 ${numeric(codexRecords)} 条`);
        if (incomplete) messages.push(`${numeric(incomplete)} 条记录用量不完整`);
        if (source !== 'open_yachiyo' && imported?.has_more) messages.push('Codex 仍在导入历史');
        if (source !== 'open_yachiyo' && imported?.errors) messages.push('部分 Codex 日志未能导入');
        if (datasets.every(rows => rows?.length === 0)) messages.push('所选时间和来源暂无用量记录。');
        if (datasets.every(rows => rows === null)) messages.splice(0, messages.length, '用量请求失败，请检查 Gateway 连接后重试。');
        status('token-status', messages.join(' · '), datasets.some(rows => rows === null) ? 'error' : '');
        tokenLoaded = true;
      } finally {
        if (!signal.aborted) {
          $('usage-tokens').removeAttribute('aria-busy');
          $('token-refresh').disabled = false;
        }
      }
    });
  }
  function renderTokens([days, hours, models, sessions], source, range) {
    const root = $('token-content');
    clearCharts(root);
    root.replaceChildren(stats(tokenOverview(days, sessions, source).cards));
    const charts = node('div', null, 'usage-split');
    for (const [title, rows, span] of [['每小时用量', hours, 3600000], ['每日用量', days, DAY]]) {
      const section = card(title);
      if (!rows?.length) section.append(note(rows ? '暂无用量记录。' : '无法加载此分组。'));
      else {
        const fields = [['input_tokens', '输入'], ['output_tokens', '输出'], ['cached_tokens', '缓存输入（包含在输入内）']];
        const plotRange = { from: Math.floor(range.from / span) * span, to: Math.ceil(range.to / span) * span };
        const series = fields.map(([key, name], index) => ({
          name, color: palette[index],
          points: chartPoints(rows, row => row.bucket_start + span / 2, row => row[key], () => name)
        }));
        section.append(chart(title, series, plotRange, 'bars'));
        const data = node('details');
        data.append(node('summary', '查看数据'));
        data.append(table(['UTC 桶起点 · 本地时间', ...fields.map(([, name]) => name), '总 Token'],
          rows.map(row => [utc(row.bucket_start) + ' · ' + local(row.bucket_start),
            ...fields.map(([key]) => numeric(row[key])), numeric(row.total_tokens)]), title));
        section.append(data);
      }
      charts.append(section);
    }
    root.append(charts);
    for (const [title, rows, key, dimensions] of [
      ['模型分布', models, 'model', ['模型', '来源', 'Provider']],
      ['会话分布', sessions, 'session_id', ['会话 ID', '来源']]
    ]) {
      const section = card(title);
      if (!rows) section.append(note('无法加载此分组。'));
      else {
        const ordered = [...rows].sort((a, b) => (b.total_tokens ?? -1) - (a.total_tokens ?? -1));
        section.append(table([...dimensions, '输入', '输出', '缓存输入', '推理', '总 Token', '不完整记录'],
          ordered.map(row => [show(row[key]), sourceName(row.source), ...(key === 'model' ? [show(row.provider)] : []),
            ...metrics.map(([field]) => numeric(row[field])), numeric(row.incomplete_usage_records)]), title));
      }
      root.append(section);
    }
  }

  let quotaState = null;
  let quotaLoaded = false;
  let historyCache;
  let ticker;
  function renderQuota() {
    const root = $('quota-content');
    root.replaceChildren();
    const snapshot = quotaState?.snapshot;
    if (!snapshot) return;
    const subscription = snapshot.buckets.filter(bucket => bucket.kind !== 'provider_spend');
    const spend = snapshot.buckets.filter(bucket => bucket.kind === 'provider_spend');
    if (subscription.length) root.append(stats([
      ['账户套餐', [...new Set(subscription.map(bucket => bucket.planType).filter(Boolean))].join(' / ') || UNKNOWN],
      ['可用重置次数', numeric(snapshot.rateLimitResetCredits?.availableCount)],
      ['普通用量', snapshot.ordinaryUsageAllowed == null ? UNKNOWN : snapshot.ordinaryUsageAllowed ? '允许' : '受限']
    ]));
    for (const bucket of [...subscription, ...spend]) {
      const name = bucket.limitName || bucket.limitId || '未命名额度桶';
      const vendor = bucket.kind === 'provider_spend';
      const section = card(vendor ? '供应商消费限制 · ' + name : name);
      section.append(details([['额度桶 ID', bucket.limitId], ['模型', bucket.normalModelSlug],
        ...(vendor ? [] : [['套餐', bucket.planType]])]));
      if (!vendor) {
        const windows = node('div', null, 'usage-windows');
        for (const [label, value] of [['Primary 窗口', bucket.primary], ['Secondary 窗口', bucket.secondary]]) {
          const window = node('section', null, 'usage-window');
          const heading = label + (value?.kind === 'five_hour' ? ' · 5 小时' : value?.kind === 'weekly' ? ' · 每周' : '');
          window.append(node('h4', heading));
          const time = node('span', countdown(value?.resetsAt));
          if (value?.resetsAt) time.dataset.resetAt = value.resetsAt;
          const remaining = percent(value?.remainingPercent);
          if (finite(value?.usedPercent)) {
            const bar = node('progress');
            bar.max = 100;
            bar.value = Math.min(100, Math.max(0, value.usedPercent));
            bar.setAttribute('aria-label', heading + '已使用 ' + percent(value.usedPercent));
            window.append(bar);
          }
          window.append(details([
            ['已使用', percent(value?.usedPercent)], ['剩余', remaining],
            ['窗口时长', finite(value?.windowDurationMins) ? numeric(value.windowDurationMins) + ' 分钟' : UNKNOWN],
            ['UTC 重置', utc(value?.resetsAt)], ['本地重置', local(value?.resetsAt)], ['重置倒计时', time]
          ]));
          windows.append(window);
        }
        section.append(windows);
        if (bucket.credits) section.append(details([
          ['额外额度', bucket.credits.hasCredits == null ? UNKNOWN : bucket.credits.hasCredits ? '可用' : '无'],
          ['额度余额', bucket.credits.unlimited === true ? '不限' : bucket.credits.balance]
        ]));
      }
      if (bucket.individualLimit) {
        const limit = bucket.individualLimit;
        const unit = limit.unit === 'usd' ? ' USD' : limit.unit === 'credit' ? ' credits' : '';
        const amount = value => value === 'unlimited' ? '不限' : value == null ? UNKNOWN : value + unit;
        section.append(details([
          ['个人消费限制', amount(limit.limit)], ['已消费', amount(limit.used)],
          ['消费额度剩余', limit.limit === 'unlimited' ? '不限' : percent(limit.remainingPercent)],
          ['消费限制状态', bucket.spendControlReached == null ? UNKNOWN : bucket.spendControlReached ? '已触达' : '未触达'],
          ['消费限制重置 UTC', utc(limit.resetsAt)], ['本地重置', local(limit.resetsAt)]
        ]));
      }
      root.append(section);
    }
  }

  function clearHistory(text, state = '') {
    const root = $('quota-history-content');
    clearCharts(root);
    root.replaceChildren();
    status('quota-history-status', text, state);
  }

  async function loadQuota(refresh = false) {
    return load('quota', async signal => {
      const button = $('quota-refresh');
      button.disabled = true;
      button.textContent = refresh ? '正在刷新…' : '刷新额度';
      status('quota-status', refresh ? '正在刷新额度…' : '正在读取额度…');
      try {
        inFlight.get('history')?.abort();
      const url = '/api/quota/codex/' + (refresh ? 'refresh' : 'current');
        const { data } = await json(url, signal, refresh ? 'POST' : 'GET');
        if (signal.aborted) return;
        const previous = quotaState?.snapshot?.accountScopeHash;
        quotaState = data;
        quotaLoaded = true;
        if (previous !== data?.snapshot?.accountScopeHash) {
          $('quota-bucket').replaceChildren(new Option('全部额度桶', ''));
          historyCache = undefined;
        }
        renderQuota();
        status('quota-status', quotaMessage(data), data?.status);
        await loadHistory();
      } catch {
        if (signal.aborted) return;
        quotaState = null;
        historyCache = undefined;
        renderQuota();
        status('quota-status', '额度请求失败，请检查 Gateway 连接后重试。', 'error');
        clearHistory('额度历史暂不可用。', 'error');
      } finally {
        if (!signal.aborted) {
          button.textContent = '刷新额度';
          button.disabled = false;
        }
      }
    });
  }

  async function loadHistory() {
    return load('history', async signal => {
      const scope = quotaState?.snapshot?.accountScopeHash;
      const range = queryRange($('quota-days').value);
      const limitId = $('quota-bucket').value;
      historyCache = undefined;
      if (!scope || quotaState.historyAvailable === false) {
        clearHistory('当前账户没有可读取的历史快照。');
        return;
      }
      clearHistory('正在加载额度历史…');
      try {
        const { data } = await json(query('/api/quota/codex/history', {
          ...range, limit: HISTORY_LIMIT, ...(limitId ? { limitId } : {})
        }), signal);
        if (signal.aborted || quotaState?.snapshot?.accountScopeHash !== scope) return;
        if (!Array.isArray(data)) throw new Error('invalid_history');
        // The active account may have changed while Gateway was serving the history request.
        if (data.some(row => row.accountScopeHash !== scope)) {
          clearHistory('账户已切换，请刷新额度。', 'stale');
          return;
        }
        historyCache = { rows: data, range };
        const picker = $('quota-bucket');
        const buckets = new Map();
        for (const bucket of [...(quotaState.snapshot.buckets || []), ...data.map(row => row.bucket)]) {
          if (bucket?.limitId && bucket.kind !== 'provider_spend') buckets.set(bucket.limitId, bucket.limitName || bucket.limitId);
        }
        if (limitId && !buckets.has(limitId)) buckets.set(limitId, limitId);
        picker.replaceChildren(new Option('全部额度桶', ''), ...Array.from(buckets, ([id, name]) =>
          new Option(name === id ? id : name + ' · ' + id, id)));
        picker.value = limitId;
        renderHistory();
      } catch {
        if (!signal.aborted) clearHistory('额度历史请求失败，请重试。', 'error');
      }
    });
  }

  function renderHistory() {
    if (!historyCache) return;
    const { rows, range } = historyCache;
    const root = $('quota-history-content');
    clearCharts(root);
    root.replaceChildren();
    status('quota-history-status', rows.length >= HISTORY_LIMIT ? '仅显示最近 500 条快照，可缩短时间或选择额度桶。'
      : rows.length ? '圆点表示实际采集的快照。' : '所选时间范围内暂无额度快照。');
    if (!rows.length) return;
    const metric = $('quota-metric').value;
    const group = new Map();
    for (const row of rows) {
      const key = row.bucket.bucketKey || row.bucket.limitId || UNKNOWN;
      if (!group.has(key)) group.set(key, []);
      group.get(key).push(row);
    }
    const charts = node('div', null, 'usage-split');
    for (const [key, label] of [['primary', 'Primary 历史'], ['secondary', 'Secondary 历史']]) {
      const section = node('section');
      section.append(node('h4', label));
      const series = Array.from(group, ([name, entries], index) => ({
        name, color: palette[index % palette.length],
        points: chartPoints(entries, row => date(row.capturedAt), row => row.bucket[key]?.[metric], () => name)
      }));
      section.append(chart(label, series, range));
      charts.append(section);
    }
    root.append(charts);
    const data = node('details');
    data.append(node('summary', '查看历史快照及重置周期'));
    const windowColumns = ['已使用', '剩余', '时长（分钟）', '重置 UTC · 本地时间'];
    const values = w => [percent(w?.usedPercent), percent(w?.remainingPercent), numeric(w?.windowDurationMins),
      w?.resetsAt ? utc(w.resetsAt) + ' · ' + local(w.resetsAt) : UNKNOWN];
    data.append(table(['采集时间（本地）', '额度桶', ...windowColumns.map(v => 'Primary ' + v),
      ...windowColumns.map(v => 'Secondary ' + v)], rows.map(row => [
      local(row.capturedAt), row.bucket.limitId || row.bucket.limitName || UNKNOWN,
      ...values(row.bucket.primary), ...values(row.bucket.secondary)
    ]), '额度历史'));
    root.append(data);
  }

  let costLoaded = false;
  let costData;
  let prices;
  let costRange;
  const rates = ['input', 'output', 'cachedInput', 'cacheWrite'];
  const form = $('price-form');
  const exchangeKey = 'yachiyo_usage_usd_cny';
  const costCurrency = $('cost-currency');
  const exchange = $('cost-exchange');
  exchange.value = localStorage.getItem(exchangeKey) || '';

  function choices(select, values) {
    const selected = select.value;
    select.replaceChildren(new Option('全部', ''), ...[...new Set(values)].filter(Boolean).sort()
      .map(value => new Option(value, value)));
    select.value = values.includes(selected) ? selected : '';
  }

  async function loadCosts() {
    return load('costs', async signal => {
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
      const range = queryRange($('cost-days').value, now.getTime());
      const provider = $('cost-provider').value;
      const model = $('cost-model').value;
      const source = $('cost-source').value;
      const sessionId = $('cost-session').value.trim();
      $('cost-refresh').disabled = true;
      status('cost-status', '正在加载成本…');
      try {
        const { data } = await json(query('/api/usage/costs', {
          ...range, today, month, source, ...(sessionId ? { sessionId } : {}), ...(exchange.value && exchange.checkValidity() ? { usdCny: exchange.value } : {}), ...(provider ? { provider } : {}), ...(model ? { model } : {})
        }), signal);
        if (signal.aborted) return;
        costData = data;
        costRange = range;
        costLoaded = true;
        if (!provider && !model) {
          choices($('cost-provider'), data.filters.providers);
          choices($('cost-model'), data.filters.models);
        }
        renderCost();
        status('cost-status', data.summary.selected.unknown
          ? numeric(data.summary.selected.unknown) + ' 条记录缺少完整费率或 Token，金额为可估算小计。'
          : data.summary.selected.known ? '' : '所选区间暂无可估算记录。');
      } catch {
        if (signal.aborted) return;
        costData = undefined;
        renderCost();
        status('cost-status', '成本加载失败，请重试。', 'error');
      } finally {
        if (!signal.aborted) $('cost-refresh').disabled = false;
      }
    });
  }

  function renderCost() {
    const root = $('cost-content');
    clearCharts(root);
    root.replaceChildren();
    const currency = costCurrency.value;
    $('cost-exchange-label').hidden = currency !== 'CNY';
    if (!costData) return;
    const entered = Number(exchange.value);
    const factor = currency === 'USD' ? 1 : finite(entered) && entered > 0 ? entered : null;
    const money = amount => displayMoney(amount, currency, factor);
    if (factor === null) root.append(note('请填写 USD → CNY 汇率以显示人民币金额。'));
    const { summary, days, providers, models } = costData;
    const states = row => Object.entries(row.priceStates || {}).map(([status, count]) => status + ' ' + numeric(count)).join(' · ') || UNKNOWN;
    root.append(note('价格匹配 · ' + states(summary.selected)));
    root.append(stats([['今日估算', summary.today], ['本月估算', summary.month],
      ['累计估算', summary.lifetime], ['所选区间估算', summary.selected]].map(([label, value]) =>
      [label, money(value.totalUsd), value.unknown ? (value.known ? '可估算小计 · ' : '') + numeric(value.unknown) + ' 条未知' : ''])));
    const components = [['输入（未缓存）', 'inputUsd'], ['输出', 'outputUsd'], ['缓存读写', 'cacheUsd']];
    const split = card('输入、输出与缓存成本');
    const amounts = components.map(([, key]) => summary.selected[key]);
    const total = amounts.reduce((sum, value) => sum + (value ?? 0), 0);
    const complete = summary.selected.unknown === 0 && amounts.every(finite);
    const bar = node('div', null, 'cost-breakdown');
    bar.setAttribute('aria-hidden', 'true');
    split.append(details(components.map(([label, key], i) => {
      const value = amounts[i];
      const share = complete && total > 0 ? value / total * 100 : null;
      if (share !== null) {
        const segment = node('span');
        segment.style.width = share + '%';
        bar.append(segment);
      }
      return [label, money(summary.selected[key]) + (share !== null ? ' · ' + percent(share) : '')];
    })), ...(bar.childNodes.length ? [bar] : []));
    const trend = card('每日估算成本（UTC）');
    const range = { from: Math.floor(costRange.from / DAY) * DAY, to: Math.ceil(costRange.to / DAY) * DAY };
    trend.append(chart('每日估算成本', [{ name: currency, color: palette[0], points:
      chartPoints(days, item => item.day + DAY / 2, item => item.totalUsd === null || factor === null
        ? null : item.totalUsd * factor, () => currency) }], range, 'bars'));
    trend.append(table(['UTC 日期', '估算成本', '未知记录'], days.map(row =>
      [new Date(row.day).toISOString().slice(0, 10), money(row.totalUsd), numeric(row.unknown)]), '每日成本'));
    const chartRow = node('div', null, 'usage-split');
    chartRow.append(trend, split);
    root.append(chartRow);
    for (const [title, rows, includeModel] of [['Provider 成本', providers, false], ['模型成本排行', models, true]]) {
      const section = card(title);
      section.append(table(['Provider', ...(includeModel ? ['模型'] : []), '输入', '输出', '缓存', '已知费用小计', '未知记录', '匹配状态'],
        rows.map(row => [row.provider, ...(includeModel ? [row.model] : []), ...components.map(([, key]) => money(row[key])),
          money(row.totalUsd), numeric(row.unknown), states(row)]), title));
      root.append(section);
    }
  }

  async function loadPrices() {
    return load('prices', async signal => {
      try {
        const { data } = await json('/api/usage/prices', signal);
        if (signal.aborted) return;
        const select = $('price-preset');
        const selected = select.value;
        prices = data.presets;
        select.replaceChildren(new Option('手动填写', ''), ...prices.map((price, index) =>
          new Option([price.vendor, price.model, price.region, price.tier, price.cachePolicy, price.minInput != null && '≥'+price.minInput, price.maxInput != null && '<'+price.maxInput].filter(Boolean).join(' · '), String(index))));
        select.value = selected;
        const scope = row => [show(row.endpoint), show(row.region), show(row.routing), show(row.tier), show(row.cachePolicy),
          row.minInput == null && row.maxInput == null ? '—' : [row.minInput ?? '—', row.maxInput ?? '—'].join(' – ')].join(' · ');
        const catalog = node('details');
        catalog.append(node('summary', '官方价格目录'));
        catalog.append(table(['厂商', '模型', '端点 · 地区 · 路由 · 档位 · 缓存 · 输入量', '币种', '输入', '输出', '缓存读', '缓存写', '生效下限（UTC）', '核实日期', '来源'],
          prices.map(row => [row.vendor, row.model, scope(row), row.currency, ...rates.map(key => numeric(row[key])),
            utc(row.effectiveFrom), row.verifiedAt, row.source]), '官方价格目录'));
        $('price-catalog').replaceChildren(catalog);
        $('price-versions').replaceChildren(table(['Provider', '模型', '价格维度', '币种', '生效时间（UTC）', '失效时间（UTC）', '状态', '输入', '输出', '缓存读', '缓存写', '来源', '最后核实'],
          data.versions.map(row => [row.provider, row.model, scope(row), row.currency, utc(row.effective_at), utc(row.effective_until),
            row.effective_until && row.effective_until <= Date.now() ? 'Expired' : row.source === 'manual' ? 'Custom' : row.dimensions_key ? 'Official' : 'Estimated', ...['input', 'output', 'cached_input', 'cache_write']
            .map(key => numeric(row[key])), row.source === 'manual' ? '手动' : row.source, show(row.verified_at)]), '价格版本'));
      } catch {
        if (!signal.aborted) status('price-status', '价格簿读取失败。', 'error');
      }
    });
  }

  const priceDimensions = ['endpoint', 'region', 'routing', 'tier', 'cachePolicy', 'minInput', 'maxInput', 'currency'];
  $('price-preset').onchange = () => {
    const preset = prices?.[$('price-preset').value];
    for (const key of ['model', ...rates]) {
      form.elements[key].readOnly = Boolean(preset);
      if (preset) form.elements[key].value = preset[key] ?? '';
    }
    for (const key of priceDimensions) {
      form.elements[key].disabled = Boolean(preset);
      if (preset) form.elements[key].value = preset[key] ?? '';
    }
    status('price-status', preset ? [preset.note, '最后核实 ' + preset.verifiedAt, preset.source].join(' · ') : '');
  };
  form.onsubmit = event => {
    event.preventDefault();
    void load('price-save', async signal => {
      const button = form.querySelector('button');
      button.disabled = true;
      const draft = Object.fromEntries(new FormData(form));
      const selected = prices?.[$('price-preset').value];
      const body = {
        provider: draft.provider.trim(), model: draft.model.trim(), effectiveAt: date(draft.effectiveAt),
        effectiveUntil: draft.effectiveUntil ? date(draft.effectiveUntil) : null,
        ...(selected ? { presetId: selected.id } :
          { ...Object.fromEntries([...rates, 'minInput', 'maxInput'].map(key => [key, draft[key] === '' ? null : Number(draft[key])])),
            ...Object.fromEntries(priceDimensions.slice(0, 5).map(key => [key, draft[key]?.trim() || null])), currency: draft.currency })
      };
      try {
        const response = await fetch('/api/usage/prices', { method: 'POST', signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!response.ok) throw new Error('save');
        if (signal.aborted) return;
        status('price-status', '价格版本已保存。');
        await Promise.all([loadPrices(), loadCosts()]);
      } catch {
        if (!signal.aborted) status('price-status', '无法保存。请检查费率、生效时间与是否已有同一版本。', 'error');
      } finally { button.disabled = false; }
    });
  };
  const routerForm = $('router-price-form');
  routerForm.onsubmit = event => {
    event.preventDefault();
    const refresh = event.submitter?.value === 'refresh';
    const values = Object.fromEntries(new FormData(routerForm));
    const source = '/api/usage/prices/openrouter';
    void load('router-prices', async signal => {
      const buttons = routerForm.querySelectorAll('button');
      for (const button of buttons) button.disabled = true;
      status('router-price-status', refresh ? '正在刷新官方价格…' : '正在读取缓存…');
      try {
        const result = refresh
          ? await fetch(source, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) })
          : await fetch(source + '?' + new URLSearchParams(values), { signal });
        if (!result.ok) throw new Error('catalog');
        const { data } = await result.json();
        if (signal.aborted) return;
        const updated = data.updatedAt == null ? '无缓存' : '最后更新（UTC） ' + utc(data.updatedAt);
        const hint = data.refreshError === 'rate_limited' ? '请稍后刷新。'
          : data.refreshError ? '刷新失败。' : data.status === 'stale' ? '缓存已超过 24 小时。' : '';
        status('router-price-status', [hint, updated].filter(Boolean).join(' '), data.refreshError ? 'error' : '');
        const columns = ['input', 'output', 'cached_input', 'cache_write'];
        const rows = (data.routes ?? []).map(route => [route.providerName, route.tag, show(route.serviceTier), ...columns.map(key => numeric(route.rates[key])),
          [...Object.entries(route.rates.other).map(([key, value]) => key + ' = $' + value),
            route.rates.discount > 0 && 'discount = ' + route.rates.discount].filter(Boolean).join(' · ') || '—']);
        const modelRates = data.modelRates;
        const comparison = modelRates ? [node('p', '模型目录参考价（USD / 百万 Token） · ' +
          ['输入', '输出', '缓存读', '缓存写'].map((label, index) => label + ' ' + numeric(modelRates[columns[index]])).join(' · '), 'usage-note')] : [];
        $('router-price-routes').replaceChildren(...comparison, table(['供应商', '端点标签', '档位', '输入', '输出', '缓存读', '缓存写', '其他（API 原始计费单位）'],
          rows, 'OpenRouter 端点价格（USD / 百万 Token）'));
        if (refresh && !data.refreshError) await Promise.all([loadPrices(), loadCosts()]);
      } catch {
        if (!signal.aborted) status('router-price-status', '无法读取价格目录，请检查 Provider 和模型 ID。', 'error');
      } finally { for (const button of buttons) button.disabled = false; }
    });
  };
  $('cost-source').onchange = () => {
    $('cost-provider').value = $('cost-model').value = $('cost-session').value = '';
    void loadCosts();
  };
  for (const id of ['cost-days', 'cost-provider', 'cost-model', 'cost-session']) $(id).onchange = loadCosts;
  $('cost-refresh').onclick = loadCosts;
  costCurrency.onchange = renderCost;
  exchange.onchange = () => { localStorage.setItem(exchangeKey, exchange.value); void loadCosts(); };

  let activitySocket;
  let activityRetry;
  let activityData;
  const activityStates = { idle: '待机', thinking: '思考', generating: '生成中', tool_running: '执行工具', awaiting_approval: '等待授权',
    completed: '已完成', cancelled: '已取消', error: '错误', rate_limited: '限流', unknown: '未知', disconnected: '断开' };
  const activityConfidence = { confirmed: '已确认', inferred: '推断', unknown: '未知' };
  const activitySourceStatus = { connected: '已连接', recent_only: '仅最近用量', disabled: '未启用', disconnected: '读取失败', unknown: '未知' };

  function renderActivity() {
    const data = activityData;
    if (!data) return;
    const source = $('activity-source').value;
    const sessions = data.sessions.filter(row => !source || row.source === source);
    const active = sessions.filter(row => ['thinking', 'generating', 'tool_running', 'awaiting_approval'].includes(row.state));
    const roots = $('activity-content');
    roots.replaceChildren(stats([['活动会话', numeric(active.length), ''],
      ['活动来源', [...new Set(active.map(row => sourceName(row.source)))].join(' · ') || '—', '']]),
      note(data.sources.filter(row => !source || row.source === source)
        .map(row => sourceName(row.source) + ' · ' + show(activitySourceStatus[row.status])).join(' / ')),
      table(['来源', '会话', '主会话', '状态', '模型', '最近活动（本地）', '已确认任务时长', '可信度'],
        sessions.map(row => [sourceName(row.source), row.sessionId, show(row.parentSessionId),
          show(activityStates[row.state]), show(row.model), local(row.lastActivityAt),
          row.durationMs == null ? UNKNOWN : numeric(row.durationMs / 1000) + ' 秒', show(activityConfidence[row.confidence])]), '会话活动'));
  }

  function stopActivity() {
    clearTimeout(activityRetry);
    const socket = activitySocket;
    activitySocket = null;
    socket?.close();
    activityData = null;
    $('activity-content').replaceChildren();
  }

  function connectActivity() {
    if (activitySocket || document.hidden || $('usage-activity').hidden) return;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
      status('activity-status', '请通过本机 Gateway 打开活动监控。');
      return;
    }
    const url = new URL('/ws?activity=1', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    activitySocket = socket;
    status('activity-status', '正在连接活动监控…');
    socket.onmessage = event => {
      if (socket !== activitySocket) return;
      try {
        const message = JSON.parse(event.data);
        if (message.method !== 'runtime.event' || message.params?.name !== 'activity.snapshot') return;
        activityData = message.params.data;
        renderActivity();
        status('activity-status', '');
      } catch { /* Ignore unrelated or malformed notifications. */ }
    };
    socket.onclose = () => {
      if (socket !== activitySocket) return;
      stopActivity();
      status('activity-status', '连接已断开，正在等待重连。', 'error');
      activityRetry = setTimeout(connectActivity, 5000);
    };
  }
  $('activity-source').onchange = renderActivity;

  const balanceHint = '使用已保存的官方连接，仅在点击时查询。';
  function prepareBalances() {
    return load('connections', async signal => {
      const status = $('deepseek-status');
      try {
        const { data } = await json('/api/quota/deepseek/connections',signal);
        if (signal.aborted) return;
        if (!data.length) {
          status.textContent='请先在「设置 → 模型连接」保存 DeepSeek 官方连接。';
          return;
        }
        const selector = $('deepseek-account');
        selector.replaceChildren(...data.map(name=>new Option(name,name)));
        selector.onchange = () => { status.textContent=balanceHint; };
        $('deepseek-controls').hidden=false;
        status.textContent=balanceHint;
      } catch { if (!signal.aborted) status.textContent='无法读取连接，请在本机应用中查看。'; }
    });
  }
  $('deepseek-check').onclick = () => load('balance', async signal => {
    const status = $('deepseek-status'), selector = $('deepseek-account');
    const errors = {invalid_connection:'连接已变更，请重新加载页面。',missing_key:'请先保存 API 密钥。',
      credential_unavailable:'密钥不可用，请检查连接设置。',invalid_key:'认证失败，请检查 API 密钥。',
      rate_limited:'请求过于频繁，请稍后再试。',timeout:'查询超时，请稍后重试。'};
    $('deepseek-check').disabled=selector.disabled=true;
    status.textContent='正在查询…';
    try {
      const { data } = await json(query('/api/quota/deepseek/balance',{provider:selector.value}),signal,'POST');
      if (signal.aborted) return;
      if (data.error) { status.textContent=errors[data.error] || '暂时无法查询余额。'; return; }
      const lines = data.balances.map(b =>
        b.currency+' 余额 '+(b.total ?? UNKNOWN)+' · 充值 '+(b.toppedUp ?? UNKNOWN)+' · 赠送 '+(b.granted ?? UNKNOWN));
      lines.push((data.available===false?'余额不足 · ':'')+'更新于 '+localDate.format(data.checkedAt));
      status.textContent=lines.join('\n');
    } catch { if (!signal.aborted) status.textContent='查询失败，请检查网络后重试。'; }
    finally { $('deepseek-check').disabled=selector.disabled=false; }
  });

  function selectView(target) {
    const activity = target === 'activity';
    $('usage-activity').hidden = !activity;
    if (activity) connectActivity();
    else stopActivity();
    const tokens = target === 'tokens';
    $('usage-tokens').hidden = !tokens;
    const quota = target === 'quota';
    const cost = target === 'cost';
    $('usage-quota').hidden = !quota;
    if (quota && $('deepseek-controls').hidden && !inFlight.has('connections')) void prepareBalances();
    $('usage-cost').hidden = !cost;
    if (cost && !costLoaded && !inFlight.has('costs')) { void loadCosts(); void loadPrices(); }
    for (const button of document.querySelectorAll('[data-view]')) {
      button.setAttribute('aria-pressed', String(button.dataset.view === target));
    }
    if (tokens && !tokenLoaded && !inFlight.has('tokens')) void loadTokens();
    if (quota && !quotaLoaded && !inFlight.has('quota')) void loadQuota();
    if (!quota) clearInterval(ticker);
    else if (!document.hidden) startTicker();
  }

  function startTicker() {
    clearInterval(ticker);
    const update = () => {
      for (const el of document.querySelectorAll('[data-reset-at]')) el.textContent = countdown(el.dataset.resetAt);
    };
    update();
    ticker = setInterval(update, 30000);
  }
  applyTheme();
  for (const button of document.querySelectorAll('[data-view]')) {
    button.onclick = () => {
      if (location.hash === '#' + button.dataset.view) selectView(button.dataset.view);
      else location.hash = button.dataset.view;
    };
  }
  const initialView = () => selectView(['#quota', '#cost', '#activity'].includes(location.hash) ? location.hash.slice(1) : 'tokens');
  window.addEventListener('hashchange', initialView);
  $('token-source').onchange = $('token-days').onchange = $('token-model').onchange = $('token-session').onchange = $('token-refresh').onclick = loadTokens;
  $('quota-refresh').onclick = () => loadQuota(true);
  $('quota-days').onchange = $('quota-bucket').onchange = loadHistory;
  $('quota-metric').onchange = renderHistory;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearInterval(ticker); stopActivity(); }
    else { if (!$('usage-quota').hidden) startTicker(); connectActivity(); }
  });
  window.addEventListener('pagehide', () => {
    stopActivity();
    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
    clearInterval(ticker);
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    tokenLoaded = quotaLoaded = costLoaded = false;
    initialView();
  });
  initialView();
})();
