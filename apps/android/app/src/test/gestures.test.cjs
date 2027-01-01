'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')
const path=require('node:path')
const src=fs.readFileSync(path.join(__dirname,'../main/assets/gestures.js'),'utf8')
const {gestures,duration,gesturePose}=vm.runInNewContext(src+'\n;({gestures,duration,gesturePose})')
const idle={mode:'idle',mood:'neutral',serial:0}
test('all stage tags are unique and bound to actual poses',()=>{
 const read=f=>fs.readFileSync(path.join(__dirname,'../main/java/luna',f+'.kt'),'utf8')
 const ids=[...((read('Setup').split('val vrmSocial=')[1].split('val actionLabels')[0])+
 read('VrmStage').split('private val oldPins')[0]).matchAll(/"([a-zA-Z]+)" to /g)].map(x=>x[1])
 assert.deepEqual(ids.sort(),Object.keys(duration).sort())
 assert.equal(ids.length,52)
 const poses=new Set()
 for(const [id,length] of Object.entries(duration)){
   let value=0,samples=[]
   for(let i=0;i<=120;i++){
     const p=gesturePose(id,i*length/120,1)
     assert.ok(Object.values(p).every(Number.isFinite),id)
     assert.ok(!('lip' in p))
     value+=Object.values(p).reduce((s,v)=>s+Math.abs(v),0)
     if(i%10===0)samples.push(p)
   }
   assert.ok(value>1,id)
   poses.add(JSON.stringify(samples))
 }
 assert.equal(poses.size,52)
})
test('all idle lines point to available gestures',()=>{
 const files=['IdleExtras','VrmStage'].map(f=>fs.readFileSync(path.join(__dirname,'../main/java/luna',f+'.kt'),'utf8')).join('\n')
 const lines=[...files.matchAll(/Greeting\("[^"]*","[^"]*","[^"]*","([^"]+)"/g)]
 assert.equal(lines.length,120)
 for(const [,id] of lines)assert.ok(duration[id],id)
})
test('disabling automatic gestures preserves touch, local tags and preview',()=>{
 const g=gestures(()=>0)
 const state={...idle,autoActions:false}
 g.update(0,{...state,mode:'listen'})
 g.update(.2,{...state,mode:'speak',mood:'happy'})
 assert.equal(g.active,false)
 g.touch(.4);g.update(.5,state);assert.equal(g.active,true)
 g.cancel()
 g.update(.7,{...state,serial:1,cue:'nod'});assert.equal(g.current,'nod')
 g.play('peace',1,true);g.update(2,state);assert.equal(g.current,'peace')
})
test('an interruption clears a gesture while preview overrides touch',()=>{
 const g=gestures(()=>0)
 g.update(0,idle)
 const s={...idle,serial:1,cue:'sweep',mode:'speak'}
 g.update(.1,s);g.update(.2,s);assert.equal(g.current,'sweep')
 g.update(.3,{...idle,serial:2,cue:''});assert.equal(g.current,'')
 g.play('salute',1,true);g.touch(1.5);g.update(2,s);assert.equal(g.current,'salute')
 g.cancel();assert.equal(g.current,'')
})
const timing=fs.readFileSync(path.join(__dirname,'../main/assets/timing.js'),'utf8')
const clock=vm.runInNewContext(timing+'\n;frameClock')
function simulate(hz,quality=1,active=true,overlay=false){
 const timer=clock(),frames=[]
 for(let i=0;i<hz*3;i++){
   const r=timer.sample(i*1000/hz,active,quality,overlay)
   if(r && i>=hz)frames.push(r)
 }
 return frames
}
test('active refresh limits are independent of display frequency',()=>{
 for(const hz of [60,90,120,144]){
   assert.ok(Math.abs(simulate(hz).length-120)<=1)
   assert.ok(Math.abs(simulate(hz,0).length-48)<=1)
 }
})
test('idle stage saves work and overlay has its own cap',()=>{
 for(const [q,rate] of [10,18,24].entries()){
   const frames=simulate(120,q,false)
   assert.ok(Math.abs(frames.length-rate*2)<=1)
   assert.ok(frames.every(f=>f.elapsed/f.steps<=1/30+.0001))
   assert.equal(simulate(120,q,false,true).length,24)
 }
})
test('only sustained misses lower balanced resolution and scale recovers',()=>{
 const timer=clock()
 timer.sample(0,true,1,false)
 assert.equal(timer.sample(60,true,1,false).scale,1)
 let r
 for(let t=100;t<=6000;t+=40)r=timer.sample(t,true,1,false)
 assert.ok(Math.abs(r.scale-.7)<1e-6)
 for(let i=1;i<=60*26;i++)r=timer.sample(6000+i*1000/60,true,1,false)||r
 assert.ok(Math.abs(r.scale-1)<1e-6)
 assert.equal(simulate(22,2).at(-1).scale,1)
})
test('resume has no catch-up burst and a long stall is bounded',()=>{
 const timer=clock()
 timer.sample(0,true,1,false)
 assert.equal(timer.sample(15000,true,1,false).steps,6)
 timer.reset()
 assert.equal(timer.sample(50000,true,1,false).steps,1)
})
test('no secondary character renderer is packaged',()=>{
 const dir=path.join(__dirname,'../main/assets')
 assert.deepEqual(fs.readdirSync(dir).filter(n=>n.endsWith('.js')).sort(),
   ['avatar-lib.js','avatar.js','gestures.js','stage.js','timing.js'])
 assert.ok(!fs.existsSync(path.join(dir,'model')))
})

test('covered panels throttle even during speech and wake on the next active sample',()=>{
 for(const hz of [60,90,120,144]){
   const timer=clock()
   let n=0
   for(let i=0;i<hz*5;i++)if(timer.sample(i*1000/hz,true,1,false,true))n++
   assert.ok(Math.abs(n-40)<=1)
   assert.ok(timer.sample(5000,true,1,false,false))
   assert.ok(timer.sample(5017,true,1,false,false))
 }
})
