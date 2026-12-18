// config-v2.js — Config v2 前端逻辑

const TABS = [
  { id: 'providers', label: '模型连接', form: 'providers', group: '常用' },
  { id: 'chatgpt-plan', label: '套餐与余额', form: 'plan' },
  { id: 'asr', label: '语音输入', form: 'asr' },
  { id: 'memory', label: '长期记忆', form: 'memory', group: '角色' },
  { id: 'behavior', label: '自主行为', form: 'behavior' },
  { id: 'modelControl', label: 'Live2D 控制', form: 'modelControl' },
  { id: 'activity', label: '会话联动', form: 'activity' },
  { id: 'tools', label: '工具权限', group: '高级配置' },
  { id: 'skills', label: '技能配置' },
  { id: 'persona', label: '人格配置' },
  { id: 'desktop-live2d', label: '桌面布局', bodyKey: 'json' },
].map(tab => tab.form ? tab : { bodyKey:'yaml', url:'/api/config/'+tab.id+'/raw', ...tab });


const THEME_KEY = 'yachiyo_theme_v1';
const AGENT_SESSION_ID = 'config-v2-agent';
const GIT_PAGE_SIZE = 3;

const el = {
  picker:        document.getElementById('cv2-picker'),
  tabBar:        document.querySelector('.cv2-tabbar'),
  editor:        document.getElementById('editor'),
  loadBtn:       document.getElementById('loadBtn'),
  saveBtn:       document.getElementById('saveBtn'),
  status:        document.getElementById('cv2-status'),
  fileLabel:     document.getElementById('cv2-file-label'),
  readonlyBadge: document.getElementById('cv2-readonly-badge'),
  agentMessages: document.getElementById('agentMessages'),
  agentInput:    document.getElementById('agentInput'),
  agentSendBtn:  document.getElementById('agentSendBtn'),
  themeSelect:   document.getElementById('themeSelect'),
  gitLog:        document.getElementById('cv2-git-log'),
  dirtyBadge:    document.getElementById('cv2-dirty-badge'),
  gitRefreshBtn: document.getElementById('gitRefreshBtn'),
  gitPrevBtn:    document.getElementById('gitPrevBtn'),
  gitNextBtn:    document.getElementById('gitNextBtn'),
  gitPageInfo:   document.getElementById('gitPageInfo'),
};

let activeTabId;
let dirty = false;
let saving = false;
let revision = 0;
let ws = null;
let wsReady = false;
let streamingEl = null;
let streamingText = '';

// git 翻页状态
let gitPage = 0;
let gitCommitsCache = [];
let gitCurrentFile = '';

// ── Theme ──────────────────────────────────────────────────────────────────
function applyTheme(pref) {
  const resolved = pref === 'auto'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : pref;
  document.documentElement.setAttribute('data-theme', resolved);
  el.themeSelect.value = pref;
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY) || 'auto';
  applyTheme(saved);
  el.themeSelect.addEventListener('change', () => {
    localStorage.setItem(THEME_KEY, el.themeSelect.value);
    applyTheme(el.themeSelect.value);
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if ((localStorage.getItem(THEME_KEY) || 'auto') === 'auto') applyTheme('auto');
  });
}

// ── Status ─────────────────────────────────────────────────────────────────
function setStatus(text, isErr = false) {
  el.status.textContent = text;
  el.status.className = `status ${isErr ? 'err' : 'ok'}`;
}

