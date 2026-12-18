'use strict';
const DAY = 86400000;

function quotaView(quota) {
  const visible = ['available', 'stale'].includes(quota?.status);
  const buckets = visible ? quota.snapshot?.buckets?.filter(b => b.kind === 'subscription') || [] : [];
  const bucket = buckets.find(b => (b.bucketKey || b.limitId)?.toLowerCase() === 'codex') || buckets[0];
  const windows = [bucket?.primary, bucket?.secondary].filter(Boolean);
  const status = {
    unavailable:'暂时读不到额度，请检查 Codex 登录状态', unsupported_auth:'当前登录方式不支持订阅额度',
    error:'额度查询失败，稍后可重试', stale:'上次记录 · 数据可能已过期'
  };
  let message = status[quota?.status] || '暂时没有订阅额度';
  if (quota?.status === 'unavailable') {
    const reasons = { cli_not_found:'未找到 Codex CLI', cli_path_unusable:'Codex 启动路径不可用', rpc_unsupported:'当前 Codex 版本不支持额度查询',
      not_checked:'正在等待首次额度检查', auth_expired:'Codex 登录已过期', not_signed_in:'请先在 Codex 登录账号' };
    message = reasons[quota.reason] || message;
  }
  if (!quota) message = '无法连接服务，请稍后刷新';
  if (quota?.status === 'available' && windows.length) {
    message = windows.some(w => w.remainingPercent === 0) ? '有额度窗口已用完，点「重置」查看时间。'
      : windows.some(w => Number.isFinite(w.remainingPercent) && w.remainingPercent <= 15) ? '额度快用完啦，记得留一点给重要的事。'
      : '今天也在这里，陪你把事情一件件做好。';
    if (bucket.bucketKey && bucket.bucketKey.toLowerCase() !== 'codex') message = '当前额度 · '+(bucket.limitName || bucket.bucketKey);
  }
  return { windows, message, plan: bucket?.planType || '', updated: visible ? quota?.snapshot?.capturedAt : null };
}

function duration(mins) {
  if (!Number.isFinite(mins) || mins <= 0) return '窗口';
  if (mins === 10080) return '每周';
  return mins % 1440 === 0 ? mins / 1440+'天' : mins % 60 === 0 ? mins / 60+'小时' : mins+'分钟';
}
function countdown(value, now) {
  const m = Math.ceil((Date.parse(value) - now) / 60000);
  if (!Number.isFinite(m)) return '时间未知';
  if (m <= 0) return '待刷新';
  if (m >= 1440) return Math.floor(m / 1440)+'天'+Math.floor(m % 1440 / 60)+'时';
  return m >= 60 ? Math.floor(m / 60)+'时'+m % 60+'分' : m+'分钟';
}
function sum(rows, field) {
  if (!rows?.length || rows.some(row => !Number.isFinite(row[field]) || row[field+'_samples'] < row.codex_usage_records)) return null;
  return rows.reduce((n, row) => n + row[field], 0);
}
function series(rows, days, now) {
  const last = Math.floor(now / DAY) * DAY;
  const first = days ? last - (days - 1) * DAY : rows[0]?.bucket_start ?? last;
  // Bound rendering work for long histories. Empty intervals stay empty.
  const step = DAY * Math.max(1, Math.ceil(((last - first) / DAY + 1) / 32));
  const slots = Array.from({ length: Math.floor((last - first) / step) + 1 }, (_, i) => ({ start:first+i*step, rows:[] }));
  for (const row of rows) slots[Math.floor((row.bucket_start - first) / step)]?.rows.push(row);
  return slots.map(slot => ({ start:slot.start, end:Math.min(last,slot.start+step-DAY), value:sum(slot.rows,'total_tokens') }));
}

