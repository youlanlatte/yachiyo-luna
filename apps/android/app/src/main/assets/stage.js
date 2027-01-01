'use strict';
const params=new URLSearchParams(location.search)
let pet=params.has('pet'),paused=false
const el=id=>document.getElementById(id)
let state={mode:'idle',mood:'neutral',lip:0,bins:[],quality:1}
let pendingGesture=""
window.previewGesture=id=>{pendingGesture=id}
window.feed=s=>{state=s;window.pendingState=s}

function surface(id){
 const c=el(id), d=Math.min(2,devicePixelRatio,2048/Math.max(innerWidth,innerHeight))
 c.width=innerWidth*d;c.height=innerHeight*d
 const g=c.getContext('2d',{willReadFrequently:true});g.scale(d,d);return g
}
function disk(g,x,y,r,color){
 g.fillStyle=color;g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.fill()
}
function scene(){
 // Keep static layers out of the 3D compositor while the WebView is reparented.
 for(const id of ['hall','ornament','wave'])el(id).hidden=pet
 if(pet)return
 const g=surface('hall'), w=innerWidth,h=innerHeight
 const k=Math.max(w/1000,h/750)
 g.translate(w/2-500*k,0);g.scale(k,k)
 function rect(x,y,W,H,c){g.fillStyle=c;g.fillRect(x,y,W,H)}
 function grad(y,end,...colors){
   const a=g.createLinearGradient(0,y,0,end)
   colors.forEach((c,i)=>a.addColorStop(i/(colors.length-1),c));return a
 }
 rect(0,0,1000,750,grad(0,750,'#130f19','#316085','#10253c','#6b3020'))
 rect(0,0,1000,308,grad(0,315,'#44282a','#743427','#211b20','#3d2424'))
 function beam(x,y,W,H){
   rect(x,y,W,H,grad(y,y+H,'#4c241c','#a24a31','#733324'))
   rect(x,y+2,W,2,'#f7ab7350');rect(x,y+H,W,7,'#220f1580')
   for(let i=0;i<9;i++)rect(x+(i*173)%W*.7,y+H*(i*37%100)/100,W*.28,1,'#34182430')
 }
 beam(0,28,1000,42);beam(0,130,1000,34)
 for(let i=0;i<1000;i+=15)beam(i,164,6,112)
 for(const y of [182,248,270,302])beam(0,y,1000,y===270?29:7)
 for(let x of [88,162,455,519,815,890])beam(x,157,23,570)
 for(let x of [0,903]){
   rect(x,302,97,335,grad(300,660,'#c68b50','#ffe2a5','#a65630'))
   disk(g,x?1000:0,446,90,'#7d321d');disk(g,x?1000:0,446,84,'#214462')
   rect(x,444,97,6,'#49201b')
 }
 function blossom(x,y,r,color) {
   g.save();g.translate(x,y);g.fillStyle=color
   for(let i=0;i<5;i++){
     g.rotate(2*Math.PI/5)
     g.beginPath();g.ellipse(0,-r*.65,r*.35,r*.45,0,0,Math.PI*2);g.fill()
   }
   disk(g,0,0,r*.26,'#8c403433')
   g.restore()
 }
 for(const x of [23,973]){
   blossom(x,338,28,'#fff1a092')
   blossom(x,585,38,'#94582c66')
   blossom(x,624,16,'#ffcf6d88')
 }
 for(const x of [32,176,321,690,807,952])blossom(x,286,25,'#ec895f50')
 for(let x of [165,520])rect(x,424,312,288,grad(420,720,'#ffe7ab','#c79d66'))
 beam(0,682,1000,68)
 const a=surface('ornament')
 const s=Math.min(w/1000,h/750)
 function seal(x,y,r,n){
   a.save();a.translate(x,y);a.shadowColor='#94ffff';a.shadowBlur=6
   disk(a,0,0,r+2,'#fffffa');a.shadowBlur=0
   disk(a,0,0,r,['#d680a5','#55cecf','#805937'][n])
   a.beginPath();a.arc(0,0,r,0,Math.PI*2);a.clip()
   a.strokeStyle='#fffffff0';a.lineWidth=n===1?4:1.8
   const u=r*.5
   for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++){
     a.save();a.translate(i*u*1.5,j*u*1.732+(i%2)*u*.866)
     if(n===1){a.beginPath();a.arc(0,0,u*.83,0,Math.PI*2);a.stroke()}
     else for(let l=0;l<6;l++){
       a.rotate(Math.PI/3);a.beginPath();a.moveTo(0,0);a.lineTo(u,0);a.lineTo(.5*u,.866*u)
       if(!n)a.lineTo(.5*u,.29*u)
       a.closePath();a.stroke()
     }
     a.restore()
   }
   a.restore()
 }
 function charm(x,y){
   a.save();a.translate(x,y)
   a.fillStyle='#fffaf8';a.strokeStyle='#f8aabe';a.lineWidth=1.6
   a.beginPath()
   a.moveTo(-20,-9);a.quadraticCurveTo(-28,-34,-11,-21)
   a.quadraticCurveTo(0,-24,11,-21);a.quadraticCurveTo(29,-34,20,-9)
   a.bezierCurveTo(21,11,38,13,21,19)
   for(let i=0;i<3;i++)a.quadraticCurveTo(14-i*14,28,7-i*14,19)
   a.bezierCurveTo(-37,17,-21,7,-20,-9);a.fill();a.stroke()
   for(let i of [-9,9])disk(a,i,-9,2.2,'#ff7d8b')
   a.restore()
 }
 function flower(x,y,r){
   a.save();a.translate(x,y)
   for(let j=0;j<5;j++){a.rotate(2*Math.PI/5);disk(a,0,r*.58,r*.48,'#50eeeb');disk(a,0,r*.67,r*.14,'#fff')}
   disk(a,0,0,r*.26,'#ffebb5');a.restore()
 }
 for(let side=0;side<2;side++){
   a.save();a.translate(side?w:0,0);a.scale(side?-s:s,s)
   for(let j=0;j<8;j++)seal(10+Math.sin(j*3)*15,270-j*24,6+j*2,j%3)
   for(let [i,[x,y,r]] of [[102,32,34],[126,102,50],[92,160,30],[52,124,48],[300,10,47],[259,53,33],[180,90,42],[193,137,28],[23,19,24]].entries())seal(x,y+(side?14:0),r,i%3)
   for(let p of [[66,57,23],[184,23,38],[292,62,34],[37,181,15],[12,277,11]])flower(...p)
   charm(side?127:224,81);charm(81,48)
   a.restore()
 }
 // Only the lower 16% of the stage contains spectrum bars. Keep all
 // coordinates in stage units so changing canvas size cannot move the baseline.
 lastBins=null
 const wave=el('wave'),ratio=Math.min(1.5,devicePixelRatio,1536/w)
 wave.style.top='74%';wave.style.bottom='auto';wave.style.height='16%'
 wave.width=Math.ceil(w*ratio);wave.height=Math.ceil(h*.16*ratio)
 const spectrum=wave.getContext('2d')
 spectrum.scale(wave.width/w,wave.height/(h*.16))
 spectrum.translate(0,-h*.74)
}
let barsShown=false, lastBins=null
function bars(){
 if(pet || (!barsShown && !state.bins.length))return
 if(lastBins===state.bins && barsShown)return
 lastBins=state.bins
 barsShown=state.bins.length>0
 const a=el('wave').getContext('2d'), w=innerWidth,h=innerHeight,b=w/36
 a.clearRect(0,h*.74-1,w,h*.16+2)
 for(let i=0;i<36;i++){
   let n=Math.round((state.bins[Math.min(i,35-i)]||0)*8)
   for(let j=0;j<n;j++){
     a.fillStyle='#4de4ec';a.fillRect(b*i,h*.9-(j+1)*h*.018,b,h*.018)
     a.fillStyle='#f5ffff';a.fillRect(b*i+1,h*.9-(j+1)*h*.018+1,b-2,h*.018-2)
   }
 }
}

