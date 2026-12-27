import * as T from 'three'
import {studio,positions} from './studio.js'
import {createState,run,action,push,phases,drawScreen} from './tasks.js'
const $=s=>document.querySelector(s),world=$('#world'),menu=$('#menu'),detail=$('#detail'),how=$('#how')
const live=location.hostname==='127.0.0.1' && /^\/[a-f0-9]{48}\/$/.test(location.pathname)
const states=positions.map((_,i)=>createState(i,live&&i===0))
const screens=positions.map(()=>Object.assign(document.createElement('canvas'),{width:800,height:416}))
let room=null,focus=-1,near=-1,keys=new Set(),drag=null,dirty=true
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches
let mobile=false
try {room=studio(world,screens)}catch(err){
 console.warn('3D 工作室未启用',err);document.body.classList.add('flat');$('#fallback').hidden=false
}
const make=(tag,txt,cl='')=>{const el=document.createElement(tag);el.textContent=txt;el.className=cl;return el}
const tags=states.map((s,i)=>{
 const tag=make('button','','tag'),entry=make('button','','info')
 tag.append(make('span','','lamp'),make('span',s.name),make('span',s.role,'role'),make('span',''))
 entry.append(make('span',s.name+' · '+s.role),make('span',''))
 tag.onclick=entry.onclick=()=>inspect(i)
 $('#labels').append(tag);menu.append(entry);return tag
})
function refresh(i){
 dirty=true
 const s=states[i], [label,tint]=phases[s.phase]
 drawScreen(s,screens[i],i)
 if(room)room.maps[i].needsUpdate=true
 tags[i].lastChild.textContent=label
 tags[i].style.setProperty('--glow',tint)
 menu.children[i].lastChild.textContent=label
 if(focus!==i)return
 $('#station').textContent='工位 0'+(i+1)+'　/　'+(s.live?'本地事件流':'模拟任务')
 $('h1').textContent=s.name+' · '+s.role
 $('#state').textContent=label;$('#state').style.background=tint
 $('#job').textContent=s.job;$('#source').textContent=s.file
 $('#description').textContent=s.detail
 $('#big').getContext('2d').drawImage(screens[i],0,0)
 $('#history').hidden=!s.events.length
 $('ol').replaceChildren(...s.events.slice().reverse().map(e=>{
   const li=make('li',e.title);li.append(make('small',e.kind));return li
 }))
 $('#do').hidden=s.live
 $('#do').textContent=({idle:'派发示例任务',working:'中止模拟任务',review:'验收这份示例',accepted:'再次模拟',stopped:'重新派发'})[s.phase]||'重试'
}
function inspect(i){
 focus=(i+3)%3;menu.hidden=true;detail.hidden=false;drag=null;keys.clear()
 document.body.classList.add('focus')
 refresh(focus);$('#report').scrollTop=0;$('#close').focus({preventScroll:true})
}
function back(){
 focus=-1;detail.hidden=true;menu.hidden=true;document.body.classList.remove('focus');keys.clear();dirty=true
}
$('#home').onclick=()=>{back();pose={...homePose()}}
$('#list').onclick=()=>menu.hidden=!menu.hidden
$('#close').onclick=back
$('#next').onclick=()=>inspect(focus+1)
$('#prev').onclick=()=>inspect(focus-1)
$('#do').onclick=()=>{const idx=focus;if(idx<0)return;action(states[idx],()=>refresh(idx))}
$('#explain').onclick=()=>{keys.clear();menu.hidden=true;how.showModal()}
$('#back').onclick=$('#exit').onclick=()=>how.close()
states.forEach((s,i)=>refresh(i))
if(live){
 const ch=new EventSource('events'),mode=$('#mode')
 mode.textContent='正在连接'
 ch.onopen=()=>{mode.textContent='01 · 本地监看';mode.dataset.live=true}
 ch.onmessage=e=>{const item=JSON.parse(e.data);push(states[0],item);refresh(0)
   if(item.phase!=='working'){ch.close();mode.textContent='01 · 本轮结束'}
 }
 ch.onerror=()=>{mode.textContent='连接中断 · 重试中';mode.dataset.live=false}
}
function seedDemo(i){
 const s=states[i]
 for(let j=0;j<4;j++){
  const [kind,title,detail]=s.steps[j]
  push(s,{kind,title,detail,phase:j===3?'review':'working'})
 }
 refresh(i)
}
seedDemo(1)
if(!live)run(states[0],()=>refresh(0))
const homePose=()=>({x:0,y:2.03,z:5.15,yaw:0,pitch:-.17})
let pose=homePose(),view=homePose()
function resize(){
 if(!room)return
 const a=innerWidth/innerHeight
 mobile=a<=1||innerWidth<=620
 const {renderer,cam}=room;cam.aspect=a
 renderer.setPixelRatio(Math.min(devicePixelRatio,1.7))
 renderer.setSize(innerWidth,innerHeight,false);dirty=true
}
function currentView(){
 if(focus<0)return pose
 // Offset the camera so the monitor and the employee sit beside the report.
 return mobile?{x:positions[focus]+.72,y:1.61,z:1.84,yaw:.35,pitch:-.86}:
  {x:positions[focus]+.78,y:1.65,z:1.36,yaw:.21,pitch:-.285}
}
const ray=new T.Raycaster()
function pick(x,y){
 if(!room)return -1
 ray.setFromCamera(new T.Vector2(x/innerWidth*2-1,1-y/innerHeight*2),room.cam)
 const [hit]=ray.intersectObjects(room.targets,false)
 return hit?room.targets.indexOf(hit.object):-1
}
world.onpointerdown=e=>{
 menu.hidden=true;if(focus>=0)return
 drag={x:e.clientX,y:e.clientY,yaw:pose.yaw,pitch:pose.pitch};world.setPointerCapture(e.pointerId)
}
world.onpointermove=e=>{
 if(!drag)return
 const dx=e.clientX-drag.x,dy=e.clientY-drag.y
 pose.yaw=drag.yaw+dx*.0042
 pose.pitch=T.MathUtils.clamp(drag.pitch+dy*.003,-.92,.62);dirty=true
}
world.onpointerup=e=>{
 if(!drag)return
 if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<6){
   const i=pick(e.clientX,e.clientY);if(i!==-1)inspect(i)
 }
 drag=null
}
world.onpointercancel=()=>drag=null
window.addEventListener('keydown',e=>{
 if(e.metaKey||e.altKey||e.ctrlKey||how.open)return
 const k=e.code
 if(k==='Escape')return back()
 if(focus>=0){if(k==='ArrowLeft')inspect(focus-1);if(k==='ArrowRight')inspect(focus+1);return}
 if(k==='KeyE'&&!e.repeat){const i=pick(innerWidth/2,innerHeight/2);if(i<0&&near<0)menu.hidden=false;else inspect(i<0?near:i);return}
 if(k==='Space'&&document.activeElement===document.body){e.preventDefault();$('#home').click()}
 keys.add(k)
})
window.addEventListener('keyup',e=>keys.delete(e.code))
window.addEventListener('blur',()=>{keys.clear();drag=null})
function walk(dt){
 if(focus>=0)return
 const key=k=>+keys.has('Key'+k),f=key('W')-key('S'),r=key('D')-key('A')
 const arrows=+keys.has('ArrowLeft')-+keys.has('ArrowRight')
 if(!f&&!r&&!arrows)return
 dirty=true
 pose.yaw+=arrows*dt*1.7
 const len=dt*2.8/Math.max(1,Math.hypot(f,r)),cs=Math.cos(pose.yaw),sn=Math.sin(pose.yaw)
 pose.x=T.MathUtils.clamp(pose.x+(cs*r-sn*f)*len,-4.12,4.12)
 pose.z=T.MathUtils.clamp(pose.z-(sn*r+cs*f)*len,.94,5.43)
 pose.y=1.66
}
let last=0
const anchor=new T.Vector3()
function animate(time){
 requestAnimationFrame(animate)
 if(time-last<28&&!dirty)return
 const dt=Math.min(.06,(time-last)/1000);last=time
 const {cam,renderer,scene,staff}=room
 walk(dt)
 const target=currentView(),blend=reduced?1:1-Math.exp(-dt*9)
 let moving=false
 for(const k in view){
   const d=target[k]-view[k],delta=k==='yaw'?Math.atan2(Math.sin(d),Math.cos(d)):d
   if(Math.abs(delta)>.0001)moving=true
   view[k]+=delta*blend
 }
 if(!dirty&&!moving&&(reduced||focus<0&&!states.some(s=>s.phase==='working')&&near<0))return
 dirty=false
 const a=cam.aspect
 const wide=T.MathUtils.radToDeg(2*Math.atan(3.99/(5.1*a)))
 const vfov=focus<0?Math.min(124,Math.max(47,wide)):(mobile?96:48)
 cam.fov+=(vfov-cam.fov)*(time<100||!room.initialized?1:blend);room.initialized=true
 if(Math.abs(vfov-cam.fov)>.01)dirty=true
 cam.updateProjectionMatrix()
 cam.position.set(view.x,view.y,view.z);cam.rotation.set(view.pitch,view.yaw,0,'YXZ')
 cam.updateMatrixWorld()
 near=-1
 let min=2.15
 for(const [i,x] of positions.entries()){
   const d=Math.hypot(x-view.x,view.z)
   if(d<min){near=i;min=d}
   staff[i].update(time*.001,states[i].phase,focus===i||focus<0&&d<1.93,reduced)
   if(focus>=0)continue
   const point=anchor.set(x,1.758,-.26).project(cam)
   const cx=(point.x+1)*innerWidth/2,cy=(1-point.y)*innerHeight/2
   tags[i].hidden=point.z>1||point.z<0||cx<40||cx>innerWidth-40||cy<115||cy>innerHeight-75
   if(!tags[i].hidden){tags[i].style.left=cx+'px';tags[i].style.top=cy+'px'}
 }
 renderer.render(scene,cam)
}
if(room){resize();window.addEventListener('resize',resize);requestAnimationFrame(animate)}

