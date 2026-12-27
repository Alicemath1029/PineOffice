import * as T from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {employee} from './people.js'
export const positions = [-2.46,0,2.46]
export function studio(canvas, screens){
 const renderer = new T.WebGLRenderer({canvas,antialias:true,alpha:false})
 renderer.shadowMap.enabled=true
 renderer.shadowMap.type=T.PCFShadowMap
 const scene = new T.Scene(), cam=new T.PerspectiveCamera(48,1,.035,55)
 scene.background = new T.Color(0xd5ebed)
 scene.fog = new T.FogExp2(0xf9edd6,.024)
 const hemi = new T.HemisphereLight(0xfff9f1,0xffe2cd,1.99)
 scene.add(hemi)
 const sun=new T.DirectionalLight(0xffeed1,2.07)
 sun.position.set(-4,7,3.4);sun.castShadow=true
 Object.assign(sun.shadow.camera,{left:-7,right:7,bottom:-6,top:6,near:.1,far:24})
 sun.shadow.mapSize.set(1536,1536);sun.shadow.normalBias=.016;sun.shadow.bias=-.00025;sun.shadow.radius=3
 scene.add(sun)
 const fill=new T.DirectionalLight(0xd2f6ff,1.15);fill.position.set(3,4,-6);scene.add(fill)
 let seed=31415;const rand=()=> (seed=16807*seed%2147483647)/2147483647
 const staticParts=[],cube=new T.BoxGeometry(),leafGeo=new T.SphereGeometry(1,7,5)
 function part(geo,x,y,z,w,h,d,c,rz=0,ry=0,rx=0){
   const g=(geo.index?geo.toNonIndexed():geo.clone()).scale(w,h,d).rotateZ(rz).rotateX(rx).rotateY(ry).translate(x,y,z)
   const color=new T.Color(c),arr=new Float32Array(g.attributes.position.count*3)
   for(let j=0;j<arr.length;j+=3) color.toArray(arr,j)
   g.setAttribute('color',new T.BufferAttribute(arr,3));staticParts.push(g)
 }
 const box=(...v)=>part(cube,...v)
 const cyl=(x,y,z,rt,rb,h,c,n=16)=>part(new T.CylinderGeometry(rt,rb,h,n),x,y,z,1,1,1,c)
 const texture=(can,x,y,z,w,h,angle=0)=>{
   const map=new T.CanvasTexture(can)
   map.colorSpace=T.SRGBColorSpace;map.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy())
   const m=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map}))
   m.position.set(x,y,z);m.rotation.y=angle;scene.add(m);return map
 }
 function paint(w,h,render){
   const c=document.createElement('canvas');c.width=w;c.height=h;render(c.getContext('2d'),w,h);return c
 }
 const oak=0xc28f60,birch=0xeab985,wood=0x925e41,cream=0xf3e9d7,green=0x275546,ink=0x253536
 // Warm oak boards and a woven rug.
 box(0,-.13,1,11.7,.22,11.4,wood)
 for(let i=0;i<44;i++){
   const x=(i-21.5)*.26,seam=-2.5+rand()*7.5
   for(const [a,b] of [[-4.5,seam],[seam,6.5]])box(x,-.012,(a+b)/2,.257,.024,b-a-.004,[0xdfb487,0xd5ab7c,0xe3bc96,0xe1b58c][i%4])
 }
 box(0,.012,.24,7.86,.024,3.36,0x6f9585)
 for(let j=0;j<2;j++){
   const a=1.56-j*.062
   for(let k of [-1,1]){
    box(0,.025,.24+k*a,7.6-j*.12,.002,.024,0xe2d1ad)
    box((3.79-j*.06)*k,.025,.24,.025,.002,2*a,0xe2d1ad)
   }
 }
 for(let i=-17;i<18;i++)box(.21*i,.026,1.64,.046,.002,.046,0xd4bc91,0,Math.PI/4)
 // Room shell. Ceiling kept separate so daylight reaches the working area.
 const ceiling=new T.Mesh(new T.BoxGeometry(11.4,.17,11.3),new T.MeshLambertMaterial({color:cream}));ceiling.position.set(0,3.84,1);scene.add(ceiling)
 for(let k of [-1,1]){
   box(k*5.66,1.9,1,.14,3.8,11.2,cream)
   box(k*5.57,.22,1,.1,.44,11.2,green)
 }
 box(0,1.9,6.48,11.3,3.8,.14,cream)
 box(0,1.9,-4.29,11.3,3.8,.12,cream)
 box(0,.45,-4.13,11.2,.9,.18,green)
 box(0,.89,-4,11.2,.09,.36,oak)
 for(let x of [-5.46,-1.85,1.85,5.46])box(x,3.54,.96,.18,.27,11,oak)
 // Skyline drawn as original, layered silhouettes beyond the mullions.
 const sky=paint(1800,510,(g,w,h)=>{
   let grad=g.createLinearGradient(0,0,0,h);grad.addColorStop(0,'#97cee2');grad.addColorStop(.72,'#fef3d9');g.fillStyle=grad;g.fillRect(0,0,w,h)
   g.fillStyle='#fffbdb';g.beginPath();g.arc(388,118,66,0,7);g.fill()
   for(let i=0;i<20;i++){
    g.fillStyle='#ffffff7a';g.beginPath();g.ellipse(rand()*w,rand()*200,rand()*160+50,rand()*12+5,-.04,0,7);g.fill()
   }
   for(let layer=0;layer<3;layer++){
    for(let x=0;x<w;){
     const bw=45+rand()*135,by=180+rand()*180+layer*58
     g.fillStyle=['#c0d9db','#99bbc2','#86a7ae'][layer];g.fillRect(x,by,bw,h)
     g.fillStyle='#f7efdb9f';g.fillRect(x,by,bw*.32,h)
     for(let j=x+10;j<x+bw-7;j+=17) for(let k=by+11;k<h;k+=26){g.fillStyle=rand()>.65?'#faf9de8e':'#61848f4d';g.fillRect(j,k,8,13)}
     x+=bw+4
    }
   }
   for(let k=0;k<90;k++){g.fillStyle=['#80a890','#acc48e','#689981','#5a8575'][k%4];g.beginPath();g.arc(rand()*w,455+rand()*110,rand()*78+20,0,7);g.fill()}
 })
 texture(sky,0,2.13,-4.18,11,2.54)
 for(let i=-5;i<=5;i++)box(i*1.08,2.15,-4.09,.061,2.53,.11,green)
 box(0,3,-4.09,11,.055,.1,green)
 box(0,3.48,-4.12,11.15,.2,.22,wood)
 for(let i=-1;i<=1;i++){
   const x=i*3.2
   box(x,3.05,-.72,2.35,.096,.21,green)
   box(x,2.994,-.72,2.26,.043,.18,0xffffed)
   for(const k of [-1,1])box(x+k*.91,3.39,-.72,.018,.64,.018,ink)
 }
 function plant(x,y,z,s,pot=cream){
   cyl(x,y+.19*s,z,.22*s,.164*s,.38*s,pot)
   cyl(x,y+.378*s,z,.21*s,.19*s,.026*s,0x5e4937)
   for(let n=0;n<12;n++){
    const a=n*2.4,r=(.15+rand()*.2)*s,h=(.61+rand()*.27)*s
    const stemX=r*.71*.5, stemY=(h-.35*s)*.5
    part(cube,x+Math.cos(a)*stemX,y+.35*s+stemY,z-Math.sin(a)*stemX,.014*s,2*Math.hypot(stemX,stemY),.014*s,0x316648,-Math.atan2(stemX,stemY),a)
    part(leafGeo,x+Math.cos(a)*r*.71,y+h,z-Math.sin(a)*r*.71,.095*s,.345*s,.054*s,[0x366e4f,0x699750,0x76af6f,0x285b46][n%4],-.27-r/s,a)
   }
 }
 const bookColors=[0xe8c76d,0x476661,0xe5e1cc,0xc7724a,0x86adbb]
 for(let k of [-1,1]){
   plant(4.52*k,0,-1.17,1.55,0xe2b684)
   const sx=5.23*k
   for(let i=0;i<6;i++){
    box(sx,.11+i*.51,1.86,.62,.055,2.72,oak)
    if(i<5)for(let j=0;j<23;j++){
     if((j>10&&j<15)||(i===2&&j<9))continue
     const h=.24+.16*rand()
     box(sx,.14+i*.51+h/2,.69+j*.105,.36,h,.097,bookColors[Math.floor(rand()*5)])
    }
   }
   for(const t of [-1,1])box(sx,1.36,1.86+t*1.36,.62,2.71,.06,wood)
   plant(sx,2.69,1.8,.66)
   plant(4.39*k,0,4.44,1.79)
 }
 const art=paint(1440,530,(g,w,h)=>{
   g.fillStyle='#f0ddab';g.fillRect(0,0,w,h)
   g.fillStyle='#e58b49';g.beginPath();g.arc(992,195,116,0,7);g.fill()
   for(let i=0;i<4;i++){
    g.fillStyle=['#97b8aa','#74957e','#3f7462','#164c42'][i]
    g.beginPath();g.moveTo(0,h)
    for(let x=0;x<=w;x+=12)g.lineTo(x,235+i*68+Math.sin(x/180+i*3)*76+Math.sin(x/62+i)*26)
    g.lineTo(w,h);g.fill()
   }
   g.fillStyle='#1b473e';g.font='bold 64px sans-serif';g.fillText('P I N E   /   S T U D I O',86,124)
 })
 box(0,1.93,6.32,5.69,2.19,.12,wood);texture(art,0,1.93,6.245,5.55,2.05,Math.PI)
 for(let i=-1;i<=1;i++){
   box(i*1.63,.44,5.99,1.6,.82,.64,green)
   box(i*1.63,.87,5.99,1.63,.06,.68,birch)
   for(let k of [-1,1])box(i*1.63+k*.09,.44,5.66,.04,.16,.04,birch)
 }
 const staff=[],maps=[],targets=[]
 positions.forEach((x,i)=>{
   const person=employee(i);person.group.position.set(x,.024,0);scene.add(person.group);staff.push(person)
   box(x,.718,-.726,2.32,.084,.944,birch)
   box(x,.647,-.71,2.12,.064,.76,wood)
   for(const k of [-1,1]){
    for(const z of [-.39,-1.07])box(x+k*1.023,.34,z,.064,.655,.064,green)
    box(x+k*1.023,.065,-.73,.074,.074,.78,green)
   }
   box(x-.75,.35,-.71,.46,.61,.68,0xc99868)
   for(let j=0;j<3;j++){
     box(x-.75,.158+j*.196,-.357,.45,.184,.031,cream)
     box(x-.75,.188+j*.196,-.338,.12,.019,.024,green)
   }
   box(x,.767,-.593,1.45,.014,.618,[0xa36545,0x37625c,0x65737c][i])
   box(x,.789,-.43,.47,.03,.16,0x2e3637)
   for(let row=0;row<4;row++)for(let col=0;col<13;col++)box(x+(col-6)*.034,.808,-.486+row*.036,.03,.014,.03,col===12?0xf1934f:cream)
   part(leafGeo,x+.408,.794,-.46,.047,.028,.071,cream)
   box(x,.79,-.857,.36,.025,.248,ink)
   box(x,1,-.89,.066,.45,.065,ink)
   box(x,1.193,-.87,1.156,.632,.075,ink)
   maps.push(texture(screens[i],x,1.197,-.829,1.108,.576))
   plant(x-.846,.76,-.921,.446,[cream,0xce7d55,cream][i])
   for(let j=0;j<3;j++)box(x+.823,.78+.047*j,-.9,.337,.046,.305,bookColors[(i+j)%5],0,.13*j)
   cyl(x+.79,.841,-.513,.069,.061,.16,cream);cyl(x+.79,.92,-.513,.057,.057,.008,0x473227)
   const target=new T.Mesh(new T.BoxGeometry(2.3,1.6,1.65),new T.MeshBasicMaterial({visible:false}))
   target.position.set(x,.8,-.39);scene.add(target);targets.push(target)
 })
 const objects = new T.Mesh(mergeGeometries(staticParts),new T.MeshLambertMaterial({vertexColors:true}))
 staticParts.length=0;objects.castShadow=objects.receiveShadow=true;scene.add(objects)
 return {renderer,cam,scene,staff,maps,targets}
}