// ── API ────────────────────────────────────────────────────────────────────
async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ── Tabs ───────────────────────────────────────────────────────────────────
const icons = {
  providers:'M8 3v5m8-5v5M5 8h14v2a7 7 0 0 1-14 0ZM12 17v4',
  'chatgpt-plan':'M3 6h18v13H3zM3 10h18m-14 5h4',
  asr:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1m-7 8v4',
  memory:'M5 20a2 2 0 0 1 2-2h12V3H7a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h12M9 7h6m-6 4h4',
  behavior:'M10 4q0 8 8 8-8 0-8 9 0-9-8-9 8 0 8-8Zm8-2v6m-3-3h6',
  modelControl:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM9 10v1m6-1v1m-6 4q3 3 6 0',
  activity:'M2 12h5l3-8 4 16 3-8h5',
  tools:'M12 3 4 6v6q0 5 8 9 8-4 8-9V6ZM9 12l2 2 4-4',
  skills:'M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5',
  persona:'M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0ZM4 21a8 7 0 0 1 16 0',
  'desktop-live2d':'M3 4h18v13H3zM12 17v4m-5 0h10'
};
function buildTabs() {
  let group;
  TABS.forEach((tab, i) => {
    if (tab.group) {
      group = document.createElement('optgroup');
      group.label = tab.group;
      el.picker.append(group);
      const heading = document.createElement('span');
      heading.textContent = tab.group;
      heading.setAttribute('aria-hidden','true');
      el.tabBar.append(heading);
    }
    group.append(new Option(tab.label, tab.id));
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cv2-tab';
    btn.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[tab.id]+'"/></svg>';
    btn.append(tab.label);
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', i === 0 ? 'true' : 'false');
    btn.setAttribute('aria-controls', 'cv2-tabpanel');
    btn.id = `cv2-tab-${tab.id}`;
    btn.dataset.tabId = tab.id;

    btn.addEventListener('keydown', (e) => {
      const tabs = [...el.tabBar.querySelectorAll('.cv2-tab')];
      const idx = tabs.indexOf(e.currentTarget);
      if (['ArrowRight','ArrowDown'].includes(e.key)) { e.preventDefault(); tabs[(idx + 1) % tabs.length].focus(); }
      if (['ArrowLeft','ArrowUp'].includes(e.key))  { e.preventDefault(); tabs[(idx - 1 + tabs.length) % tabs.length].focus(); }
      if (e.key === 'Home')       { e.preventDefault(); tabs[0].focus(); }
      if (e.key === 'End')        { e.preventDefault(); tabs[tabs.length - 1].focus(); }
    });

    btn.addEventListener('click', () => switchTab(tab.id));
    el.tabBar.appendChild(btn);
  });
  el.picker.onchange = () => switchTab(el.picker.value);
}

function switchTab(id, reload = false) {
  if (activeTabId === id && !reload) return;
  if (saving || (dirty && !confirm('还有未保存的修改，确定放弃吗？'))) {
    el.picker.value = activeTabId;
    history.replaceState(null, '', '#'+activeTabId);
    return;
  }
  revision++;
  dirty = false;
  activeTabId = id;
  const tab = TABS.find(t => t.id === id);
  el.picker.value = id;
  history.replaceState(null, '', '#'+id);
  document.getElementById('cv2-tabpanel').setAttribute('aria-labelledby','cv2-tab-'+id);
  el.saveBtn.hidden = tab.form === 'plan';

  el.tabBar.querySelectorAll('.cv2-tab').forEach(b => {
    b.setAttribute('aria-selected', b.dataset.tabId === id ? 'true' : 'false');
    b.tabIndex = b.dataset.tabId === id ? 0 : -1;
  });

  document.querySelector('.cv2-editor-wrap').toggleAttribute('hidden', Boolean(tab.form));
  document.getElementById('cv2-settings').hidden = !tab.form;
  document.querySelector('.cv2-git-panel').hidden = Boolean(tab.form);
  document.querySelector('.cv2-agent-pane').hidden = Boolean(tab.form);
  if (!tab.form) window.ConfigSettings.close();
  el.editor.value = '';
  el.fileLabel.textContent = tab.form ? tab.label : tab.id+'.'+tab.bodyKey;

  el.readonlyBadge.hidden = !tab.readonly;
  el.saveBtn.disabled = true;
  el.editor.readOnly = true;
  const version = revision;
  loadTab().then(ready => {
    if (version !== revision) return;
    el.saveBtn.disabled = !ready || Boolean(tab.readonly);
    el.editor.readOnly = !ready || Boolean(tab.readonly);
  });
  if (!tab.form) {
    if (!ws || ws.readyState === WebSocket.CLOSED) initWs();
    loadGitLog();
  }
}

async function loadTab() {
  const tab = TABS.find(t => t.id === activeTabId);
  if (tab.form) return window.ConfigSettings.open(tab.form, fetchJson, setStatus);
  setStatus('加载中…');
  try {
    const version = revision;
    const data = await fetchJson(tab.url);
    if (version !== revision) return;
    el.editor.value = data[tab.bodyKey] || '';
    setStatus('已加载');
    return true;
  } catch (err) {
    if (activeTabId === tab.id) setStatus(err.message, true);
  }
}

async function saveTab() {
  const tab = TABS.find(t => t.id === activeTabId);
  if (saving || el.saveBtn.disabled || el.saveBtn.hidden) return;
  saving = true;
  el.saveBtn.disabled = true;
  document.querySelector('.cv2-main').inert = true;
  setStatus('保存中…');
  try {
    if (tab.form) {
      if (await window.ConfigSettings.save()) dirty = false;
      return;
    }
    await fetchJson(tab.url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [tab.bodyKey]: el.editor.value }),
    });
    dirty = false;
    setStatus('已保存 ✓');
    loadGitLog();
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    saving = false;
    el.saveBtn.disabled = false;
    document.querySelector('.cv2-main').inert = false;
  }
}

