import { polarSky } from './aurora'
import * as THREE from 'three'
import { CLOUD_SHADOW } from './cloud-shadow'
import { seeded, WIND_UNIFORMS } from './gouache'
import type { Season } from '../shared/season'
import { approach, type SkyKind } from '../shared/world-weather'
import { FRONT_GLSL, localShower, RANGE_WEATHER, updateRangeWeather } from './range-weather'
import { wheelSpray } from './wheel-spray'

// A tile of periodic value noise, sampled in two directions on the sky.
// The GPU pays two filtered samples per sky pixel, no ray marching.
function vapour() {
  const rand = seeded(1931)
  const size = 256
  const pixels = new Uint8Array(size * size)
  for (let n = 4, weight = 115; n <= 128; n *= 2, weight *= 0.56) {
    const grid = Float32Array.from({ length: n * n }, rand)
    const at = (x: number, y: number) => grid[(x % n) + (y % n) * n]
    const ease = (x: number) => x * x * (3 - 2 * x)
    for (let i = 0; i < pixels.length; i++) {
      const x = ((i % size) * n) / size
      const y = (Math.floor(i / size) * n) / size
      const a = Math.floor(x)
      const b = Math.floor(y)
      const t = ease(x - a)
      const u = ease(y - b)
      pixels[i] += weight * ((at(a, b) * (1 - t) + at(a + 1, b) * t) * (1 - u) + (at(a, b + 1) * (1 - t) + at(a + 1, b + 1) * t) * u)
    }
  }
  const map = new THREE.DataTexture(pixels, size, size, THREE.RedFormat)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = map.needsUpdate = true
  return map
}

