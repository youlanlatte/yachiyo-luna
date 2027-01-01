'use strict'
const unit=x=>Math.max(0,Math.min(1,x))
function ease(x){x=unit(x);return x*x*(3-2*x)}
const mix=(a,b,t)=>a+(b-a)*t

const duration={salute:3,peace:3.1,clap:3.5,stretch:4.5,conduct:5.2,offer:3.8,search:4,thinker:3.6,pledge:3.4,point:3.5,sweep:3.9,curtsy:4.2,sway:6.4,pump:3.2,doubleWave:3.7,invite:3.5,balance:4.8,listenEar:3.1,drum:4.1,finale:9.2,blush:2.8,tear:3.1,spark:2.8,squint:2.5,flat:2.4,dizzy:3,grin:2.6,sweat:2.5,frown:2.6,peek:2.8,resolve:2.9,
 sleeve:4.25,smile:1.9,nod:1.36,tilt:2.15,glance:2.4,bow:2.1,wink:1.5,startle:1.65,
 prayer:3.65,cheer:3.5,reach:3.95,wave:3.4,dance:6.6,echo:4.1,beat:3.15,moon:3.14,shake:1.89,bashful:2.7,doze:3.27,comfort:3.05,puff:2.38}
const danceKeys=[[0,0],[.35,.39],[.99,-.74],[1.77,1],[2.58,-.97],[2.82,-.91],
 [3.47,.86],[4,-.56],[4.62,.81],[5.29,-.54],[5.91,0]]
