const { randomUUID } = require('node:crypto');
const { fail } = require('./files');

function desktopClient(channel) {
  if (!channel.connected || typeof channel.send!=='function') return null;
  return (payload,signal) => new Promise((resolve,reject)=>{
    const id = randomUUID();
    function finish(error,result) {
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      channel.off('message',message);
      if (error) reject(fail(error));
      else resolve(result);
    }
    function message(event) {
      if (event?.kind==='agent-desktop-result' && event.id===id) finish(event.error,event.result);
    }
    const abort = ()=>finish('desktop_cancelled');
    const timer = setTimeout(()=>finish('desktop_timeout'),5000);
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort',abort,{once:true});
    channel.on('message',message);
    channel.send({ kind:'agent-desktop',id,payload },error=>{ if(error) finish('desktop_unavailable'); });
  });
}
module.exports = { desktopClient };