// ── Git log ────────────────────────────────────────────────────────────────
function formatDate(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso || '—';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function updatePagination() {
  const totalPages = Math.max(1, Math.ceil(gitCommitsCache.length / GIT_PAGE_SIZE));
  el.gitPageInfo.textContent = `${gitPage + 1} / ${totalPages}`;
  el.gitPrevBtn.disabled = gitPage === 0;
  el.gitNextBtn.disabled = gitPage >= totalPages - 1;
}

function renderGitPage() {
  el.gitLog.innerHTML = '';

  if (gitCommitsCache.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'cv2-git-empty';
    empty.textContent = '暂无提交记录';
    el.gitLog.appendChild(empty);
    updatePagination();
    return;
  }

  const fileName = gitCurrentFile;
  const start = gitPage * GIT_PAGE_SIZE;
  const pageCommits = gitCommitsCache.slice(start, start + GIT_PAGE_SIZE);

  pageCommits.forEach((commit, localIdx) => {
    const globalIdx = start + localIdx;
    const li = document.createElement('li');
    li.className = 'cv2-git-entry';

    const dot = document.createElement('span');
    dot.className = 'cv2-git-dot';
    dot.setAttribute('aria-hidden', 'true');

    const shortEl = document.createElement('span');
    shortEl.className = 'cv2-git-short';
    shortEl.textContent = commit.short;

    const subjectEl = document.createElement('span');
    subjectEl.className = 'cv2-git-subject';
    subjectEl.textContent = commit.subject;
    subjectEl.title = commit.subject;

    const dateEl = document.createElement('span');
    dateEl.className = 'cv2-git-date';
    dateEl.textContent = formatDate(commit.date);

    const actions = document.createElement('div');
    actions.className = 'cv2-git-actions';

    // 恢复按钮（全局第 0 条 = 最新，不显示）
    if (globalIdx > 0) {
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'cv2-git-btn cv2-git-btn--restore';
      restoreBtn.textContent = '恢复';
      restoreBtn.setAttribute('aria-label', `恢复 ${fileName} 到 ${commit.short} 版本`);
      restoreBtn.addEventListener('click', async () => {
        if (!confirm(`确认将 ${fileName} 恢复到 ${commit.short}？\n${commit.subject}`)) return;
        try {
          await fetchJson('/api/config/git/restore', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hash: commit.hash, file: fileName }),
          });
          if (gitCurrentFile === fileName && !TABS.find(tab => tab.id === activeTabId)?.form) {
            dirty = false;
            switchTab(activeTabId, true);
          }
        } catch (e) {
          setStatus(e.message, true);
        }
      });
      actions.appendChild(restoreBtn);
    }

    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'cv2-git-btn';
    previewBtn.textContent = '预览';
    previewBtn.setAttribute('aria-label', `预览 ${commit.short} 版本的 ${fileName}`);
    previewBtn.addEventListener('click', async () => {
      try {
        const d = await fetchJson(`/api/config/git/show?hash=${commit.hash}&file=${encodeURIComponent(fileName)}`);
        if (gitCurrentFile !== fileName || TABS.find(tab => tab.id === activeTabId)?.form) return;
        if (dirty && !confirm('预览会替换未保存的内容，继续吗？')) return;
        el.editor.value = d.content;
        dirty = true;
        setStatus(`预览 ${commit.short} — 未保存`);
      } catch (e) {
        setStatus(e.message, true);
      }
    });
    actions.appendChild(previewBtn);

    li.append(dot, shortEl, subjectEl, dateEl, actions);
    el.gitLog.appendChild(li);
  });

  updatePagination();
}

async function loadGitLog() {
  const tab = TABS.find(t => t.id === activeTabId);
  const fileName = tab.id === 'desktop-live2d' ? 'desktop-live2d.json' : `${tab.id}.yaml`;

  // tab 切换时重置到第一页
  if (fileName !== gitCurrentFile) {
    gitPage = 0;
    gitCurrentFile = fileName;
  }

  try {
    const data = await fetchJson(`/api/config/git/log?file=${encodeURIComponent(fileName)}&limit=50`);
    if (activeTabId !== tab.id) return;
    el.dirtyBadge.hidden = !data.dirty;
    gitCommitsCache = data.commits || [];
    renderGitPage();
  } catch (err) {
    if (activeTabId !== tab.id) return;
    el.gitLog.textContent = '历史记录加载失败';
    updatePagination();
  }
}

