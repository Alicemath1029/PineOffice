import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

const material = new T.MeshStandardMaterial({vertexColors:true, roughness:.82})
const sphere = new T.SphereGeometry(1,18,12)
const v = (x,y,z)=>new T.Vector3(x,y,z)
const UP = v(0,1,0)

function groupAt(parent, x=0,y=0,z=0) {
  const g=new T.Group()
  parent.add(g)
  g.position.set(x,y,z)
  return g
}

// Batch the immobile details of a body part into one vertex-coloured mesh.
function shapes(parent,draw) {
  const pos=[],norm=[],colors=[]
  function add(geo, color, x,y,z,sx=1,sy=1,sz=1,rotation=new T.Quaternion()) {
    const matrix=new T.Matrix4().compose(v(x,y,z),rotation,v(sx,sy,sz))
    const nm=new T.Matrix3().getNormalMatrix(matrix)
    const c=new T.Color(color), p=v(), n=v()
    const {position,normal}=geo.attributes
    for(let k=0;k<(geo.index?.count ?? position.count);k++){
      const j=geo.index ? geo.index.getX(k) : k
      p.fromBufferAttribute(position,j).applyMatrix4(matrix)
      n.fromBufferAttribute(normal,j).applyMatrix3(nm).normalize()
      pos.push(p.x,p.y,p.z); norm.push(n.x,n.y,n.z); colors.push(c.r,c.g,c.b)
    }
  }
  const rot=(a,b,c)=>new T.Quaternion().setFromEuler(new T.Euler(a,b,c))
  const oval=(c,x,y,z,rx,ry,rz,a=0,b=0,d=0)=>add(sphere,c,x,y,z,rx,ry,rz,rot(a,b,d))
  const box=(c,x,y,z,w,h,l,r=.012,a=0,b=0,d=0)=>add(new RoundedBoxGeometry(w,h,l,2,r),c,x,y,z,1,1,1,rot(a,b,d))
  const rod=(c,start,end,r,r2=r)=>{
    const dir=end.clone().sub(start), m=start.clone().lerp(end,.5)
    add(new T.CylinderGeometry(r2,r,dir.length(),14),c,m.x,m.y,m.z,1,1,1,new T.Quaternion().setFromUnitVectors(UP,dir.normalize()))
  }
  const ring=(c,x,y,z,r,w,sx=1,sy=1,a=0,b=0,arc=Math.PI*2)=>add(new T.TorusGeometry(r,w,7,30,arc),c,x,y,z,sx,sy,1,rot(a,b,0))
  draw({oval,box,rod,ring})
  const geometry=new T.BufferGeometry()
  for(const [name,arr] of [['position',pos],['normal',norm],['color',colors]]) geometry.setAttribute(name,new T.Float32BufferAttribute(arr,3))
  const m=new T.Mesh(geometry,material)
  m.castShadow=m.receiveShadow=true
  parent.add(m)
  return m
}

