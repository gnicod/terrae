import type { ShaderMaterial } from 'three'

// The curtain is fixed in compass space. Periodic folds share their ends
// at ±π, so looking back doesn't reveal a seam. Both bands use the existing
// sky pass and its night and cloud uniforms.
const CURTAIN = `
uniform float polarTime;
vec3 curtain(float a, float h, float t, float offset) {
  float bend = sin(a*3.+t*.16+offset);
  float q = a + .055*sin(a*7.+t*.24+offset) + .026*sin(a*13.-t*.12);
  float wave = sin(q*5.+t*.19+offset);
  float edge = .167+.062*bend+.048*wave+.026*sin(q*17.+t*.17)+offset*.046;
  float v = h-edge;
  float r = q*10.185916+.42*h+.11*t + .76*sin(q*21.+t*.21);
  float ray = .52+.48*sin(6.283185*r+2.6*wave);
  float silk = .67+.33*sin(6.283185*r*3.-t*.67);
  float band = smoothstep(-.012,.011,v)*exp(-max(0.,v)*(13.+4.*wave));
  float halo = exp(-abs(v)*18.);
  float strength = .55+.45*sin(a*4.-t*.28+offset);
  vec3 colour = mix(vec3(.071,1.14,.48),vec3(.61,.21,1.2),smoothstep(.014,.15,v));
  return colour * (band*(.32+.51*ray*silk)+halo*.19) * (.19+.81*strength);
}
`
const SKY = `
    float polar = smoothstep(.08,.88,airState.y) * (1.-airState.x);
    if (polar > .001 && h > .0) {
      float a = atan(d.z,d.x);
      float t = polarTime;
      vec3 bands = curtain(a,h,t,0.) + .64*curtain(a,h,t,2.4);
      vec2 st = d.xz/(1.+h)*359.;
      vec2 key = floor(st);
      float seed = fract(sin(dot(key,vec2(23.73,78.77)))*3921.);
      float stars = step(.979,seed)*(1.-smoothstep(.07,.31,length(fract(st)-.5)));
      // The last band of rose light sits just above the snowfields.
      float afterglow = .38 + .62 * pow(.5+.5*cos(a+.76),3.);
      vec3 dusk = vec3(.51,.102,.164)*exp(-17.*abs(h-.081))*afterglow;
      dusk += vec3(.099,.053,.31)*exp(-12.*abs(h-.164));
      c += polar*(bands*smoothstep(.03,.095,h)+dusk+stars*smoothstep(.06,.22,h));
    }
`

// Reflect the same folds as the sky at the mirrored view angle. The
// wave shader already knows the ripples and the extent of the ice.
export function polarWater(water: ShaderMaterial, dome: ShaderMaterial) {
  water.uniforms.polarTime = dome.uniforms.polarTime
  water.uniforms.polarAir = dome.uniforms.airState
  const end = 'gl_FragColor = vec4(col, 1.0 - 0.5 * mirror);'
  water.fragmentShader = CURTAIN + 'uniform vec2 polarAir;\n' + water.fragmentShader.replace(end, `
    float polar = smoothstep(.08,.88,polarAir.y)*(1.-polarAir.x);
    if(polar>.001 && V.y>0.) {
      float a=atan(-V.z,-V.x)+.06*(n1-.5);
      float h=V.y+(n2-.5)*mix(.12,.025,iced);
      vec3 bands=curtain(a,h,polarTime,0.)+.64*curtain(a,h,polarTime,2.4);
      col+=bands*polar*(.34+.42*n1)*(1.-.4*iced)*smoothstep(.005,.08,h);
    }
  ` + end)
}

export function polarSky(dome: ShaderMaterial) {
  const end = 'gl_FragColor=vec4(c,1.0);'
  const time = { value:0 }
  dome.uniforms.polarTime = time
  dome.fragmentShader = CURTAIN + dome.fragmentShader.replace(end,SKY+end)
  return time
}
