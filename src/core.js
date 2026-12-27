import * as THREE from 'three';

// ============================================================================
// FROSTLINE 56 — Core Constants, Palettes, Specs, Seeded PRNG & Noise Utilities
// ============================================================================

export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.05;
export const LAKE_Y = 0.0;

export const GAME_STATES = {
  TITLE: 'TITLE',
  COUNTDOWN: 'COUNTDOWN',
  RACING: 'RACING',
  PAUSED: 'PAUSED',
  PHOTO: 'PHOTO',
  FINISHED: 'FINISHED',
};

export const CAMERA_MODES = ['CHASE', 'HOOD', 'BUMPER'];

export const QUALITY_PRESETS = {
  auto: {
    label: 'AUTO',
    shadowSize: 2048,
    mirrorScale: 0.45,
    maxDpr: 1.5,
    samples: 4,
  },
  balanced: {
    label: 'BALANCED',
    shadowSize: 1024,
    mirrorScale: 0.35,
    maxDpr: 1.25,
    samples: 0,
  },
  cinematic: {
    label: 'CINEMATIC',
    shadowSize: 2048,
    mirrorScale: 0.5,
    maxDpr: 1.75,
    samples: 4,
  },
};

export const PIPELINE_STAGES = [
  {
    id: 'noise',
    key: '1',
    short: 'NOISE',
    name: 'Procedural Noise',
    desc: 'fBM snow drifts, tire-rut albedo, rugged peaks, detailed snow-laden pines & car weathering',
    tier: 'cool',
  },
  {
    id: 'normal',
    key: '2',
    short: 'NORM',
    name: 'Normal Maps',
    desc: 'Sobel tangent-space relief on snow ruts, frozen ice cracks, granite, bark & chassis panels',
    tier: 'cool',
  },
  {
    id: 'roughness',
    key: '3',
    short: 'ROUGH',
    name: 'Roughness Map',
    desc: 'Calibrated PBR gloss: slick ruts & mirror ice vs powdery matte snow & clearcoat lacquer',
    tier: 'cool',
  },
  {
    id: 'ao',
    key: '4',
    short: 'AO',
    name: 'Ambient Occlusion',
    desc: 'Vehicle contact shadows, recessed wheel-track darkening & grounded pine/boulder AO',
    tier: 'cool',
  },
  {
    id: 'hdri',
    key: '5',
    short: 'HDRI',
    name: 'HDRI Sky',
    desc: 'Procedural equirectangular twilight sky dome baked via PMREM into scene reflections',
    tier: 'warm',
  },
  {
    id: 'shadows',
    key: '6',
    short: 'SHAD',
    name: 'Soft Shadows',
    desc: 'Texel-stabilized PCFSoftShadowMap casting long sweeping alpine shadows',
    tier: 'warm',
  },
  {
    id: 'reflection',
    key: '7',
    short: 'REFL',
    name: 'Planar Reflection',
    desc: 'Live mirrored camera render pass across the frozen lake with Fresnel & ice refraction',
    tier: 'warm',
  },
  {
    id: 'sss',
    key: '8',
    short: 'SSS',
    name: 'Subsurface Scattering',
    desc: 'Backlit warm amber-peach snowdrift translucency against cool cyan shadow scatter',
    tier: 'warm',
  },
  {
    id: 'particles',
    key: '9',
    short: 'PART',
    name: 'Particles',
    desc: 'Billowing snow roostertails, shimmering ice chips, exhaust sparks & wind-driven snowfall',
    tier: 'post',
  },
  {
    id: 'volumetric',
    key: '0',
    short: 'VOL',
    name: 'Volumetric Light',
    desc: 'Soft Fresnel headlight mist cones cutting the cold dusk air & horizon sun haze',
    tier: 'post',
  },
  {
    id: 'motionBlur',
    key: '-',
    short: 'BLUR',
    name: 'Motion Blur',
    desc: 'Speed- and steer-driven radial velocity blur keeping hero car #56 razor sharp',
    tier: 'post',
  },
  {
    id: 'colorGrade',
    key: '=',
    short: 'GRADE',
    name: 'Color Grade',
    desc: 'ACES Filmic tone mapping, selective HDR bloom, split-toning, vignette, CA & micro-grain',
    tier: 'post',
  },
];

