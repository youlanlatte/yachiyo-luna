const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');

function guardLegacyFolderLookup(template) {
  const start=template.indexOf('      System::Store S');
  const tail='      System::Store L';
  const end=template.indexOf(tail,start)+tail.length;
  if(start<0||end<=start||!template.slice(start,end).includes('SHGetKnownFolderPath')||
    !template.includes('!include UAC.nsh')||template.includes('!include WinVer.nsh')) {
    throw Error('Unexpected electron-builder NSIS template; review the Windows installer compatibility patch');
  }
  // Upstream #9564 limits the legacy Win7 path to the systems that use it.
  const lookup=template.slice(start,end);
  return (template.slice(0,start)+'      ${IfNot} ${AtLeastWin8}\n'+lookup+'\n      ${EndIf}'+template.slice(end))
    .replace('!include UAC.nsh','!include UAC.nsh\n!include WinVer.nsh');
}

async function buildWindows() {
  const paths=require('app-builder-lib/out/util/pathManager');
  const original=paths.getTemplatePath;
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'yachiyo-nsis-'));
  const copy=path.join(scratch,'nsis');
  try {
    await fs.cp(original('nsis'),copy,{recursive:true});
    const file=path.join(copy,'multiUser.nsh');
    await fs.writeFile(file,guardLegacyFolderLookup(await fs.readFile(file,'utf8')),'utf8');
    paths.getTemplatePath=entry=>entry==='nsis'?copy:original(entry);
    const {build,Platform,Arch}=require('electron-builder');
    const {YACHIYO_WINDOWS_BUILD_DIR:output,YACHIYO_WINDOWS_ELECTRON_DIST:electronDist,
      YACHIYO_WINDOWS_UNSIGNED_BUILD:unsigned}=process.env;
    const config={
      ...(output?{directories:{output}}:{}),
      ...(electronDist?{electronDist,npmRebuild:false}:{}),
      ...(unsigned==='1'?{win:{signAndEditExecutable:false}}:{})
    };
    await build({targets:Platform.WINDOWS.createTarget('nsis',Arch.x64),config,publish:'never'});
  } finally {
    paths.getTemplatePath=original;
    await fs.rm(scratch,{recursive:true,force:true});
  }
}

if(require.main===module)buildWindows().catch(error=>{
  console.error(error.message);
  process.exitCode=1;
});
module.exports={guardLegacyFolderLookup};
