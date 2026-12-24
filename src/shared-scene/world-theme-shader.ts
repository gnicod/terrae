// GPU shader & lighting grading for the six 3D world themes.
// Runs inside PostPipeline's combine pass (right before FXAA) so every theme costs zero extra render passes
// and works identically across World v1, World v2 and standalone showcases.
import * as THREE from 'three'
import type { WorldTheme } from '../shared/world-theme'
import type { Light } from './gouache'

/** Shader uThemeMode index per theme (0 = Painted Facets fast-path with zero extra ALU) */
export function themeModeOf(theme: WorldTheme): number {
  switch (theme) {
    case 'facets': return 0
    case 'aquarelle': return 1
    case 'serigraph': return 2
    case 'ukiyoe': return 3
    case 'pleinair': return 4
    case 'real': return 5
    case 'ghibli': return 6
    case 'diorama': return 7
  }
}

/** Shared surface shader style mode (`FX.styleMode`): 1 = Sunlit Painterly, 2 = Tabletop Diorama, 3 = Ligne Claire, 4 = PBR Realism, 0 = standard */
export function styleModeOf(theme: WorldTheme): number {
  switch (theme) {
    case 'ghibli': return 1
    case 'diorama': return 2
    case 'aquarelle': return 3
    case 'real': return 4
    default: return 0
  }
}

/** How much of the geometric facet cut & per-facet tone terrain keeps under each theme (0 = smooth, 1 = full facets) */
export function facetShareOf(theme: WorldTheme): number {
  switch (theme) {
    case 'facets': return 1
    case 'diorama': return 0.42
    case 'serigraph': return 0.28
    case 'ghibli': return 0.72
    case 'ukiyoe':
    case 'aquarelle':
    case 'pleinair':
    case 'real':
      return 0
  }
}

/** Clone a Light so theme palette shifts never mutate the caller's base/biome light */
function cloneLight(a: Light): Light {
  return {
    top: a.top.clone(),
    mid: a.mid.clone(),
    bot: a.bot.clone(),
    fog: a.fog.clone(),
    sun: a.sun.clone(),
    sunI: a.sunI,
    el: a.el,
    az: a.az,
    hemiSky: a.hemiSky.clone(),
    hemiGround: a.hemiGround.clone(),
    hemiI: a.hemiI,
    haze: a.haze,
    rim: a.rim.clone(),
    rimAmt: a.rimAmt,
    glint: a.glint.clone(),
    grade: {
      shadow: a.grade.shadow.clone(),
      highlight: a.grade.highlight.clone(),
      saturation: a.grade.saturation,
      contrast: a.grade.contrast,
      exposure: a.grade.exposure,
      godRays: a.grade.godRays,
      bloom: a.grade.bloom,
      halo: a.grade.halo,
      hazeKm: a.grade.hazeKm,
      hazeAmt: a.grade.hazeAmt,
    },
    water: {
      shallow: a.water.shallow.clone(),
      deep: a.water.deep.clone(),
      glitter: a.water.glitter,
      fresnel: a.water.fresnel,
      clarity: a.water.clarity,
      ice: a.water.ice,
    },
  }
}

/**
 * Theme-specific atmospheric & grade tuning applied over the active light.
 * Keeps distinct palette atmosphere at dusk/night as well as daylight while preserving deep night skies.
 */