export const MOOD_PRESETS = {
  dusk: {
    id: 'dusk',
    label: 'DUSK',
    name: 'Alpine Dusk',
    sunDir: new THREE.Vector3(0.68, 0.21, -0.70).normalize(),
    sunColor: new THREE.Color(0xffb474),
    sunIntensity: 3.1,
    hemiSky: new THREE.Color(0x6d92c9),
    hemiGround: new THREE.Color(0x3a4d6b),
    hemiIntensity: 0.72,
    baselineSunColor: new THREE.Color(0xf7f9fc),
    baselineSunIntensity: 1.55,
    baselineHemiIntensity: 1.05,
    fogColor: new THREE.Color(0x526b8f),
    fogDensity: 0.00145,
    baselineFogColor: new THREE.Color(0xbcd0e6),
    baselineFogDensity: 0.00095,
    skyZenith: new THREE.Color(0x102042),
    skyMid: new THREE.Color(0x355382),
    skyHorizon: new THREE.Color(0xf09b63),
    skyGround: new THREE.Color(0x20314b),
    sunGlowColor: new THREE.Color(0xffcf94),
    starStrength: 0.45,
    auroraStrength: 0.0,
    sssWarm: new THREE.Color(0xffa468),
    sssCool: new THREE.Color(0x3a78b5),
    exposure: 1.06,
    gradeShadow: new THREE.Color(0x0b1f33),
    gradeHighlight: new THREE.Color(0xffe1b8),
    headlightIntensity: 1.0,
    hazeColor: new THREE.Color(0xffb576),
    hazeStrength: 0.48,
    snowTint: new THREE.Color(0xdce6f5),
  },
  noon: {
    id: 'noon',
    label: 'NOON',
    name: 'Arctic Noon',
    sunDir: new THREE.Vector3(0.42, 0.66, -0.62).normalize(),
    sunColor: new THREE.Color(0xfff5e6),
    sunIntensity: 3.2,
    hemiSky: new THREE.Color(0x9bc8f7),
    hemiGround: new THREE.Color(0x6c87a8),
    hemiIntensity: 0.95,
    baselineSunColor: new THREE.Color(0xffffff),
    baselineSunIntensity: 1.75,
    baselineHemiIntensity: 1.15,
    fogColor: new THREE.Color(0x98bddc),
    fogDensity: 0.00115,
    baselineFogColor: new THREE.Color(0xc8ddf0),
    baselineFogDensity: 0.0008,
    skyZenith: new THREE.Color(0x21589c),
    skyMid: new THREE.Color(0x6ca4d9),
    skyHorizon: new THREE.Color(0xdcebf7),
    skyGround: new THREE.Color(0x7c96b2),
    sunGlowColor: new THREE.Color(0xfff6dd),
    starStrength: 0.0,
    auroraStrength: 0.0,
    sssWarm: new THREE.Color(0xd8f0ff),
    sssCool: new THREE.Color(0x5292cc),
    exposure: 1.0,
    gradeShadow: new THREE.Color(0x132c45),
    gradeHighlight: new THREE.Color(0xfff8eb),
    headlightIntensity: 0.42,
    hazeColor: new THREE.Color(0xdff0ff),
    hazeStrength: 0.25,
    snowTint: new THREE.Color(0xeef6ff),
  },
  midnight: {
    id: 'midnight',
    label: 'NIGHT',
    name: 'Midnight Blizzard',
    sunDir: new THREE.Vector3(-0.48, 0.34, -0.81).normalize(),
    sunColor: new THREE.Color(0x88b4ef),
    sunIntensity: 1.45,
    hemiSky: new THREE.Color(0x2b4b7a),
    hemiGround: new THREE.Color(0x162236),
    hemiIntensity: 0.56,
    baselineSunColor: new THREE.Color(0x9bb8d9),
    baselineSunIntensity: 0.95,
    baselineHemiIntensity: 0.72,
    fogColor: new THREE.Color(0x142238),
    fogDensity: 0.00215,
    baselineFogColor: new THREE.Color(0x2b3e58),
    baselineFogDensity: 0.0014,
    skyZenith: new THREE.Color(0x040914),
    skyMid: new THREE.Color(0x0f203d),
    skyHorizon: new THREE.Color(0x244269),
    skyGround: new THREE.Color(0x0a1322),
    sunGlowColor: new THREE.Color(0x99ccff),
    starStrength: 1.0,
    auroraStrength: 0.65,
    sssWarm: new THREE.Color(0x6ab4e8),
    sssCool: new THREE.Color(0x1e4a7a),
    exposure: 1.18,
    gradeShadow: new THREE.Color(0x071526),
    gradeHighlight: new THREE.Color(0xcce2ff),
    headlightIntensity: 1.45,
    hazeColor: new THREE.Color(0x689cd4),
    hazeStrength: 0.34,
    snowTint: new THREE.Color(0xb6cceb),
  },
};