export function employee(i) {
  const group=new T.Group()
  const hair=['#5c3430','#282336','#b45a32'][i]
  const tint=['#82483d','#453651','#db7841'][i]
  const skin=['#f9be91','#bd774f','#ffd1a9'][i]
  const jacket=['#ee6344','#377bc6','#f4ab25'][i]
  const shade=['#bf4028','#235697','#d57b1a'][i]
  const ink='#282333', bone='#fff3d5', graphite='#33424b', sides=[-1,1]

  shapes(group,({box,oval,rod})=>{
    rod(graphite,v(0,.075,0),v(0,.21,0),.052)
    rod('#95a8ac',v(0,.21,0),v(0,.407,0),.031)
    for(let j=0;j<5;j++){
      const a=j*2*Math.PI/5
      const x=.277*Math.sin(a),z=.277*Math.cos(a)
      rod(graphite,v(0,.14,0),v(x,.078,z),.03,.022)
      oval(ink,x,.042,z,.041,.042,.041)
    }
    box(graphite,0,.398,0,.501,.07,.442,.035)
    box('#617a80',0,.445,-.012,.5,.075,.46,.037)
    for (const s of sides) {
      rod(graphite,v(s*.177,.40,.141),v(s*.19,.74,.241),.019)
      box('#34415a',s*.099,.534,-.166,.18,.153,.43,.074)
      box('#34415a',s*.105,.33,-.338,.151,.381,.157,.06,.15)
      box(bone,s*.11,.102,-.433,.159,.128,.292,.061)
      box(shade,s*.11,.063,-.429,.164,.04,.302,.018)
    }
    box('#526973',0,.687,.236,.508,.218,.087,.043,.117)
    box(graphite,0,.685,.255,.514,.205,.066,.032,.117)
    box('#8fa3a8',0,.722,.298,.116,.015,.008,.003)
  })
  const torso=groupAt(group,0,.556,0)
  shapes(torso,({box,oval,rod,ring})=>{
    oval(jacket,0,.214,0,.211,.254,.161)
    box(jacket,0,.178,0,.391,.322,.284,.118)
    rod(skin,v(0,.366,0),v(0,.518,0),.084)
    ring(i===1?bone:shade,0,.409,0,.103,.031,1.25,.95,Math.PI/2)
    if(i===1){
      oval(bone,0,.336,.116,.179,.096,.093)
      oval('#e8d9b3',0,.372,.135,.149,.056,.076)
    }else{
      // Contrast-striped yoke and a tiny woven tab.
      box(bone,0,.292,.124,.295,.024,.048,.012)
      box(shade,0,.251,.141,.259,.01,.033,.005)
      box(bone,.118,.227,.133,.041,.048,.019,.007)
      box(shade,.118,.233,.145,.021,.012,.007,.003)
    }
  })
  const head=groupAt(torso,0,.634,-.012)
  shapes(head,({box,oval,rod,ring})=>{
    oval(skin,0,0,-.009,.207,.209,.203)
    oval(skin,0,-.05,-.04,.197,.154,.177)
    oval(skin,0,-.043,-.218,.02,.016,.013)
    const smile=new T.QuadraticBezierCurve3(v(-.041,-.087,-.208),v(0,-.11,-.214),v(.041,-.087,-.208))
    const pts=smile.getPoints(8)
    for(let k=0;k<8;k++)rod(ink,pts[k],pts[k+1],.004)
    for(const s of sides){
      oval(skin,s*.203,-.038,-.009,.042,.05,.038)
      oval(i===1?'#ad563a':'#f19478',s*.121,-.064,-.177,.03,.015,.008,0,-s*.6)
      oval(hair,s*.081,.03,-.203,.032,.007,.006,0,-s*.39,s*.12)
      if(i===2){
        ring(ink,s*.086,-.017,-.219,.063,.007,1.06,1,0,-s*.26)
        rod(ink,v(s*.15,0,-.201),v(s*.206,0,-.012),.006)
      }
    }
    if(i===2)rod(ink,v(-.019,-.015,-.237),v(.019,-.015,-.237),.005)
    oval(hair,0,.103,.038,.233,.16,.224)
    oval(hair,0,.043,.101,.226,.206,.157)
    for (const s of sides)oval(hair,s*.188,.061,-.026,.047,.1,.125)
    if(i===0){
      oval(hair,.072,.134,-.12,.149,.075,.102,0,.15,-.35)
      oval(hair,-.124,.103,-.122,.102,.065,.084,0,-.2,.6)
      oval('#f8a338',0,.208,.17,.096,.05,.071,-.4)
      oval(hair,0,.257,.211,.128,.121,.121)
      oval(tint,.037,.275,.215,.097,.104,.104)
      for(const s of sides)oval('#ffba44',s*.219,-.081,-.023,.017,.023,.017)
    }else if(i===1){
      for(let k=0;k<11;k++){
        const a=2*Math.PI*k/11
        oval(k%4===1?tint:hair,.156*Math.cos(a),.14+.021*Math.sin(3*a),.167*Math.sin(a),.086,.093,.079)
      }
      ring(graphite,0,.001,.009,.25,.022,1,1.18,0,0,Math.PI)
      for(const s of sides) {
        oval(ink,s*.221,-.011,0,.048,.094,.09)
        oval('#77cdba',s*.249,-.012,0,.039,.08,.076)
        oval(bone,s*.282,-.012,0,.011,.044,.044)
      }
    }else{
      box(hair,0,-.042,.133,.447,.294,.233,.103)
      for (const s of sides) {
        oval(hair,s*.199,-.023,.015,.049,.178,.13,-.26)
        oval(hair,s*.085,.131,-.133,.133,.077,.082,0,.2*s,-s*.27)
        for (let k=0;k<2;k++)box(bone,s*.228,.074+k*.025,-.08,.019,.012,.083,.005,.18)
      }
      oval(tint,.041,.142,.067,.177,.124,.186)
    }
  })
  const eyes=groupAt(head,0,-.018,0)
  shapes(eyes,({oval})=>{
    for(const s of sides){
      oval(ink,s*.082,0,-.203,.016,.024,.01)
      oval('#ffffff',s*.082+.004,.009,-.212,.005,.005,.003)
    }
  })

  const arms=sides.map(s=>{
    const upper=groupAt(group), lower=groupAt(group)
    shapes(upper,({oval,rod})=>{
      oval(jacket,0,0,0,.084,.081,.085)
      rod(jacket,v(),v(0,1,0),.085,.069)
      rod(bone,v(0,.36,0),v(0,.45,0),.081,.079)
      oval(jacket,0,1,0,.069,.225,.069)
    })
    shapes(lower,({rod})=>{
      rod(jacket,v(),v(0,.83,0),.069,.057)
      rod(shade,v(0,.83,0),v(0,1,0),.058,.049)
    })
    const palm=groupAt(group)
    shapes(palm,({oval})=>{
      oval(skin,0,0,-.032,.051,.033,.063)
      oval(skin,-s*.043,0,-.035,.022,.023,.037)
    })
    return {s,upper,lower,palm,shoulder:v(.168*s,.326,0),elbow:v()}
  })
  const dir=v(), anchor=v()
  function fit(part,start,end){
    part.position.copy(start)
    dir.subVectors(end,start)
    part.scale.y=dir.length()
    part.quaternion.setFromUnitVectors(UP,dir.normalize())
  }
  let last=-1,look=0,work=0
  function update(time,phase,attending,still=false){
    const dt=last<0 ? 1 : Math.max(0,Math.min(.1,time-last))
    last=time
    const t=(still?0:time)+i*2.43
    look=still?Number(attending):T.MathUtils.damp(look,attending?1:0,6.8,dt)
    work=still?Number(phase==='working'):T.MathUtils.damp(work,phase==='working'?1:0,10,dt)
    const typing=work*(1-look)
    const bob=.005*Math.sin(t*2.32)
    torso.position.y=.555+bob
    torso.rotation.y=-.86*look
    torso.rotation.x=-.091*typing
    head.rotation.y=-1.33*look+.06*Math.sin(t*1.47)*(1-look)
    head.rotation.x=(phase==='failed'?-.23:-.095)*(1-look)+.11*look+.032*Math.cos(t*2.71)
    head.rotation.z=(phase==='review' ? .105 : 0)+.055*look
    eyes.scale.y=Math.max(.06,Math.min(1,Math.abs(t%3.95-1.73)*12))
    for(const {s,upper,lower,palm,shoulder,elbow} of arms){
      const a=anchor.copy(shoulder).applyQuaternion(torso.quaternion).add(torso.position)
      const tap=typing*(.5+.5*Math.sin(16*t+s*1.4))
      elbow.set(s*(.24+.063*look),.745+bob+.015*tap,-.144+look*(.134*s+.032))
      palm.position.set(s*(.103+.046*look+.018*typing*Math.cos(t*2+s)),.829+.023*tap,-.365+.047*look)
      fit(upper,a,elbow);fit(lower,elbow,palm.position)
    }
  }
  update(0,'idle',false)
  return {group,update}
}
