'use strict'
async function startAvatar(){
 const {Vector3:V,Quaternion:Q}=AvatarLib
 const loader=new AvatarLib.GLTFLoader()
 loader.register(parser=>new AvatarLib.VRMLoaderPlugin(parser))
 const gltf=await loader.loadAsync('avatar.vrm')
 const vrm=gltf.userData.vrm
 if(!vrm)throw Error('Invalid VRM')
 const legacy=vrm.meta.metaVersion==='0'
 const polarity=legacy?-1:1
 AvatarLib.VRMUtils.rotateVRM0(vrm)
 AvatarLib.VRMUtils.removeUnnecessaryVertices(vrm.scene)
 AvatarLib.VRMUtils.combineSkeletons(vrm.scene)
 // The FT mesh has 212 channels per face primitive. Only upload the authored
 // expression bindings and the tracking channels used by this stage. Plan
 // all remaps before mutating any shared geometry or expression index.
 function compactFT(){
   if(vrm.meta.name!=='月见一万代_FT' || !vrm.expressionManager)return
   // The FT skin bakes the resting sleeve's black shadow into the forearm UVs.
   // With sliding cuffs, sample the neighbouring shaded wrist band for that
   // region only. Keep hand, nails and all other materials exactly as authored.
   vrm.scene.traverse(mesh=>{
     if(mesh.material?.name!=='mat_ycy_skin_UTS')return
     const {position,uv}=mesh.geometry.attributes
     if(!uv || position.count!==7674)return
     for(let i=0;i<position.count;i++){
       const distance=Math.abs(position.getX(i))
       if(distance<.28 || distance>.495 || position.getY(i)<1.18)continue
       const u=uv.getX(i)
       const edge=.049+.005*unit((.49-distance)/.14)
       const side=Math.min(edge,u,1-u)
       uv.setXY(i,u<.5?side:1-side,Math.min(.403,Math.max(.32,uv.getY(i))))
     }
     uv.needsUpdate=true
   })
   const keep=/^(_10[146]_(FC|EL)_|_209_FC_|_30[34]_(FC|EB)_|_40[123]_FC_|_50[134]_MD_|CheekPuff$|じと目$)/
   const used=new Map(),binds=[]
   vrm.scene.traverse(o=>{
     if(!o.morphTargetInfluences || !o.morphTargetDictionary)return
     let group=used.get(o.geometry)
     if(!group)used.set(o.geometry,group={meshes:[],keys:new Set()})
     group.meshes.push(o)
     for(const [key,i] of Object.entries(o.morphTargetDictionary))if(keep.test(key))group.keys.add(i)
   })
   for(const ex of vrm.expressionManager.expressions){
     if(!ex.binds)return
     for(const bind of ex.binds){
       if(!bind.primitives)continue
       for(const mesh of bind.primitives){
         const group=used.get(mesh.geometry)
         if(!group)return
         group.keys.add(bind.index)
       }
       binds.push(bind)
     }
   }
   for(const group of used.values())group.ids=[...group.keys].sort((a,b)=>a-b)
   const next=binds.map(b=>b.primitives.map(m=>used.get(m.geometry).ids.indexOf(b.index)))
   if(next.some(list=>!list.length || list.some(i=>i<0 || i!==list[0])))return
   for(const [geometry,{meshes,ids}] of used){
     if(!ids.length)continue
     for(const [key,attr] of Object.entries(geometry.morphAttributes))
       geometry.morphAttributes[key]=ids.map(i=>attr[i])
     for(const mesh of meshes){
       mesh.morphTargetInfluences=ids.map(i=>mesh.morphTargetInfluences[i])
       const dict={}
       for(const [key,i] of Object.entries(mesh.morphTargetDictionary))if(ids.includes(i))dict[key]=ids.indexOf(i)
       mesh.morphTargetDictionary=dict
     }
   }
   binds.forEach((bind,i)=>{bind.index=next[i][0]})
 }
 compactFT()
 const scene3=new AvatarLib.Scene()
 scene3.add(vrm.scene)
 const renderer=new AvatarLib.WebGLRenderer({canvas:el('actor'),alpha:true,antialias:true})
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
   return {end,len:l+r,solve(target,pole,hand,dt,fan=0){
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
       const down=vec(fan,-1,0),cloth=(panels.length?vec(0,-1,0):vec(0,0,-1)).applyQuaternion(forearm)
       const vertical=down.addScaledVector(lower,-down.dot(lower))
       const hang=vertical.length()
       if(hang>.00001){
         vertical.normalize()
         const roll=Math.atan2(lower.dot(vec().copy(cloth).cross(vertical)),cloth.dot(vertical))
         const targetRoll=Math.max(-2.35,Math.min(2.35,roll))*ease(hang/.72)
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
   if(/Skirt|Sleeve/.test(joint.bone.name))joint.settings.dragForce=Math.max(.23,joint.settings.dragForce)
 }
 // FT's temple locks are rooted inside the head sphere. With the authored
 // radius their first segment cannot reach the outside even at full length.
 // Exempt only these short locks. Leave the ponytails and bangs collidable.
 const temples=[]
 if(vrm.meta.name==='月见一万代_FT'){
   const skull=vrm.humanoid.getRawBoneNode('head')
   for(const joint of physical?.joints||[]){
     const node=joint.bone
     if(!/^Acs_SideHair_A00[12]_(Left|Right)1?$/.test(node.name))continue
     const root=node.parent===skull
     joint.colliderGroups=joint.colliderGroups.filter(group=>
       !group.colliders.some(c=>c.parent===skull))
     joint.settings.stiffness=root?1.85:1.36
     joint.settings.dragForce=root?.72:.57
     const bind=node.quaternion.clone().normalize()
     temples.push({node,bind,pose:bind.clone(),limit:(root?3:6)*Math.PI/180})
   }
 }
 function settleTemples(dt){
   for(const {node,bind,pose,limit} of temples){
     const target=quat().copy(bind).rotateTowards(node.quaternion,limit)
     pose.slerp(target,1-Math.exp(-dt/.058))
     node.quaternion.copy(pose)
     node.updateMatrix()
     node.updateWorldMatrix(true,false)
   }
 }
 // A cuff follows the forearm, not the hand. The hanging fabric has its
 // own world-space particles so it can lag and settle independently of wrist roll.
 const panels=[]
 for(const side of sides){
   const suffix=side.sign>0?'Left':'Right'
   const chain=[1,2,3].map(i=>vrm.scene.getObjectByName('Acs_CenterSleeve_00'+i+'_'+suffix))
   const tip=vrm.scene.getObjectByName('Acs_CenterSleeve_003_'+suffix+'_end')
   if(!tip || !chain.every(Boolean))continue
   const cuff=chain[0].parent
   const frills=['A','B','C','D','E'].map(key=>vrm.scene.getObjectByName('Acs_ArmSleeve_'+key+'001_'+suffix))
     .filter(Boolean).map(node=>({node,scale:node.scale.clone()}))
   const links=chain.map((node,i)=>{
     const axis=point(chain[i+1]||tip).sub(point(node))
     const length=axis.length()
     return {node,length,axis:axis.normalize(),bind:world(node).clone(),
       pos:new V(),vel:new V(),prev:new V()}
   })
   // Do not let VRM springs integrate a second solution on this same chain.
   for(const joint of [...(physical?.joints||[])]){
     if(chain.includes(joint.bone))physical.deleteJoint(joint)
   }
   const tips=frills.map(({node})=>node.children[0]?.children[0]).filter(Boolean)
     .map(node=>({node,rest:node.position.clone(),
       height:/[AE]003/.test(node.name) ? .119 : node.name.includes('C003') ? .114 : .092}))
   const restHand=point(bone(side.prefix+'Hand'))
   const wristOffset=point(cuff).sub(restHand)
   panels.push({side,cuff,frills,tips,wristOffset,restRotation:world(cuff).clone(),
     restLocal:cuff.quaternion.clone(),origin:cuff.position.clone(),baseY:cuff.position.y,root:chain[0],baseline:chain[0].position.clone(),
     links,lastAnchor:new V(),initialized:false,slide:.09})
 }
 function drape(dt){
   settleTemples(dt)
   const mid=bone('spine').getWorldPosition(vec())
   for(const fabric of panels){
     const {side,cuff,baseY,root,baseline,links,lastAnchor}=fabric
     const k=side.sign
     const wrist=bone(side.prefix+'Hand').getWorldPosition(vec())
     const elbow=bone(side.prefix+'LowerArm').getWorldPosition(vec())
     const rise=ease((wrist.y/height-.55)/.21)
     const together=ease((.21-k*(wrist.x-mid.x))/.15)*rise
     // Pull the frill back farther when gravity drops it over the hand. The opening
     // stays perpendicular to the forearm, clear of the thumb and knuckles.
     const slide=.09-.045*rise+.007*together
     fabric.slide+=(slide-fabric.slide)*(1-Math.exp(-dt/.059))
     for(const {node,scale} of fabric.frills){
       node.scale.copy(scale)
       node.scale.y*=.78+.018*rise+.128*together
       node.scale.z*=1-.15*together
       node.updateMatrix()
     }
     cuff.position.copy(fabric.origin)
     cuff.position.y=baseY-fabric.slide
     cuff.quaternion.copy(fabric.restLocal)
     const fold=ease((.157-k*(wrist.x-mid.x))/.077)*rise*ease((wrist.y-elbow.y+.01)/.133)
     if(fold>0){
       const turn=quat().setFromAxisAngle(vec(0,0,1),k*1.59)
       const top=vec().copy(fabric.wristOffset).applyQuaternion(turn).add(wrist)
       top.x+=k*.025;top.y-=.037;top.z+=.017
       cuff.position.lerp(cuff.parent.worldToLocal(top),fold)
       const q=world(cuff.parent).invert().multiply(turn).multiply(fabric.restRotation)
       cuff.quaternion.slerp(q,fold)
     }
     cuff.updateMatrix()
     cuff.updateWorldMatrix(true,false)
     // Local correction only at the last ruffle joint so spring integration
     // on its parents never accumulates a wrist offset from the previous frame.
     const axis=vec().copy(wrist).sub(elbow).normalize()
     const clearanceWeight=rise*ease((wrist.y-elbow.y+.03)/.095)
     for(const tip of fabric.tips){
       const parent=tip.node.parent
       parent.updateWorldMatrix(true,false)
       const mark=vec().copy(tip.rest).applyMatrix4(parent.matrixWorld)
       const excess=mark.y+tip.height+.012*together-wrist.y
       mark.y-=Math.min(.069,Math.max(0,excess))*clearanceWeight
       const along=vec().copy(mark).sub(wrist).dot(axis)
       mark.addScaledVector(axis,-Math.min(.083,Math.max(0,along+tip.height+.009))*(1-fold))
       tip.node.position.copy(parent.worldToLocal(mark))
       tip.node.updateMatrix()
       tip.node.updateWorldMatrix(false,true)
     }
     const anchor=vec().copy(baseline).applyMatrix4(cuff.matrixWorld)
     const out=k*(anchor.x-mid.x)
     // Keep the inside edge of each broad panel on its own side of the
     // torso. Leave room for the chest ornament when wrists come together.
     const clearance=.172+.051*rise-.043*together
     anchor.x=mid.x+k*Math.max(clearance,out)
     anchor.y=Math.min(anchor.y,elbow.y-.072)
     // The pink ornament projects beyond the chest. Hold the inside of
     // the panel ahead of it until the hem clears its lower edge.
     const front=mid.z+.35*together
     const hang=ease((elbow.y-wrist.y+.07)/.21)
     anchor.x+=k*hang*.074
     anchor.z=mix(Math.max(anchor.z,front),Math.min(anchor.z,wrist.z-.225),hang)
     root.position.copy(cuff.worldToLocal(vec().copy(anchor)))
     root.updateMatrix()
     root.updateWorldMatrix(false,false)

     const spread=unit((k*(wrist.x-mid.x)-.20)*3.5)
     const rest=vec(k*(.13+.1*spread-.107*together),-1,.045).normalize()
     if(!fabric.initialized || anchor.distanceToSquared(lastAnchor)>.15){
       let parent=anchor
       for(const link of links){
         link.pos.copy(parent).addScaledVector(rest,link.length)
         link.vel.set(0,0,0)
         parent=link.pos
       }
       lastAnchor.copy(anchor)
       fabric.initialized=true
     }
     // Semi-implicit gravity and bending elasticity, then inextensible
     // segment projection. Bound the step during idle and after stalls.
     const elapsed=Math.min(dt,1/30)
     const steps=Math.ceil(elapsed*120)
     const delta=elapsed/steps
     const damping=Math.exp(-6.8*delta)
     for(let n=1;n<=steps;n++){
       let parent=vec().lerpVectors(lastAnchor,anchor,n/steps)
       let tangent=rest
       for(const link of links){
         const {pos,prev,vel,length}=link
         prev.copy(pos)
         const target=vec().copy(rest).lerp(tangent,.32).normalize()
         const force=vec().copy(parent).addScaledVector(target,length).sub(pos)
         vel.addScaledVector(force,68*delta)
         vel.y-=9.81*delta
         vel.multiplyScalar(damping)
         pos.addScaledVector(vel,delta)
         // Project the panel away from the body and the other sleeve.
         const inner=.209-.02*together+.046*unit((1.05-pos.y)*2)
         pos.x=mid.x+k*Math.max(inner,k*(pos.x-mid.x))
         const avoid=ease((pos.y-.76)/.21)*together
         pos.z+=Math.max(0,front-pos.z)*avoid
         const dir=vec().copy(pos).sub(parent)
         dir.y=Math.min(dir.y,-length*.64)
         dir.x=k*Math.max(-.09*length,Math.min(.56*length,k*dir.x))
         dir.z=Math.max(-.34*length,Math.min(.34*length,dir.z))
         dir.normalize()
         pos.copy(parent).addScaledVector(dir,length)
         vel.copy(pos).sub(prev).multiplyScalar(1/delta).clampLength(0,1.7)
         parent=pos
         tangent=dir
       }
     }
     lastAnchor.copy(anchor)
     let parent=anchor
     for(const link of links){
       const dir=vec().copy(link.pos).sub(parent).normalize()
       // Cloth width turns in depth as the forearms point at the viewer.
       const twist=quat().setFromAxisAngle(dir,-k*(1.05*together+.23*rise-.36*hang))
       const rotation=quat().setFromUnitVectors(link.axis,dir).multiply(link.bind).premultiply(twist)
       applyWorld(link.node,rotation)
       link.node.updateMatrix()
       link.node.updateWorldMatrix(false,false)
       parent=link.pos
     }
   }
 }
 const moves=gestures(),facial=vrm.expressionManager
 const eventTime=()=>performance.now()*.001
 window.touch=()=>moves.touch(eventTime())
 window.previewGesture=id=>id?moves.play(id,eventTime(),true):moves.cancel()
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
 // FT has empty unilateral blink presets. Cache the actual targets on face and eyeliner.
 const morphs=new Map()
 vrm.scene.traverse(mesh=>{
   if(!mesh.morphTargetInfluences)return
   for(const [key,index] of Object.entries(mesh.morphTargetDictionary||{})){
     if(!morphs.has(key))morphs.set(key,[])
     morphs.get(key).push([mesh.morphTargetInfluences,index])
   }
 })
 function morph(key,value){
   const bindings=morphs.get(key)
   if(bindings)for(const [array,index] of bindings)array[index]=unit(value)
 }
 const ft=morphs.has('_101_FC_eye_close_left') && morphs.has('_101_FC_eye_close_right')
 const wink=facial?.getExpression('blinkLeft')?.binds?.length && facial?.getExpression('blinkRight')?.binds?.length
 const mirror=document.createElement('canvas')
 el('actor').before(mirror)
 let copies
 function size(scale=resolution){
   resolution=scale
   quality=state.quality
   const longSide=pet?768:[1152,2048,2560][quality]
   renderer.setPixelRatio(resolution*Math.min(devicePixelRatio,[1,1.6,2][quality],longSide/Math.max(innerWidth,innerHeight)))
   renderer.setSize(innerWidth,innerHeight,false)
   if(copies)copies=surfaceForCopies()
 }
 function surfaceForCopies(){
   mirror.width=renderer.domElement.width;mirror.height=renderer.domElement.height
   return mirror.getContext('2d')
 }
 window.onresize=()=>{scene();size();clock.reset();schedule()}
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
     const hand=vec(k*(.344+.03*rest),-.91,.203+.019*breath)
     hand.lerp(vec(k*(.59+.21*k*s),-.69+.19*k*s,.31+.14*k*s),wide)
     hand.lerp(vec((k*.028*unitScale-shoulder.x)/arm.len,-.164,.566),prayer)
     hand.lerp(vec(k*.72,.59,.16),cheer)
     if(k<0){
       hand.lerp(vec(.10,-.095,.65),lift)
       hand.lerp(vec(-.63+roll*.28,.16+roll*.09,.32),wave)
       hand.lerp(vec(-.43,.81,.32),reach)
     }
     const h=k>0?'l':'r'
     const blend=follow(h+'Arm',g[h+'Arm'],dt,.116)
     hand.multiplyScalar(1-blend).add(vec(
       follow(h+'X',g[h+'X'],dt,.116),follow(h+'Y',g[h+'Y'],dt,.116),follow(h+'Z',g[h+'Z'],dt,.116)))
     const open=follow(h+'Open',g[h+'Open'],dt,.116)
     const curl=follow(h+'Curl',g[h+'Curl'],dt,.116)
     const target=shoulder.addScaledVector(hand,arm.len)
     const bend=Math.max(blend,prayer,cheer,k<0?Math.max(reach,wave,lift):0)
     const clap=follow(h+'Clap',g.clap,dt,.09)
     const meet=Math.max(prayer,clap)
     // Open the elbows first, then bring the palms together in front of the torso.
     arm.solve(target,vec(k*(.72-.4*bend-.21*meet),-.9-.21*meet,-.66+1.04*bend+.23*meet),true,dt,k*.62*meet)
     const handBone=bone(prefix+'Hand')
     const split=k<0?follow('v',g.peace,dt):0
     const point=k>0?follow('point',g.point,dt):0
     const greeting=Math.max(open,cheer,k<0?Math.max(wave,reach*.85):0)
     const present=follow(h+'Present',g.present,dt)*blend
     const raised=Math.max(present,greeting,clap,prayer,k<0?reach:0)
     // Turn the palm toward the viewer and let the fingers trail a wrist wave.
     const shade=k<0?follow('shade',g.shade,dt,.1):0
     const tilt=k*(-.12*prayer-.145*clap-.085*greeting)+(k<0?roll*.72-1.04*shade:0)
     const straight=quat().setFromAxisAngle(vec(0,0,1),k*Math.PI/2+tilt)
     straight.premultiply(quat().setFromAxisAngle(vec(0,1,0),-k*(greeting*1.34+.22*split-.33*shade+2.96*prayer+2.88*clap)))
     if(present>0){
       const offering=quat().setFromAxisAngle(vec(0,1,0),-k*.84)
         .multiply(quat().setFromAxisAngle(vec(0,0,1),k*.46))
         .multiply(quat().setFromAxisAngle(vec(1,0,0),-2.34))
       straight.slerp(offering,present)
     }
     const goal=straight.multiply(quat().setFromAxisAngle(vec(0,1,0),legacy?Math.PI:0))
     // Relaxed hand hangs from the wrist and eases out of a raised pose.
     const local=world(handBone.parent).invert().multiply(goal)
     const weight=ease((raised-.16)/.74)
     const wristTarget=quat().setFromAxisAngle(vec(0,0,1),-k*(.115+.029*breath+.075*wide)).slerp(local,weight)
     wrist.rotateTowards(wristTarget,Math.min(6.4*dt,wrist.angleTo(wristTarget)*(1-Math.exp(-dt/.065))))
     handBone.quaternion.copy(wrist)
     const grasp=Math.max(curl,split)
     const flat=Math.max(clap,prayer)
     const relax=1-Math.max(raised,grasp)
     const thumb=.33*relax+.15*present+.25*greeting+.48*flat+.43*grasp
     turn(prefix+'ThumbMetacarpal',0,k*thumb,-k*(.14+.27*grasp))
     turn(prefix+'ThumbProximal',0,k*(.08+.39*grasp),-k*(.09+.2*grasp))
     turn(prefix+'ThumbDistal',0,k*(.04+.32*grasp),-k*(.08+.13*grasp))
     // FT places the proximal pivots near the wrist. Most flexion belongs at
     // the next two joints, keeping the palm broad and the knuckles visible.
     for(let i=0;i<4;i++){
       const finger=['Index','Middle','Ring','Little'][i]
       const fold=i===0?curl*(1-point):Math.max(curl,i>1?split:0)
       const fan=(1.38-i)*(.097*greeting*(1-.88*shade)*(1-grasp)+.026*relax+.015*flat)
           +(i===0?.135:i===1?-.135:i===2?-.021:-.063)*split
       const loose=(.175+.036*i)*present+(.15+.048*i)*relax+.087*greeting*(1-grasp)
       turn(prefix+finger+'Proximal',0,-k*fan,-k*(.31*loose+.102*fold))
       turn(prefix+finger+'Intermediate',0,0,-k*(loose+fold*(1.12+.043*i)))
       turn(prefix+finger+'Distal',0,0,-k*(.55*loose+.98*fold))
     }
   }
   if(t>=next){blink=t;next=t+2.8+Math.random()*3.1}
   const blinkAmount=Math.max(0,1-Math.abs(t-blink-.095)/.095)
   const left=Math.max(blinkAmount,follow('l',g.left,dt,.038))
   const right=Math.max(blinkAmount,follow('r',g.right,dt,.038))
   if(ft){
     for(const part of ['FC','EL']){
       morph('_101_'+part+'_eye_close_left',left)
       morph('_101_'+part+'_eye_close_right',right)
       morph('_106_'+part+'_eye_kazarime',follow(part+'spark',g.spark,dt))
       morph('_104_'+part+'_eye_kiri',follow(part+'focus',g.focus*.68,dt))
     }
     morph('_501_MD_eye_close',Math.min(left,right))
     morph('_503_MD_eye_kazarime',follow('md',g.spark,dt))
     morph('_504_MD_eye_namida',follow('mdTear',g.tear,dt))
     morph('_401_FC_other_namida',follow('tear',g.tear,dt))
     morph('_402_FC_other_hohosome',follow('blush',Math.max(g.blush,mood==='shy'?.53:0),dt))
     morph('_403_FC_other_ase',follow('sweat',g.sweat,dt))
     morph('CheekPuff',follow('puffed',g.puff,dt))
     morph('じと目',follow('flat',g.flat*.88,dt))
     morph('_209_FC_mouth_smile',smile*.57*(1-state.lip))
     for(const part of ['EB','FC']){
       morph('_303_'+part+'_eyebrow_up',follow(part+'up',Math.max(0,g.brow),dt))
       morph('_304_'+part+'_eyebrow_down',follow(part+'down',Math.max(0,-g.brow),dt))
     }
   }else if(wink){face('blinkLeft',left);face('blinkRight',right)}
   else face('blink',Math.max(left,right))
   face('relaxed',.55*smile+follow('happy',mood==='happy'?.35:.075,dt))
   face('sad',follow('sad',mood==='sad'?.65:g.tear*.4,dt))
   face('angry',follow('puff',Math.max(g.frown*.66,g.puff*.31),dt))
   const surprise=follow('surprise',mood==='surprise'?.52:g.raise,dt)
   face('surprised',surprise);face('Surprised',surprise)
   // Spectral colour approximates vowel shape. Only the playback meter can open the mouth.
   const level=unit(state.lip||0),bins=state.bins||[]
   const weight=(i,j)=>{let sum=0;for(let n=i;n<=j;n++)sum+=bins[n]||0;return sum/(j-i+1)}
   const bright=follow('bright',unit(weight(12,16)*1.45),dt,.048)
   const round=follow('round',unit(weight(3,7)-weight(10,16)*.65),dt,.06)
   const narrow=1-level
   face('ih',level*bright*narrow*.54);face('ee',level*bright*.22)
   face('oh',level*round*.37);face('ou',level*round*narrow*.23)
   face('aa',level*Math.max(.26,1-bright*(narrow*.54+.22)-round*(.37+narrow*.23)))
   const aspect=innerWidth/innerHeight
   const framing=follow('pull',g.pull,dt,.17)
   const pull=pet?1:Math.max(framing,wide,.82*cheer,.91*reach,wave*(aspect<.82?.56:.28),.2*prayer)
   const full=follow('full',state.full?1:0,dt,.21)
   const portraitSpan=height*mix(aspect<.82?.65:.50,1.13+.12*Math.max(cheer,reach,framing),Math.max(full,pull))*(1-lean*.04)
   // Reserve horizontal space for the long sleeves on phones and in
   // the overlay. Widen around the body centre, not around the forehead.
   const spread=Math.max(framing,wide,wave,cheer,reach)
   const room=unitScale*(pet?1.22+.52*spread:Math.max(1.22*full,1.72*spread))/aspect
   const span=Math.max(portraitSpan,room)
   camera.top=span/2;camera.bottom=-span/2
   camera.left=-span*aspect/2;camera.right=span*aspect/2
   camera.position.y=height*1.03-portraitSpan*.47+unitScale*(.176*Math.max(cheer,reach,framing))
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
   const plan=clock.sample(ms,state.mode==='speak'||moves.active,state.quality,pet,state.covered && !pet)
   if(!plan){schedule();return}
   const {elapsed,steps,scale}=plan
   if(quality!==state.quality || resolution!==scale)size(scale)
   let echo
   for(let n=1;n<=steps;n++){
     const now=ms*.001-(steps-n)*elapsed/steps
     echo=pose(now,elapsed/steps,moves.update(now,state))
     vrm.update(elapsed/steps)
     drape(elapsed/steps)
   }
   renderer.render(scene3,camera)
   drawEcho(echo);bars()
   schedule()
 }
 pose(0,1/60,gesturePose('',0,1))
 vrm.update(1/60)
 drape(1/60)
 physical?.reset()
 renderer.render(scene3,camera)
 if(renderer.getContext().isContextLost())throw Error('WebGL context lost during first render')
 window.avatar=vrm
 if(window.pendingState)window.feed(window.pendingState)
 schedule()
}
