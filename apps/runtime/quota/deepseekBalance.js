const { resolveProvider } = require('../config/providerRegistry');
const { resolveCredential } = require('../config/providerCredentials');

const endpoint = 'https://api.deepseek.com';
function connections(manager) {
  const {providers} = manager.getConfig();
  return Object.entries(providers).filter(([,entry]) => {
    const p = resolveProvider(entry);
    return p.type === 'openai_compatible' && !p.auth_mode &&
      (!p.preset || p.preset === 'deepseek') &&
      [endpoint,endpoint+'/v1'].includes(p.base_url?.replace(/\/$/,''));
  });
}

async function readBalance(manager, name, signal, fetcher = fetch) {
  const pair = connections(manager).find(([id]) => name === id);
  if (!pair) return {error:'invalid_connection'};
  let key;
  try { key = await resolveCredential(name, resolveProvider(pair[1]), manager.credentialCodec); }
  catch { return {error:'credential_unavailable'}; }
  if (!key) return {error:'missing_key'};
  const amount = value => typeof value === 'string' && /^-?\d{1,24}(?:\.\d{1,16})?$/.test(value) ? value : null;
  try {
    const response = await fetcher(endpoint+'/user/balance', {
      headers:{Authorization:'Bearer '+key}, redirect:'error', cache:'no-store',
      signal:AbortSignal.any([signal, AbortSignal.timeout(10000)])
    });
    if (!response.ok) {
      if ([401,403].includes(response.status)) return {error:'invalid_key'};
      return {error:response.status===429 ? 'rate_limited' : 'unavailable'};
    }
    const body = await response.json();
    if (!Array.isArray(body?.balance_infos)) return {error:'unavailable'};
    const balances = body.balance_infos.filter(row=>['CNY','USD'].includes(row?.currency)).map(row=>({
      currency:row.currency, total:amount(row.total_balance), granted:amount(row.granted_balance),
      toppedUp:amount(row.topped_up_balance)
    }));
    if (!balances.length) return {error:'unavailable'};
    return {balances, available:typeof body.is_available==='boolean' ? body.is_available : null, checkedAt:Date.now()};
  } catch (error) {
    return {error:error.name==='TimeoutError' ? 'timeout' : 'unavailable'};
  }
}

module.exports = { connections, readBalance };
