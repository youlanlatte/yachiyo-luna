const test = require('node:test');
const assert = require('node:assert/strict');
const { PersonaContextBuilder } = require('../../../apps/runtime/persona/personaContextBuilder');

test('desktop default loads the bundled Tsukuyomi persona without the spoiler notes',async t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const cwd=process.cwd(),root=fs.mkdtempSync(path.join(os.tmpdir(),'yachiyo-character-'));
  t.after(()=>{process.chdir(cwd);fs.rmSync(root,{recursive:true,force:true});});
  process.chdir(root);
  const cfg={defaults:{profile:'yachiyo',mode:'hybrid',injectEnabled:true,maxContextChars:1500},source:{preferredRoot:'.'},writeback:{enabled:false}};
  const builder=new PersonaContextBuilder({
    configStore:{load:()=>cfg},
    profileStore:{load:()=>({profile:'yachiyo',addressing:{default_user_title:'小月'}})},
    guidanceStore:{shouldPromptForCustomName:()=>false}
  });
  const build=async()=> (await builder.build({sessionId:'test',input:'你好'})).prompt;
  const prompt=await build();
  assert.match(prompt,/月見ヤチヨ/);
  assert.match(prompt,/ツクヨミ/);
  assert.match(prompt,/小月/);
  assert.doesNotMatch(prompt,/剧透|备忘|end-prompt|truncated|时间闭环/);
  fs.writeFileSync('SOUL.md','custom');
  assert.match(await build(),/custom/);
  assert.doesNotMatch(await build(),/月見ヤチヨ/);
  cfg.defaults.injectEnabled=false;
  assert.equal(await build(),'');
});

test('PersonaContextBuilder builds prompt with mode and sources', async () => {
  const builder = new PersonaContextBuilder({
    configStore: { load: () => ({ defaults: { profile: 'yachiyo', mode: 'hybrid', injectEnabled: true, maxContextChars: 1000, sharedAcrossSessions: true }, writeback: { enabled: false } }) },
    profileStore: { load: () => ({ profile: 'yachiyo', addressing: { default_user_title: '主人', custom_name: '', use_custom_first: true }, guidance: { prompt_if_missing_name: true, remind_cooldown_hours: 24 } }) },
    guidanceStore: { shouldPromptForCustomName: () => true, markPrompted: () => ({}) },
    loader: { load: () => ({ soul: 'SOUL', identity: 'ID', user: 'USER', paths: { soulPath: 'SOUL.md', identityPath: 'IDENTITY.md', userPath: 'USER.md' } }) },
    stateStore: { get: () => null, set: () => ({}) },
    memoryStore: { searchEntries: async () => ({ items: [{ content: 'prefers concise style' }] }) }
  });

  const ctx = await builder.build({ sessionId: 's1', input: 'hello' });
  assert.match(ctx.prompt, /Persona Core/);
  assert.match(ctx.prompt, /Address user as: 主人/);
  assert.match(ctx.prompt, /Active persona mode/);
  assert.equal(ctx.guidance.promptedForCustomName, true);
  assert.equal(Array.isArray(ctx.sources), true);
});

test('PersonaContextBuilder shares mode across sessions when sharedAcrossSessions=true', async () => {
  const stateStore = {
    map: new Map(),
    get(k) { return this.map.get(k) || null; },
    set(k, v) { this.map.set(k, v); return v; }
  };

  const builder = new PersonaContextBuilder({
    configStore: {
      load: () => ({
        defaults: { profile: 'yachiyo', mode: 'hybrid', injectEnabled: true, maxContextChars: 1000, sharedAcrossSessions: true },
        source: { preferredRoot: '.', allowWorkspaceOverride: false },
        writeback: { enabled: false }
      })
    },
    profileStore: { load: () => ({ profile: 'yachiyo', addressing: { default_user_title: '主人', custom_name: '', use_custom_first: true }, guidance: { prompt_if_missing_name: true, remind_cooldown_hours: 24 } }) },
    guidanceStore: { shouldPromptForCustomName: () => false, markPrompted: () => ({}) },
    loader: { load: () => ({ soul: 'SOUL', identity: 'ID', user: 'USER', paths: { soulPath: 'SOUL.md', identityPath: 'IDENTITY.md', userPath: 'USER.md' } }) },
    stateStore,
    memoryStore: null
  });

  await builder.build({ sessionId: 's1', input: '请切换理性模式' });
  const second = await builder.build({ sessionId: 's2', input: 'hello again' });
  assert.equal(second.mode, 'rational');
});
