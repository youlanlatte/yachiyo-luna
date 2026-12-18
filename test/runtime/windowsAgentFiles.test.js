const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const files=require('../../apps/runtime/agent/files');

test('Windows Agent resolves Unicode and case, rejects reserved paths and reparse points, and preserves a locked file',
  {skip:process.platform!=='win32'},async t=>{
    const temporary=await fs.mkdtemp(path.join(os.homedir(),'Documents','yachiyo-win-files-'));
    // The unique fixture directory contains no user files.
    t.after(()=>fs.rm(temporary,{recursive:true,force:true}));
    const rootPath=await fs.mkdir(path.join(temporary,'scope')).then(()=>path.join(temporary,'scope'));
    const outside=await fs.mkdir(path.join(temporary,'outside')).then(()=>path.join(temporary,'outside'));
    const root=await files.rootScope(rootPath);
    await fs.writeFile(path.join(rootPath,'研修.TXT'),'isolated original');
    await fs.writeFile(path.join(outside,'report.txt'),'separate fixture');
    assert.equal((await files.read(root,'研修.txt')).text,'isolated original');
    await fs.symlink(outside,path.join(rootPath,'junction'),'junction');
    await assert.rejects(files.read(root,'junction/report.txt'),/path_forbidden/);
    for(const input of ['../outside/report.txt','C:/temp/example.txt','D:/temp/example.txt',
      '//server/share/example.txt','report.txt:stream','CON.txt','LPT².txt','COM¹.txt','file?.txt','ending.','name~1.txt']) {
      assert.throws(()=>files.relative(input),/path_forbidden/);
    }
    assert.throws(()=>files.relative('a'.repeat(241)),/invalid_path/);
    await assert.rejects(files.rootScope('\\\\server\\share'),/invalid_root/);
    const large=path.join(rootPath,'large.txt');
    await fs.writeFile(large,Buffer.alloc(files.maximum+1));
    await assert.rejects(files.read(root,'large.txt'),/file_too_large/);
    const args={path:'研修.TXT'};
    const approved=await files.preview(root,'fs_write_file',args,'new revision');
    const target=path.join(rootPath,args.path);
    const hold=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '$f=[IO.File]::Open($env:YACHIYO_LOCK_FIXTURE,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None);'+
      'try {[Console]::WriteLine("locked");[Console]::ReadLine()|Out-Null} finally {$f.Dispose()}'],
    {env:{...process.env,YACHIYO_LOCK_FIXTURE:target},windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false});
    const exited=once(hold,'close');
    try {
      const [marker]=await once(hold.stdout,'data',{signal:AbortSignal.timeout(6000)});
      assert.match(String(marker),/locked/);
      await assert.rejects(files.commit(root,'fs_write_file',args,approved,undefined,()=>{}),{code:'EBUSY'});
    } finally {
      hold.stdin.end();
      await exited;
    }
    assert.equal((await files.read(root,args.path)).text,'isolated original');
    await fs.writeFile(target,'changed original');
    await assert.rejects(files.commit(root,'fs_write_file',args,approved,undefined,()=>{}),/preview_changed/);
    assert.equal((await files.read(root,args.path)).text,'changed original');
});
