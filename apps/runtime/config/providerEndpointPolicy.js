const { listPresets } = require('./providerRegistry');

const official = new Set(listPresets().flatMap(preset => Object.values(preset.endpoints)));
for (const host of ['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com']) {
  official.add('https://' + host + '/api/v1');
}

function authorizedBaseUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('invalid_base_url'); }
  if (typeof raw !== 'string' || /[\\\s?#]/.test(raw) || url.username || url.password) throw new Error('invalid_base_url');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) throw new Error('invalid_base_url');
  const allowed = (process.env.YACHIYO_PROVIDER_ALLOWED_ORIGINS || '').split(',').map(value => value.trim());
  const base = url.href.replace(/\/$/, '');
  if (!official.has(base) && !allowed.includes(url.origin)) throw new Error('base_url_not_authorized');
  return base;
}

module.exports = { authorizedBaseUrl };
