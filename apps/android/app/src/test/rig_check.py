"""Replay the complete motion curves on FT. Sample in 3D before camera projection.
Pass a private APK (or source assets directory) followed by the output folder containing default.vrm.
Chrome/Playwright is used for the real VRM loader, renderer and spring manager.
"""
from pathlib import Path
from zipfile import ZipFile
from playwright.sync_api import sync_playwright
import sys,json
source,folder=map(Path,sys.argv[1:3])
apk=ZipFile(source) if source.is_file() else None
def load(name):
    if apk:return apk.read('assets/'+name)
    return ((folder if name=='default.vrm' else source)/name).read_bytes()
def intercept(route):
    name=route.request.url.split('?')[0].split('/')[-1]
    if name=='avatar.vrm':name='default.vrm'
    if name not in ('index.html','stage.js','avatar.js','avatar-lib.js','gestures.js','timing.js','default.vrm'):
        return route.abort()
    data=load(name)
    if name=='avatar.js':
        # Skip the GPU presentation during the dense collision scan. Run the same pose and springs.
        hook=b"window.advanceRig=(name,t,side,now,dt)=>{pose(now,dt,gesturePose(name,t,side));vrm.update(dt);drape(dt);vrm.scene.updateMatrixWorld(true)};"
        data=data.replace(b"window.avatar=vrm",hook+b"window.avatar=vrm")
    route.fulfill(body=data,content_type={'html':'text/html','js':'application/javascript','vrm':'application/octet-stream'}[name.split('.')[-1]])
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='chrome',args=['--enable-unsafe-swiftshader'])
    page=browser.new_page(viewport={'width':680,'height':480})
    page.route('**/*',intercept)
    page.goto('https://luna.invalid/index.html?vrm=1')
    for _ in range(600):
        if page.title().split('/')[-1] in ('ready','unsupported','failed'):break
        page.wait_for_timeout(200)
    assert page.title()=='luna/1/ready'
    data=page.evaluate("""()=>{
      setPaused(true)
      const {Vector3:V,Quaternion:Q}=AvatarLib, v=new V()
      const h=avatar.humanoid
      const get=name=>avatar.scene.getObjectByName(name)
      let mesh;avatar.scene.traverse(o=>{if(o.isSkinnedMesh && o.geometry.attributes.position.count===11691)mesh=o});const attr=mesh.geometry.attributes
      // Skin each candidate once, then test the actual mesh triangles under the
      // wrist with a broad AABB pass and two-sided segment/triangle intersections.
      let skin
      avatar.scene.traverse(m=>{if(m.isSkinnedMesh && m.geometry.attributes.position.count===7674)skin=m})
      const geometry=(mesh,match)=>{
        const attr=mesh.geometry.attributes.position,index=mesh.geometry.index.array
        const points=new Map(),tris=[]
        for(let i=0;i<index.length;i+=3){
          const a=index[i],b=index[i+1],c=index[i+2]
          if(!match(attr.getX(a),attr.getY(a))||!match(attr.getX(b),attr.getY(b))||!match(attr.getX(c),attr.getY(c)))continue
          for(const j of [a,b,c])if(!points.has(j))points.set(j,Object.assign(new V(),{bindId:j}))
          tris.push([points.get(a),points.get(b),points.get(c)])
        }
        if(!tris.length)throw Error("empty mesh sample")
        return ()=>{
          for(const [j,pos] of points)mesh.applyBoneTransform(j,pos.fromBufferAttribute(attr,j)).applyMatrix4(mesh.matrixWorld)
          return tris
        }
      }
      const e1=new V(),e2=new V(),dir=new V(),cross=new V(),off=new V(),other=new V()
      function pierces(a,b,c,p,q,r){
        e1.subVectors(b,a);e2.subVectors(c,a)
        function hits(x,y){
          dir.subVectors(y,x);cross.crossVectors(dir,e2)
          const det=e1.dot(cross)
          if(Math.abs(det)<1e-12)return false
          off.subVectors(x,a)
          const u=off.dot(cross)/det
          if(u<0||u>1)return false
          other.crossVectors(off,e1)
          const v=dir.dot(other)/det
          if(v<0||u+v>1)return false
          const depth=e2.dot(other)/det
          return depth>0 && depth<1
        }
        return hits(p,q)||hits(q,r)||hits(r,p)
      }
      const bounds=(a,b,c)=>[Math.min(a.x,b.x,c.x),Math.max(a.x,b.x,c.x),Math.min(a.y,b.y,c.y),Math.max(a.y,b.y,c.y),Math.min(a.z,b.z,c.z),Math.max(a.z,b.z,c.z)]
      function outside(a,b,c,m){
        return a.x<m[0]&&b.x<m[0]&&c.x<m[0] || a.x>m[1]&&b.x>m[1]&&c.x>m[1] ||
               a.y<m[2]&&b.y<m[2]&&c.y<m[2] || a.y>m[3]&&b.y>m[3]&&c.y>m[3] ||
               a.z<m[4]&&b.z<m[4]&&c.z<m[4] || a.z>m[5]&&b.z>m[5]&&c.z>m[5]
      }
      function contact(hand,cloth){
        const box=[Infinity,-Infinity,Infinity,-Infinity,Infinity,-Infinity]
        for(const t of hand)for(const p of t){
          box[0]=Math.min(box[0],p.x);box[1]=Math.max(box[1],p.x)
          box[2]=Math.min(box[2],p.y);box[3]=Math.max(box[3],p.y)
          box[4]=Math.min(box[4],p.z);box[5]=Math.max(box[5],p.z)
        }
        for(const [a,b,c] of cloth){
          if(outside(a,b,c,box))continue
          const small=bounds(a,b,c)
          for(const [p,q,r] of hand)if(!outside(p,q,r,small) &&
              (pierces(a,b,c,p,q,r)||pierces(p,q,r,a,b,c)))return [p.bindId,a.bindId]
        }
        return false
      }
      const palms=[-1,1].map(k=>geometry(skin,x=>x*k>.551))
      const cuffs=[-1,1].map(k=>geometry(mesh,(x,y)=>x*k>.31 && y>1.03))
      const sides=['right','left'].map((side,i)=>{
        const suffix=i?'Left':'Right'
        const hand=h.getRawBoneNode(side+'Hand')
        const pads=['Thumb','Index','Middle','Ring','Little'].map(d=>h.getRawBoneNode(side+d+'Distal'))
        const bones=[...pads,hand,h.getRawBoneNode(side+'LowerArm'),h.getRawBoneNode(side+'UpperArm')]
        const tails=[1,2,3].map(n=>get('Acs_CenterSleeve_00'+n+'_'+suffix))
        tails.push(get('Acs_CenterSleeve_003_'+suffix+'_end'))
        const ids=[]
        for(let j=0;j<attr.position.count;j++)
          if(attr.position.getX(j)*(i?1:-1)>.31 && attr.position.getY(j)>1.05)ids.push(j)
        return {hand,pads,bones,tails,prev:bones.map(()=>new Q()),ids}
      })
      let now=0, dt=1/30, total=0
      const report={}
      for(const direction of [1,-1])for(const [name,length] of Object.entries(duration)){

        const r={contacts:[],frames:0,angle:0,down:1,near:0,closest:1000,minWrist:1,spread:0}
        for(let frame=0;frame<Math.ceil(30*length)+30;frame++){
          const time=frame*dt
          now+=dt;total++;r.frames++
          advanceRig(time<length ? name:'',time,direction,now,dt)
          const a=new V().setFromMatrixPosition(sides[0].hand.matrixWorld)
          const b=new V().setFromMatrixPosition(sides[1].hand.matrixWorld)
          r.minWrist=Math.min(r.minWrist,a.distanceTo(b))
          for(const [i,{hand,pads,bones,tails,prev,ids}] of sides.entries()){
            for(let j=0;j<bones.length;j++){
              const bone=bones[j]
              if(!bone.matrixWorld.elements.every(Number.isFinite))throw Error(name)
              if(frame>0)r.angle=Math.max(r.angle,prev[j].angleTo(bone.quaternion)*180/Math.PI)
              prev[j].copy(bone.quaternion)
            }
            for(let j=1;j<tails.length;j++){
              const d=v.setFromMatrixPosition(tails[j-1].matrixWorld).sub(new V().setFromMatrixPosition(tails[j].matrixWorld))
              r.down=Math.min(r.down,d.normalize().y)
            }
            const wrist=i?b:a
            const tips=pads.map(p=>new V().setFromMatrixPosition(p.matrixWorld))
            if(!i && time>1 && time<1.7)r.spread=Math.max(r.spread,Math.min(...tips.slice(1).map((p,j)=>Math.abs(p.x-tips[j].x))))
            const hit=contact(palms[i](),cuffs[i]())
            if(hit)r.contacts.push([i,frame,...hit])
            if(wrist.y<.91)continue
            let min=Infinity
            for(const j of ids){
              mesh.applyBoneTransform(j,v.fromBufferAttribute(attr.position,j)).applyMatrix4(mesh.matrixWorld)
              if(v.distanceToSquared(wrist)>.029)continue
              for(const finger of tips)min=Math.min(min,finger.distanceToSquared(v))
            }
            if(min<.007*.007)r.near++
            r.closest=Math.min(r.closest,Math.sqrt(min)*1000)
          }
        }
        report[direction>0?name:name+'-side2']=r
      }
      return {total,report}
    }""")
    browser.close()
(folder/"rig-check.json").write_text(json.dumps(data,indent=2))
table=data["report"]
print("frames",data["total"],"clips",len(table),"min down",min(v["down"] for v in table.values()))
print("peak joint change per frame",sorted([(round(v["angle"],2),k) for k,v in table.items()],reverse=True)[:10])
print("finger probes closer than 7mm",[(k,v["near"],round(v["closest"],1)) for k,v in table.items() if v["near"]])
print("palm vs cuff",[(k,len(v["contacts"]),v["contacts"][:2]) for k,v in table.items() if v["contacts"]])
for name in ("peace","wave","prayer","clap"):print(name,table[name])

assert len(table)==104 and min(r["down"] for r in table.values())>.35
assert table["wave"]["spread"]>.008
assert all(r["angle"]<25 for r in table.values())
assert all(v["near"]==0 and not v["contacts"] for v in table.values())
