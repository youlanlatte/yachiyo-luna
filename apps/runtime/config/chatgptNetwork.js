const { randomUUID } = require('node:crypto');

// Ask the desktop which network route it uses. Only the destination identifier
// crosses IPC, never the OAuth request, headers, login code or model input.
const destinations = new Map([
  ['identity','https://auth.openai.com/'],
  ['api','https://api.openai.com/']
]);

async function resolveDesktopRoute(target, session) {
  if (!destinations.has(target)) throw Error('chatgpt_proxy_error');
  const routes = await session.resolveProxy(destinations.get(target));
  const first = routes.split(';')[0].trim();
  if (first === 'DIRECT') return null;
  const match = /^(PROXY|HTTPS) ([a-z0-9._-]+|\[[0-9a-f:]+\]):(\d{1,5})$/i.exec(first);
  if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) throw Error('chatgpt_proxy_error');
  return (match[1].toUpperCase()==='HTTPS'?'https':'http')+'://'+match[2]+':'+match[3];
}

function desktopRoute(channel, target, signal) {
  return new Promise((resolve,reject)=>{
    const id = randomUUID();
    const cancel = () => finish(true);
    const timer = setTimeout(cancel,5000);
    function finish(error, value) {
      clearTimeout(timer);
      channel.off('message',receive);
      signal?.removeEventListener('abort',cancel);
      if (error) reject(Error('chatgpt_proxy_error'));
      else resolve(value);
    }
    function receive(message) {
      if (message?.kind==='chatgpt-route-result' && message.id===id) finish(message.error,message.route);
    }
    if (signal?.aborted || !channel.connected) return cancel();
    signal?.addEventListener('abort',cancel,{once:true});
    channel.on('message',receive);
    try { channel.send({kind:'chatgpt-route',target,id},error=>{if(error) cancel();}); }
    catch { cancel(); }
  });
}

function createChatGptFetch(channel, fetcher=fetch) {
  const agents = new Map();
  return async (url, options={}) => {
    const parsed = new URL(url);
    const target = [...destinations].find(([,base])=>parsed.origin+'/'===base)?.[0];
    if (!target || parsed.username || parsed.password) throw Error('chatgpt_invalid_endpoint');
    const route = await desktopRoute(channel,target,options.signal);
    const prior = agents.get(target);
    if (prior && prior.route!==route) {
      agents.delete(target);
      void prior.agent.close().catch(()=>{});
    }
    if (route && !agents.has(target)) {
      const { ProxyAgent } = require('undici');
      agents.set(target,{route,agent:new ProxyAgent(route)});
    }
    return fetcher(url,{...options,redirect:'error',dispatcher:agents.get(target)?.agent});
  };
}

module.exports = {createChatGptFetch,resolveDesktopRoute};
