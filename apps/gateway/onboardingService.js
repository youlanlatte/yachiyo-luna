const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const YAML = require('yaml');

const { getRuntimePaths } = require('../runtime/skills/runtimePaths');
class OnboardingError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const ONBOARDING_STATE_VERSION = 1;
const DEFAULT_LLM_PROVIDER_TYPE = 'openai_compatible';
const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_LLM_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseBoolean(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (value === undefined || value === null) return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') return false;
  return fallback;
}

function parsePositiveNumber(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function getOnboardingStatePath() {
  return path.join(getRuntimePaths().dataDir, 'onboarding-state.json');
}

async function readOnboardingState() {
  const statePath = getOnboardingStatePath();
  if (!fs.existsSync(statePath)) {
    return {
      done: false,
      skipped: false,
      version: ONBOARDING_STATE_VERSION,
      completed_at: null,
      last_step: 'provider'
    };
  }
  try {
    const raw = await fsp.readFile(statePath, 'utf8');
    const parsed = JSON.parse(raw || '{}');
    return {
      done: Boolean(parsed.done),
      skipped: Boolean(parsed.skipped),
      version: Number(parsed.version) || ONBOARDING_STATE_VERSION,
      completed_at: parsed.completed_at || null,
      last_step: String(parsed.last_step || 'provider')
    };
  } catch {
    return {
      done: false,
      skipped: false,
      version: ONBOARDING_STATE_VERSION,
      completed_at: null,
      last_step: 'provider'
    };
  }
}

async function writeOnboardingState(nextState) {
  const statePath = getOnboardingStatePath();
  await fsp.mkdir(path.dirname(statePath), { recursive: true });
  await fsp.writeFile(statePath, JSON.stringify(nextState, null, 2), 'utf8');
  return nextState;
}

async function markOnboardingStep(step) {
  const prev = await readOnboardingState();
  const next = {
    ...prev,
    version: ONBOARDING_STATE_VERSION,
    done: false,
    skipped: false,
    completed_at: null,
    last_step: String(step || prev.last_step || 'provider')
  };
  return writeOnboardingState(next);
}

async function markOnboardingCompleted(options = {}) {
  const skipped = parseBoolean(options.skipped, false);
  const prev = await readOnboardingState();
  const next = {
    ...prev,
    version: ONBOARDING_STATE_VERSION,
    done: true,
    skipped,
    completed_at: new Date().toISOString(),
    last_step: 'complete'
  };
  return writeOnboardingState(next);
}

function buildLlmProviderPayload(providerInput = {}) {
  const key = String(providerInput.key || providerInput.provider_key || 'qwen35_plus').trim();
  if (!key) {
    throw new OnboardingError('ONBOARDING_CONFIG_SAVE_FAILED', 'provider key is required');
  }
  const apiKey = String(providerInput.api_key || '').trim();
  const apiKeyEnv = String(providerInput.api_key_env || '').trim();
  if (!apiKey && !apiKeyEnv) {
    throw new OnboardingError('ONBOARDING_CONFIG_SAVE_FAILED', 'api_key or api_key_env is required');
  }
  return {
    key,
    config: {
      type: DEFAULT_LLM_PROVIDER_TYPE,
      display_name: String(providerInput.display_name || key).trim() || key,
      base_url: String(providerInput.base_url || DEFAULT_LLM_BASE_URL).trim() || DEFAULT_LLM_BASE_URL,
      model: String(providerInput.model || 'qwen3.5-plus').trim() || 'qwen3.5-plus',
      timeout_ms: Math.round(parsePositiveNumber(providerInput.timeout_ms, DEFAULT_TIMEOUT_MS)),
      ...(apiKey ? { api_key: apiKey } : {}),
      ...(apiKeyEnv ? { api_key_env: apiKeyEnv } : {})
    }
  };
}

async function saveLlmProvider({ providerStore, providerInput, activeProvider }) {
  const payload = buildLlmProviderPayload(providerInput);
  const expected = providerStore.loadRawYaml();
  const current = providerStore.load();
  const next = {
    ...current,
    providers: {
      ...(current.providers || {}),
      [payload.key]: payload.config
    },
    active_provider: String(activeProvider || payload.key).trim() || payload.key
  };
  await providerStore.saveSecure(next, providerStore.credentialCodec, expected);
  return providerStore.load();
}

function mergePersonaRaw(rawYaml, personaInput = {}) {
  const parsed = YAML.parse(String(rawYaml || '')) || {};
  if (!isPlainObject(parsed)) {
    throw new OnboardingError('ONBOARDING_CONFIG_SAVE_FAILED', 'persona.yaml root must be object');
  }
  const defaults = isPlainObject(parsed.defaults) ? parsed.defaults : {};
  const next = {
    ...parsed,
    defaults: {
      ...defaults,
      ...(personaInput.mode ? { mode: String(personaInput.mode).trim() } : {}),
      ...(personaInput.inject_enabled !== undefined ? { injectEnabled: parseBoolean(personaInput.inject_enabled, true) } : {}),
      ...(personaInput.max_context_chars !== undefined
        ? { maxContextChars: Math.round(parsePositiveNumber(personaInput.max_context_chars, defaults.maxContextChars || 1500)) }
        : {}),
      ...(personaInput.shared_across_sessions !== undefined
        ? { sharedAcrossSessions: parseBoolean(personaInput.shared_across_sessions, true) }
        : {})
    }
  };
  return YAML.stringify(next);
}

function mergeSkillsRaw(rawYaml, skillsInput = {}) {
  const parsed = YAML.parse(String(rawYaml || '')) || {};
  if (!isPlainObject(parsed)) {
    throw new OnboardingError('ONBOARDING_CONFIG_SAVE_FAILED', 'skills.yaml root must be object');
  }
  const load = isPlainObject(parsed.load) ? parsed.load : {};
  const trigger = isPlainObject(parsed.trigger) ? parsed.trigger : {};
  const next = {
    ...parsed,
    load: {
      ...load,
      ...(skillsInput.workspace !== undefined ? { workspace: parseBoolean(skillsInput.workspace, true) } : {}),
      ...(skillsInput.global !== undefined ? { global: parseBoolean(skillsInput.global, true) } : {})
    },
    trigger: {
      ...trigger,
      ...(skillsInput.max_selected_per_turn !== undefined
        ? { maxSelectedPerTurn: Math.round(parsePositiveNumber(skillsInput.max_selected_per_turn, trigger.maxSelectedPerTurn || 2)) }
        : {})
    }
  };
  return YAML.stringify(next);
}

function saveOnboardingPreferences({
  personaConfigStore,
  skillConfigStore,
  input = {}
}) {
  if (isPlainObject(input.persona_defaults)) {
    const rawPersona = personaConfigStore.loadRawYaml();
    const nextPersona = mergePersonaRaw(rawPersona, input.persona_defaults);
    personaConfigStore.saveRawYaml(nextPersona);
  }

  if (isPlainObject(input.skills)) {
    const rawSkills = skillConfigStore.loadRawYaml();
    const nextSkills = mergeSkillsRaw(rawSkills, input.skills);
    skillConfigStore.saveRawYaml(nextSkills);
  }

}

module.exports = {
  OnboardingError,
  DEFAULT_LLM_BASE_URL,
  readOnboardingState,
  markOnboardingStep,
  markOnboardingCompleted,
  saveLlmProvider,
  saveOnboardingPreferences
};
