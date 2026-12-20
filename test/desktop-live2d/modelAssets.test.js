const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {inspectVrm,localAvatar,avatarPath}=require('../../apps/desktop-live2d/main/vrmAssets');
function glb(ext,extra={}){
  const text=Buffer.from(JSON.stringify({extensions:ext,meshes:[{}],buffers:[{byteLength:4}],...extra}));
  const pack=Buffer.alloc(32+text.length);
  pack.write('glTF');pack.writeUInt32LE(2,4);pack.writeUInt32LE(pack.length,8);
  pack.writeUInt32LE(text.length,12);pack.write('JSON',16);text.copy(pack,20);
  pack.writeUInt32LE(4,20+text.length);pack.write('BIN',24+text.length);
  return pack;
}
test('VRM 0 expressions use the same preset names as three-vrm',()=>{
  const result=inspectVrm(glb({VRM:{meta:{title:'Local'},humanoid:{},
    blendShapeMaster:{blendShapeGroups:[{name:'Joy',presetName:'joy'},{name:'A',presetName:'a'},{name:'Wave'}]}}}));
  assert.equal(result.modelName,'Local');
  assert.deepEqual(result.assets.Expressions.map(row=>row.Name),['happy','aa','Wave']);
  assert.equal(Object.keys(result.assets.Motions).length,21);
  assert.equal(result.assets.Motions.wave[0].Name,'wave');
});
test('VRM 1 lists only the supplied expression names',()=>{
  const result=inspectVrm(glb({VRMC_vrm:{meta:{name:'VRM1'},humanoid:{},expressions:{preset:{happy:{}},custom:{wink:{},'../unsafe':{}}}}}));
  assert.equal(result.modelName,'VRM1');
  assert.deepEqual(result.assets.Expressions.map(row=>row.Name),['happy','wink']);
});
test('rejects malformed, external and non-VRM assets; missing model leaves the application usable',()=>{
  const good={VRM:{humanoid:{}}};
  assert.throws(()=>inspectVrm(glb({})),/invalid_avatar/);
  assert.throws(()=>inspectVrm(glb(good).subarray(0,-1)),/invalid_vrm/);
  for(const uri of ['https://example.org/a','file:///user/private','../outside.png']){
    assert.throws(()=>inspectVrm(glb(good,{images:[{uri}]})),/external_resource/);
  }
  assert.equal(localAvatar(path.resolve(__dirname,'missing.vrm')).error,'missing');
  assert.equal(avatarPath(__dirname,{YACHIYO_VRM_PATH:__filename}),__filename);
});