export function tuneThemeLight(base: Light, theme: WorldTheme, nightShare = 0): Light {
  if (theme === 'facets') return base
  const L = cloneLight(base)
  const day = Math.max(0.32, Math.min(1, 1 - nightShare * 0.68))
  switch (theme) {
    case 'ghibli': {
      // Studio Ghibli / Makoto Shinkai sunlit painterly: luminous azure zenith, crystal horizon, periwinkle shadows & turquoise bay
      // Preserve the local sky in storms and at low sun angles.
      const clear = THREE.MathUtils.smoothstep(L.el, 8, 31) * THREE.MathUtils.smoothstep(L.sunI, 0.34, 1) * (1 - nightShare)
      L.top.lerp(new THREE.Color('#2b5ec2'), 0.88 * clear)
      L.mid.lerp(new THREE.Color('#588fe2'), 0.89 * clear)
      L.bot.lerp(new THREE.Color('#a4c8f2'), 0.84 * clear)
      L.fog.lerp(new THREE.Color('#9abce4'), 0.72 * clear)
      L.hemiGround.lerp(new THREE.Color('#98807a'), 0.45 * clear)
      L.sun.lerp(new THREE.Color('#fff2cc'), 0.28 * day)
      L.grade.shadow.lerp(new THREE.Color('#586d91'), 0.46 * day)
      L.grade.highlight.lerp(new THREE.Color('#fff5d0'), 0.38 * day)
      // The scenic daylight grade and selective vibrance already lift the greens.
      L.grade.exposure *= 1 + 0.04 * clear
      L.grade.contrast *= 1.06
      L.grade.bloom *= 0.82
      L.water.deep.lerp(new THREE.Color('#064f7a'), 0.64 * day)
      L.water.shallow.lerp(new THREE.Color('#12bfb5'), 0.68 * day)
      L.water.glitter *= 1.45
      return L
    }
    case 'diorama': {
      // Lonely Mountains / Townscaper tabletop maquette: warm golden studio sun, warm umber-taupe shadows & crystal resin turquoise bay
      L.top.lerp(new THREE.Color('#2772c9'), 0.34 * day)
      L.mid.lerp(new THREE.Color('#92c7ec'), 0.28 * day)
      L.bot.lerp(new THREE.Color('#f7e8ca'), 0.40 * day)
      L.fog.lerp(new THREE.Color('#ede2ce'), 0.36 * day)
      L.sun.lerp(new THREE.Color('#ffe7b8'), 0.40 * day)
      L.grade.shadow.lerp(new THREE.Color('#5c524a'), 0.54 * day)
      L.grade.highlight.lerp(new THREE.Color('#fff0cf'), 0.46 * day)
      L.grade.saturation *= 1.06
      L.grade.contrast *= 1.08
      L.grade.exposure *= 0.96
      L.grade.bloom *= 0.65
      L.water.deep.lerp(new THREE.Color('#0a4f6c'), 0.62 * day)
      L.water.shallow.lerp(new THREE.Color('#14ada6'), 0.68 * day)
      L.water.glitter *= 1.45
      return L
    }
    case 'real': {
      // Natural DSLR landscape photography: deep Rayleigh cobalt sky, sunlit cream highlights, cool slate shadows & coastal haze
      L.top.lerp(new THREE.Color('#1b5eb8'), 0.42 * day)
      L.mid.lerp(new THREE.Color('#7cb0e0'), 0.28 * day)
      L.bot.lerp(new THREE.Color('#e0edf7'), 0.28 * day)
      L.fog.lerp(new THREE.Color('#d5e4f0'), 0.30 * day)
      L.sun.lerp(new THREE.Color('#fff6e6'), 0.22 * day)
      L.hemiSky.lerp(new THREE.Color('#c7ddff'), 0.26 * day)
      L.hemiGround.lerp(new THREE.Color('#667157'), 0.28 * day)
      L.grade.shadow.lerp(new THREE.Color('#4b6488'), 0.50 * day)
      L.grade.highlight.lerp(new THREE.Color('#fffaf3'), 0.32 * day)
      L.grade.saturation *= 0.96
      L.grade.contrast *= 1.12
      L.grade.exposure *= 1.02
      L.grade.bloom *= 0.62
      L.grade.hazeKm *= 1.35
      L.water.deep.lerp(new THREE.Color('#0a3a66'), 0.52 * day)
      L.water.shallow.lerp(new THREE.Color('#1b8e92'), 0.42 * day)
      L.water.fresnel = Math.min(0.86, L.water.fresnel + 0.22)
      L.water.glitter *= 1.38
      return L
    }
    case 'aquarelle': {
      // Franco-Belgian Ligne Claire / Moebius / Firewatch: powder cerulean sky, warm apricot paper horizon & periwinkle shadows
      L.top.lerp(new THREE.Color('#6daed1'), 0.48 * day)
      L.mid.lerp(new THREE.Color('#b2d7e6'), 0.36 * day)
      L.bot.lerp(new THREE.Color('#f8e9cb'), 0.56 * day)
      L.fog.lerp(new THREE.Color('#efe2c8'), 0.42 * day)
      L.sun.lerp(new THREE.Color('#ffeed0'), 0.24 * day)
      L.grade.shadow.lerp(new THREE.Color('#55689e'), 0.50 * day)
      L.grade.highlight.lerp(new THREE.Color('#fff0cf'), 0.40 * day)
      L.grade.saturation *= 1.06
      L.grade.contrast *= 1.02
      L.grade.exposure *= 1.05
      L.grade.bloom *= 0.65
      L.water.deep.lerp(new THREE.Color('#2c7b90'), 0.48 * day)
      L.water.shallow.lerp(new THREE.Color('#3ec0b2'), 0.50 * day)
      L.water.glitter *= 0.65
      return L
    }
    case 'serigraph': {
      // 1930s Riviera silkscreen travel poster: jewel cobalt-teal sky, warm apricot gouache horizon & bold Prussian-plum shadow ink
      L.top.lerp(new THREE.Color('#194e96'), 0.46 * day)
      L.mid.lerp(new THREE.Color('#68abd4'), 0.32 * day)
      L.bot.lerp(new THREE.Color('#fcd9af'), 0.48 * day)
      L.fog.lerp(new THREE.Color('#f2d6b6'), 0.4 * day)
      L.sun.lerp(new THREE.Color('#ffc478'), 0.28 * day)
      L.grade.shadow.lerp(new THREE.Color('#342f75'), 0.58 * day)
      L.grade.highlight.lerp(new THREE.Color('#ffd494'), 0.46 * day)
      L.grade.saturation *= 1.22
      L.grade.contrast *= 1.12
      L.water.deep.lerp(new THREE.Color('#0e667a'), 0.48 * day)
      L.water.shallow.lerp(new THREE.Color('#28a8ad'), 0.36 * day)
      return L
    }
    case 'ukiyoe': {
      // Hokusai / Hasui shin-hanga woodblock: bero-ai Prussian indigo zenith, warm mulberry washi horizon & luminous indigo-jade water
      L.top.lerp(new THREE.Color('#134685'), 0.50 * day)
      L.mid.lerp(new THREE.Color('#7caed2'), 0.34 * day)
      L.bot.lerp(new THREE.Color('#f7e8cb'), 0.44 * day)
      L.fog.lerp(new THREE.Color('#eddcc0'), 0.38 * day)
      L.grade.shadow.lerp(new THREE.Color('#284574'), 0.50 * day)
      L.grade.highlight.lerp(new THREE.Color('#fcedd0'), 0.40 * day)
      L.grade.saturation *= 1.09
      L.grade.contrast *= 1.1
      L.water.deep.lerp(new THREE.Color('#145082'), 0.55 * day)
      L.water.shallow.lerp(new THREE.Color('#38a8b0'), 0.42 * day)
      return L
    }
    case 'pleinair': {
      // Monet / Sorolla sunlit Mediterranean oil: luminous azure-cobalt sky, warm coastal horizon haze & ultramarine shade
      L.top.lerp(new THREE.Color('#2768bf'), 0.36 * day)
      L.mid.lerp(new THREE.Color('#8ec2eb'), 0.24 * day)
      L.bot.lerp(new THREE.Color('#fce5be'), 0.34 * day)
      L.fog.lerp(new THREE.Color('#f2e6d5'), 0.26 * day)
      L.sun.lerp(new THREE.Color('#ffd48e'), 0.22 * day)
      L.grade.shadow.lerp(new THREE.Color('#3c4e8f'), 0.50 * day)
      L.grade.highlight.lerp(new THREE.Color('#ffe4b0'), 0.38 * day)
      L.grade.saturation *= 1.11
      L.grade.contrast *= 1.05
      L.grade.exposure *= 1.04
      L.water.deep.lerp(new THREE.Color('#155b99'), 0.42 * day)
      L.water.shallow.lerp(new THREE.Color('#2f95a6'), 0.30 * day)
      return L
    }
  }
}