// ── Agent WebSocket ────────────────────────────────────────────────────────
function initWs() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);

  ws.addEventListener('open', () => { wsReady = true; });

  ws.addEventListener('message', (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }

    const msgSessionId = msg.session_id || msg.data?.session_id || msg.params?.session_id;
    if (msgSessionId && msgSessionId !== AGENT_SESSION_ID) return;

    if (msg.type === 'start') {
      if (streamingEl) streamingEl.querySelector('.cv2-msg-text').textContent = '思考中…';
      return;
    }

    if (msg.type === 'event') {
      if (streamingEl && msg.data?.event === 'tool.call') {
        streamingEl.querySelector('.cv2-msg-text').textContent = `调用工具: ${msg.data.payload?.name || '…'}`;
      }
      return;
    }

    if (msg.type === 'final') {
      finishAgentMessage(msg.output || streamingText || '（无回复）');
      return;
    }

    if (msg.type === 'error') {
      finishAgentMessage(`错误：${msg.message || 'unknown error'}`, true);
      return;
    }
  });

  ws.addEventListener('error', () => setStatus('Agent 连接失败', true));
  ws.addEventListener('close', () => { wsReady = false; });
}

function appendMsg(role, text) {
  const div = document.createElement('div');
  div.className = `cv2-msg cv2-msg--${role}`;
  const span = document.createElement('span');
  span.className = 'cv2-msg-text';
  span.textContent = text;
  div.appendChild(span);
  el.agentMessages.appendChild(div);
  el.agentMessages.scrollTop = el.agentMessages.scrollHeight;
  return div;
}

function finishAgentMessage(output, isErr = false) {
  if (streamingEl) {
    streamingEl.classList.remove('is-streaming');
    streamingEl.querySelector('.cv2-msg-text').textContent = output;

    if (!isErr) {
      const codeMatch = output.match(/```(?:yaml|json)?\n([\s\S]*?)```/);
      if (codeMatch) {
        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'cv2-apply-btn';
        applyBtn.textContent = '应用到编辑器';
        applyBtn.setAttribute('aria-label', '将 agent 建议的代码应用到编辑器');
        const captured = codeMatch[1];
        applyBtn.addEventListener('click', () => {
          el.editor.value = captured;
          dirty = true;
          setStatus('已从 Agent 应用');
          el.editor.focus();
        });
        streamingEl.appendChild(applyBtn);
      }
    }
  }
  streamingText = '';
  streamingEl = null;
  el.agentMessages.scrollTop = el.agentMessages.scrollHeight;
}

function sendAgentMessage() {
  if (TABS.find(tab => tab.id === activeTabId)?.form) return;
  const userText = el.agentInput.value.trim();
  if (!userText) return;
  if (!wsReady) { setStatus('Agent 未连接，请稍候', true); return; }

  el.agentInput.value = '';
  appendMsg('user', userText);

  const tab = TABS.find(t => t.id === activeTabId);
  const contextPrefix = `[当前编辑的 ${tab.label} 文件内容]\n\`\`\`\n${el.editor.value}\n\`\`\`\n\n`;

  streamingText = '';
  streamingEl = appendMsg('agent', '…');
  streamingEl.classList.add('is-streaming');

  ws.send(JSON.stringify({
    type: 'run',
    session_id: AGENT_SESSION_ID,
    input: contextPrefix + userText,
  }));
}

// ── Bootstrap ──────────────────────────────────────────────────────────────
function init() {
  initTheme();
  buildTabs();
  const more = document.querySelector('.cv2-links');
  document.addEventListener('click', e => { if (!more.contains(e.target)) more.open=false; });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && more.open) { more.open=false; more.querySelector('summary').focus(); }
  });
  const requested=location.hash.slice(1);
  switchTab(TABS.find(tab=>tab.id===requested)?.id ?? TABS[0].id);

  window.addEventListener('hashchange',()=>{const tab=TABS.find(item=>item.id===location.hash.slice(1));if(tab&&tab.id!==activeTabId)switchTab(tab.id);});
  el.loadBtn.addEventListener('click', () => switchTab(activeTabId, true));
  el.saveBtn.addEventListener('click', saveTab);
  el.gitRefreshBtn.addEventListener('click', () => { gitPage = 0; loadGitLog(); });
  el.gitPrevBtn.addEventListener('click', () => { if (gitPage > 0) { gitPage--; renderGitPage(); } });
  el.gitNextBtn.addEventListener('click', () => {
    const totalPages = Math.ceil(gitCommitsCache.length / GIT_PAGE_SIZE);
    if (gitPage < totalPages - 1) { gitPage++; renderGitPage(); }
  });
  el.agentSendBtn.addEventListener('click', sendAgentMessage);
  el.agentInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendAgentMessage();
    }
  });

  document.querySelector('.cv2-editor-pane').addEventListener('input', event => {
    if (activeTabId === 'chatgpt-plan' || event.target.closest('[data-transient],input[type=file]')) return;
    dirty = true;
    setStatus('有未保存的修改');
  });
  window.addEventListener('beforeunload', event => {
    if (dirty || saving) { event.preventDefault(); event.returnValue = true; }
  });
}

init();