// Local offsets, in seconds. Keep mouth opening entirely in the PCM path.
function gesturePose(name,t,side){
 const pulse=(a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)))
 const p={x:0,y:0,z:0,look:0,up:0,smile:0,left:0,right:0,brow:0,raise:0,blush:0,lift:0,sway:0,
   prayer:0,cheer:0,reach:0,wave:0,roll:0,wide:0,step:0,bounce:0,echo:0,lean:0,puff:0,
   lArm:0,lX:0,lY:0,lZ:0,lCurl:0,lOpen:0,rArm:0,rX:0,rY:0,rZ:0,rCurl:0,rOpen:0,
   clap:0,shade:0,present:0,pull:0,point:0,peace:0,spark:0,tear:0,sweat:0,frown:0,flat:0,focus:0}
 const close=v=>{p.left=v;p.right=v}
 // Wrist targets are relative to each shoulder in arm lengths. Multiply by
 // the envelope here so every channel, including offsets, returns to zero.
 const e=name?pulse(0,Math.min(.88,duration[name]*.31),duration[name]*.68,duration[name]):0
 const arm=(k,x,y,z,w=e,curl=0,open=0)=>{
   const h=k===1?'l':'r'
   p[h+'Arm']=w;p[h+'X']=x*k*w;p[h+'Y']=y*w;p[h+'Z']=z*w
   p[h+'Curl']=curl*w;p[h+'Open']=open*w
 }
 const both=(...v)=>{arm(-1,...v);arm(1,...v)}
 const beat=Math.sin((t-.7)*6.2)
 switch(name){
 case 'salute':
   arm(-1,.22,.29,.48,e,0,1);p.shade=.62*e;p.y=6*e;p.z=-4*e;p.smile=.7*e;p.raise=.15*e
   break
 case 'peace':
   arm(-1,.25,.07,.48,e,0,1);p.peace=e;p.z=-11*e;p.left=pulse(.9,1.1,1.67,1.95)
   p.smile=e;p.blush=.48*e;break
 case 'clap':{
   const tap=.5+.5*Math.cos((t-.89)*8.8)
   both(-.023-.182*tap,-.16,.58,e);p.clap=e
   p.y=(3-5*tap)*e;p.smile=e;p.bounce=.35*e*tap;break
 }
 case 'stretch':
   both(.49,.77,.24,e,.14,1);p.y=15*e;p.z=6*e*Math.sin(2*t);p.pull=e
   close(.9*pulse(.42,1.08,2.86,3.69));p.bounce=-.63*e;break
 case 'conduct':
   arm(-1,.26+.23*Math.cos(5*t),.01+.29*beat,.56,e,.45)
   arm(1,.61,-.2+.16*Math.sin(3*t),.37,e)
   p.step=.54*e*Math.sin(t*2.7);p.y=6*beat*e;p.x=-12*p.step;p.pull=.47*e;break
 case 'offer':
   both(.172,-.115+.037*beat,.53);p.present=e;p.lean=.94*e;p.smile=.75*e;p.y=-5*e;break
 case 'search':
   arm(-1,.16,.391,.42,e,0,1);p.shade=e;p.x=21*e*Math.sin(2.13*t-1.2);p.look=p.x/31
   p.z=4*e;p.lean=.5*e;p.y=8*e;break
 case 'thinker':
   arm(1,-.17,.025,.39,e,.76);p.z=9*e;p.x=-8*e;p.up=.65*e;p.brow=.46*e;p.look=-.37*e;break
 case 'pledge':
   arm(-1,-.23,-.105,.46,e,.26);p.y=-10*e;close(.92*pulse(.67,1,1.68,2.1));p.smile=.7*e;break
 case 'point':
   arm(1,.54,.68,.38,e,.96,1);p.point=e;p.look=.55*e;p.x=16*e;p.y=15*e;p.up=.55*e;p.pull=.95*e;break
 case 'sweep':{
   const q=ease((t-.63)/1.69)
   arm(-1,-.18+1.05*q,-.36+.42*Math.sin(q*Math.PI),.56-.3*q)
   p.step=(.44-.97*q)*e;p.x=17*p.step;p.z=-8*p.step;p.look=.4*p.step;p.pull=.62*e;p.smile=.7*e;break
 }
 case 'curtsy':
   both(.69,-.63,.16);p.pull=.98*e;p.bounce=2.7*e;p.y=-15*e;p.lean=1.45*e;p.z=4*e
   close(pulse(.5,1,2.49,3.23));p.smile=.81*e;break
 case 'sway':{
   const rhythm=Math.sin(3.45*t)
   p.step=.91*rhythm*e;p.z=-10*p.step;p.x=12*e*Math.cos(3.45*t);p.y=4*beat*e
   for(const k of [-1,1])arm(k,.55,-.14+k*.56*rhythm,.48)
   p.pull=e;p.bounce=-.46*beat*e;p.smile=e;break
 }
 case 'pump':
   arm(-1,.31,.17+.23*beat,.41,e,1,1);arm(1,.38,-.91,.23,e,.22)
   p.bounce=-.66*beat*e;p.y=5*beat*e;p.smile=e;p.z=-7*e;break
 case 'doubleWave':
   for(const k of [-1,1])arm(k,.49+.16*Math.sin(8*t+.84*k),.24+.11*k*beat,.4,e,0,1)
   p.smile=e;p.z=7*Math.sin(3*t)*e;p.pull=.57*e;break
 case 'invite':
   arm(1,.57,-.212,.54-.18*ease((t-.6)/1.2));p.present=e;p.step=.39*e;p.x=13*e;p.look=.41*e
   p.y=-7*e;p.smile=e;p.pull=.42*e;break
 case 'balance':
   both(.91,-.04,.24);p.step=.85*e*Math.sin(2.3*t);p.z=11*p.step;p.smile=e;p.pull=e;break
 case 'listenEar':
   arm(1,.09,.14,.31,e,.31,1);p.z=12*e;p.x=-13*e;p.look=-.54*e;p.lean=.8*e;p.brow=.4*e;break
 case 'drum':
   for(const k of [-1,1])arm(k,.416,-.166+k*.139*Math.sin(7.5*t),.428,e,.6)
   p.y=5*e*beat;p.step=.38*e*Math.cos(4.5*t);p.pull=.31*e;break
 case 'finale':{
   const rise=pulse(.1,1.22,1.97,3.05),swing=pulse(2.07,3,5.55,6.55)
   const finish=pulse(5.89,6.84,7.87,9.18)
   p.prayer=rise;p.wide=swing;p.step=.94*swing*Math.sin(4.5*t);p.cheer=finish
   p.bounce=-.68*finish+.54*swing*beat;p.y=-10*rise+8*finish;p.z=10*p.step;p.x=-13*p.step
   p.smile=e;close(rise);p.pull=pulse(.83,2.34,7.75,9.2);break
 }
 case 'blush':p.blush=e;p.y=-10*e;p.look=-.65*e;p.z=-7*e;p.smile=.38*e;break
 case 'tear':p.tear=e;p.y=-8*e;p.z=4*e;p.look=.25*e;close(.56*e*(1-ease(t-1)));break
 case 'spark':p.spark=e;p.y=7*e;p.smile=e;p.lean=.7*e;break
 case 'squint':close(.78*e);p.z=-6*e;p.smile=.62*e;break
 case 'flat':p.flat=e;p.x=-9*e;p.look=.51*e;break
 case 'dizzy':p.sweat=.75*e;p.z=10*e*Math.sin(t*6);p.look=.62*e*Math.sin(t*9);p.up=.52*e*Math.cos(t*9);p.raise=.4*e;break
 case 'grin':p.smile=e;close(.97*e);p.z=8*e;p.blush=.33*e;p.y=-4*e;break
 case 'sweat':p.sweat=e;p.brow=.53*e;p.look=-.45*e;p.y=-3*e;p.x=8*e;break
 case 'frown':p.frown=e;p.brow=-.37*e;p.y=-6*e;p.lean=.61*e;break
 case 'peek':p.left=e;p.right=pulse(.03,.42,.78,1.24);p.look=.43*e;p.z=9*e;p.blush=.27*e;break
 case 'resolve':p.focus=e;p.y=-7*e;p.lean=.51*e;p.x=5*e;break
 case 'sleeve':{
   // Smile, glance up once, then dip the chin as the sleeve reaches the lips.
   const dip=pulse(.67,2.04,3.04,4.02)
   p.lift=pulse(.12,2.02,3.02,4.23)
   p.sway=Math.sin((t-.36)*4.1)*.62
   p.smile=pulse(0,.34,3.35,4.25);p.blush=.48*dip
   close(pulse(.19,.44,.54,.75)+pulse(1.19,1.48,3.02,3.55))
   p.y=(-12+1.35*Math.sin(t*12))*dip;p.x=-4*dip;p.z=4*dip;p.up=-.22*dip
   break
 }
 case 'prayer':{
   p.prayer=pulse(.02,.95,2.53,3.65)
   p.smile=pulse(0,.55,2.75,3.64);p.blush=.28*p.smile
   p.y=-13*pulse(.78,1.34,1.62,2.33)-6*pulse(2.14,2.42,2.48,2.93)
   close(pulse(.82,1.04,2.36,2.75))
   break
 }
 case 'cheer':{
   p.cheer=pulse(.22,.91,2.22,3.48)
   p.y=-7*pulse(0,.2,.3,.57)+9*p.cheer;p.z=4*side*p.cheer
   p.bounce=.78*pulse(0,.24,.3,.44)-.81*pulse(.42,.75,.88,1.29)
   p.smile=pulse(0,.35,2.69,3.5);close(pulse(.25,.56,1.57,1.97))
   break
 }
 case 'reach':{
   p.reach=pulse(.18,1.58,2.62,3.95)
   p.look=-.38*pulse(0,.61,2.31,3.21);p.up=.51*pulse(.22,1.14,2.43,3.22)
   p.x=-16*p.reach;p.y=13*p.reach;p.z=6*p.reach;p.smile=.74*p.reach
   close(pulse(2.56,2.81,2.96,3.18))
   break
 }
 case 'wave':{
   const wave=pulse(.02,.92,2.42,3.37)
   p.wave=wave;p.roll=.34*Math.sin((t-.78)*8.5)*pulse(.6,.95,2.28,2.65)
   p.smile=pulse(0,.46,2.59,3.4);p.z=-8*p.smile;p.x=6*p.smile
   p.y=3*Math.sin(5*t)*wave;p.sway=-.8*p.roll
   close(pulse(1.85,2.01,2.17,2.4))
   break
 }
 case 'dance':{
   // Settle into the supporting leg, suspend, then answer with two
   // lighter steps. Evaluate the same curve ahead and behind the beat.
   const weight=time=>{
     const keys=danceKeys
     for(let i=1;i<keys.length;i++){
       const [begin,from]=keys[i-1],[end,to]=keys[i]
       if(time<=end)return side*mix(from,to,ease((time-begin)/(end-begin)))
     }
     return 0
   }
   const e=pulse(0,.69,5.1,5.91)
   const turn=weight(t+.105),lag=weight(t-.145)
   p.wide=pulse(0,1.13,5.07,6.35)
   p.step=weight(t)
   p.bounce=e*(.41-.84*p.step*p.step)-.21*pulse(2.28,2.56,2.69,3.03)
   p.x=-13*turn;p.z=9*lag-2.6*turn
   p.y=5.1*p.bounce+2.7*lag*side
   p.look=.32*weight(t+.20);p.smile=e;p.brow=e*.21
   close(pulse(.76,.91,1.17,1.42)+pulse(3.14,3.33,3.68,4.02))
   break
 }
 case 'echo':{
   p.echo=pulse(.22,1.14,3.1,4.05)
   p.y=-8*pulse(0,.32,.38,.71)+7*pulse(.48,.88,1.12,1.62)
   p.x=side*13*p.echo*Math.sin((t-1.1)*3.36)
   p.look=.036*p.x;p.z=-.62*p.x;p.smile=p.echo
   close(pulse(.11,.27,.47,.61)+pulse(3.23,3.44,3.7,4))
   break
 }
 case 'beat':{
   const e=pulse(.01,.35,2.65,3.15),beat=2*Math.PI*t/.6
   p.x=side*6*Math.sin(beat/2)*e;p.y=e*(6*Math.cos(beat)-2)
   p.z=side*7*Math.sin(beat/2+.5)*e;p.bounce=e*Math.cos(beat-.5)*.56
   close(.93*pulse(.51,.72,1.59,1.95));p.smile=.85*e
   break
 }
 case 'moon':{
   const e=pulse(.24,.97,2.12,3.14)
   p.look=side*.56*pulse(.02,.37,1.96,2.6);p.up=.6*pulse(.1,.54,2.15,2.72)
   p.x=18*side*e;p.y=17*e;p.z=6*side*e;p.raise=.18*e
   p.smile=.53*pulse(.83,1.65,2.41,3.14);close(pulse(2.25,2.43,2.54,2.71))
   break
 }
 case 'shake':{
   const e=pulse(0,.3,1.35,1.89)
   p.x=side*16*e*Math.sin(7.8*t);p.z=-.25*p.x;p.look=-.021*p.x
   p.brow=-.29*e;p.y=-4*e;close(pulse(.1,.31,.78,1.07))
   break
 }
 case 'bashful':{
   const e=pulse(.1,.65,1.75,2.64)
   p.x=17*side*e;p.z=-9*side*e;p.y=-12*e;p.smile=.55*e
   p.look=side*(.35*e-.78*pulse(1.17,1.54,1.84,2.38));p.up=-.38*e
   p.blush=.92*pulse(.2,.69,1.91,2.7);close(pulse(.02,.28,.55,.79))
   break
 }
 case 'doze':{
   const e=pulse(0,1.49,2.19,2.72)
   close(.56*pulse(0,.55,.72,1)+pulse(1,1.31,2.27,2.57))
   p.z=side*12*e;p.y=-20*e+6*pulse(2.35,2.66,2.71,3.19)
   p.brow=-.31*e;p.raise=.34*pulse(2.39,2.56,2.84,3.27)
   break
 }
 case 'comfort':{
   const e=pulse(0,.78,2.1,3.05)
   p.lean=e;p.y=-9*e+4*pulse(.93,1.43,1.58,2.1);p.z=-9*side*e
   p.brow=-.24*e;p.smile=.54*e;p.blush=.29*e;close(.85*pulse(.76,.92,1.21,1.54))
   break
 }
 case 'puff':{
   const e=pulse(.01,.43,1.32,1.72)
   p.puff=e;p.brow=-.55*e;p.x=side*9*e;p.look=-side*.48*e;p.y=6*e
   p.z=-6*side*e;p.smile=pulse(1.49,1.87,1.94,2.38);close(pulse(1.42,1.56,1.64,1.83))
   break
 }
 case 'smile':
   p.smile=pulse(0,.38,1.17,1.9);close(pulse(.2,.43,.99,1.32))
   p.y=-6*pulse(.15,.63,.73,1.45);p.z=4*side*p.smile
   break
 case 'nod':
   p.y=-12*pulse(0,.29,.35,.65)-6*pulse(.63,.87,.91,1.32)
   close(.69*pulse(.04,.24,.31,.49));p.smile=.4*pulse(0,.34,.84,1.36)
   break
 case 'tilt':
   p.z=13*side*pulse(.07,.62,1.42,2.12);p.x=-p.z*.54
   p.look=.22*side*pulse(0,.18,.62,1.18);p.brow=.34*pulse(.08,.31,.88,1.56)
   break
 case 'glance':
   p.look=.53*side*pulse(0,.18,1.1,1.41);p.up=.21*pulse(.12,.49,1.24,1.65)
   p.x=15*side*pulse(.15,.72,1.29,2.13);p.z=-.32*p.x
   close(pulse(1.14,1.25,1.29,1.43));p.smile=.42*pulse(1.23,1.64,1.86,2.38)
   break
 case 'bow':
   p.y=-19*pulse(.12,.72,.92,1.7)+3*pulse(1.61,1.82,1.85,2.1)
   close(pulse(.17,.45,.89,1.26));p.smile=.86*pulse(0,.42,1.49,2.1)
   break
 case 'wink':
   p.smile=pulse(0,.27,.94,1.5);p.z=10*side*pulse(.04,.38,.69,1.3)
   p[side>0?'left':'right']=pulse(.17,.3,.61,.82);p.brow=.23*p.smile
   break
 case 'startle':
   p.raise=.42*pulse(.02,.19,.54,1.09);p.brow=.72*pulse(.02,.24,.63,1.5)
   p.y=10*pulse(0,.25,.39,.89)-4*pulse(.85,1.11,1.19,1.64);close(pulse(.85,.97,1,1.17))
 }
 return p
}