export function createWorldThemeUniforms(): { uThemeMode: { value: number }; uTexel: { value: THREE.Vector2 } } {
  return {
    uThemeMode: { value: 0 },
    uTexel: { value: new THREE.Vector2(1 / 1280, 1 / 800) },
  }
}

const WORLD_THEME_DECL = `
uniform float uThemeMode;
uniform vec2 uTexel;

vec3 wtViewPos(vec2 uv, float rawDepth) {
  vec4 p = invProj * vec4(uv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
  return p.xyz / max(abs(p.w), 1e-6);
}

float wtNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
`

const WORLD_THEME_PRE_SAMPLE = `
`

const WORLD_THEME_APPLY = `
  // Ride uses the colour already resolved by the combine pass. Keep this branch
  // before the paper, contour and depth reconstruction work of the print styles.
  if (uThemeMode > 5.5 && uThemeMode < 6.5) {
    // Low-spec 4-tap depth-crease AO (runs when half-res AO pass is off, zero extra render passes!)
    if (useAO < 0.5 && sky < 0.5) {
      float aoNear = 1.0 - smoothstep(180.0, 900.0, dist);
      if (aoNear > 0.01) {
        vec2 aoStep = uTexel * 2.5;
        float aoC = max(abs(vpos.z), 0.5);
        float aoL = abs(wtViewPos(vUv - vec2(aoStep.x, 0.0), texture2D(tDepth, vUv - vec2(aoStep.x, 0.0)).r).z);
        float aoR = abs(wtViewPos(vUv + vec2(aoStep.x, 0.0), texture2D(tDepth, vUv + vec2(aoStep.x, 0.0)).r).z);
        float aoD = abs(wtViewPos(vUv - vec2(0.0, aoStep.y), texture2D(tDepth, vUv - vec2(0.0, aoStep.y)).r).z);
        float aoU = abs(wtViewPos(vUv + vec2(0.0, aoStep.y), texture2D(tDepth, vUv + vec2(0.0, aoStep.y)).r).z);
        float aoDx = (aoC - 0.5 * (aoL + aoR)) / aoC;
        float aoDy = (aoC - 0.5 * (aoD + aoU)) / aoC;
        float aoOcc = (smoothstep(0.002, 0.018, aoDx) * (1.0 - smoothstep(0.04, 0.16, aoDx))
                     + smoothstep(0.002, 0.018, aoDy) * (1.0 - smoothstep(0.04, 0.16, aoDy))) * 0.5;
        col *= mix(vec3(1.0), vec3(0.72, 0.77, 0.90), aoOcc * 0.68 * aoNear);
      }
    }
    // 4-tap local micro-contrast / clarity (halo-free crisp detail on cliffs, foliage, bridges & masonry)
    if (sky < 0.5) {
      float clFade = 1.0 - smoothstep(320.0, 2400.0, dist);
      if (clFade > 0.01) {
        vec3 clAvg = (sane(texture2D(tColor, vUv - vec2(uTexel.x, 0.0)).rgb, hazeColor, 64.0)
                    + sane(texture2D(tColor, vUv + vec2(uTexel.x, 0.0)).rgb, hazeColor, 64.0)
                    + sane(texture2D(tColor, vUv - vec2(0.0, uTexel.y)).rgb, hazeColor, 64.0)
                    + sane(texture2D(tColor, vUv + vec2(0.0, uTexel.y)).rgb, hazeColor, 64.0)) * 0.25;
        float clAvgL = dot(clAvg, LUMA);
        float clCenL = dot(sane(col4.rgb, hazeColor, 64.0), LUMA);
        float clarity = clamp((clCenL - clAvgL) / max(clAvgL + 0.08, 0.12), -0.18, 0.22);
        col *= 1.0 + clarity * 0.45 * clFade;
      }
    }
    float rideLuma = dot(col, LUMA);
    float sun = smoothstep(0.26, 0.80, rideLuma);
    // Let each successive ridge lose contrast. The first 90 m keep
    // the full contrast of the road, riders and nearby vegetation.
    float distant = 1.0 - exp(-max(dist - 90.0, 0.0) / 1350.0);
    vec3 split = mix(vec3(0.93, 0.97, 1.06), vec3(1.07, 1.03, 0.95), sun);
    vec3 ground = col * split;
    // Subtle painterly S-curve contrast + highlight shoulder rolloff (keeps bridges & white plaster crisp)
    // Only the unit interval of the cubic is monotone. Keep bright
    // reflections above 1 on the linear tail before compressing them.
    ground = mix(ground, smoothstep(vec3(0.0), vec3(1.0), ground), 0.19);
    ground = ground / (vec3(1.0) + max(ground - vec3(0.80), vec3(0.0)) * 0.35);
    // Selective vibrance lifting muted colors without clipping saturated pixels
    float gMax = max(ground.r, max(ground.g, ground.b));
    float gMin = min(ground.r, min(ground.g, ground.b));
    float gVib = (1.0 - clamp(gMax - gMin, 0.0, 1.0)) * mix(0.20, 0.02, distant);
    float gLum = dot(ground, LUMA);
    ground = max(mix(vec3(gLum), ground, 1.0 + gVib), vec3(0.0));
    float daySun = smoothstep(0.08, 0.35, dot(sunColor, LUMA));
    float sunScatter = pow(max(dot(wdir, sunDirW), 0.0), 4.0) * (1.0 - smoothstep(0.25, 0.68, sunDirW.y));
    vec3 farAirTint = mix(vec3(0.53, 0.71, 0.91), mix(vec3(0.92, 0.79, 0.62), sunColor, 0.36), sunScatter * 0.78);
    float altHaze = exp(-max(wy - haze.w, 0.0) / 1400.0);
    ground = mix(ground, mix(farAirTint * max(gLum * 1.25, 0.35), hazeColor, 0.32), distant * (0.24 + 0.28 * altHaze) * daySun);
    vec3 air = col * mix(vec3(1.04, 1.01, 0.96), vec3(0.86, 0.94, 1.08), smoothstep(0.28, 0.94, vUv.y));
    col = clamp(mix(ground, air, sky), 0.0, 1.0);
  } else if (uThemeMode > 0.5) {
    vec2 px = gl_FragCoord.xy;
    float paperFine = wtNoise(px * 0.16) * 0.55 + wtNoise(px * 0.085 + 17.3) * 0.45;
    float paperCoarse = wtNoise(px * 0.032 + 9.1) * 0.65 + wtNoise(px * 0.075 - 4.7) * 0.35;
    float isWaterPx = step(col4.a, 0.985) * (1.0 - sky);

    // 8-neighbour isotropic depth & colour reconstruction for smooth anti-aliased ink contours, creases & micro-normals
    vec2 stepX = vec2(uTexel.x, 0.0);
    vec2 stepY = vec2(0.0, uTexel.y);

    float dL = texture2D(tDepth, vUv - stepX).r;
    float dR = texture2D(tDepth, vUv + stepX).r;
    float dD = texture2D(tDepth, vUv - stepY).r;
    float dU = texture2D(tDepth, vUv + stepY).r;
    float dUL = texture2D(tDepth, vUv - stepX + stepY).r;
    float dUR = texture2D(tDepth, vUv + stepX + stepY).r;
    float dDL = texture2D(tDepth, vUv - stepX - stepY).r;
    float dDR = texture2D(tDepth, vUv + stepX - stepY).r;

    vec3 cL = sane(texture2D(tColor, vUv - stepX).rgb, hazeColor, 64.0);
    vec3 cR = sane(texture2D(tColor, vUv + stepX).rgb, hazeColor, 64.0);
    vec3 cD = sane(texture2D(tColor, vUv - stepY).rgb, hazeColor, 64.0);
    vec3 cU = sane(texture2D(tColor, vUv + stepY).rgb, hazeColor, 64.0);
    vec3 cUL = sane(texture2D(tColor, vUv - stepX + stepY).rgb, hazeColor, 64.0);
    vec3 cUR = sane(texture2D(tColor, vUv + stepX + stepY).rgb, hazeColor, 64.0);
    vec3 cDL = sane(texture2D(tColor, vUv - stepX - stepY).rgb, hazeColor, 64.0);
    vec3 cDR = sane(texture2D(tColor, vUv + stepX - stepY).rgb, hazeColor, 64.0);
    vec3 gx = (cUR + 2.0 * cR + cDR) - (cUL + 2.0 * cL + cDL);
    vec3 gy = (cUL + 2.0 * cU + cUR) - (cDL + 2.0 * cD + cDR);
    float colEdge = clamp((length(gx) + length(gy)) * 0.28, 0.0, 1.0);

    vec3 pC = vpos;
    vec3 pL = wtViewPos(vUv - stepX, dL);
    vec3 pR = wtViewPos(vUv + stepX, dR);
    vec3 pD = wtViewPos(vUv - stepY, dD);
    vec3 pU = wtViewPos(vUv + stepY, dU);
    vec3 pUL = wtViewPos(vUv - stepX + stepY, dUL);
    vec3 pUR = wtViewPos(vUv + stepX + stepY, dUR);
    vec3 pDL = wtViewPos(vUv - stepX - stepY, dDL);
    vec3 pDR = wtViewPos(vUv + stepX - stepY, dDR);

    float rC = max(length(pC), 0.5);
    float rL = length(pL);
    float rR = length(pR);
    float rD = length(pD);
    float rU = length(pU);
    float rUL = length(pUL);
    float rUR = length(pUR);
    float rDL = length(pDL);
    float rDR = length(pDR);

    // Isotropic 8-tap depth Laplacian + smooth fractional sky silhouette (no 1-bit staircase outline)
    float lapX = abs(rL + rR - 2.0 * rC) / rC;
    float lapY = abs(rD + rU - 2.0 * rC) / rC;
    float lapD1 = abs(rUL + rDR - 2.0 * rC) / rC;
    float lapD2 = abs(rUR + rDL - 2.0 * rC) / rC;
    float lapIso = (lapX + lapY + 0.5 * (lapD1 + lapD2)) / 1.5;
    float skyCard = step(0.99999, dL) + step(0.99999, dR) + step(0.99999, dD) + step(0.99999, dU);
    float skyDiag = step(0.99999, dUL) + step(0.99999, dUR) + step(0.99999, dDL) + step(0.99999, dDR);
    float skyFrac = (skyCard + skyDiag * 0.7071) / 6.8284;
    float skyEdge = smoothstep(0.08, 0.44, skyFrac) * (1.0 - sky);
    float sil = smoothstep(0.024, 0.095, lapIso) * (1.0 - sky);
    sil = max(sil, skyEdge * 0.90);

    // Secant normal-corner detector: catches house corners, bridge arches, kerbs, trees & rocky arêtes
    vec3 dx0 = pC - pL;
    vec3 dx1 = pR - pC;
    vec3 dy0 = pC - pD;
    vec3 dy1 = pU - pC;
    float lenX = min(length(dx0), length(dx1));
    float lenY = min(length(dy0), length(dy1));
    float cornerX = lenX > 1e-4 && lenX < rC * 0.08 ? 1.0 - clamp(dot(dx0 / max(length(dx0), 1e-6), dx1 / max(length(dx1), 1e-6)), -1.0, 1.0) : 0.0;
    float cornerY = lenY > 1e-4 && lenY < rC * 0.08 ? 1.0 - clamp(dot(dy0 / max(length(dy0), 1e-6), dy1 / max(length(dy1), 1e-6)), -1.0, 1.0) : 0.0;
    float crease = smoothstep(0.28, 0.82, max(cornerX, cornerY)) * (1.0 - sky) * (1.0 - smoothstep(130.0, 560.0, dist));

    if (uThemeMode < 1.5) {
      // ==================== 1 · GRAPHIC LIGNE CLAIRE (MOEBIUS / HERGE / FIREWATCH) ====================
      // Clean flat gouache tone grouping, 3-layer atmospheric depth ramp & razor-sharp sepia-indigo pen outlines
      float lumL = dot(col, LUMA);
      float lcSteps = mix(6.0, 9.5, sky);
      float lcVal = lumL * lcSteps;
      float lcFw = clamp(fwidth(lcVal) * 0.75, 0.14, 0.42);
      float lcQuant = (floor(lcVal) + smoothstep(0.5 - lcFw, 0.5 + lcFw, fract(lcVal))) / lcSteps;
      col *= clamp(mix(lumL, lcQuant, 0.56 * (1.0 - sky * 0.55)) / max(lumL, 0.025), 0.65, 1.45);

      if (sky < 0.5) {
        // 3-layer atmospheric depth separation: warm golden foreground -> gentle cool mid -> pale periwinkle mountain silhouettes
        float midRamp = smoothstep(260.0, 1200.0, dist);
        float farRamp = smoothstep(950.0, 4200.0, dist);
        vec3 farRidge = vec3(0.58, 0.67, 0.82) * mix(0.85, 1.12, clamp(lumL * 1.15, 0.35, 1.0));
        col = mix(col, mix(col, vec3(dot(col, LUMA)) * vec3(0.84, 0.94, 1.08), 0.22), midRamp * (1.0 - isWaterPx * 0.55));
        col = mix(col, farRidge, farRamp * 0.58 * (1.0 - isWaterPx * 0.45));
      }

      // Razor-sharp uniform-weight sepia-indigo pen outlines on geometry silhouettes, structural creases & colour breaks
      float lcNear = 1.0 - 0.45 * smoothstep(240.0, 1600.0, dist) - 0.32 * smoothstep(1600.0, 5600.0, dist);
      float lcColNear = 1.0 - smoothstep(180.0, 950.0, dist);
      float inkMask = clamp((sil * 1.15 + crease * 0.88 + smoothstep(0.22, 0.52, colEdge) * 0.42 * (1.0 - sky) * lcColNear) * lcNear, 0.0, 1.0) * (1.0 - isWaterPx * 0.78);
      vec3 inkCol = vec3(0.14, 0.14, 0.20);
      col = mix(col, inkCol, inkMask * 0.86);
      col *= vec3(1.012, 0.996, 0.968) * (1.0 + (paperFine - 0.5) * 0.025);
    } else if (uThemeMode < 2.5) {
      // ==================== 2 · RIVIERA POSTER (MID-CENTURY SERIGRAPH) ====================
      // Bold Roger Broders / 1930s PLM French Riviera flat screen-printed gouache colour plates!
      float lumP = dot(col, LUMA);
      float steps = mix(5.0, 7.5, sky);
      float qVal = (floor(lumP * steps) + smoothstep(0.40, 0.60, fract(lumP * steps))) / steps;
      col *= clamp(mix(lumP, qVal, 0.82) / max(lumP, 0.025), 0.65, 1.45);

      // Quantize chroma channels slightly into crisp screen-printed gouache inks + Prussian-plum darks & warm apricot lights
      vec3 posterInkCol = floor(col * 9.0 + 0.5) / 9.0;
      col = mix(col, posterInkCol, 0.36);
      col = mix(col, mix(vec3(0.14, 0.16, 0.36), col, 0.48), (1.0 - smoothstep(0.05, 0.42, qVal)) * 0.45);
      col = mix(col, col * vec3(1.06, 0.99, 0.88), smoothstep(0.48, 0.92, qVal) * 0.55);

      // Golden-apricot sunlit silkscreen rim highlight on sun-facing silhouettes
      vec2 sun2D = normalize(vec2(dot(sunDirW, mat3(camWorld)[0]), dot(sunDirW, mat3(camWorld)[1])) + vec2(1e-5));
      float sunRim = clamp(((rL - rR) * sun2D.x + (rD - rU) * sun2D.y) / max(rC * 0.035, 0.018), 0.0, 1.0);
      float rimMask = sil * sunRim * (1.0 - sky) * (1.0 - isWaterPx * 0.65) * (1.0 - smoothstep(320.0, 2800.0, dist));
      col = mix(col, vec3(1.0, 0.88, 0.64), rimMask * 0.72);

      // Crisp dark Prussian registration outline on shadow edges + subtle silkscreen paper tooth
      float posterLine = clamp((sil * 0.78 + crease * 0.58) * (1.0 - isWaterPx * 0.8) * (1.0 - smoothstep(280.0, 2400.0, dist)), 0.0, 1.0);
      col = mix(col, vec3(0.09, 0.10, 0.24), posterLine * max(0.62 - rimMask * 0.45, 0.0));
      col *= vec3(1.018, 0.994, 0.952) * (1.0 + (paperFine - 0.5) * 0.045);
    } else if (uThemeMode < 3.5) {
      // ==================== 3 · UKIYO-E WOODBLOCK (SHIN-HANGA PRINT) ====================
      // Authentic mineral woodblock pigments on warm mulberry washi paper: bero-ai Prussian indigo, benigara red-ochre & moss pine
      float lumU = dot(col, LUMA);
      float uSteps = mix(6.5, 11.0, sky);
      float uVal = lumU * uSteps;
      float uFw = clamp(fwidth(uVal) * 0.85, 0.16, 0.46);
      float uQuant = (floor(uVal) + smoothstep(0.5 - uFw, 0.5 + uFw, fract(uVal))) / uSteps;
      col *= clamp(mix(lumU, uQuant, 0.68 * (1.0 - sky * 0.45)) / max(lumU, 0.025), 0.65, 1.45);

      // Remap palette toward vivid mineral woodblock pigments + luminous warm washi lift ONLY in bright highlights
      vec3 washi = vec3(0.975, 0.925, 0.825);
      float greenDom = clamp((col.g - max(col.r, col.b) * 0.88) * 4.0, 0.0, 1.0) * (1.0 - sky);
      float blueDom = clamp((col.b - col.r) * 2.5, 0.0, 1.0);
      float warmDom = clamp((col.r - col.b) * 2.5, 0.0, 1.0) * (1.0 - sky);
      col = mix(col, vec3(dot(col, LUMA)) * vec3(0.76, 1.04, 0.72), greenDom * 0.40);
      col = mix(col, vec3(dot(col, LUMA)) * vec3(0.54, 0.86, 1.14), blueDom * 0.42);
      col = mix(col, vec3(dot(col, LUMA)) * vec3(1.22, 0.86, 0.64), warmDom * 0.36);
      float washiHigh = smoothstep(0.55, 0.96, lumU) * 0.16 * (1.0 - sky * 0.4);
      col = mix(col, washi * (0.76 + 0.28 * uQuant), washiHigh);

      // Traditional bokashi hand-wiped Prussian-indigo gradation at the upper sky border and across water
      vec3 beroAi = vec3(0.07, 0.22, 0.42);
      float skyBokashi = sky * smoothstep(0.42, 0.96, vUv.y) * 0.58;
      float waterBokashi = isWaterPx * (0.24 + 0.24 * (1.0 - smoothstep(0.0, 0.48, vUv.y)));
      col = mix(col, mix(beroAi, col * vec3(0.58, 0.78, 1.08), 0.32), clamp(skyBokashi + waterBokashi, 0.0, 0.72));

      // Carved cherry-wood sumi key-block (omohan) contour lines + horizontal baren woodgrain rubbing
      float woodGrain = wtNoise(vec2(px.x * 0.018, px.y * 0.14)) * 0.65 + paperFine * 0.35;
      float uNear = 1.0 - 0.50 * smoothstep(200.0, 1400.0, dist) - 0.30 * smoothstep(1400.0, 5000.0, dist);
      float uColNear = 1.0 - smoothstep(120.0, 480.0, dist);
      float sumiRaw = sil * 0.92 + crease * 0.50 + smoothstep(0.32, 0.68, colEdge) * 0.18 * (1.0 - sky) * uColNear;
      float sumiMask = clamp(sumiRaw * uNear * (0.86 + 0.18 * woodGrain), 0.0, 1.0) * (1.0 - isWaterPx * 0.72);
      vec3 sumiInk = mix(vec3(0.09, 0.10, 0.14), col * 0.22, 0.20);
      col = mix(col, sumiInk, sumiMask * 0.78);
      col *= 1.0 + (woodGrain - 0.5) * 0.045;
    } else if (uThemeMode < 4.5) {
      // ==================== 4 · IMPRESSIONIST OIL (PLEIN-AIR SUNLIT BRUSHWORK) ====================
      // Monet / Sorolla sunlit gallery oil: contour-following creamy strokes, warm/cool colour harmony & woven linen tooth
      vec2 edgeDir = normalize(vec2(-length(gy), length(gx)) + vec2(1e-4, 0.0));
      vec3 rawCen = sane(col4.rgb, hazeColor, 64.0);
      vec3 oilSum = rawCen;
      float oilW = 1.0;
      for (int sIdx = 0; sIdx < 4; sIdx++) {
        float ofs = sIdx == 0 ? -3.0 : sIdx == 1 ? -1.5 : sIdx == 2 ? 1.5 : 3.0;
        vec2 oUv = clamp(vUv + edgeDir * uTexel * ofs, vec2(0.001), vec2(0.999));
        float oD = texture2D(tDepth, oUv).r;
        float okD = sky > 0.5 ? step(0.99999, oD) : step(abs(oD - rawD), 0.0022) * (1.0 - step(0.99999, oD));
        float wTap = okD * (abs(ofs) > 2.0 ? 0.65 : 0.9);
        oilSum += sane(texture2D(tColor, oUv).rgb, hazeColor, 64.0) * wTap;
        oilW += wTap;
      }
      vec3 oilRaw = oilSum / max(oilW, 1e-4);
      vec3 rawDelta = pow(max(oilRaw, vec3(1e-4)), vec3(1.0 / 2.2)) - pow(max(rawCen, vec3(1e-4)), vec3(1.0 / 2.2));
      vec3 oilCol = clamp(col + rawDelta * 0.85, vec3(0.0), vec3(1.0));
      col = mix(col, oilCol, 0.72 * (1.0 - sil * 0.75));

      // Luminance-anchored Monet / Sorolla colour-temperature harmony & subtle bristle texture along the stroke
      float lumO = dot(col, LUMA);
      vec2 stCoord = vec2(dot(px, edgeDir) * 0.055, dot(px, vec2(-edgeDir.y, edgeDir.x)) * 0.16);
      float bA = wtNoise(stCoord);
      float bB = wtNoise(stCoord + vec2(0.0, 0.45));
      float brushRidge = clamp((bA - bB) * 1.4, -1.0, 1.0) * (1.0 - sky * 0.65) * (1.0 - isWaterPx * 0.35);

      col = mix(col, col * vec3(0.84, 0.92, 1.16) + vec3(0.01, 0.015, 0.04), (1.0 - smoothstep(0.08, 0.42, lumO)) * 0.34);
      col *= mix(vec3(1.0), vec3(1.04, 1.01, 0.93), smoothstep(0.52, 0.92, lumO) * 0.45);

      // Soft derivative-filtered painterly tone grouping + gentle bristle catch-light & moire-free linen tooth
      float oSteps = mix(7.0, 10.0, sky);
      float oVal = lumO * oSteps;
      float oFw = clamp(fwidth(oVal) * 0.9, 0.22, 0.48);
      float oQuant = (floor(oVal) + smoothstep(0.5 - oFw, 0.5 + oFw, fract(oVal))) / oSteps;
      col *= clamp(mix(lumO, oQuant, 0.24 * (1.0 - sky * 0.45)) / max(lumO, 0.025), 0.65, 1.45);
      col *= 1.0 + brushRidge * 0.036 + (paperFine - 0.5) * 0.022 * (1.0 - sky * 0.35);
    } else if (uThemeMode < 5.5) {
      // ==================== 5 · REALISTIC (PHOTOGRAPHIC DSLR OPTICS & ATMOSPHERE) ====================
      // Crisp lens clarity, filmic highlight/shadow response, clean optical water & true Rayleigh/Mie mountain air
      vec3 localAvg = (cL + cR + cD + cU + (cUL + cUR + cDL + cDR) * 0.5) / 6.0;
      float avgL = dot(localAvg, LUMA);
      float cenL = dot(sane(col4.rgb, hazeColor, 64.0), LUMA);
      float clarity = clamp((cenL - avgL) / max(avgL + 0.08, 0.12), -0.18, 0.18) * (1.0 - sil) * (1.0 - sky);
      col *= 1.0 + clarity * 0.42;

      if (sky < 0.5) {
        vec3 wpos = camWorld[3].xyz + wdir * dist;
        vec3 nView = normalize(cross(pR - pL, pU - pD) + vec3(0.0, 0.0, 1e-6));
        vec3 nWorld = normalize(mat3(camWorld) * nView);
        float flatMask = smoothstep(0.55, 0.85, abs(nWorld.y)) * (1.0 - sil) * (1.0 - crease) * (1.0 - isWaterPx);
        float nearGround = 1.0 - smoothstep(14.0, 110.0, dist);
        float orgVar = wtNoise(wpos.xz * 0.35) * 0.6 + wtNoise(wpos.xz * 0.11 + 7.3) * 0.4 - 0.5;
        col *= 1.0 + orgVar * 0.09 * flatMask * nearGround;

        float lumR = dot(col, LUMA);
        col = mix(col, mix(col, col * vec3(0.90, 0.95, 1.10), 0.42), (1.0 - smoothstep(0.08, 0.38, lumR)) * 0.36);
        col = mix(col, col * col * (3.0 - 2.0 * col), 0.22);

        if (isWaterPx > 0.5) {
          float specGlint = smoothstep(0.84, 0.98, wtNoise(wpos.xz * 0.45 + vec2(time * 0.25, -time * 0.18))) * (1.0 - smoothstep(40.0, 320.0, dist));
          col = col * vec3(0.89, 0.96, 1.04) + sunColor * specGlint * 0.075 * max(sunDirW.y, 0.08);
        }

        float rayleigh = (1.0 - exp(-max(dist - 650.0, 0.0) / 9000.0)) * 0.22;
        col = mix(col, mix(col, vec3(dot(col, LUMA)) * vec3(0.78, 0.92, 1.18), 0.74), rayleigh);
        float mie = pow(max(dot(wdir, sunDirW), 0.0), 6.0) * 0.08 * (1.0 - exp(-dist / 4500.0));
        col += sunColor * mie * 0.35;
      } else {
        col = mix(col, col * vec3(0.86, 0.94, 1.10), smoothstep(0.12, 0.88, vUv.y) * 0.50);
      }
      col += (paperFine - 0.5) * 0.008;
    } else {
      // ==================== 7 · TABLETOP DIORAMA (MAQUETTE & TILT-SHIFT) ====================
      // Concave warm umber-espresso crevice AO (avoids black comic outlines on depth silhouettes) + soft clay shoulder + tilt-shift
      if (sky < 0.5) {
        float nearMaquette = 1.0 - smoothstep(160.0, 720.0, dist);
        float crevice = clamp((smoothstep(0.036, 0.14, lapIso) * 0.18 + crease * 0.88) * nearMaquette * (1.0 - isWaterPx * 0.65) * (1.0 - sil * 0.75), 0.0, 1.0);
        col = mix(col, col * vec3(0.54, 0.43, 0.36), crevice * 0.48);
        // Gentle filmic shoulder keeps bright Mediterranean plaster walls & water out of pure white clipping
        col = col / (vec3(1.0) + max(col - vec3(0.72), vec3(0.0)) * 0.38);
        float lumD = dot(col, LUMA);
        col = mix(col, mix(col * vec3(0.95, 0.90, 0.88), col * vec3(1.04, 1.00, 0.91), smoothstep(0.26, 0.74, lumD)), 0.34);
      }
      // Subtle 10-tap circular tilt-shift macro bokeh across top 20% and bottom 14% (leaving center 66% tack-sharp)
      float tiltBand = max(smoothstep(0.80, 0.99, vUv.y), 1.0 - smoothstep(0.01, 0.14, vUv.y));
      if (tiltBand > 0.01) {
        vec3 rawCenD = sane(col4.rgb, hazeColor, 64.0);
        vec3 blurSum = rawCenD;
        vec2 tRad = uTexel * (1.5 + 2.6 * tiltBand);
        for (int bIdx = 0; bIdx < 10; bIdx++) {
          float ang = float(bIdx) * 0.62831853;
          vec2 bUv = clamp(vUv + vec2(cos(ang), sin(ang)) * tRad * (mod(float(bIdx), 2.0) < 0.5 ? 1.0 : 0.56), vec2(0.001), vec2(0.999));
          blurSum += sane(texture2D(tColor, bUv).rgb, hazeColor, 64.0);
        }
        vec3 blurAvg = blurSum / 11.0;
        vec3 bDelta = pow(max(blurAvg, vec3(1e-4)), vec3(1.0 / 2.2)) - pow(max(rawCenD, vec3(1e-4)), vec3(1.0 / 2.2));
        col = clamp(col + bDelta * tiltBand * 0.84 * (1.0 - sky * 0.45), vec3(0.0), vec3(1.0));
      }
    }
  }
`

/**
 * Patch a combine fragment shader (`COMBINE_FRAG` or World v2's `withRainFrag`/`longViewCombine` variant)
 * with all six GPU themes while leaving `COMBINE_FRAG` itself byte-for-byte untouched for legacy tests.
 */
export function withWorldThemeFrag(combineFrag: string): string {
  if (combineFrag.includes('uniform float uThemeMode;')) return combineFrag
  const hashAnchor = 'float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }'
  const preAnchor = '  vec4 col4 = texture2D(tColor, cuv);'
  const applyAnchor = '  // Barely a vignette (corners only), a whisper of grain against banding'
  if (!combineFrag.includes(hashAnchor) || !combineFrag.includes(preAnchor) || !combineFrag.includes(applyAnchor)) {
    throw new Error('world-theme-shader: COMBINE_FRAG patch anchor missing')
  }
  return combineFrag
    .replace(hashAnchor, `${hashAnchor}\n${WORLD_THEME_DECL}`)
    .replace(preAnchor, `${WORLD_THEME_PRE_SAMPLE}\n${preAnchor}`)
    .replace(applyAnchor, `${WORLD_THEME_APPLY}\n${applyAnchor}`)
}