if (typeof module !== 'undefined') {
  module.exports = { quotaView, duration, countdown, sum, series };
} else {
  const $ = id => document.getElementById(id);
  const short = value => (value >= 1e9 ? (value/1e9).toFixed(2)+'B' : value >= 1e6 ? (value/1e6).toFixed(2)+'M' :
    value >= 1000 ? (value/1000).toFixed(1)+'K' : String(value));
  const date = timestamp => new Date(timestamp).toLocaleDateString('zh-CN',{timeZone:'UTC',month:'numeric',day:'numeric'});
  const node = (tag, text) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    return el;
  };
  let data, days = 7, rolling = false;

  function renderQuota() {
    const { windows, message, plan, updated } = quotaView(data?.quota);
    $('message').textContent = data?.importFailed ? '本地记录更新不完整，显示已导入的用量。' : message;
    $('message').title = updated ? '上次更新 '+new Date(updated).toLocaleString() : message;
    $('plan').textContent = plan;
    $('quota').replaceChildren();
    $('dates').replaceChildren();
    if (!windows.length) {
      $('quota').append(node('span','订阅额度'),node('b','—'),node('span','暂无可用窗口'));
      $('dates').textContent = '暂无重置记录';
    }
    for (const w of windows) {
      const label = duration(w.windowDurationMins);
      const box = node('div',label+'剩余');
      const metric = node('div');
      metric.className = 'metric';
      const percent = Number.isFinite(w.remainingPercent) ? w.remainingPercent : null;
      metric.append(node('b',percent == null ? '—' : +percent.toFixed(1)+'%'), node('span',countdown(w.resetsAt, Date.now())));
      box.append(metric);
      if (percent != null) {
        const progress = node('progress');
        progress.max = 100;
        progress.value = percent;
        progress.setAttribute('aria-label', label+'剩余');
        box.append(progress);
      }
      const reset = node('div',label+' · 本地时间');
      const time = new Date(Date.parse(w.resetsAt));
      reset.append(node('b',Number.isFinite(+time) ? time.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '时间未知'));
      $('quota').append(box);
      $('dates').append(reset);
    }
  }
  function renderChart() {
    for (const button of $('ranges').children) button.setAttribute('aria-pressed', Number(button.dataset.days) === days);
    const chart = $('chart');
    chart.replaceChildren();
    const points = series(data?.days ?? [], days, data?.now ?? Date.now());
    if (!points.some(p => p.value !== null)) {
      const empty = node('span',data?.days ? '暂无完整记录' : '用量不可用');
      empty.className = 'empty';
      chart.append(empty);
      return;
    }
    const svg = (name, attrs) => {
      const item = document.createElementNS('http://www.w3.org/2000/svg', name);
      for (const [attr, value] of Object.entries(attrs)) item.setAttribute(attr, value);
      return item;
    };
    const graph = svg('svg',{viewBox:'0 0 140 55', role:'img','aria-label':'Codex 用量趋势，按 UTC 日期统计'});
    const peak = Math.max(1,...points.map(p => p.value));
    const width = 140 / points.length;
    let line = [];
    function flush() {
      if (line.length > 1) graph.append(svg('polyline',{points:line.join(' ')}));
      line = [];
    }
    points.forEach(({start,end,value},i) => {
      if (value === null) return flush();
      const x = width * (i+.5), height = Math.max(1,value / peak * 43);
      const barWidth = Math.min(10, width*.62);
      const rect = svg('rect',{class:'bar', x:x-barWidth/2, y:54-height, width:barWidth, height, rx:1.5});
      const title = svg('title',{});
      title.textContent = date(start)+(start !== end ? ' – '+date(end) : '')+' UTC · '+value.toLocaleString()+' Token';
      rect.append(title);
      graph.append(rect);
      line.push(x+','+(49-height));
    });
    flush();
    const axis = node('div');
    axis.className = 'axis';
    axis.append(node('span',date(points[0].start)),node('span',date(points.at(-1).end)));
    chart.append(graph,axis);
  }
  function renderAmount() {
    const value = sum(rolling ? data?.rolling : data?.localDay,'total_tokens');
    $('periodName').textContent = rolling ? '24小时' : '今日';
    $('amount').textContent = value === null ? '—' : short(value);
    $('amount').title = value === null ? '无完整记录' : value.toLocaleString()+' Token';
  }
  async function load(refresh) {
    $('refresh').disabled = true;
    $('message').textContent = '正在读取 Codex 用量…';
    data = await window.rolePanel.read(refresh).catch(() => null);
    $('refresh').disabled = false;
    renderQuota();
    renderChart();
    renderAmount();
    const tokens = sum(data?.minute,'output_tokens');
    $('rate').textContent = (tokens === null ? '—' : (tokens/60).toFixed(1))+' tok/s';
  }
  for (const id of ['tokens','reset']) $(id).onclick = () => {
    $('history').hidden = id !== 'tokens';
    $('dates').hidden = id !== 'reset';
    $('tokens').setAttribute('aria-pressed', id === 'tokens');
    $('reset').setAttribute('aria-pressed', id === 'reset');
  };
  for (const button of $('ranges').children) button.onclick = () => { days = Number(button.dataset.days); renderChart(); };
  $('refresh').onclick = () => load(true);
  $('period').onclick = () => { rolling = !rolling; renderAmount(); };
  for (const id of ['settings','usage']) $(id).onclick = async () => {
    if (!await window.rolePanel[id]().catch(() => false)) $('message').textContent = '打开失败，请检查本地服务。';
  };
  $('close').onclick = () => window.close();
  window.onkeydown = e => { if (e.key === 'Escape') window.close(); };
  void load(false);
  setInterval(() => { if (!$('refresh').disabled) void load(false); }, 60000);
}
