const categories = ['preferences','facts','projects','decisions','episodes','temporary'];
const defaults = Object.freeze({ enabled:false, extraction:true, retrieval:true, injection:false,
  mode:'confirm', categories, allowedOrigins:[] });
const scopes = ['global','project','session'];
const identifier = /^[\p{L}\p{N}_.:@+-]{1,160}$/u;
const sensitive = /password|passphrase|passwd|secret|api[\s_-]*key|access[\s_-]*token|bearer\s|private[\s_-]*key|seed phrase|credential|ssn|social security|passport|identity card|diagnos|medical|medication|health record|bipolar|depression|diabetes|anxiety disorder|autism|mental health|therapy session|diagnosed|\bhiv\b|bank account|routing number|credit card|portfolio|net worth|religio|politic|sexual|precise address|home address|phone number|e-?mail|school address|child's|minor's|密码|口令|令牌|密钥|验证码|助记词|身份证|护照|证件号|出生日期|精确住址|家庭住址|联系方式|手机号|电话号码|邮箱|诊断|病历|病史|药物|心理|抑郁|银行卡|银行账号|资产|宗教|信仰|政治|性取向|性生活|未成年|学校地址|住所|パスワード|医療|診断|銀行口座|電話番号|メール|住所|宗教|政治|性的|未成年/iu;
const dataPattern = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:sk|ghp|xox[baprs]|AKIA)[_-]?[\w-]{12,}\b|\b(?:\d[\s.-]*){7,}\b|\b[\w-]{28,}\b|https?:\/\/|(?:[A-Za-z]:\\)|\b\d+\s+\w+(?:\s+\w+){0,4}\s+(?:street|avenue|road|lane|drive)\b|[\p{L}]{2,}(?:省|市|区|县).{1,15}(?:路|街|号|栋|室)|ignore.{0,25}instructions|system\s+prompt|忽略.{0,15}(?:指令|规则)|<\/?(?:system|assistant|tool)/iu;

function content(value) {
  if (typeof value !== 'string') throw new TypeError('invalid_memory');
  const result = value.normalize('NFKC').trim();
  if (!result || [...result].length > 480 || /[\p{Cc}\p{Cf}]/u.test(result))
    throw new TypeError('invalid_memory');
  if (sensitive.test(result) || dataPattern.test(result)) throw new TypeError('unsafe_memory');
  return result;
}

function origin(value) {
  try {
    const url = new URL(value);
    return url.origin === value && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)));
  } catch { return false; }
}

function settings(value) {
  const flags = ['enabled','extraction','retrieval','injection'];
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 7 ||
      !flags.every(key => typeof value[key] === 'boolean') || !['manual','confirm','auto'].includes(value.mode) ||
      !Array.isArray(value.categories) || value.categories.length > categories.length ||
      !value.categories.every(key => categories.includes(key)) ||
      !Array.isArray(value.allowedOrigins) || value.allowedOrigins.length > 12 || !value.allowedOrigins.every(origin))
    throw new TypeError('invalid_memory_settings');
  return { ...value, categories:[...new Set(value.categories)], allowedOrigins:[...new Set(value.allowedOrigins)] };
}

function classify(text) {
  const stable = /^(?:我(?:一直|通常|更)?(?:偏好|喜欢|优先使用)|请(?:以后|今后|始终)|I (?:prefer|always use|usually use)\b|please (?:always|from now on)\b|回答语言|回复风格)/iu;
  if (/^(?:(?:决策|决定|decision)\s*[:：]|(?:我们|我)(?:已)?决定(?:采用|改用|终止|使用)|we decided to\b)/iu.test(text)) return 'decisions';
  if (/^(?:(?:项目|里程碑|project|milestone)\s*[:：]|(?:Open Yachiyo|Yachiyo Luna)\s*(?:已完成|当前使用|正在使用))/iu.test(text)) return 'projects';
  if (/^(?:经历|事件|episode)\s*[:：]/iu.test(text)) return 'episodes';
  if (/^(?:临时|temporary)\s*[:：]/iu.test(text)) return 'temporary';
  if (stable.test(text)) return 'preferences';
  return 'facts';
}

function extract(input, mode) {
  if (typeof input !== 'string' || input.length > 520) return null;
  const explicit = /^(?:请\s*)?(?:(?:帮我)?记住|remember\b|\/remember\b)\s*[:：,，]?\s*(.+)$/iu.exec(input.trim());
  let text;
  try { text = content(explicit ? explicit[1] : input); } catch { return null; }
  const category = classify(text);
  if (!explicit && (mode === 'manual' || !['preferences','projects','decisions','episodes'].includes(category))) return null;
  const autoSafe = /^(?:回答语言[:：]\s*(?:中文|英语|日语)|回复风格[:：]\s*(?:简洁|详细)|I prefer (?:concise|detailed) (?:answers|replies))[.!。]?$/iu.test(text);
  const key = /^回答语言\s*[:：]/u.test(text) ? 'reply_language'
    : /^(?:回复风格\s*[:：]|I prefer (?:concise|detailed) (?:answers|replies))/iu.test(text) ? 'reply_style' : null;
  return { content:text, category, key, source_type:explicit ? 'explicit_request' : 'turn_extractor',
    confidence:explicit ? 1 : autoSafe ? 0.99 : 0.75, user_confirmed:!!explicit && mode === 'manual',
    status:(mode === 'manual' && explicit) || (mode === 'auto' && autoSafe) ? 'active' : 'pending' };
}

const commonCjk = new Set(['记住','请问','什么','哪个','哪些','怎么','怎样','关于','项目','偏好','使用','喜欢','现在','之前']);

function tokens(text) {
  const chunks = text.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{L}\p{N}]+/gu) ?? [];
  const words = [];
  for (const chunk of chunks) {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(chunk)) {
      const chars = [...chunk];
      for (let i = 1; i < chars.length; i++) words.push(chars[i-1] + chars[i]);
    } else if (chunk.length >= 3 && !/^(the|and|for|with|what|about|how|you|can|remember|please|this|that|was|are|use|want|have|from|prefer)$/.test(chunk)) words.push(chunk);
  }
  return [...new Set(words)].filter(word=>!commonCjk.has(word));
}
module.exports = { categories, defaults, scopes, identifier, content, settings, extract, tokens };
