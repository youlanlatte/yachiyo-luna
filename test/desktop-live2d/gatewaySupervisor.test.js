const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { GatewaySupervisor } = require('../../apps/desktop-live2d/main/gatewaySupervisor');

test('GatewaySupervisor in external mode only waits for health', async () => {
  let waitCalls = 0;
  let spawnCalled = false;

  const supervisor = new GatewaySupervisor({
    projectRoot: '/tmp/project',
    gatewayUrl: 'http://127.0.0.1:3000',
    gatewayHost: '127.0.0.1',
    gatewayPort: 3000,
    external: true,
    waitForGatewayFn: async () => {
      waitCalls += 1;
    },
    spawnFn: () => {
      spawnCalled = true;
      throw new Error('should not spawn in external mode');
    }
  });

  const summary = await supervisor.start();
  assert.equal(summary.mode, 'external');
  assert.equal(waitCalls, 1);
  assert.equal(spawnCalled, false);
});

test('GatewaySupervisor in embedded mode spawns child and supports stop', async () => {
  const child = new EventEmitter();
  child.pid = 12345;
  child.kill = (signal) => {
    if (signal === 'SIGTERM') {
      setTimeout(() => child.emit('exit', 0, null), 10);
    }
  };

  let spawnCalls = 0;
  const supervisor = new GatewaySupervisor({
    projectRoot: '/tmp/project',
    gatewayUrl: 'http://127.0.0.1:3000',
    gatewayHost: '127.0.0.1',
    gatewayPort: 3000,
    external: false,
    waitForGatewayFn: async () => {},
    spawnFn: () => {
      spawnCalls += 1;
      setImmediate(() => child.emit('message', { kind: 'gateway-ready', port: 3000 }));
      return child;
    }
  });

  const summary = await supervisor.start();
  assert.equal(summary.mode, 'embedded');
  assert.equal(summary.pid, 12345);
  assert.equal(spawnCalls, 1);

  await supervisor.stop();
});

test('GatewaySupervisor asks an IPC-connected child to shut down before using a signal', async () => {
  const child = new EventEmitter();
  child.connected = true;
  child.send = (message) => {
    assert.deepEqual(message, { kind: 'gateway-shutdown' });
    setImmediate(() => child.emit('exit', 0));
  };
  child.kill = () => assert.fail('unexpected signal');
  const supervisor = new GatewaySupervisor({ projectRoot: '/tmp/project' });
  supervisor.child = child;
  await supervisor.stop();
  assert.equal(supervisor.child, null);
});

test('packaged Gateway drains both output pipes and reports an early spawn failure', async () => {
  const child = new EventEmitter();
  const drained=[];
  child.stdout={resume:()=>drained.push('stdout')};
  child.stderr={resume:()=>drained.push('stderr')};
  const supervisor=new GatewaySupervisor({
    projectRoot:'C:/application/resources/app.asar', gatewayUrl:'http://127.0.0.1:3000',
    waitForGatewayFn:()=>new Promise(()=>{}),
    spawnFn:(_exec,_args,options)=>{
      assert.equal(options.shell,false);
      setImmediate(()=>child.emit('error',new Error('fixture spawn failed')));
      return child;
    }
  });
  await assert.rejects(supervisor.start(),/Gateway child process failed/);
  assert.deepEqual(drained,['stdout','stderr']);
  assert.equal(supervisor.child,null);
});

test('embedded Gateway rejects an occupied port even when another process answers health', async () => {
  const child = new EventEmitter();
  child.pid = 12345;
  child.kill = () => child.emit('exit', 1);
  const supervisor = new GatewaySupervisor({
    projectRoot: '/tmp/project',
    gatewayUrl: 'http://127.0.0.1:3000',
    gatewayHost: '127.0.0.1',
    gatewayPort: 3000,
    waitForGatewayFn: async () => {},
    spawnFn: () => {
      setImmediate(() => child.emit('message', { kind: 'gateway-start-error', code: 'EADDRINUSE' }));
      return child;
    }
  });
  await assert.rejects(supervisor.start(), { code: 'EADDRINUSE' });
  assert.equal(supervisor.child, null);
});
