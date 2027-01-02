import * as T from 'three'

// Static architecture shares the same floor and walls in all lighting states.
// Bake a soft warm floor bounce and attenuate corners once, in linear colours.
// Exclude texture planes, especially the independently projected windows.
export function bakeRoom(group: T.Group, halfWidth: number, back: number, front: number) {
  group.traverse((mesh) => {
    if (!(mesh instanceof T.Mesh) || !(mesh.material instanceof T.MeshLambertMaterial)) return
    const { position, normal, color } = mesh.geometry.attributes
    if (!color || !normal) return
    for (let i = 0; i < position.count; i++) {
      const y = Math.max(0, position.getY(i))
      const wall = Math.min(
        halfWidth - Math.abs(position.getX(i)),
        position.getZ(i) - back,
        front - position.getZ(i),
      )
      const light = 0.82 + 0.18 * T.MathUtils.smoothstep(wall, 0, 0.63)
      const bounce = (1 - normal.getY(i)) * Math.exp(-y * 0.87)
      const floor = 0.76 + 0.24 * T.MathUtils.smoothstep(y, 0, 0.51)
      color.setXYZ(
        i,
        color.getX(i) * light * (floor + 0.14 * bounce),
        color.getY(i) * light * (floor + 0.081 * bounce),
        color.getZ(i) * light * (floor + 0.033 * bounce),
      )
    }
  })
}

// Short-radius occlusion and soft highlights for nearby silhouettes. The
// inverse projection works for all views, including the hybrid projection.
// Keep DOM labels outside the colour pass. No history buffer or motion trails.
export function indirect(renderer: T.WebGLRenderer) {
  if (!renderer.extensions.has('EXT_color_buffer_float') || renderer.capabilities.maxSamples < 2) return
  const gl = renderer.getContext()
  const target = new T.WebGLRenderTarget(1, 1, {
    type: T.HalfFloatType,
    samples: Math.min(4, renderer.capabilities.maxSamples),
    depthTexture: new T.DepthTexture(1, 1),
  })
  const size = new T.Vector2()
  const pixel = new T.Vector2()
  const inverse = new T.Matrix4()
  const result = new T.ShaderMaterial({
    uniforms: {
      paint: { value: target.texture },
      depthMap: { value: target.depthTexture },
      inverseProjection: { value: inverse },
      pixel: { value: pixel },
    },
    vertexShader: `
    varying vec2 uvScreen;
    void main(){ uvScreen=uv; gl_Position=vec4(position.xy,0.,1.); }`,
    fragmentShader: `
      varying vec2 uvScreen;
      uniform sampler2D paint,depthMap;
      uniform mat4 inverseProjection;
      uniform vec2 pixel;
      vec3 viewAt(vec2 uv){
        vec4 q=inverseProjection*vec4(uv*2.-1.,texture2D(depthMap,uv).x*2.-1.,1.);
        return q.xyz/q.w;
      }
      vec3 edge(vec3 p,vec2 offset){
        vec3 a=viewAt(uvScreen+offset)-p,b=p-viewAt(uvScreen-offset);
        return abs(a.z)<abs(b.z)?a:b;
      }
      void main(){
        vec3 p=viewAt(uvScreen);
        vec3 dx=edge(p,vec2(pixel.x,0.)),dy=edge(p,vec2(0.,pixel.y));
        vec3 normal=normalize(cross(dx,dy));
        float angle=6.283*fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
        vec2 spin=vec2(cos(angle),sin(angle));
        vec2 radius=pixel*clamp(.235/max(length(dx),.0001),3.,62.);
        float shade=0.;

        for(int i=0;i<12;i++){
          float f=(float(i)+.65)/12.;
          vec3 delta=viewAt(uvScreen+radius*spin*(.031+f*f))-p;
          float d=length(delta);
          shade+=max(0.,dot(normal,delta)-.0035)/(d+.0004)*(1.-smoothstep(.01,.36,d));

          spin=mat2(-.737369,.67549,-.67549,-.737369)*spin;
        }
        vec3 lit=texture2D(paint,uvScreen).rgb;
        vec3 glow = max(lit-.48,0.);
        vec3 c=lit*max(.50,exp(-shade*.14))+glow*.11;
        float l=dot(c,vec3(.2126,.7152,.0722));
        c=mix(vec3(l),c,1.06);
        c*=mix(vec3(.92,.98,1.07),vec3(1.08,1.025,.94),smoothstep(.018,.48,l));
        c=max(c,vec3(0.));
        c=c*(1.+.17*c)/(.89+.348*c);
        vec2 v=uvScreen-.5;
        gl_FragColor=vec4(c*(1.-.41*dot(v,v))+vec3(.002,.003,.004),1.);
        #include <colorspace_fragment>
      }`,
    depthTest: false,
    depthWrite: false,
  })
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), result)
  const screen = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  quad.frustumCulled = false
  function dispose() {
    target.dispose()
    quad.geometry.dispose()
    result.dispose()
  }
  function draw(world: T.Scene, camera: T.Camera) {
    renderer.getDrawingBufferSize(size)
    const changed = size.x !== target.width || size.y !== target.height
    if (changed) {
      target.setSize(size.x, size.y)
      pixel.set(1 / size.x, 1 / size.y)
    }
    inverse.copy(camera.projectionMatrixInverse)
    renderer.setRenderTarget(target)
    try {
      if (changed && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false
      renderer.render(world, camera)
    } finally {
      renderer.setRenderTarget(null)
    }
    renderer.render(quad, screen)
    return true
  }
  return { dispose, draw }
}