export const HERO_LIVERIES = {
  classic: {
    id: 'classic',
    name: 'Classic Alpine',
    baseColor: '#f2efe8',
    primaryAccent: '#163566',
    secondaryAccent: '#cc2233',
    rimColor: 0xf0f2f6,
  },
  carbon: {
    id: 'carbon',
    name: 'Alpine Carbon',
    baseColor: '#1f2633',
    primaryAccent: '#cc2233',
    secondaryAccent: '#f5a623',
    rimColor: 0xd9dee6,
  },
  nordic: {
    id: 'nordic',
    name: 'Nordic Forest',
    baseColor: '#144637',
    primaryAccent: '#e89a22',
    secondaryAccent: '#f2efe8',
    rimColor: 0xd6b46c,
  },
  glacier: {
    id: 'glacier',
    name: 'Glacier Blue',
    baseColor: '#eef5fc',
    primaryAccent: '#0f65a3',
    secondaryAccent: '#48c4ff',
    rimColor: 0xf4f8fc,
  },
};

export const SURFACE_SPECS = {
  SNOW: {
    id: 'SNOW',
    label: 'SNOW',
    cssClass: 'surf-snow',
    grip: 1.04,
    latGrip: 1.08,
    rollingDrag: 0.013,
    accelMult: 1.06,
    maxSpeed: 52.0, // ~187 km/h
    sprayAmount: 0.9,
  },
  ICE: {
    id: 'ICE',
    label: 'ICE',
    cssClass: 'surf-ice',
    grip: 0.58,
    latGrip: 0.46,
    rollingDrag: 0.004,
    accelMult: 0.78,
    maxSpeed: 54.0,
    sprayAmount: 0.55,
  },
  DRIFT: {
    id: 'DRIFT',
    label: 'DRIFT',
    cssClass: 'surf-drift',
    grip: 0.68,
    latGrip: 0.76,
    rollingDrag: 0.072,
    accelMult: 0.72,
    maxSpeed: 36.5,
    sprayAmount: 1.6,
  },
  GRAVEL: {
    id: 'GRAVEL',
    label: 'GRAVEL',
    cssClass: 'surf-gravel',
    grip: 1.16,
    latGrip: 1.20,
    rollingDrag: 0.020,
    accelMult: 1.08,
    maxSpeed: 50.5,
    sprayAmount: 1.0,
  },
};

export const CAR_ROSTER = [
  {
    id: 'player',
    isPlayer: true,
    number: '56',
    driver: 'YOU · FROSTLINE',
    baseColor: '#f2efe8',
    primaryAccent: '#163566',
    secondaryAccent: '#cc2233',
    rimColor: 0xf0f2f6,
    gridSlot: 3, // Starts P4
    aiSkill: 1.0,
  },
  {
    id: 'ai_12',
    isPlayer: false,
    number: '12',
    driver: 'M. LINDBERG',
    baseColor: '#d9e0e8',
    primaryAccent: '#16523d',
    secondaryAccent: '#eb9a24',
    rimColor: 0xc9a86a,
    gridSlot: 0, // Starts P1
    aiSkill: 0.955,
  },
  {
    id: 'ai_27',
    isPlayer: false,
    number: '27',
    driver: 'K. SOLBERG',
    baseColor: '#252c38',
    primaryAccent: '#c92434',
    secondaryAccent: '#eef2f7',
    rimColor: 0xd8dee8,
    gridSlot: 1, // Starts P2
    aiSkill: 0.915,
  },
  {
    id: 'ai_41',
    isPlayer: false,
    number: '41',
    driver: 'A. VAISANEN',
    baseColor: '#1b2d4f',
    primaryAccent: '#e26a26',
    secondaryAccent: '#f2efe8',
    rimColor: 0xaab4c2,
    gridSlot: 2, // Starts P3
    aiSkill: 0.88,
  },
];

