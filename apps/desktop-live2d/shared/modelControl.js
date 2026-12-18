const defaults = Object.freeze({ enabled: false, motion: true, expression: true, autonomous: false, cooldownMs: 2000 });
const kinds = Object.freeze({
  live2d_list_actions: 'catalog',
  live2d_play_motion: 'motion',
  live2d_set_expression: 'expression',
  live2d_reset_expression: 'expression',
  live2d_set_mood: 'mood'
});

function validControl(value) {
  return value && Object.keys(value).length === Object.keys(defaults).length &&
    ['enabled', 'motion', 'expression', 'autonomous'].every(key => typeof value[key] === 'boolean') &&
    Number.isInteger(value.cooldownMs) && value.cooldownMs >= 0 && value.cooldownMs <= 60000;
}

function readDesktopConfig() {
  const fs = require('node:fs');
  const path = require('node:path');
  const { getRuntimePaths } = require('../../runtime/skills/runtimePaths');
  const { parseJsonWithComments } = require('../main/config');
  const file = process.env.DESKTOP_LIVE2D_CONFIG_PATH || path.join(getRuntimePaths().configDir, 'desktop-live2d.json');
  try {
    return parseJsonWithComments(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}
function readControl() {
  const config = readDesktopConfig()?.modelControl;
  return validControl(config) ? config : defaults;
}

function explicitRequest(input) {
  // A deterministic user instruction supplies priority. Model arguments cannot raise it.
  return /^(?:\/live2d(?:\s|$)|(?:请|麻烦)?(?:八千代[，, ]*)?(?:给我)?(?:打个招呼|挥挥?手|换个表情|切换表情|播放动作|重置表情)|(?:please )?(?:wave|greet me|change (?:your |the )?expression|play (?:a |the )?motion|reset (?:your |the )?expression)\b)/iu.test(String(input ?? '').trim());
}

function allowed(name, control, explicit) {
  const kind = kinds[name];
  if (kind === 'mood') {
    const behavior = require('./behaviorConfig');
    return behavior.moodEnabled(behavior.readBehavior());
  }
  return !!kind && control.enabled && (explicit || control.autonomous) &&
    (kind === 'catalog' ? control.motion || control.expression : control[kind]);
}
module.exports = { defaults, kinds, validControl, readControl, readDesktopConfig, explicitRequest, allowed };
