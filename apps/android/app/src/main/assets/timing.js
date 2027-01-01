'use strict'
// Accumulate fractional deadlines on high refresh displays. Resolution is
// adjusted only after sustained missed deadlines, never from a single stall.
function frameClock(){
 let last=null,next=0,highUntil=0,tier=-1,scale=1,slow=0,fast=0
 return {
   reset(){last=null;slow=fast=next=0},
   sample(ms,active,quality,overlay,covered=false){
     if(covered)highUntil=0
     else if(active)highUntil=ms+1050
     const busy=ms<highUntil
     const fps=covered?8:busy?[24,60,60][quality]:overlay?12:[10,18,24][quality]
     const period=1000/fps
     if(tier!==quality){tier=quality;scale=1;slow=fast=0;last=null}
     if(last!==null && ms<Math.min(next,last+period)-.5)return null
     const delta=last===null?period:ms-last
     next=last===null || ms-next>period*.65 || next>last+period+1?ms+period:next+period
     last=ms
     if(quality===1 && busy && delta<140){
       slow=delta>26?slow+delta:Math.max(0,slow-delta*.6)
       fast=delta<21?fast+delta:0
       if(slow>1200 || fast>6000){
         scale=Math.min(1,Math.max(.7,scale+(slow>1200?-.1:.1)))
         slow=fast=0
       }
     }else slow=fast=0
     const elapsed=Math.max(0,Math.min(.1,delta/1000))
     return {elapsed,scale,steps:busy?Math.max(1,Math.round(elapsed*60)):Math.max(1,Math.ceil(elapsed*30))}
   }
 }
}
