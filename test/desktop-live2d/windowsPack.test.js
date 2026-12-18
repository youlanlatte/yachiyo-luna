const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {guardLegacyFolderLookup}=require('../../scripts/windows-pack');

test('Windows packaging keeps the locked NSIS template and confines its legacy lookup to Windows 7',()=>{
  const source=fs.readFileSync(path.join(require('app-builder-lib/out/util/pathManager').getTemplatePath('nsis'),'multiUser.nsh'),'utf8');
  const patched=guardLegacyFolderLookup(source);
  assert.match(patched,/!include WinVer\.nsh/);
  assert.match(patched,/\$\{IfNot\} \$\{AtLeastWin8\}\n +System::Store S[\s\S]+System::Store L\n +\$\{EndIf\}/);
  assert.match(patched,/GetParameter.*"D"/);
  assert.match(patched,/ReadRegStr.*HKCU.*InstallLocation/);
  assert.throws(()=>guardLegacyFolderLookup('different upstream version'),/Unexpected electron-builder/);
});
