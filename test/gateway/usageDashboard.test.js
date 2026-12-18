const test = require('node:test');
const assert = require('node:assert/strict');
const { countdown, chartPoints, tokenOverview, queryRange, quotaMessage, utc, local, percent } =
  require('../../apps/gateway/public/usage');

test('overview separates logical requests and logged records and counts known sessions by source', () => {
  const rows = [
    { input_tokens: 400, input_tokens_samples: 2, output_tokens: 0, api_attempts: 2, logical_requests: 1, codex_usage_records: 0 },
    { input_tokens: null, api_attempts: 0, logical_requests: 0, codex_usage_records: 1, incomplete_usage_records: 1 }
  ];
  const sessions = [{ source: 'codex', session_id: 'same' }, { source: 'open_yachiyo', session_id: 'same' },
    { source: 'open_yachiyo', session_id: null }];
  const all = tokenOverview(rows, sessions, '');
  assert.equal(all.cards[0][2], '部分记录');
  assert.equal(all.cards[1][1], '0');
  assert.equal(all.cards[3][1], '未知');
  assert.equal(all.cards[5][1], '1');
  assert.equal(all.cards[6][1], '2');
  assert.equal(all.codexRecords, 1);
  assert.equal(all.incomplete, 1);
  assert.equal(tokenOverview(rows.slice(1), sessions.slice(0, 1), 'codex').cards[5][1], '未知');
  assert.equal(tokenOverview([], [], 'open_yachiyo').cards[0][1], '未知');
});

test('history chart uses only observed values, preserving zero and independent buckets', () => {
  const rows = [{ time: 1, used: 0, id: 'a' }, { time: 2, used: null, id: 'a' },
    { time: 3, used: 40, id: 'b' }, { time: NaN, used: 5, id: 'b' }];
  assert.deepEqual(chartPoints(rows, row => row.time, row => row.used, row => row.id),
    [{ x: 1, y: 0, name: 'a' }, { x: 3, y: 40, name: 'b' }]);
});

test('time values retain UTC, provide local formatting, and expire without implying quota recovery', () => {
  const now = Date.parse('2026-12-08T00:00:00Z');
  assert.deepEqual(queryRange(1, now), { from: now - 86400000, to: now + 1 });
  assert.equal(utc('2026-12-08T08:00:00+08:00'), '2026-12-08 00:00:00 UTC');
  assert.equal(local('2026-12-08T08:00:00+08:00'), local(now));
  assert.equal(countdown('2026-12-08T08:01:00+08:00', now), '1 分钟');
  assert.equal(countdown(now, now), '已到重置时间');
  assert.equal(countdown(null, now), '未知');
  assert.equal(percent(null), '未知');
  assert.equal(percent(0), '0%');
});

test('all quota states are distinct and upstream error text is not rendered', () => {
  const messages = ['available', 'unavailable', 'stale', 'unsupported_auth', 'error'].map(status => quotaMessage({
    status, reason: 'sensitive accidentally forwarded HTTP error'
  }));
  assert.equal(new Set(messages).size, 5);
  for (const message of messages) assert.doesNotMatch(message, /sensitive/);
  assert.match(quotaMessage({ status: 'stale', reason: 'timeout' }), /数据已过时.*连接超时/);
  assert.match(quotaMessage({ status: 'unsupported_auth' }), /认证类型不支持/);
});

test('Claude Code dashboard distinguishes local responses and displays cache creation', () => {
  const rows = [{ claude_code_usage_records: 2, api_attempts: 0, logical_requests: 0,
    cache_write_tokens: 20, input_tokens: 170, input_tokens_samples: 1 }];
  const claude = tokenOverview(rows, [{ source: 'claude_code', session_id: 'a' }], 'claude_code');
  assert.deepEqual(claude.cards.find(card => card[0] === '总请求数'), ['总请求数', '2', '已识别的响应']);
  assert.equal(claude.cards.find(card => card[0] === '缓存写入 Token')[1], '20');
  assert.equal(claude.cards[0][2], '部分记录');
  assert.equal(claude.attempts, 0);
});

test('Gemini CLI contributes samples and sessions without inferring request counts', () => {
  const rows = [{ gemini_cli_usage_records: 2, logical_requests: 0, api_attempts: 0, input_tokens: 105, input_tokens_samples: 1 }];
  const overview = tokenOverview(rows, [{ source: 'gemini_cli', session_id: 'a' }], 'gemini_cli');
  assert.equal(overview.geminiRecords, 2);
  assert.equal(overview.cards[0][2], '部分记录');
  assert.deepEqual(overview.cards.find(card => card[0] === '总请求数'), ['总请求数', '未知', '日志记录无法推断请求数']);
});

test('cost currency uses an explicit exchange rate and preserves unknown amounts', () => {
  const { displayMoney } = require('../../apps/gateway/public/usage');
  assert.equal(displayMoney(null, 'USD', 1), '未知');
  assert.equal(displayMoney(1.25, 'CNY', null), '未知');
  const expected = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'CNY', maximumFractionDigits: 8 });
  assert.equal(displayMoney(1.25, 'CNY', 7), expected.format(8.75));
});
