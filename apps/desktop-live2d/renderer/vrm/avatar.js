'use strict'
async function startAvatar(bytes,canvas,state){
 let paused=false, nextFrame
 const pet=true
 const afterFrame=fn=>{nextFrame=fn}
 const {Vector3:V,Quaternion:Q}=AvatarLib
 const loader=new AvatarLib.GLTFLoader()
 loader.register(parser=>new AvatarLib.VRMLoaderPlugin(parser))
 const gltf=await loader.parseAsync(bytes,'')
 const vrm=gltf.userData.vrm
 if(!vrm)throw Error('Invalid VRM')
 const legacy=vrm.meta.metaVersion==='0'
 const polarity=legacy?-1:1
 AvatarLib.VRMUtils.rotateVRM0(vrm)
 AvatarLib.VRMUtils.removeUnnecessaryVertices(vrm.scene)
 AvatarLib.VRMUtils.combineSkeletons(vrm.scene)
 const scene3=new AvatarLib.Scene()
 scene3.add(vrm.scene)
 const renderer=new AvatarLib.WebGLRenderer({canvas:canvas,alpha:true,antialias:true})
 const camera=new AvatarLib.OrthographicCamera(-1,1,1,-1,.05,20)
 camera.position.set(0,1,4)
 const light=new AvatarLib.DirectionalLight(0xfff7ef,1.55)
 light.position.set(-1,2,3)
 scene3.add(light,new AvatarLib.HemisphereLight(0xfffaff,0xffe6df,1.65))
 const nodes=new Map()
 const bone=name=>{
   if(!nodes.has(name))nodes.set(name,vrm.humanoid.getNormalizedBoneNode(name))
   return nodes.get(name)
 }
 const point=node=>node.getWorldPosition(new V())
 const hips=bone('hips'),base=hips.position.clone(),head=bone('head')
 const filter=Math.min(4,renderer.capabilities.getMaxAnisotropy())
 vrm.scene.traverse(obj=>{
   if(!obj.isMesh)return
   obj.frustumCulled=false
   // Preserve the original MToon material and UV layout on slanted hair and sleeve surfaces.
   for(const mat of [].concat(obj.material)){
     if(mat?.map && filter>1)mat.map.anisotropy=filter
   }
 })
 vrm.scene.updateMatrixWorld(true)
 const height=point(head).y*1.16
 // Scratch math objects are reused for each pose. Bind transforms
 // held by a chain are allocated once and must not be pooled.
 const vectors=[],rotations=[]
 let vi=0,qi=0
 function vec(x=0,y=0,z=0){
   const index=vi++
   return (vectors[index]??=new V()).set(x,y,z)
 }
 function quat(){
   const index=qi++
   return (rotations[index]??=new Q()).identity()
 }
 const world=b=>b.getWorldQuaternion(quat())
 const applyWorld=(node,q)=>node.quaternion.copy(world(node.parent).invert().multiply(q))
 // Solve both links in a common world-space plane. Clamp unreachable goals
 // before computing the bend, so a nearly extended limb never snaps backwards.
 function chain(names){
   const [a,b,c]=names.map(bone)
   const root=point(a),mid=point(b),end=point(c)
   const axis=mid.clone().sub(root),next=end.clone().sub(mid)
   const l=axis.length(),r=next.length()
   axis.normalize();next.normalize()
   const qa=world(a).clone(),qb=world(b).clone(),qc=world(c).clone()
   let lastRoll=0,armReady=false
   const upperPose=new Q(),lowerPose=new Q()
   return {end,len:l+r,solve(target,pole,hand,dt){
     const dir=vec().copy(target).sub(a.getWorldPosition(vec()))
     const dist=Math.max(Math.abs(l-r)+.00001,Math.min(dir.length(),l+r-.00001))
     dir.normalize()
     const forward=(dist*dist+l*l-r*r)/(2*dist)
     const out=pole.addScaledVector(dir,-pole.dot(dir)).normalize()
     const bend=vec().copy(dir).multiplyScalar(forward).addScaledVector(out,Math.sqrt(Math.max(0,l*l-forward*forward)))
     const lower=dir.multiplyScalar(dist).sub(bend).normalize()
     const upper=bend.normalize()
     const rotate=quat().setFromUnitVectors(axis,upper)
     applyWorld(a,quat().copy(rotate).multiply(qa))
     const forearm=quat().setFromUnitVectors(vec().copy(next).applyQuaternion(rotate),lower).multiply(rotate)
     if(hand){
       // Roll the forearm around its own axis so the long sleeve hangs
       // below the wrist, not in front of the face on a bent elbow.
       const down=vec(0,-1,0),cloth=vec(0,0,-1).applyQuaternion(forearm)
       const vertical=down.addScaledVector(lower,lower.y)
       const hang=vertical.length()
       if(hang>.00001){
         vertical.normalize()
         const roll=Math.atan2(lower.dot(vec().copy(cloth).cross(vertical)),cloth.dot(vertical))
         const targetRoll=Math.max(-1.45,Math.min(1.45,roll))*ease(hang/.72)
         lastRoll+=Math.max(-5*dt,Math.min(5*dt,(targetRoll-lastRoll)*(1-Math.exp(-dt/.11))))
         forearm.premultiply(quat().setFromAxisAngle(lower,lastRoll))
       }
     }
     applyWorld(b,quat().copy(forearm).multiply(qb))
     if(hand){
       // Keep elbow and shoulder continuous through reversals of the
       // pole vector and during interruption of a raised-arm gesture.
       if(!armReady){
         upperPose.copy(a.quaternion);lowerPose.copy(b.quaternion)
         armReady=true
       }
       a.quaternion.copy(upperPose.rotateTowards(a.quaternion,5*dt))
       b.quaternion.copy(lowerPose.rotateTowards(b.quaternion,5*dt))
     }else applyWorld(c,qc)
   }}
 }
 const sides=[['left',1],['right',-1]].map(([prefix,sign])=>{
   const limb=names=>chain(names.map(n=>prefix+n))
   return {sign,prefix,wrist:new Q(),leg:limb(['UpperLeg','LowerLeg','Foot']),arm:limb(['UpperArm','LowerArm','Hand'])}
 })
 if(!Number.isFinite(height)||height<.01)throw Error('Invalid humanoid height')
 const unitScale=height/1.555
 const physical=vrm.springBoneManager
 // Several VRoid coat chains have zero damping. Stop energy building up
 // across steps without changing their authored lengths or colliders.
 for(const joint of physical?.joints||[]){
   if(/Skirt/.test(joint.bone.name))joint.settings.dragForce=Math.max(.23,joint.settings.dragForce)
 }
 const moves=gestures(),facial=vrm.expressionManager
 let previous=null
 let blink=-1,next=2,glance=0,look=0,quality=-1,resolution=1
 const values={}
 function follow(k,v,dt,tau=.105){
   return values[k]=mix(values[k]||0,v,1-Math.exp(-dt/tau))
 }
 function turn(id,x,y,z){
   const b=bone(id)
   if(b)b.rotation.set(polarity*x,y,polarity*z,'YXZ')
 }
 const face=(key,x)=>{if(facial?.getExpression(key))facial.setValue(key,unit(x))}
 const wink=!!facial?.getExpression('blinkLeft')&&!!facial?.getExpression('blinkRight')
 const mirror=document.createElement('canvas')
 canvas.before(mirror)
 let copies
 function size(scale=resolution){
   resolution=scale
   quality=state.quality
   const longSide=pet?768:[1152,2048,2560][quality]
   renderer.setPixelRatio(resolution*Math.min(devicePixelRatio,[1,1.6,2][quality],longSide/Math.max(innerWidth,innerHeight)))
   renderer.setSize(360,648,false)
   if(copies)copies=surfaceForCopies()
 }
 function surfaceForCopies(){
   mirror.width=renderer.domElement.width;mirror.height=renderer.domElement.height
   return mirror.getContext('2d')
 }
 window.addEventListener("resize",()=>size())
 size()
 function drawEcho(strength){
   if(strength<.005){
     if(copies){mirror.width=mirror.height=1;copies=null}
     return
   }
   if(!copies)copies=surfaceForCopies()
   const w=mirror.width,h=mirror.height
   copies.clearRect(0,0,w,h)
   copies.globalAlpha=.8*strength
   for(const side of [-1,1]){
     copies.save()
     copies.translate(w*(.5+side*strength*.313),h*.55)
     copies.scale(-.82,.82)
     copies.drawImage(renderer.domElement,-w*.5,-h*.5)
     copies.restore()
   }
 }
 function pose(t,dt,g){
   vi=qi=0
   const mood=state.mood
   const s=follow('step',g.step,dt,.09),bounce=follow('bounce',g.bounce,dt)
   const lean=follow('lean',g.lean,dt),smile=follow('smile',g.smile,dt)
   const wide=follow('wide',g.wide,dt,.16),echo=follow('echo',g.echo,dt)
   const lift=follow('lift',g.lift,dt),wave=follow('wave',g.wave,dt)
   const prayer=follow('prayer',g.prayer,dt),reach=follow('reach',g.reach,dt)
   const cheer=follow('cheer',g.cheer,dt),roll=follow('roll',g.roll,dt,.057)
   const yaw=follow('yaw',g.x/57,dt),tilt=follow('tilt',g.z/57,dt)
   const speech=follow('speech',state.mode==='speak'?state.lip:0,dt,.165)
   const pitch=follow('pitch',(g.y+(state.mode==='listen'?-3:0)+(mood==='shy'?-5:0))/57,dt)
   const breath=Math.sin(1.65*t+.12*Math.sin(.8*t)),rest=Math.sin(.92*t)
   const sway=.052*s+.012*tilt+.006*rest
   // The leg on the weight-bearing side stays planted. The free heel
   // rises only after weight has transferred to the opposite foot.
   hips.position.copy(base)
   hips.position.x+=polarity*sway*unitScale
   hips.position.y-=unitScale*(.006+.012*s*s+.008*bounce+.009*wide+.002*breath)
   turn('hips',0,.145*s,-.044*s)
   turn('spine',-.32*pitch+.07*lean,.26*yaw,.035*s+.02*rest)
   turn('chest',-.32*pitch+.06*lean-.013*breath,.34*yaw-.08*s,.36*tilt+.045*s)
   turn('neck',-.11*pitch,.14*yaw,.14*tilt)
   if(t>glance){look=(Math.random()-.5)*.2;glance=t+1.6+2.4*Math.random()}
   const gaze=follow('look',look+g.look*.24,dt,.08)
   turn('head',-.44*pitch-.036*speech+.02*Math.sin(t*1.47),.54*yaw+.57*gaze,.63*tilt+.022*rest)
   for(const {sign:k,prefix,leg,arm,wrist} of sides){
     turn(prefix+'Eye',follow(prefix+'EyeY',g.up*.17,dt,.07),gaze*.61,0)
     const step=ease((-k*s-.18)/.82)
     const foot=vec().copy(leg.end).addScaledVector(vec(.008*k*step,.023*step,.032*step),unitScale)
     leg.solve(foot,vec(k*.21,0,1),false)
     const shoulder=bone(prefix+'UpperArm').getWorldPosition(vec())
     const hand=vec(k*(.34+.065*rest),-.915,.11+.045*breath)
     hand.lerp(vec(k*(.59+.21*k*s),-.69+.19*k*s,.31+.14*k*s),wide)
     hand.lerp(vec((k*.016*unitScale-shoulder.x)/arm.len,-.205,.55),prayer)
     hand.lerp(vec(k*.72,.59,.16),cheer)
     if(k<0){
       hand.lerp(vec(.10,-.095,.65),lift)
       hand.lerp(vec(-.63+roll*.28,.16+roll*.09,.32),wave)
       hand.lerp(vec(-.43,.81,.32),reach)
     }
     const target=shoulder.addScaledVector(hand,arm.len)
     const bend=Math.max(prayer,cheer,k<0?Math.max(reach,wave,lift):0)
     arm.solve(target,vec(k*(.72-.4*bend),-.9,-.66+1.04*bend),true,dt)
     const handBone=bone(prefix+'Hand')
     const straight=quat().setFromAxisAngle(vec(0,0,1),k*Math.PI/2+(k<0?roll:0))
     straight.premultiply(quat().setFromAxisAngle(vec(0,1,0),k*((k<0?wave:0)*1.5+cheer*1.24)))
     const goal=straight.multiply(quat().setFromAxisAngle(vec(0,1,0),legacy?Math.PI:0))
     const raised=Math.max(prayer,cheer,k<0?Math.max(reach,wave):0)
     // Follow the desired local wrist orientation over time, rather
     // than interpolating from a moving start across a 180° boundary.
     const local=world(handBone.parent).invert().multiply(goal)
     const weight=ease((raised-.16)/.74)
     const wristTarget=quat().slerp(local,weight)
     wrist.rotateTowards(wristTarget,Math.min(5*dt,wrist.angleTo(wristTarget)*(1-Math.exp(-dt/.055))))
     handBone.quaternion.copy(wrist)
     for(const finger of ['Index','Middle','Ring','Little']){
       const bend=(.14+.045*['Index','Middle','Ring','Little'].indexOf(finger))*(1-Math.max(wave,cheer,prayer,reach))
       turn(prefix+finger+'Proximal',0,0,-k*bend)
       turn(prefix+finger+'Intermediate',0,0,-k*bend*.65)
     }
   }
   if(t>=next){blink=t;next=t+2.8+Math.random()*3.1}
   const blinkAmount=Math.max(0,1-Math.abs(t-blink-.095)/.095)
   const left=Math.max(blinkAmount,follow('l',g.left,dt,.038))
   const right=Math.max(blinkAmount,follow('r',g.right,dt,.038))
   if(wink){face('blinkLeft',left);face('blinkRight',right)}
   else face('blink',Math.max(left,right))
   face('relaxed',.55*smile+follow('happy',mood==='happy'?.35:.075,dt))
   face('sad',follow('sad',mood==='sad'?.65:0,dt))
   face('angry',follow('puff',g.puff*.4,dt))
   const surprise=follow('surprise',mood==='surprise'?.52:g.raise,dt)
   face('surprised',surprise);face('Surprised',surprise)
   if(previous && previous!==state.expression)face(previous,0)
   previous=state.expression
   if(previous)face(previous,1)
   face('aa',state.mode==='speak'?state.lip:previous==='aa'?1:0)
   const aspect=360/648
   const portraitSpan=height*1.105*(1-lean*.04)
   // Reserve horizontal space for the long sleeves on phones and in
   // the overlay. Widen around the body centre, not around the forehead.
   const spread=Math.max(wide,wave,cheer,reach)
   const room=unitScale*(.92+.52*spread)/aspect
   const span=Math.max(portraitSpan,room)
   camera.top=span/2;camera.bottom=-span/2
   camera.left=-span*aspect/2;camera.right=span*aspect/2
   camera.position.y=height*1.03-portraitSpan*.47+unitScale*(.12*cheer+.14*reach)
   camera.updateProjectionMatrix()
   return echo
 }
 const clock=frameClock()
 let frameId=null
 function schedule(){
   if(!paused && !document.hidden && frameId===null)frameId=requestAnimationFrame(tick)
 }
 function visibility(){
   if(frameId!==null)cancelAnimationFrame(frameId)
   frameId=null
   clock.reset()
   schedule()
 }
 window.setPaused=value=>{paused=value;visibility()}
 document.addEventListener('visibilitychange',visibility)
 function tick(ms){
   frameId=null
   if(paused || document.hidden)return
   const plan=clock.sample(ms,state.mode!=='idle'||moves.active,state.quality,pet)
   if(!plan){schedule();return}
   const {elapsed,steps,scale}=plan
   if(quality!==state.quality || resolution!==scale)size(scale)
   let echo
   for(let n=1;n<=steps;n++){
     const now=ms*.001-(steps-n)*elapsed/steps
     echo=pose(now,elapsed/steps,moves.update(now,state))
     vrm.update(Math.min(1/30,elapsed/steps))
   }
   renderer.render(scene3,camera)
   drawEcho(echo)
   if(nextFrame){const fn=nextFrame;nextFrame=null;fn()}
   schedule()
 }
 pose(0,1/60,gesturePose('',0,1))
 vrm.update(1/60)
 physical?.reset()
 renderer.render(scene3,camera)
 if(renderer.getContext().isContextLost())throw Error('WebGL context lost during first render')
 window.avatar=vrm
 schedule()
 return {vrm,moves,afterFrame}
}