function signal(code){
 el('portrait').hidden=code==='ready'||!el('portrait').src
 el('actor').style.visibility=code==='ready'?'visible':'hidden'
 document.title='luna/'+(params.get('vrm')||'0')+'/'+code
}
window.setPet=value=>{
 if(pet===value)return
 pet=value
 window.onresize()
}
window.setPaused=value=>{paused=value}
window.onresize=scene
scene()
async function boot(){
 if(!params.has('vrm')){signal('empty');return}
 if(!params.has('custom'))el('portrait').src='rest.png'
 signal('loading')
 const canvas=el('actor')
 if(!window.WebGL2RenderingContext){signal('unsupported');return}
 const load=src=>new Promise((ok,fail)=>{
   const tag=document.createElement('script')
   tag.src=src;tag.onload=ok;tag.onerror=fail
   document.head.appendChild(tag)
 })
 await load('avatar-lib.js');await load('avatar.js')
 await startAvatar()
 canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();window.setPaused(true);signal('lost')})
 canvas.addEventListener('webglcontextrestored',()=>location.reload())
 signal('ready')
 if(pendingGesture)window.previewGesture(pendingGesture)
}
boot().catch(err=>{
 console.error(err)
 signal(/WebGL/i.test(String(err))?'unsupported':'failed')
})
