import * as T from 'three'
import { contacts } from './shapes.js'
import type { employee } from './people.js'

// One shader variant per finish. Keep the merged furniture geometry and its
// picking identity intact. All lighting is applied before colour conversion.
const fabric = `
    float pigment = smoothstep(.004,.03,dot(diffuseColor.rgb,vec3(.25,.60,.15)));
    vec3 edge = mix(vec3(.46,.71,1.),vec3(1.,.74,.43),smoothstep(-.55,.7,n.x+.4*n.y));
    outgoingLight *= mix(vec3(.80,.80,.89),vec3(1.2,1.14,1.06),smoothstep(-.48,.93,key));
    outgoingLight += pigment * edge * rim * (.086+.085*max(0.,n.y));
  `
const film = {
  fabric,
  // The screen affects only the facing surfaces of the head and hands.
  // Use the same view space as Lambert's normals, even when orbiting.
  skin:
    fabric +
    `
    vec3 toPanel = (viewMatrix * vec4(officePanel.xyz, 1.)).xyz + vViewPosition;
    float distance2 = dot(toPanel, toPanel);
    float incidence = max(0.,dot(n,toPanel)) * inversesqrt(max(.01,distance2));
    float spill = (1.-smoothstep(.12,1.27,distance2)) * incidence * officePanel.w;
    outgoingLight += diffuseColor.rgb * vec3(.069,.113,.151) * spill;
  `,
  ceramic: `
    float glaze = smoothstep(.18,.77,diffuseColor.g);
    outgoingLight += glaze * vec3(.9,.84,.72) * (.12*rim + .41*pow(glint,64.));
    outgoingLight += glaze * vec3(.32,.44,.58)*pow(max(0.,dot(n,normalize(eye+vec3(-.7,.3,.45)))),96.);
  `,
  metal: `
    float cool = smoothstep(.015,.05,diffuseColor.b-diffuseColor.r) * smoothstep(.14,.32,diffuseColor.g);
    outgoingLight += cool * (vec3(.095,.12,.15)*rim + vec3(.31,.3,.28)*pow(glint,56.));
  `,
}
type Surface = keyof typeof film
function polish(material: T.MeshLambertMaterial, kind: Surface, panel: T.Vector4) {
  material.customProgramCacheKey = () => 'office-' + kind
  material.onBeforeCompile = (shader) => {
    if (kind === 'skin') {
      shader.uniforms.officePanel = { value: panel }
      shader.fragmentShader = 'uniform vec4 officePanel;\n' + shader.fragmentShader
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      vec3 n = normalize(normal);
      vec3 eye = isOrthographic ? vec3(0.,0.,1.) : normalize(vViewPosition);
      float rim = pow(1.-clamp(dot(n,eye),0.,1.),2.8);
      vec3 windowLight = normalize(vec3(.54,.84,.24));
      float key = dot(n,windowLight);
      float glint = max(0.,dot(n,normalize(eye+windowLight)));
      ${film[kind]}
      #include <opaque_fragment>
    `,
    )
  }
}

export function palmContact(p: T.Vector3) {
  const z = p.z - 0.046
  const keyboard = Math.abs(p.x) < 0.245 && z > -0.546 && z < -0.343
  const y = keyboard ? 0.8075 : 0.7755
  const lift = Math.max(0, p.y - 0.053 - y)
  const opacity = T.MathUtils.smoothstep(-z, 0.285, 0.382) * Math.max(0, 1 - lift * 7.7)
  if (!opacity || Math.abs(p.x) > 0.55 || z < -0.71) return
  return { y, z, opacity, scale: 1 + lift * 1.36 }
}

export function surfaces(
  group: T.Group,
  person: ReturnType<typeof employee>,
  frame: T.Mesh,
  cup: T.Mesh,
  screen: T.Object3D,
) {
  const center = screen.getWorldPosition(new T.Vector3())
  const panel = new T.Vector4(center.x, center.y, center.z, 1)
  const materials = new Set<T.MeshLambertMaterial>()
  function apply(mesh: T.Object3D, kind: Surface) {
    if (!(mesh instanceof T.Mesh) || !(mesh.material instanceof T.MeshLambertMaterial)) return
    materials.add(mesh.material)
    polish(mesh.material, kind, panel)
  }
  person.group.traverse((o) => {
    const joint = o.parent?.name
    apply(o, joint === 'Head' || joint?.startsWith('Hand.') ? 'skin' : 'fabric')
  })
  apply(frame, 'metal')
  apply(cup, 'ceramic')
  const hands = person.arms.map(({ palm }) => ({
    palm,
    spot: contacts(group, (draw) => {
      draw(0, 0, 0, 0.238, 0.202, 0.42)
      draw(0, 0, 0.016, 0.151, 0.168, 0.5)
    }),
  }))
  // Quality only drops during the lifetime of an engine. Reuse the same
  // material instances so scene teardown disposes every GPU resource.
  return (light: boolean, away: boolean) => {
    panel.w = away ? 0 : 1
    if (light && materials.size) {
      for (const material of materials) {
        material.onBeforeCompile = T.Material.prototype.onBeforeCompile
        material.customProgramCacheKey = T.Material.prototype.customProgramCacheKey
        material.needsUpdate = true
      }
      materials.clear()
    }
    for (const { palm, spot } of hands) {
      const state = light || away ? undefined : palmContact(palm.position)
      spot.visible = !!state
      if (!state) continue
      spot.position.set(palm.position.x, state.y, state.z)
      spot.scale.setScalar(state.scale)
      spot.material.opacity = state.opacity
    }
  }
}
