"""Render directly from a private APK or a development asset folder using headless Chrome."""
from pathlib import Path
from zipfile import ZipFile
from playwright.sync_api import sync_playwright
import sys,json,struct,wave,io,math,array
src,folder=map(Path,sys.argv[1:3])
apk=ZipFile(src) if src.is_file() else None
def read(n):
    if n=='avatar.vrm': n='default.vrm'
    return apk.read('assets/'+n) if apk else ((folder if n=='default.vrm' else src)/n).read_bytes()
if apk:
    names=apk.namelist()
    assert not [n for n in names if n.endswith(('.moc3','.model3.json','.flac','.pth')) or any(k in n.lower() for k in ['cubism','live2d','pixi.min','assets/gsv/'])]
    assert 'assets/haya-ja.zip' in names and 'assets/lite-v25.gguf' in names
    import hashlib
    with apk.open('assets/haya-ja.zip') as voice, (folder/'haya-ja.zip').open('rb') as original:
        assert hashlib.file_digest(voice, "sha256").digest()==hashlib.file_digest(original, "sha256").digest()
    assert 'assets/pocket-ja.zip' not in names and 'lib/arm64-v8a/libluna_jtalk.so' in names and 'assets/haya.sha256' in names and len([n for n in names if n.startswith('assets/idle/') and n.endswith('.wav')])==120
