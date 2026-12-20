'use strict';
window.createVrmController = async function (bytes, canvas) {
  const state = {mode:'idle', mood:'neutral', lip:0, quality:1, expression:null};
  const {vrm,moves,afterFrame} = await startAvatar(bytes,canvas,state);
  const names=Object.keys(duration);
  const legacyMotion={Greet:'wave',ReactError:'startle',Idle:'nod'};
  const legacyFace={smile:'happy',tears:'sad',tear_drop:'sad',narrow_eyes:'relaxed'};
  const expressions=Object.keys(vrm.expressionManager?.expressionMap || {})
    .filter(name=>/^[\p{L}\p{N}_ -]{1,60}$/u.test(name));
  const expressionManager={
    definitions:expressions.map(Name=>({Name})), expressions, currentExpression:null,defaultExpression:null,
    loadExpression:index=>expressions[index]
  };
  const motionState = {currentPriority:0,reservePriority:0};
  let done;
  function stopAllMotions() {
    clearTimeout(done);
    moves.cancel();
    Object.assign(motionState,{currentGroup:null,currentIndex:null,currentPriority:0});
  }
  const manager={
    state:motionState, expressionManager, stopAllMotions,
    definitions:Object.fromEntries(names.map(Name=>[Name,[{Name}]])),
    loadMotion:(group,index)=>index===0 && names.includes(group)
  };
  const base={x:0,y:0,width:300,height:540};
  const pair=(x,y)=>({x,y,set(a,b){this.x=a;this.y=b;}});
  return {
    canvas, state, afterFrame, internalModel:{motionManager:manager},
    pivot:pair(0,0),scale:pair(1,1),position:pair(0,0),
    getLocalBounds(){return base;},
    getBounds(){
      const {scale,pivot,position}=this;
      const box={x:position.x-pivot.x*scale.x,y:position.y-pivot.y*scale.y,
        width:base.width*scale.x,height:base.height*scale.y};
      for(const el of canvas.parentElement.querySelectorAll('canvas')){
        Object.assign(el.style,{position:'absolute',left:box.x+'px',top:box.y+'px',width:box.width+'px',height:box.height+'px'});
      }
      return box;
    },
    motion(group,index=0,priority=2){
      if(Object.hasOwn(legacyMotion,group))group=legacyMotion[group];
      if(!manager.loadMotion(group,index)||motionState.currentPriority>priority)return false;
      stopAllMotions();
      moves.play(group,performance.now()/1000,true);
      Object.assign(motionState,{currentGroup:group,currentIndex:index,currentPriority:priority});
      done=setTimeout(stopAllMotions,duration[group]*1000);
      return true;
    },
    expression(name){
      if(!expressions.includes(name)&&Object.hasOwn(legacyFace,name))name=legacyFace[name];
      if(!expressions.includes(name))return false;
      state.expression=expressionManager.currentExpression=name;
      return true;
    },
    resetExpression(){state.expression=expressionManager.currentExpression=null;},
    on(event,callback){
      if(event==='pointertap')canvas.addEventListener('click',()=>{moves.touch(performance.now()/1000);callback();});
    }
  };
};
