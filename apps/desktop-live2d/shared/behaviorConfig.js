const moods = ['neutral','happy','curious','surprised','concerned','thinking','focused','shy','sleepy'];
const defaults = Object.freeze({ enabled:false, emotion:false, llmMood:false, motions:false, expressions:false, idle:false,
  motionCooldownMs:30000, expressionCooldownMs:5000, idleIntervalMs:60000, idleCooldownMs:30000, models:{} });
const switches = ['enabled','emotion','llmMood','motions','expressions','idle'];
const limits = { motionCooldownMs:1000, expressionCooldownMs:1000, idleIntervalMs:1000, idleCooldownMs:1000 };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const label = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[/\\:\x00-\x1f]/.test(value);

function valid(value) {
  return object(value) && Object.keys(value).every(key => Object.hasOwn(defaults,key)) &&
    switches.every(key => typeof value[key] === 'boolean') &&
    Object.entries(limits).every(([key,min]) => Number.isInteger(value[key]) && value[key]>=min && value[key]<=3600000) &&
    object(value.models) && Object.keys(value.models).length <= 32 &&
    Object.entries(value.models).every(([name,map]) => label(name) && object(map) &&
      Object.entries(map).every(([mood,rows]) => (moods.includes(mood) || mood === 'idle') && Array.isArray(rows) && rows.length <= 16 &&
        rows.every(row => object(row) && Object.keys(row).length > 0 && Object.entries(row).every(([key,v]) =>
          ['motion','group','expression'].includes(key) && label(v)))));
}
function readBehavior() {
  const { readDesktopConfig } = require('./modelControl');
  const value = readDesktopConfig()?.behavior;
  return valid(value) ? value : defaults;
}
const moodEnabled = value => value.enabled && value.emotion && value.llmMood && (value.motions || value.expressions);
module.exports = { moods, defaults, switches, limits, valid, readBehavior, moodEnabled };
