const fs = require('node:fs');
const path = require('node:path');
const motions = require('../renderer/vrm/gestures');
const aliases = { joy:'happy', fun:'relaxed', sorrow:'sad', angry:'angry', neutral:'neutral',
  a:'aa', i:'ih', u:'ou', e:'ee', o:'oh', blink_l:'blinkLeft', blink_r:'blinkRight',
  lookup:'lookUp', lookdown:'lookDown', lookleft:'lookLeft', lookright:'lookRight', blink:'blink' };

// Accept self-contained GLB only. A model must never cause file or network fetches.
function inspectVrm(bytes) {
  if(bytes.length < 24 || bytes.length > 64*1024*1024 || bytes.toString('ascii',0,4)!=='glTF' ||
    bytes.readUInt32LE(4)!==2 || bytes.readUInt32LE(8)!==bytes.length || bytes.toString('ascii',16,20)!=='JSON') throw Error('invalid_vrm');
  const end = 20+bytes.readUInt32LE(12);
  if(end > bytes.length-8 || end>12*1024*1024) throw Error('invalid_vrm_header');
  const file=JSON.parse(bytes.toString('utf8',20,end), (key,value)=>{
    if(key==='uri')throw Error('external_resource');
    return value;
  });
  if(bytes.toString('ascii',end+4,end+8)!=='BIN\0' || bytes.readUInt32LE(end)!==bytes.length-end-8)throw Error('invalid_binary_chunk');
  const old=file.extensions?.VRM, current=file.extensions?.VRMC_vrm;
  if(!(old || current) || !(old||current).humanoid || file.buffers?.length!==1 ||
    file.buffers[0].byteLength>bytes.length-end-8 || !file.meshes?.length) throw Error('invalid_avatar');
  const expressions=old ? old.blendShapeMaster?.blendShapeGroups?.map(row=>{
    const key=String(row.presetName).toLowerCase();
    return Object.hasOwn(aliases,key)?aliases[key]:row.name;
  }) : [
    ...Object.keys(current.expressions?.preset||{}),...Object.keys(current.expressions?.custom||{})];
  const names=(expressions||[]).filter(name=>typeof name==='string'&&/^[\p{L}\p{N}_ -]{1,60}$/u.test(name));
  return {modelName:String(old?.meta?.title||current?.meta?.name||'VRM').slice(0,80),
    assets:{Motions:Object.fromEntries(motions.map(Name=>[Name,[{Name}]])),
      Expressions:[...new Set(names)].map(Name=>({Name}))}};
}

function localAvatar(file) {
  try {
    if(!fs.statSync(file).isFile() || fs.statSync(file).size>64*1024*1024)throw Error('invalid_size');
    const bytes=fs.readFileSync(file);
    return {...inspectVrm(bytes),bytes};
  } catch(error) {
    return {modelName:null,assets:{},error:error.code==='ENOENT'?'missing':'invalid'};
  }
}
function avatarPath(home,env=process.env) {
  return path.resolve(env.YACHIYO_VRM_PATH || path.join(home,'models','avatar.vrm'));
}
module.exports={inspectVrm,localAvatar,avatarPath};