function gestures(random=Math.random){
 let autoMove=false,name='',start=0,side=1,previous='',mode='',mood='',next=0,manual=false,serial=0,cued=false
 const pick=list=>{
   const choices=list.filter(n=>n!==previous)
   return choices[Math.floor(random()*choices.length)]||list[0]
 }
 function play(id,t,preview=false){
   if(!Object.prototype.hasOwnProperty.call(duration,id))return
   autoMove=false;name=previous=id;start=t;manual=preview;cued=false;side=random()<.5?-1:1
   next=t+duration[id]+(mode==='listen'?4+random()*6:10+random()*15)
 }
 function touch(t){
   if(!manual && !cued && !['sleeve','wave','prayer','cheer','reach'].includes(name))play(pick(['wink','tilt','smile','sleeve','wave','puff','bashful','peace','doubleWave','spark']),t)
 }
 function update(t,state){
   if(name && t-start>=duration[name]){name='';manual=false;cued=false}
   if(state.autoActions===false && !manual && !cued && autoMove){name='';autoMove=false}
   const changed=mode!==state.mode,emoted=mood!==state.mood,first=!mode
   mode=state.mode;mood=state.mood
   if(state.serial && state.serial!==serial){
     serial=state.serial
     if(!state.cue && !manual){name='';cued=false;next=t+11}
     if(!manual && state.cue &&
        Object.prototype.hasOwnProperty.call(duration,state.cue)){
       play(state.cue,t);cued=true
     }
   }
   if(state.autoActions!==false && !manual && !cued){
     const oldStart=start
     if(changed && mode==='listen')play(pick(['nod','tilt','listenEar']),t)
     else if(first && mode==='idle')play('bow',t)
     else if((emoted || (changed && mode==='speak' && !name)) && mood!=='neutral'){
       const byMood={happy:['smile','wink','sleeve'],shy:['sleeve','bashful'],confused:['tilt'],curious:['tilt'],
         surprise:['startle'],sad:['comfort','nod'],think:['glance','thinker']}
       if(byMood[mood])play(pick(byMood[mood]),t)
     }else if(changed && mode==='think' && !name && mood==='neutral')play('glance',t)
     else if(!name && t>=next && (mode==='idle'||mode==='listen')){
       play(pick(mode==='listen'?['nod','tilt']:['glance','smile','tilt','nod','moon','beat','doze','thinker','stretch','peek','search']),t)
     }
     if(oldStart!==start || (first && name==='bow'))autoMove=true
   }
   return gesturePose(name,t-start,side)
 }
 return {update,touch,play,cancel(){name='';cued=false;manual=false},get active(){return !!name},get current(){return name}}
}
