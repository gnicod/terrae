import type * as THREE from 'three'
import { hillsideMarks } from '../shared-scene/hillside-marks'

// One mipmapped atlas across the whole stream, including both far sets.
// Keep ownership with the materials so a cell swap cannot evict a live map.
let atlas: THREE.DataTexture | undefined
let users = 0

export function paintedRelief<M extends THREE.MeshLambertMaterial>(land: M, mapped = false, epic = false): M {
  land.flatShading = false
  const marks = atlas ??= hillsideMarks()
  users++
  const release = () => {
    land.removeEventListener('dispose', release)
    if (--users === 0) {
      marks.dispose()
      atlas = undefined
    }
  }
  land.addEventListener('dispose', release)
  const prior = land.onBeforeCompile
  const key = land.customProgramCacheKey()
  land.customProgramCacheKey = () => key + '|painted-relief5' + (mapped ? '|stone' : '') + (epic ? '|meadow' : '')
  land.onBeforeCompile = (sh, renderer) => {
    prior.call(land, sh, renderer)
    sh.uniforms.reliefMarks = { value: marks }
    const decl = 'varying vec4 vRelief;\n' + (mapped ? '#define RP_STONE\nvarying vec4 vStone;\n' : '')
    const prNoiseGlsl = `
float prHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float prNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(prHash(i), prHash(i + vec2(1.0, 0.0)), f.x),
    mix(prHash(i + vec2(0.0, 1.0)), prHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
`
    sh.vertexShader = (mapped ? 'attribute vec4 aStone;\n' : '') + decl + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef RP_STONE
        vStone = aStone;
      #endif
      vRelief = vec4(position, 1. - abs(normal.y));`)
    // Run before road paint. Use original map metres so skirts, distant
    // curvature and transitions between levels cannot move the pattern.
    sh.fragmentShader = decl + 'uniform sampler2D reliefMarks;\n' + prNoiseGlsl + sh.fragmentShader.replace(
      '#include <color_fragment>', `#include <color_fragment>
    vec2 relGrad = vec2(0.0);
    float relH = 0.0;
    float relBump = 0.0;
    {
      vec3 p = vRelief.xyz;
      float viewDist = length(vViewPosition);
      float grade = smoothstep(.009, .17, vRelief.w);
      vec4 mass = texture2D(reliefMarks, (p.xz + vec2(.075,-.12)*p.y) * .001905);
      vec4 rock = texture2D(reliefMarks, mat2(.004,-.006,.005,.004)*(p.xz+vec2(-.21,.23)*p.y)*.89);
      vec4 tuft = texture2D(reliefMarks, (p.xz*.048+vec2(.016,.008)*p.y)*.89);
      vec3 base = diffuseColor.rgb;
      float snow = smoothstep(.42,.79,min(base.g,base.b));
      float brush = .42*mass.r+.12*mass.g+.21*rock.r+.16*rock.g+.09*tuft.r;
      float patchLight = smoothstep(.44,.57,brush);
      float fleck = .59*rock.g+.31*tuft.g+.10*tuft.b;
      float shale = smoothstep(.52,.635,.72*rock.r+.16*mass.g+.12*tuft.g);
      float alpine = smoothstep(550.,1450.,p.y);
      float grass = smoothstep(.015,.095,base.g-max(base.b,base.r*.85));
      // Resolve grass only where a patch spans several pixels. Across
      // the valley let the mipmapped atlas carry the hillside instead.
      float footprint = max(length(dFdx(p)), length(dFdy(p)));
      float grassDetail = 1. - smoothstep(.18, 1.35, footprint);
      float clump = .5;
      float blade = .5;
      if (grassDetail > .001) {
        clump += grassDetail * (prNoise(p.xz * .42) - .5);
        blade += (1. - smoothstep(.06, .30, footprint)) * (prNoise(p.xz * 2.1 + vec2(0., p.x * .6)) - .5);
      }
      float grassTex = clump * .58 + blade * .42;
      vec3 turfDark = vec3(.040,.126,.068);
      vec3 turfLit = vec3(.32,.44,.144);
      vec3 turf = mix(turfDark, turfLit, clamp(patchLight * .68 + grassTex * .45 - .08, 0.0, 1.0));
      vec3 stone = mix(vec3(.052,.062,.128),vec3(.41,.385,.382),fleck);
      vec3 dabs = mix(base, turf, grass * (.24 + .26 * alpine + .14 * (1.0 - smoothstep(140., 680., viewDist))));
      // Subtle close-range wildflower / clover dapple inside sunlit meadows
      float meadowNear = (1.0 - smoothstep(24., 110., viewDist)) * grass * (1.0 - snow) * (1. - smoothstep(.05,.24,footprint));
      if (meadowNear > .01) {
        float flower = smoothstep(.86, .95, prNoise(p.xz * 3.4 + vec2(7.3, -4.1))) * smoothstep(.42, .72, clump);
        float warmF = step(.45, prHash(floor(p.xz * 1.9)));
        vec3 petal = mix(vec3(.92, .91, .76), vec3(.96, .80, .34), warmF);
        dabs = mix(dabs, petal, flower * meadowNear * .28);
      }
      // Resolve stands of trees into broken patches of canopy farther up
      // the slope. Use the same mipmapped strokes on both terrain rings.
      float slope = smoothstep(.007,.045,vRelief.w)*(1.-smoothstep(.18,.31,vRelief.w));
      float range = smoothstep(95.,360.,viewDist);
      float leaf = smoothstep(.015,.095,base.g-base.b)*smoothstep(.72,.96,base.g/max(.001,base.r));
      float belt = slope*range*leaf*(1.-smoothstep(1750.,2100.,p.y));
      float grove = smoothstep(.36,.56,.65*mass.r+.21*mass.g+.14*rock.r);
      vec3 canopy = mix(vec3(.012,.056,.042),vec3(.102,.236,.068),smoothstep(.20,.84,rock.g));
      dabs = mix(dabs,canopy,.88*belt*grove);
      // Chiseled rock cliffs, horizontal geological strata, and vertical crag fissures
      float exposure = smoothstep(.07,.23,vRelief.w);
      float cliff = smoothstep(.11,.28,vRelief.w);
      float rockMask = max(alpine*grade*(.20+.64*shale+.18*exposure),cliff*(.44+.50*shale));
      float stoneL = dot(stone,vec3(.2126,.7152,.0722));
      float baseL = max(dot(base,vec3(.2126,.7152,.0722)),.04);
      vec3 localStone = mix(stone,base*clamp(stoneL/baseL,.55,1.45),.30);
      float rockFade = 1.0 - smoothstep(260., 1600., viewDist);
      // Tilt the beds across the cut and break them into buttresses. A
      // vertical face needs a height coordinate to avoid stretching the grain.
      float bedding = p.y + dot(p.xz, vec2(.085,-.052)) + 6. * mass.r + 2.4 * rock.r;
      float strataCoarse = sin(bedding * .55);
      float strataFine = sin(bedding * 1.85 + tuft.r * 3.0) * (1. - smoothstep(.44,1.8,footprint));
      float strataBand = smoothstep(-.15, .65, strataCoarse * .7 + strataFine * .3);
      float jointNoise = prNoise(vec2(dot(p.xz, vec2(.14,.099)), p.y * .045));
      float crag = 1.0 - smoothstep(.0, .24, abs(jointNoise - .5));
      float scarp = max(cliff, alpine * grade) * (1. - snow);
      float joint = (1. - smoothstep(.008,.066,abs(jointNoise - .49))) * (1. - smoothstep(.4,2.,footprint));
      float shelf = smoothstep(.45,.91,strataCoarse + .32 * strataFine + rock.b - .5);
      float ledge = smoothstep(.42, .85, rock.g) * (1.0 - crag * .65);
      vec3 rockTint = mix(vec3(.68, .74, .88), vec3(1.10, 1.04, .94), clamp(strataBand * .7 + ledge * .38, 0.0, 1.0));
      localStone *= mix(vec3(1.0), rockTint, rockFade * .88 + .12);
      float strata = 1. - .22 * smoothstep(.30, .78, abs(sin(p.y * .46 + mass.r * 3.2))) * rockMask * rockFade;
      dabs = mix(dabs, localStone, rockMask * (1. - .86 * belt * grove));
      dabs *= mix(1.0, .72, crag * rockMask * rockFade * .65) * strata;
      // Break up bare ground, dry earth, and valley flats with warm ochre/sienna stipple
      float dryMask = (1. - grass) * (1. - rockMask * .6) * (1. - snow * .85);
      float dryCoarse = .5, dryFine = .5;
      if (grassDetail > .001 && grass < .999) {
        dryCoarse += grassDetail * (prNoise(p.xz * .35 + vec2(3.7, -2.1)) - .5);
        dryFine += (1. - smoothstep(.06,.32,footprint)) * (prNoise(p.xz * 1.9 + vec2(-5.4, 8.2)) - .5);
      }
      float dryPat = dryCoarse * .6 + dryFine * .4;
      vec3 dryBrush = mix(vec3(.80, .75, .74), vec3(1.14, 1.03, .86), smoothstep(.22, .78, dryPat));
      vec3 dryTuft = mix(vec3(.86, .92, .78), vec3(1.06, .98, .84), patchLight);
      dabs *= mix(vec3(1.), mix(dryBrush, dryTuft, .25 * dryCoarse), dryMask * .72);
      dabs *= (.88 + .23 * patchLight) * (.96 + .36 * (tuft.b - .5) + .24 * (tuft.a - .5) + .20 * (rock.b - .5));
      // Close-range micro-detail & procedural height for crisp directional bump
      float nearK = 1. - smoothstep(14., 85., viewDist);
      float flakes = .5;
      if (nearK > .005) {
        vec4 micro = texture2D(reliefMarks, p.xz * .24 + vec2(.11,-.16) * p.y);
        ${epic ? `
        // Short, wind-combed strokes continue through the mown gaps.
        // Mip filtering and the distance fade keep them quiet in motion.
        vec2 weave = mat2(.92, -.28, .36, .51) * p.xz + .19 * tuft.rg;
        vec4 cut = texture2D(reliefMarks, weave);
        float stalk = smoothstep(.33, .71, cut.b * .54 + cut.a * .46);
        float turfMask = nearK * (1. - snow) * (1. - rockMask) * grass;
        dabs *= mix(vec3(1.), mix(vec3(.71,.81,.74), vec3(1.34,1.19,.88), stalk), turfMask);
        relGrad += (cut.ba - .5) * (.22 * turfMask);` : ''}
        flakes = micro.g;
        float microVar = (micro.a - .5) * .26 + (micro.b - .5) * .16;
        dabs *= 1. + microVar * nearK * (1. - snow * .65);
        relGrad += vec2(micro.b - .5, micro.a - .5) * (.09 * nearK);
      }
      relH = (strataCoarse * .42 + strataFine * .22 - crag * .68) * rockMask * rockFade * 1.35
           + (grassTex - .5) * grass * (.34 + .28 * nearK)
           + (dryPat - .5) * dryMask * (.28 + .22 * nearK);
      relBump = (1.0 - snow * .7) * max(rockMask * rockFade * 0.95, (1.0 - smoothstep(65., 380., viewDist)) * 0.52);
      relGrad += vec2(rock.g - rock.b, tuft.b - tuft.a) * (.12 * (1. - smoothstep(140., 760., viewDist)) * (1. - snow * .5) * (.60 + .95 * rockMask));
      // Keep the near meadows warm, with a cooler, quieter sequence of
      // ridges behind them. Work on albedo so moonlight and cloud shade
      // still apply, and leave the snow colour to the season palette.
      float distanceAir = smoothstep(120., 1850., viewDist);
      #ifdef RP_STONE
      // Fractured strata on the cut, fine loose chips on the apron. Fade
      // sub-pixel grain before it can sparkle as the camera moves.
      float exposed = vStone.x * (1. - snow);
      if (exposed > .01) {
        vec3 mineralTint = vStone.yzw / vStone.x;
        float massR = dot(rock.rgb, vec3(.55,.35,.1));
        float splinter = prNoise(p.xz * 1.83 + massR * 2.);
        float stripe = .35 * sin(p.y * 1.88 + mass.g * 3.1) + .65 * (rock.g - .5);
        float fragments = .55 * prNoise(p.xz * 7.7) + .45 * prNoise(p.xz * 21.22);
        float facet = .40 * (fragments - .5) * (1. - smoothstep(.04,.23,footprint))
                    + .29 * (splinter - .5) * (1. - smoothstep(.22,1.,footprint));
        float grain = clamp(.65 * massR + .30 * mass.g + .28 * stripe + .21 * tuft.g, 0., 1.);
        vec3 chips = mineralTint * vec3(.66,.70,.86) * mix(.44,1.,grain);
        chips *= (.89 + .28 * mass.r + facet) * (1. - .26 * crag);
        float pocket = smoothstep(.5,.8,rock.b * .54 + mass.r * .46) * smoothstep(.35,.8,splinter);
        dabs = mix(dabs, chips, exposed * (.97 - pocket * .45));
        relBump = max(relBump, .57 * nearK * exposed);
        relH += exposed * (facet * .42 + stripe * .32);
      }
      #endif
      // Broken light along the lips of the beds, cool occlusion in the joints.
      // Keep local mineral colours and let the existing lighting shade them.
      float cut = scarp * rockFade * (.48 + .52 * shale);
      dabs *= mix(vec3(1.), mix(vec3(.74,.80,.89), vec3(1.22,1.15,1.04), shelf)
                   * (1. - .45 * joint), cut);
      relH += cut * (.68 * shelf - .45 * joint);
      // A patchwork of cooler sward and straw follows the ground, with
      // fine tufts fading before they become smaller than a screen pixel.
      float sward = grass * (1. - cliff) * (1. - snow) * (1. - distanceAir);
      float straw = smoothstep(.42,.71,.46 * tuft.r + .30 * rock.b + .24 * grassTex);
      vec3 pasture = mix(vec3(.55,.75,.86), vec3(1.1,.94,.71), straw);
      dabs *= mix(vec3(1.), pasture * (.79 + .40 * grassTex), sward);
      // Loose stone accumulates on sloping ground below bare faces. Break up
      // the edge at two scales and keep level fields, forest and snow clear.
      float apron = smoothstep(.032,.13,vRelief.w) * (1. - smoothstep(.22,.38,vRelief.w));
      float debris = smoothstep(.41,.64,.46 * rock.r + .29 * mass.g + .25 * tuft.r);
      float talus = apron * alpine * (1. - belt * grove) * (1. - snow)
                  * mix(.18,1.,debris) * (1. - .76 * distanceAir);
      // The atlas green channel already encodes angular faces. Sample it
      // in map metres, with a height offset to carry fragments up the bank.
      float rubble = (flakes - .5) * nearK * (1. - smoothstep(.035,.21,footprint))
                   + (tuft.g - .5) * (1. - smoothstep(.23,1.3,footprint));
      talus = max(talus, .65 * cut);
      vec3 scree = localStone * mix(vec3(.58,.64,.75), vec3(1.24,1.13,.97), rock.g);
      dabs = mix(dabs, scree * (1. + .86 * rubble), .78 * talus);
      relH += talus * rubble * .38;
      float landLuma = dot(dabs, vec3(.2126,.7152,.0722));
      vec3 mineral = vec3(.89, .97, 1.06) * landLuma;
      dabs = mix(dabs, mineral, .14 * grass + .18 * rockMask + .24 * distanceAir);
      vec3 skylight = vec3(.155,.218,.305);
      dabs = mix(dabs, skylight, distanceAir * (.29 + .14 * (1. - patchLight)));
      diffuseColor.rgb = mix(dabs, base, snow);
    }`)
    if (sh.fragmentShader.includes('#include <normal_fragment_maps>')) {
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
      if (relBump > 0.005) {
        vec3 prDpx = dFdx(-vViewPosition);
        vec3 prDpy = dFdy(-vViewPosition);
        vec3 prR1 = cross(prDpy, normal);
        vec3 prR2 = cross(normal, prDpx);
        float prDet = dot(prDpx, prR1);
        if (abs(prDet) > 1e-8) {
          vec3 prGrad = sign(prDet) * (dFdx(relH) * prR1 + dFdy(relH) * prR2);
          float prGL = length(prGrad);
          if (prGL > 1e-6) {
            float prMax = abs(prDet) * 0.55;
            if (prGL > prMax) prGrad *= prMax / prGL;
            normal = normalize(abs(prDet) * normal - relBump * 0.055 * prGrad);
          }
        }
      }
      if (dot(relGrad, relGrad) > 1e-8) {
        vec3 relT = normalize(cross(abs(normal.y) < .92 ? vec3(0., 1., 0.) : vec3(1., 0., 0.), normal));
        vec3 relB = cross(normal, relT);
        normal = normalize(normal + relT * relGrad.x + relB * relGrad.y);
      }`,
      )
    }
  }
  return land
}
