const path = require('node:path');
const { createSafeStorageCodec } = require('../../runtime/config/providerCredentials');
const { spawn } = require('node:child_process');

const { waitForGateway } = require('../../desktop/waitForGateway');

class GatewaySupervisor {
  constructor({
    projectRoot,
    gatewayUrl,
    gatewayHost,
    gatewayPort,
    external,
    waitForGatewayFn = waitForGateway,
    spawnFn = spawn
  }) {
    this.projectRoot = projectRoot;
    this.gatewayEntry = path.join(projectRoot, 'apps', 'gateway', 'server.js');
    this.gatewayUrl = gatewayUrl;
    this.gatewayHost = gatewayHost;
    this.gatewayPort = gatewayPort;
    this.external = external;
    this.waitForGatewayFn = waitForGatewayFn;
    this.spawnFn = spawnFn;
    this.child = null;
  }

  async start() {
    if (this.external) {
      await this.waitForGatewayFn(this.gatewayUrl, { timeoutMs: 30000 });
      return { mode: 'external', gatewayUrl: this.gatewayUrl };
    }

    const packagedProjectRoot = String(this.projectRoot || '').toLowerCase().includes('.asar');
    const gatewayCwd = packagedProjectRoot ? path.dirname(process.execPath) : this.projectRoot;

    this.child = this.spawnFn(process.execPath, [this.gatewayEntry], {
      cwd: gatewayCwd,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        HOST: this.gatewayHost,
        PORT: String(this.gatewayPort)
      },
      stdio: [...(packagedProjectRoot ? ['pipe', 'pipe', 'pipe'] : ['inherit', 'inherit', 'inherit']), 'ipc'],
      windowsHide: true,
      shell: false
    });

    const child = this.child;
    // In packaged builds these streams have no console reader. Drain both pipes.
    child.stdout?.resume();
    child.stderr?.resume();
    const startup = new AbortController();
    let signalReady;
    let signalFailure;
    let exited = false;
    const ready = new Promise(resolve => { signalReady = resolve; });
    const failed = new Promise((_, reject) => { signalFailure = reject; });
    child.on('error', cause => signalFailure(new Error('Gateway child process failed', { cause })));
    child.once('exit', (code, signal) => {
      exited = true;
      signalFailure(new Error('Gateway exited before it was ready (code '+code+', signal '+signal+')'));
    });
    const timer = setTimeout(() => signalFailure(new Error('Gateway did not report its listening port')), 30000);
    child.on('message', async message => {
      if (message?.kind === 'gateway-ready' && message.port === this.gatewayPort) {
        signalReady();
        return;
      }
      if (message?.kind === 'gateway-start-error') {
        const code = ['EADDRINUSE', 'EACCES', 'EADDRNOTAVAIL'].includes(message.code) ? message.code : 'listen_failed';
        signalFailure(Object.assign(new Error('Gateway could not listen on '+this.gatewayHost+':'+this.gatewayPort+' ('+code+')'), { code }));
        return;
      }
      if (message?.kind==='chatgpt-route' && typeof message.id==='string') {
        const reply = {kind:'chatgpt-route-result',id:message.id};
        try {
          const {resolveDesktopRoute} = require('../../runtime/config/chatgptNetwork');
          reply.route = await resolveDesktopRoute(message.target,require('electron').session.defaultSession);
        } catch { reply.error = true; }
        if (child.connected && this.child===child) child.send(reply,()=>{});
        return;
      }
      if (message?.kind==='agent-desktop' && typeof message.id==='string') {
        const reply = { kind:'agent-desktop-result',id:message.id };
        try {
          reply.result = await require('./agentDesktop').openAgentTarget(message.payload,require('electron').shell);
        } catch(error) { reply.error = /^[a-z_]+$/.test(error?.code ?? '') ? error.code : 'desktop_open_failed'; }
        if (child.connected && this.child===child) child.send(reply,()=>{});
        return;
      }
      if (message?.kind !== 'provider-credential' || !['encrypt', 'decrypt'].includes(message.operation) ||
          typeof message.value !== 'string') return;
      const reply = { kind: 'provider-credential-result', id: message.id };
      try {
        const codec = createSafeStorageCodec(require('electron').safeStorage);
        reply.result = codec[message.operation](message.value);
      }
      catch (error) { reply.error = error.message; }
      if (child.connected) child.send(reply, () => {});
    });

    try {
      const healthy = this.waitForGatewayFn(this.gatewayUrl, { timeoutMs: 30000, signal: startup.signal });
      await Promise.race([Promise.all([healthy, ready]), failed]);
      return { mode: 'embedded', gatewayUrl: this.gatewayUrl, pid: child.pid };
    } catch (error) {
      if ((exited || !child.pid) && this.child===child) this.child=null;
      else await this.stop();
      throw error;
    } finally {
      clearTimeout(timer);
      startup.abort();
    }
  }

  async stop() {
    if (!this.child) return;
    const child=this.child;
    if (child.exitCode!=null || child.signalCode!=null) {
      this.child=null;
      return;
    }

    await new Promise((resolve) => {
      let done = false;
      let killTimer;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        resolve();
      };

      child.once('exit', finish);
      if (child.connected) {
        child.send({ kind: 'gateway-shutdown' }, error => {
          if (error && !done) child.kill('SIGTERM');
        });
      } else child.kill('SIGTERM');
      if (done) return;
      killTimer = setTimeout(() => {
        if (done) return;
        child.kill('SIGKILL');
        finish();
      }, 2000);
    });

    if (this.child===child) this.child = null;
  }
}

module.exports = { GatewaySupervisor };
