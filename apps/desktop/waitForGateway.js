const http = require('node:http');
const https = require('node:https');

const { setTimeout: sleep } = require('node:timers/promises');

function toHealthUrl(baseUrl) {
  const normalized = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return new URL('health', normalized);
}

async function probeGatewayHealth(healthUrl, requestTimeoutMs, signal) {
  const client = healthUrl.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    const req = client.request(
      healthUrl,
      { method: 'GET', timeout: requestTimeoutMs, signal },
      (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 300);
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });

    req.on('error', () => resolve(false));
    req.end();
  });
}

async function waitForGateway(
  baseUrl,
  { timeoutMs = 15000, pollIntervalMs = 300, requestTimeoutMs = 1000, signal } = {}
) {
  const healthUrl = toHealthUrl(baseUrl);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const healthy = await probeGatewayHealth(healthUrl, requestTimeoutMs, signal);
    if (healthy) return;
    await sleep(pollIntervalMs, undefined, { signal });
  }

  throw new Error(`Gateway did not become healthy in ${timeoutMs}ms (${healthUrl.href})`);
}

module.exports = { waitForGateway, probeGatewayHealth };
