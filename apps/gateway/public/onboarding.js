const THEME_KEY = 'yachiyo_theme_v1';

const el = {
  step1: document.getElementById('step1'),
  step3: document.getElementById('step3'),
  stepMark1: document.getElementById('stepMark1'),
  stepMark3: document.getElementById('stepMark3'),
  statusText: document.getElementById('statusText'),
  llmKey: document.getElementById('llmKey'),
  llmDisplayName: document.getElementById('llmDisplayName'),
  llmBaseUrl: document.getElementById('llmBaseUrl'),
  llmModel: document.getElementById('llmModel'),
  llmApiKey: document.getElementById('llmApiKey'),
  llmTimeoutMs: document.getElementById('llmTimeoutMs'),
  saveProviderBtn: document.getElementById('saveProviderBtn'),
  prefPersonaMode: document.getElementById('prefPersonaMode'),
  prefMaxContextChars: document.getElementById('prefMaxContextChars'),
  prefSkillsWorkspace: document.getElementById('prefSkillsWorkspace'),
  prefSkillsGlobal: document.getElementById('prefSkillsGlobal'),
  savePrefsBtn: document.getElementById('savePrefsBtn'),
  backToStep2Btn: document.getElementById('backToStep2Btn'),
  completeBtn: document.getElementById('completeBtn'),
  skipBtn: document.getElementById('skipBtn')
};

const state = {
  forceOpen: new URLSearchParams(window.location.search).get('force') === '1'
};

function applyTheme(pref) {
  const resolved = pref === 'auto'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : pref;
  document.documentElement.setAttribute('data-theme', resolved);
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  const preferred = saved || 'auto';
  applyTheme(preferred);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    const current = localStorage.getItem(THEME_KEY) || 'auto';
    if (current === 'auto') applyTheme('auto');
  });
}

function setStatus(text, isError = false) {
  el.statusText.textContent = text;
  el.statusText.style.color = isError ? '#ff7a9f' : 'var(--muted)';
}

function switchStep(step) {
  const s1 = step === 1;
  const s3 = step === 3;

  el.step1.classList.toggle('hidden', !s1);
  el.step3.classList.toggle('hidden', !s3);
  el.stepMark1.classList.toggle('active', s1);
  el.stepMark3.classList.toggle('active', s3);
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!data.ok) {
    const error = new Error(data.error || `HTTP ${res.status}`);
    error.code = data.code || 'UNKNOWN';
    throw error;
  }
  return data;
}

async function saveProvider() {
  setStatus('正在保存 LLM provider...');
  try {
    await fetchJson('/api/onboarding/provider/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: {
          key: el.llmKey.value.trim(),
          display_name: el.llmDisplayName.value.trim(),
          base_url: el.llmBaseUrl.value.trim(),
          model: el.llmModel.value.trim(),
          api_key: el.llmApiKey.value.trim(),
          timeout_ms: Number(el.llmTimeoutMs.value) || 20000
        },
        active_provider: el.llmKey.value.trim()
      })
    });
    setStatus('LLM provider 已保存');
    switchStep(3);
  } catch (err) {
    setStatus(`[${err.code || 'ERROR'}] ${err.message}`, true);
  }
}

async function savePreferences() {
  setStatus('正在保存偏好...');
  try {
    await fetchJson('/api/onboarding/preferences/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        persona_defaults: {
          mode: el.prefPersonaMode.value,
          max_context_chars: Number(el.prefMaxContextChars.value) || 1500
        },
        skills: {
          workspace: el.prefSkillsWorkspace.checked,
          global: el.prefSkillsGlobal.checked
        }
      })
    });
    setStatus('偏好已保存');
  } catch (err) {
    setStatus(`[${err.code || 'ERROR'}] ${err.message}`, true);
  }
}

async function completeOnboarding() {
  setStatus('正在完成 onboarding...');
  try {
    await fetchJson('/api/onboarding/complete', { method: 'POST' });
    setStatus('配置完成，正在进入主界面...');
    setTimeout(() => {
      window.location.href = '/';
    }, 500);
  } catch (err) {
    setStatus(`[${err.code || 'ERROR'}] ${err.message}`, true);
  }
}

async function skipOnboarding() {
  setStatus('正在跳过配置...');
  try {
    await fetchJson('/api/onboarding/skip', { method: 'POST' });
    setStatus('已跳过 onboarding，稍后可重新打开。');
    setTimeout(() => {
      window.location.href = '/';
    }, 500);
  } catch (err) {
    setStatus(`[${err.code || 'ERROR'}] ${err.message}`, true);
  }
}

async function init() {
  initTheme();

  try {
    const stateResp = await fetchJson('/api/onboarding/state');
    if (stateResp?.data?.done && !state.forceOpen) {
      window.location.href = '/';
      return;
    }
    if (stateResp?.data?.done && state.forceOpen) {
      setStatus(stateResp?.data?.skipped
        ? '当前 onboarding 已跳过，可在此重新补充配置。'
        : '当前 onboarding 已完成，可在此重新修改配置。');
    }
    const lastStep = String(stateResp?.data?.last_step || 'provider');
    if (lastStep === 'voice') switchStep(3);
    if (lastStep === 'preferences' || lastStep === 'complete') switchStep(3);
  } catch {
    // keep default step
  }

  el.saveProviderBtn.addEventListener('click', saveProvider);
  el.backToStep2Btn.addEventListener('click', () => switchStep(1));
  el.savePrefsBtn.addEventListener('click', savePreferences);
  el.completeBtn.addEventListener('click', completeOnboarding);
  el.skipBtn.addEventListener('click', skipOnboarding);
  await window.ConfigSettings.open('plan',fetchJson,setStatus,()=>switchStep(3));
}

void init();