vrm=read('default.vrm')
assert vrm==(folder/'default.vrm').read_bytes()
def intercept(route):
    n=route.request.url.split('?')[0].split('/')[-1]
    typ={'js':'application/javascript','html':'text/html','png':'image/png','vrm':'application/octet-stream'}
    if n=='rest.png' and not apk:return route.fulfill(status=204)
    if n not in ('rest.png','index.html','avatar.vrm','avatar-lib.js','gestures.js','stage.js','timing.js','avatar.js'): return route.abort()
    route.fulfill(body=vrm if n=='avatar.vrm' else read(n),content_type=typ[n.split('.')[-1]])
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='chrome',args=['--enable-unsafe-swiftshader'])
    page=browser.new_page(viewport={'width':900,'height':600})
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.on('console',lambda m: print(m.type,m.text[:350],flush=True) if m.type in ['error','warning','log'] else None)
    page.route('**/*',intercept)
    # Controlled animation clock. Run pose integration at real substep sizes independent of software GPU speed.
    page.add_init_script("""(()=>{
      let ms=0,id=0;const queue=new Map()
      performance.now=()=>ms
      window.requestAnimationFrame=f=>{queue.set(++id,f);return id}
      window.cancelAnimationFrame=id=>queue.delete(id)
      const pixel=new Uint8Array(4)
      window.advance=n=>{
        const gl=document.getElementById('actor').getContext('webgl2')
        for(let i=0;i<n;i++){ms+=80;const callbacks=[...queue.values()];queue.clear();callbacks.forEach(cb=>cb(ms))
          // Drain the software renderer when advancing the synthetic clock.
          if(i%4===0 || i===n-1)gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
          if(gl.isContextLost())throw Error('context lost at '+ms)
        }
      }
    })()""")
    page.goto('https://luna.invalid/index.html?vrm=1')
    for _ in range(450):
        if page.title().split('/')[-1] in ('ready','unsupported','failed'):break
        page.wait_for_timeout(200)
    print(page.title(),errors,flush=True)
    assert page.title()=='luna/1/ready'
    print(page.evaluate("""()=>[avatar.meta.name,avatar.springBoneManager.joints.size,avatar.humanoid.getNormalizedBoneNode('head').position.toArray(),avatar.expressionManager.expressions.map(e=>e.expressionName)]"""),flush=True)
    page.evaluate("feed({mode:'idle',lip:0,bins:[],quality:1,autoActions:false,serial:0,mood:'neutral'})")
    page.evaluate("advance(4)")
    if not apk:
        page.evaluate("['hall','ornament','wave'].forEach(id=>el(id).hidden=true)")
        page.screenshot(path=folder/'rest.png',omit_background=True)
        page.evaluate("['hall','ornament','wave'].forEach(id=>el(id).hidden=false)")
    page.screenshot(path=folder/'stage.png')
    # Track motion relative to the head in the supplied FT skeleton, independent of camera zoom.
    model=json.loads(vrm[20:20+struct.unpack_from("<I",vrm,12)[0]])
    neutral={n['name']:n['rotation'] for n in model['nodes'] if n['name'].startswith('Acs_SideHair_') and 'end' not in n['name']}
    assert len(neutral)==10
    page.evaluate("""neutral=>{
        const strands=Object.entries(neutral).map(([name,q])=>{
            const bone=avatar.scene.getObjectByName(name)
            return {bone,base:new AvatarLib.Quaternion(...q).normalize(),name}
        })
        window.hairStats=()=>strands.map(({bone,base,name})=>[name,
           +(bone.quaternion.angleTo(base)*180/Math.PI).toFixed(2)])
    }""",neutral)
    print("side hair idle",page.evaluate("hairStats()"),flush=True)

    stats=page.evaluate("""()=>{
        const peak={},min={}
        for(const [clip,steps] of [['tilt',24],['shake',23],['wave',41],['dance',80],['',45]]){
            previewGesture(clip)
            for(let i=0;i<steps;i++){
                advance(1)
                for(const [n,v] of hairStats()){
                    peak[n]=Math.max(peak[n]||0,v)
                    min[n]=Math.min(min[n]??180,v)
                }
            }
        }
        return [peak,hairStats()]
    }""")
    print("side hair peak & settled",stats,flush=True)
    for side in ('Left','Right'):
        root='Acs_SideHair_A001_'+side
        assert stats[0][root]<=3.05 and dict(stats[1])[root]<1.5,stats
    assert page.evaluate("""()=>{
        const joints=[...avatar.springBoneManager.joints]
        const locks=joints.filter(j=>j.bone.name.startsWith('Acs_SideHair_A'))
        const tails=joints.filter(j=>j.bone.name.startsWith('Acs_Twintail_'))
        // Each pair of adjacent nodes creates one simulated joint.
        console.log('joint counts',locks.length,tails.length)
        return ['Left','Right'].every(side=>
          locks.some(j=>j.bone.name==='Acs_SideHair_A001_'+side && !j.colliderGroups.length) &&
          tails.filter(j=>j.bone.name.endsWith(side) && j.colliderGroups.length>0).length===4)
    }""")
    def preview(name,n):
        info=page.evaluate("""([name,n])=>{
            previewGesture(name);advance(n)
            let finite=true,weights={}
            avatar.scene.traverse(o=>{
              if(!o.matrixWorld.elements.every(Number.isFinite))finite=false
              if(o.morphTargetDictionary)for(const [key,i] of Object.entries(o.morphTargetDictionary)){
                const v=o.morphTargetInfluences[i]
                if(!Number.isFinite(v))finite=false
                if(v>.1)weights[key]=+v.toFixed(2)
              }
            })
            return [finite,weights]
        }""",[name,n])
        print(name,info,flush=True)
        assert info[0]
        page.screenshot(path=folder/(name+'.png'))
    for name,n in [('peace',16),('wave',17),('clap',13),('stretch',17),('point',17),('salute',15),('spark',14),('sway',18),('thinker',18),('tear',14),('listenEar',15),('prayer',16)]:
        preview(name,n)
    page.evaluate("previewGesture('');feed({...state,mode:'speak',lip:.77,bins:Array(18).fill(.58)});advance(5)")
    values=page.evaluate("""()=>{
        const sizes=[]
        avatar.scene.traverse(o=>{if(o.morphTargetInfluences)sizes.push(o.morphTargetInfluences.length)})
        return [sizes,...['aa','ih','oh','ou','ee'].map(k=>avatar.expressionManager.getValue(k))]
    }""")
    print('morphs and vowels',values,flush=True)
    assert 0<max(values[0])<60 and min(values[1:])>0
    page.evaluate("feed({...state,mode:'idle',lip:0,bins:[]});advance(3)")
    assert page.evaluate("['aa','ih','oh','ou','ee'].every(k=>!avatar.expressionManager.getValue(k))")
    page.set_viewport_size({'width':440,'height':820})
    page.wait_for_timeout(250)
    page.evaluate("previewGesture(''); advance(16)")
    page.screenshot(path=folder/'portrait.png')
    assert (folder/'portrait.png').stat().st_size>130000
    page.evaluate("setPet(true);advance(12)")
    page.screenshot(path=folder/'pet.png',omit_background=True)
    if apk:
        # Use a real HayaKoe signal to drive and inspect the remapped FT mouth.
        with wave.open(io.BytesIO(apk.read(next(n for n in names if n.startswith('assets/idle/') and n.endswith('.wav'))))) as w:
            pcm=array.array('h',w.readframes(w.getnframes()))
        rms=max(math.sqrt(sum((x/32768)**2 for x in pcm[i:i+768])/768) for i in range(0,len(pcm)-768,480))
        level=min(.95,math.sqrt(max(0,(rms-.003)*4.1)))
        lip=page.evaluate("""level=>{
            feed({...state,mode:'speak',lip:level,bins:[]});advance(3)
            let aa=0
            avatar.scene.traverse(o=>{
                const id=o.morphTargetDictionary?.['vrc.v_aa']
                if(id!=null)aa=Math.max(aa,o.morphTargetInfluences[id])
            })
            feed({...state,mode:'idle',lip:0});advance(3)
            return aa
        }""",level)
        print('PCM lip',level,lip,flush=True)
        assert lip>.1
        page.set_viewport_size({'width':560,'height':380})
        page.wait_for_timeout(200)
        page.evaluate("setPet(false); feed({...state,quality:0,full:true});advance(15)")
        page.screenshot(path=folder/'full.png')
        # Give the GPU a presentation opportunity between clips. Batching
        # a thousand frames into one JS task can exhaust the browser queue.
        passes=0
        for cue in page.evaluate('Object.keys(duration)'):
            page.evaluate("""id=>{
                previewGesture(id)
                advance(Math.ceil(duration[id]*.52/.08))
                avatar.scene.traverse(o=>{
                    if(!o.matrixWorld.elements.every(Number.isFinite) ||
                    (o.morphTargetInfluences && !o.morphTargetInfluences.every(Number.isFinite)))throw Error(id)
                })
                if(el('actor').getContext('webgl2').isContextLost())throw Error('lost during '+id)
            }""",cue)
            page.wait_for_timeout(65)
            assert page.title()=='luna/1/ready',cue
            passes+=1
        print('stage cues',passes,flush=True)
        assert passes==52
        page.evaluate("previewGesture('');advance(5);setPaused(true)")
        assert page.evaluate("()=>{advance(10);return document.title}")=='luna/1/ready'
        page.evaluate("setPaused(false);advance(5)")
    assert not errors,errors
    print('PASS')
    browser.close()