export function rideAir(scene: THREE.Scene, dome: THREE.ShaderMaterial, still: boolean, polar = false, living = false) {
  const map = vapour()
  CLOUD_SHADOW.csPaint.value = map
  const drift = new THREE.Vector2()
  const air = new THREE.Vector2()
  const veilK = { value: 1 }
  Object.assign(dome.uniforms, RANGE_WEATHER, { veilMap: { value: map }, airDrift: { value: drift }, airState: { value: air }, veilK })
  dome.fragmentShader =
    'uniform vec4 rangeState; uniform sampler2D veilMap; uniform vec2 airDrift, airState; uniform float veilK;\n' +
    dome.fragmentShader.replace(
      'gl_FragColor=vec4(c,1.0);',
      `
    vec2 plane = d.xz / (max(h, 0.0) + 0.075);
    float veil = texture2D(veilMap, plane * vec2(.085,.21) - airDrift).r;
    veil += .38 * texture2D(veilMap, plane.yx * vec2(.6,.15) - airDrift.yx * 1.6).r;
    float sunward = max(dot(normalize(d.xz + .0001), normalize(sunDir.xz + .0001)), 0.);
    float low = 1. - smoothstep(.04,.55,sunDir.y);
    float day = 1. - airState.y;
    float fair = 1. - airState.x;
    float belt = exp(-12. * abs(h-.075)) * low * fair * day;
    c *= mix(vec3(1.), vec3(.71,.95,1.08), smoothstep(.05,.46,h)*fair*day);
    c += vec3(.58,.195,.055) * belt * (.24 + sunward*sunward);
    vec3 silk = mix(vec3(1.,.96,.89), vec3(1.,.48,.24), low*sunward);
    silk = mix(silk, mid * .63, airState.x);
    // A break in the bank picks up the sun on the underside of the
    // cloud. Reuse the two sky samples. Keep it out of the zenith.
    float breakLight = smoothstep(.47,.67,veil) * (1. - smoothstep(.67,.79,veil));
    float glow = sunward * sunward * low * day * smoothstep(.02,.17,h);
    c += vec3(.34,.155,.052) * breakLight * glow * (.19 + .81 * airState.x) * (1. - rangeState.z);
    float streak = smoothstep(.58,.96,veil) * smoothstep(.025,.19,h);
    c = mix(c, silk, streak * day * (.065*veilK+.645*airState.x) * (1.-smoothstep(.994,1.,s)));
    // A lower, ragged curtain extends from the travelling cloud base.
    float shower = rangeState.z * smoothstep(.44,.81,veil);
    float trails = 1. - smoothstep(.035,.18 + .21 * shower,h);
    c = mix(c, mid * vec3(.64,.73,.85), shower * trails * day * .73);
    // Sunlight refracted by the wet edge of a shower, opposite the sun.
    float bow = dot(d,-sunDir);
    float litRain = rangeState.z * (1.-.84*airState.x) * day * smoothstep(.015,.16,sunDir.y)
      * smoothstep(.0,.09,h) * (1.-smoothstep(.67,.79,sunDir.y));
    vec3 split = (vec3(.743,.752,.762)-bow)*136.;
    c += exp(-split*split)*litRain*vec3(.87,.64,.79);
    gl_FragColor=vec4(c,1.0);`,
    )
  // Open-world sky events share the existing late sky pass. Keep the
  // storm glow local to the cloud bank and never flash the whole screen.
  const event = new THREE.Vector4()
  if (living) {
    dome.uniforms.skyEvent = { value: event }
    dome.fragmentShader = FRONT_GLSL + 'uniform vec4 skyEvent;\n' +
      dome.fragmentShader.replace('uniform vec4 rangeState;', '').replace('gl_FragColor=vec4(c,1.0);', `
      if (skyEvent.x > 0.) {
        vec3 second = (vec3(.641,.63,.619)-bow)*104.;
        c += exp(-second*second)*litRain*skyEvent.x*.39;
      }
      if (rangeState.z > .02 && h < .4) {
        vec2 az = normalize(d.xz+.0001);
        float bank = rainBank(cameraPosition.xz + az * 1100.);
        float sheets = .86+.14*sin(278.*dot(az,vec2(.51,.89))+h*39.+airDrift.x*25.);
        c = mix(c,mid*vec3(.39,.5,.68),bank*rangeState.z*sheets*(1.-smoothstep(.04,.37,h))*.62);
      }
      if (skyEvent.y > 0.) {
        float angle = atan(d.z,d.x);
        float channel = sin(3.*angle+.14) + .044*sin(h*51.) + .022*sin(h*142.) + .011*sin(h*291.);
        float fork = abs(channel+.72*(h-.17)+.019*sin(h*196.));
        float bolt = (1.-smoothstep(.001,.013,abs(channel))) +
          .58*(1.-smoothstep(.001,.01,fork)) * smoothstep(.08,.14,h)*(1.-smoothstep(.15,.17,h));
        c += vec3(.79,.85,1.)*skyEvent.y*bolt*(1.-smoothstep(.2,.37,h))*smoothstep(.0,.06,h);
        float cloudLight = smoothstep(.44,.9,veil) * (1.-smoothstep(.05,.5,h));
        c += vec3(.23,.26,.42)*cloudLight*skyEvent.y;
      }
      if (skyEvent.z > 0.) {
        float radius = length(d-sunDir);
        c *= mix(vec3(1.),vec3(.24,.31,.52),skyEvent.z);
        c += vec3(1.,.75,.34)*(1.-smoothstep(.048,.12,radius))*skyEvent.z;
        c = mix(c,vec3(.026,.019,.053),skyEvent.z*(1.-smoothstep(.044,.048,radius)));
      }
      if (skyEvent.w > 0. && h > .025) {
        vec2 streak = d.xz - vec2(.37,-.47) - vec2(.31,-.23)*skyEvent.w;
        float head = dot(streak,vec2(.8,-.6));
        float width = abs(dot(streak,vec2(.6,.8)));
        c += vec3(.74,.87,1.)*(1.-smoothstep(.0002,.0027,width))
          *smoothstep(-.16,0.,head)*(1.-smoothstep(0.,.002,head))*sin(skyEvent.w*3.14159);
      }
      gl_FragColor=vec4(c,1.0);`)
  }
  let elapsed = 0
  // One camera-wrapped field. Particles retain world position as the rider passes.
  const rand = seeded(331)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(Float32Array.from({ length: 1800 * 3 }, rand), 3))
  const tint = new THREE.Color()
  const motion = new THREE.Vector3()
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { tint: { value: tint }, motion: { value: motion }, flow: { value: drift } },
    vertexShader: `
      uniform vec3 motion;
      uniform vec2 flow;
      varying float fade, phase;
      void main(){
        phase = position.x*63. + motion.x*2.;
        vec3 span = vec3(32.,16.,32.);
        vec3 p = position*span;
        p.xz += flow*500. + (1.-motion.y)*vec2(sin(phase), cos(phase*.7))*.55;
        p.y -= motion.x * mix(motion.z, 13., motion.y);
        vec3 delta = mod(p-cameraPosition+span*.5,span)-span*.5;
        vec4 v = viewMatrix*vec4(cameraPosition+delta,1.);
        gl_Position = projectionMatrix*v;
        fade = (1.-smoothstep(8.,16.,length(delta))) * smoothstep(.8,2.,-v.z);
        gl_PointSize = clamp(mix(34.,96.,motion.y)/max(1.,-v.z),1.,22.);
        if(motion.z < 0.) {
          fade *= .15 + .85*smoothstep(-.4,.85,sin(phase));
          gl_PointSize *= 1.7;
        }
      }`,
    fragmentShader: `
      uniform vec3 tint, motion;
      varying float fade, phase;
      void main(){
        vec2 q=gl_PointCoord-.5;
        q.x += q.y * mix(.75*sin(phase),.14,motion.y);
        q.x *= mix(1.3+abs(cos(phase)), 8., motion.y);
        float a=(1.-smoothstep(.16,.5,length(q)))*fade;
        gl_FragColor=vec4(tint,a*mix(.83,.38,motion.y));
        #include <colorspace_fragment>
      }`,
  })
  const spray = wheelSpray(scene)
  let rainAmount = -1
  const field = new THREE.Points(geometry, material)
  field.frustumCulled = false
  const aurora = polar ? polarSky(dome) : null
  field.userData.lookSkip = true
  scene.add(field)
  return {
    /** How much fair-weather veil streaks the sky (1: the default; the scenic courses keep a clean painted gradient) */
    get stormLight() { return event.y },
    setVeil(k: number) {
      veilK.value = k
    },
    update(dt: number, season: Season, sky?: SkyKind, night = 0, sheltered = false, bike?: THREE.Vector3, wet = 0, haze = 0, cover = 0, eclipse = 0) {
      if (living) {
        if (!still) elapsed += dt
        const storm = sky === 'storm' && !still
        const meteor = (elapsed + 24) % (eclipse > .5 ? 2.4 : 29)
        event.set(
          wet > .18 ? 1 : 0,
          storm ? Math.max(0, 1 - Math.abs(elapsed % 22 - 9) * 1.6) : 0,
          eclipse * (1 - night),
          night > .75 && meteor < 1 && !still && !storm ? meteor : 0,
        )
      }
      if (aurora && !still && night > 0) aurora.value += dt
      const sun = dome.uniforms.sunDir?.value as THREE.Vector3 | undefined
      updateRangeWeather(dt, sky, haze, cover, sun?.y ?? 1, night, WIND_UNIFORMS.windDir.value, WIND_UNIFORMS.windK.value, still || rainAmount < 0)
      const precip = sky === 'storm' || sky === 'rain'
      const shower = precip && bike ? localShower(bike.x, bike.z, RANGE_WEATHER.rangeDrift.value) : 1
      const intensity = sky === 'storm' ? .64 + .36 * shower : sky === 'rain' ? .12 + .59 * shower : 0
      rainAmount = rainAmount < 0 ? intensity : approach(rainAmount, intensity, dt, 2, 4)
      const rain = rainAmount > 0
      const grey = sky && sky !== 'clear' && sky !== 'partly'
      const cloud = grey ? 1 : sky === 'partly' ? 0.22 : 0
      air.set(still ? cloud : approach(air.x, cloud, dt, 2, 4), night)
      const flies = living && night > .52 && season === 'summer' && !rain
      const snow = living && season === 'winter' && !rain
      if (bike) spray.update(still || sheltered ? 0 : dt, bike, wet, snow)
      field.visible = !still && !sheltered && (rain || (!grey && (flies || snow || (season !== 'winter' && night < 0.5))))
      if (still) return
      drift.addScaledVector(WIND_UNIFORMS.windDir.value, dt * 0.0018 * WIND_UNIFORMS.windK.value)
      motion.set(motion.x + dt, rain ? 1 : 0, flies ? -.07 : season === 'summer' ? 0.08 : 0.82)
      tint.set(flies ? '#ffdd40' : snow ? '#eaf7ff' : rain ? '#b7d3e6' : season === 'spring' ? '#ffd4db' : season === 'autumn' ? '#eb822e' : '#fff1ab')
      geometry.setDrawRange(0, rain ? Math.round(1800 * rainAmount) : flies ? 86 : snow ? 190 : season === 'summer' ? 60 : 110)
    },
    dispose() {
      spray.dispose()
      scene.remove(field)
      if (CLOUD_SHADOW.csPaint.value === map) CLOUD_SHADOW.csPaint.value = null
      map.dispose()
      geometry.dispose()
      material.dispose()
    },
  }
}