// ============================================================================
// Seeded PRNG (Mulberry32)
// ============================================================================
export function createPRNG(seed = 562026) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// Fast Deterministic 2D/3D Hash, Value Noise, Gradient Noise & fBM
// ============================================================================
function hash2i(ix, iy) {
  let h = (ix * 374761393 + iy * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hash3i(ix, iy, iz) {
  let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function valueNoise2D(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fade(fx);
  const v = fade(fy);

  const a = hash2i(ix, iy);
  const b = hash2i(ix + 1, iy);
  const c = hash2i(ix, iy + 1);
  const d = hash2i(ix + 1, iy + 1);

  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

export function gradNoise2D(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fade(fx);
  const v = fade(fy);

  const grad = (gx, gy, dx, dy) => {
    const h = hash2i(gx, gy) * Math.PI * 2;
    return Math.cos(h) * dx + Math.sin(h) * dy;
  };

  const n00 = grad(ix, iy, fx, fy);
  const n10 = grad(ix + 1, iy, fx - 1, fy);
  const n01 = grad(ix, iy + 1, fx, fy - 1);
  const n11 = grad(ix + 1, iy + 1, fx - 1, fy - 1);

  return lerp(lerp(n00, n10, u), lerp(n01, n11, u), v) * 0.7071 + 0.5;
}

export function valueNoise3D(x, y, z) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const fz = fade(z - iz);

  const n000 = hash3i(ix, iy, iz);
  const n100 = hash3i(ix + 1, iy, iz);
  const n010 = hash3i(ix, iy + 1, iz);
  const n110 = hash3i(ix + 1, iy + 1, iz);
  const n001 = hash3i(ix, iy, iz + 1);
  const n101 = hash3i(ix + 1, iy, iz + 1);
  const n011 = hash3i(ix, iy + 1, iz + 1);
  const n111 = hash3i(ix + 1, iy + 1, iz + 1);

  const nx00 = lerp(n000, n100, fx);
  const nx10 = lerp(n010, n110, fx);
  const nx01 = lerp(n001, n101, fx);
  const nx11 = lerp(n011, n111, fx);

  return lerp(lerp(nx00, nx10, fy), lerp(nx01, nx11, fy), fz);
}

export function fbm2D(x, y, octaves = 4, lacunarity = 2.02, gain = 0.5) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2D(x * freq, y * freq);
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return sum / norm;
}

export function ridgedFbm2D(x, y, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2D(x * freq, y * freq);
    const r = 1.0 - Math.abs(n * 2.0 - 1.0);
    sum += amp * r * r;
    norm += amp;
    freq *= 2.05;
    amp *= 0.5;
  }
  return sum / norm;
}

export function tileableFbm2D(u, v, period = 8, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = period;
  for (let i = 0; i < octaves; i++) {
    const x = u * p;
    const y = v * p;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = fade(x - ix);
    const fy = fade(y - iy);
    const x0 = ((ix % p) + p) % p;
    const x1 = (x0 + 1) % p;
    const y0 = ((iy % p) + p) % p;
    const y1 = (y0 + 1) % p;

    const a = hash2i(x0, y0);
    const b = hash2i(x1, y0);
    const c = hash2i(x0, y1);
    const d = hash2i(x1, y1);

    sum += amp * lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
    norm += amp;
    p *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

// ============================================================================
// Math, Damping & Formatting Helpers
// ============================================================================
export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function damp(current, target, lambda, dt) {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function dampAngle(current, target, lambda, dt) {
  const diff = wrapAngle(target - current);
  return current + diff * (1 - Math.exp(-lambda * dt));
}

export function formatRaceTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--.--';
  const totalCs = Math.floor(seconds * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60);
  const mm = String(min).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  const cc = String(cs).padStart(2, '0');
  return `${mm}:${ss}.${cc}`;
}

export function formatDelta(deltaSeconds) {
  if (!Number.isFinite(deltaSeconds)) return '--.--';
  const sign = deltaSeconds >= 0 ? '+' : '-';
  return `${sign}${Math.abs(deltaSeconds).toFixed(2)}s`;
}

// ============================================================================
// Persistent LocalStorage Records
// ============================================================================
const STORAGE_KEY = 'frostline56_records_v1';

export function loadRecords() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { bestLap: null, bestRace: null, quality: 'auto', mood: 'dusk', livery: 'classic' };
    }
    const parsed = JSON.parse(raw);
    return {
      bestLap: typeof parsed.bestLap === 'number' ? parsed.bestLap : null,
      bestRace: typeof parsed.bestRace === 'number' ? parsed.bestRace : null,
      quality: parsed.quality && QUALITY_PRESETS[parsed.quality] ? parsed.quality : 'auto',
      mood: parsed.mood && MOOD_PRESETS[parsed.mood] ? parsed.mood : 'dusk',
      livery: parsed.livery && HERO_LIVERIES[parsed.livery] ? parsed.livery : 'classic',
    };
  } catch {
    return { bestLap: null, bestRace: null, quality: 'auto', mood: 'dusk', livery: 'classic' };
  }
}

export function saveRecords(records) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Storage quota or private mode; ignore gracefully
  }
}
