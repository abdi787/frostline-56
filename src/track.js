import * as THREE from 'three';
import {
  LAKE_Y,
  clamp,
  createPRNG,
  fbm2D,
  lerp,
  ridgedFbm2D,
  smoothstep,
} from './core.js';
import { createFrozenLakeMaterial, enhanceSnowMaterialWithSSS } from './shaders.js';

// ============================================================================
// FROSTLINE 56 — Alpine Rally Circuit, Terrain, Frozen Lake & Instanced World
// Single Source of Truth geometry: visual meshes AND vehicle physics share
// projectToSpline(x, z) and sampleSurface(x, z).
// ============================================================================

const LAKE_CX = 135;
const LAKE_CZ = 68;
const LAKE_RX = 192;
const LAKE_RZ = 148;
const SPLINE_SAMPLES = 640;
const GRID_CELL = 24;

// Closed ~2.8 km alpine circuit spanning 4 distinct sectors:
// 1. Start/Finish Straight & Pine Forest S-Curves
// 2. Alpine Valley Sweepers
// 3. Frozen Mirror Lake Crossing
// 4. Uphill Switchbacks, Jump Crest & Sprint to Finish
const TRACK_CONTROL_POINTS = [
  new THREE.Vector3(-280, 14.0, 215),  // P0: Start straight entry
  new THREE.Vector3(-280, 14.0, 45),   // P1: Start straight end (Gantry at z ~155)
  new THREE.Vector3(-270, 16.5, -95),  // P2: Uphill pine forest entry
  new THREE.Vector3(-185, 19.2, -210), // P3: Forest Right 4
  new THREE.Vector3(-250, 21.0, -340), // P4: Forest Left 3
  new THREE.Vector3(-155, 20.5, -455), // P5: Forest Right 3 crest
  new THREE.Vector3(10, 17.8, -495),   // P6: Alpine Valley high-speed sweeper
  new THREE.Vector3(185, 13.8, -450),  // P7: Sweeping Right 4
  new THREE.Vector3(325, 9.2, -340),   // P8: Fast downhill valley bend
  new THREE.Vector3(368, 4.6, -185),   // P9: Descending lake approach
  new THREE.Vector3(308, 0.75, -52),   // P10: NE shoreline entry ramp
  new THREE.Vector3(232, 0.04, 48),    // P11: Frozen Mirror Lake entry bend
  new THREE.Vector3(152, 0.04, 152),   // P12: Frozen Mirror Lake sweeping apex
  new THREE.Vector3(24, 0.04, 148),    // P13: Frozen Mirror Lake fast exit
  new THREE.Vector3(-42, 1.4, 222),    // P14: SW shoreline climb
  new THREE.Vector3(12, 9.5, 332),     // P15: Uphill switchback approach
  new THREE.Vector3(-76, 15.8, 434),   // P16: Technical Hairpin
  new THREE.Vector3(-188, 21.8, 412),  // P17: Fast climb
  new THREE.Vector3(-256, 23.6, 355),  // P18: Jump Crest
  new THREE.Vector3(-280, 14.8, 285),  // P19: Landing straight toward start
];

// Organic shoreline distance function for the Frozen Mirror Lake
function evalLakeNormDist(x, z) {
  const dx = (x - LAKE_CX) / LAKE_RX;
  const dz = (z - LAKE_CZ) / LAKE_RZ;
  const angle = Math.atan2(dz, dx);
  const organic = 1.0 + 0.08 * Math.sin(angle * 3.0 + 0.5) + 0.05 * Math.cos(angle * 5.0 - 1.1);
  return Math.sqrt(dx * dx + dz * dz) / organic;
}

function evalLakeBasinMask(x, z) {
  const nd = evalLakeNormDist(x, z);
  return 1.0 - smoothstep(0.76, 1.04, nd);
}

// ============================================================================
// Merge multiple simple geometries (non-indexed or indexed) cleanly into one
// ============================================================================
function mergeSimpleGeometries(geometries) {
  let totalVerts = 0;
  const prepared = geometries.map((g) => {
    const nonIdx = g.index ? g.toNonIndexed() : g.clone();
    if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
    if (!nonIdx.attributes.uv) {
      const count = nonIdx.attributes.position.count;
      nonIdx.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    totalVerts += nonIdx.attributes.position.count;
    return nonIdx;
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (const g of prepared) {
    const count = g.attributes.position.count;
    positions.set(g.attributes.position.array, offset * 3);
    normals.set(g.attributes.normal.array, offset * 3);
    uvs.set(g.attributes.uv.array, offset * 2);
    offset += count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return out;
}

// ============================================================================
// Track Builder & Spatial Query System
// ============================================================================
export function createTrackWorld(scene, textures, sharedUniforms, mirrorTexture) {
  const curve = new THREE.CatmullRomCurve3(TRACK_CONTROL_POINTS, true, 'catmullrom', 0.45);
  const totalLength = curve.getLength();

  // Sample uniform arc-length frames around the closed loop
  const pts = curve.getSpacedPoints(SPLINE_SAMPLES);
  const frames = [];

  for (let i = 0; i < SPLINE_SAMPLES; i++) {
    const prev = pts[(i - 1 + SPLINE_SAMPLES) % SPLINE_SAMPLES];
    const curr = pts[i];
    const next = pts[(i + 1) % SPLINE_SAMPLES];

    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, ty, tz) || 1;
    const tang = new THREE.Vector3(tx / tLen, ty / tLen, tz / tLen);

    // Horizontal right vector: cross(tangent, up) = (-tz, 0, tx) normalized
    const hLen = Math.hypot(tx, tz) || 1;
    const rx = -tz / hLen;
    const rz = tx / hLen;

    const lakeMask = evalLakeBasinMask(curr.x, curr.z);
    // Ensure spline sits cleanly on flat ice inside lake
    const isLake = curr.y < 1.25 ? clamp(lakeMask * smoothstep(1.25, 0.28, curr.y), 0, 1) : 0;
    const yClamped = lerp(curr.y, LAKE_Y + 0.04, isLake);

    frames.push({
      index: i,
      t: i / SPLINE_SAMPLES,
      dist: (i / SPLINE_SAMPLES) * totalLength,
      x: curr.x,
      y: yClamped,
      z: curr.z,
      tx: tang.x,
      ty: tang.y,
      tz: tang.z,
      rx,
      rz,
      curvature: 0,
      bankAngle: 0,
      halfWidth: lerp(7.4, 14.5, isLake),
      isLake,
      gravelWeight: 0,
    });
  }

  // Smoothly compute signed horizontal curvature, banking, and apex gravel patches
  for (let i = 0; i < SPLINE_SAMPLES; i++) {
    const fPrev = frames[(i - 4 + SPLINE_SAMPLES) % SPLINE_SAMPLES];
    const fNext = frames[(i + 4) % SPLINE_SAMPLES];
    const fCurr = frames[i];
    // Signed turn rate: positive = turning LEFT (+yaw), negative = turning RIGHT (-yaw)
    const crossY = fPrev.tz * fNext.tx - fPrev.tx * fNext.tz;
    const dotXZ = clamp(fPrev.tx * fNext.tx + fPrev.tz * fNext.tz, -1, 1);
    const dAngle = Math.atan2(crossY, dotXZ);
    const arcSpan = (8 / SPLINE_SAMPLES) * totalLength;
    const kappa = dAngle / arcSpan;
    fCurr.curvature = kappa;
  }

  // Box-filter curvature for silky smooth banking & reliable pace notes
  const smoothKappa = new Float32Array(SPLINE_SAMPLES);
  for (let i = 0; i < SPLINE_SAMPLES; i++) {
    let sum = 0;
    for (let k = -5; k <= 5; k++) {
      sum += frames[(i + k + SPLINE_SAMPLES) % SPLINE_SAMPLES].curvature;
    }
    smoothKappa[i] = sum / 11;
  }

  for (let i = 0; i < SPLINE_SAMPLES; i++) {
    const f = frames[i];
    f.curvature = smoothKappa[i];
    // Bank inside of turn slightly lower than outside (zero on frozen lake)
    f.bankAngle = clamp(f.curvature * 9.5, -0.11, 0.11) * (1 - f.isLake);
    // Tight non-lake corners expose subtle frozen gravel along the inside apex edge
    f.gravelWeight = (1 - f.isLake) * smoothstep(0.0085, 0.019, Math.abs(f.curvature));
  }

  // Find Start/Finish gantry index on the flat start straight (near x=-280, z=155)
  let startIndex = 0;
  let bestStartDist = Infinity;
  for (let i = 0; i < SPLINE_SAMPLES; i++) {
    const f = frames[i];
    const d = Math.hypot(f.x - (-280), f.z - 155);
    if (d < bestStartDist) {
      bestStartDist = d;
      startIndex = i;
    }
  }
  const startT = startIndex / SPLINE_SAMPLES;

  // Build 2D spatial hash grid for ultra-fast O(1) spline projection
  const spatialGrid = new Map();
  const cellKey = (cx, cz) => `${cx},${cz}`;

  for (let i = 0; i < SPLINE_SAMPLES; i++) {
    const a = frames[i];
    const b = frames[(i + 1) % SPLINE_SAMPLES];
    const minCx = Math.floor(Math.min(a.x, b.x) / GRID_CELL) - 1;
    const maxCx = Math.floor(Math.max(a.x, b.x) / GRID_CELL) + 1;
    const minCz = Math.floor(Math.min(a.z, b.z) / GRID_CELL) - 1;
    const maxCz = Math.floor(Math.max(a.z, b.z) / GRID_CELL) + 1;
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const k = cellKey(cx, cz);
        let arr = spatialGrid.get(k);
        if (!arr) {
          arr = [];
          spatialGrid.set(k, arr);
        }
        arr.push(i);
      }
    }
  }

  // Reusable projection helper (writes into target object to avoid GC)
  function projectToSpline(x, z, out = {}) {
    const cx = Math.floor(x / GRID_CELL);
    const cz = Math.floor(z / GRID_CELL);
    const candidates = spatialGrid.get(cellKey(cx, cz));

    let bestDistSq = Infinity;
    let bestIdx = 0;
    let bestSegU = 0;

    if (candidates && candidates.length > 0) {
      for (let c = 0; c < candidates.length; c++) {
        const i = candidates[c];
        const a = frames[i];
        const b = frames[(i + 1) % SPLINE_SAMPLES];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const lenSq = abx * abx + abz * abz || 1;
        const u = clamp(((x - a.x) * abx + (z - a.z) * abz) / lenSq, 0, 1);
        const px = a.x + abx * u;
        const pz = a.z + abz * u;
        const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
          bestSegU = u;
        }
      }
    } else {
      // Far off-track fallback (every 4th segment then refine)
      let coarseIdx = 0;
      for (let i = 0; i < SPLINE_SAMPLES; i += 4) {
        const a = frames[i];
        const dSq = (x - a.x) * (x - a.x) + (z - a.z) * (z - a.z);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          coarseIdx = i;
        }
      }
      bestDistSq = Infinity;
      for (let k = -5; k <= 5; k++) {
        const i = (coarseIdx + k + SPLINE_SAMPLES) % SPLINE_SAMPLES;
        const a = frames[i];
        const b = frames[(i + 1) % SPLINE_SAMPLES];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const lenSq = abx * abx + abz * abz || 1;
        const u = clamp(((x - a.x) * abx + (z - a.z) * abz) / lenSq, 0, 1);
        const px = a.x + abx * u;
        const pz = a.z + abz * u;
        const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
          bestSegU = u;
        }
      }
    }

    const a = frames[bestIdx];
    const b = frames[(bestIdx + 1) % SPLINE_SAMPLES];
    const u = bestSegU;

    const px = lerp(a.x, b.x, u);
    const py = lerp(a.y, b.y, u);
    const pz = lerp(a.z, b.z, u);
    const tx = lerp(a.tx, b.tx, u);
    const ty = lerp(a.ty, b.ty, u);
    const tz = lerp(a.tz, b.tz, u);
    const tLen = Math.hypot(tx, ty, tz) || 1;

    const rx = lerp(a.rx, b.rx, u);
    const rz = lerp(a.rz, b.rz, u);
    const rLen = Math.hypot(rx, rz) || 1;
    const urx = rx / rLen;
    const urz = rz / rLen;

    const dx = x - px;
    const dz = z - pz;
    const signedLateral = dx * urx + dz * urz;
    const absDist = Math.sqrt(bestDistSq);

    out.splineT = ((bestIdx + u) / SPLINE_SAMPLES) % 1;
    out.centerX = px;
    out.centerY = py;
    out.centerZ = pz;
    out.tangentX = tx / tLen;
    out.tangentY = ty / tLen;
    out.tangentZ = tz / tLen;
    out.rightX = urx;
    out.rightZ = urz;
    out.signedLateral = signedLateral;
    out.distanceFromCenter = absDist;
    out.halfWidth = lerp(a.halfWidth, b.halfWidth, u);
    out.bankAngle = lerp(a.bankAngle, b.bankAngle, u);
    out.isLake = lerp(a.isLake, b.isLake, u);
    out.curvature = lerp(a.curvature, b.curvature, u);
    out.gravelWeight = lerp(a.gravelWeight, b.gravelWeight, u);
    return out;
  }

  // Unified Alpine Terrain + Road + Lake Basin Height Function
  const _projScratch = {};
  function evalBaseHeight(x, z, proj = null) {
    const p = proj || projectToSpline(x, z, _projScratch);
    const d = p.distanceFromCenter;
    const hw = p.halfWidth;
    const lakeMask = evalLakeBasinMask(x, z);

    // Road cross-section height (banked, slight crown, flat on lake)
    const latClamped = clamp(p.signedLateral, -hw * 1.15, hw * 1.15);
    const crown = -0.05 * Math.pow(latClamped / hw, 2) * (1 - p.isLake);
    let roadH = p.centerY + latClamped * Math.tan(p.bankAngle) + crown;
    if (p.isLake > 0.001) {
      roadH = lerp(roadH, LAKE_Y + 0.04, p.isLake);
    }

    if (d <= hw) {
      return lakeMask > 0.45 && roadH <= LAKE_Y + 0.1 ? LAKE_Y + 0.04 : roadH;
    }

    // Soft sculpted snowbank berm bordering non-lake road shoulders
    const bermRise =
      smoothstep(hw, hw + 2.8, d) *
      (1.0 - smoothstep(hw + 5.5, hw + 17.5, d)) *
      1.55 *
      (1.0 - lakeMask) *
      (1.0 - p.isLake);

    // Rolling surrounding alpine topography
    const valleyRadial = Math.hypot(x * 0.9, z * 0.85);
    const outerRise = smoothstep(320, 660, valleyRadial) * 44.0;
    const hills = (fbm2D(x * 0.0038 + 4.1, z * 0.0038 - 2.3, 4) - 0.36) * 32.0;
    const ridges = ridgedFbm2D(x * 0.0055 - 1.7, z * 0.0055 + 5.2, 3) * 14.0;
    let naturalH = 12.0 + hills + ridges * smoothstep(220, 520, valleyRadial) + outerRise;

    // Carve natural underwater lake basin bowl
    if (lakeMask > 0.001) {
      naturalH = lerp(naturalH, LAKE_Y - 2.4, lakeMask);
    }

    const blend = smoothstep(hw, hw + 26.0, d);
    const terrainH = lerp(roadH + bermRise, naturalH, blend);

    // Frozen lake plane overrides underwater basin for driveable surface
    if (lakeMask > 0.18 && terrainH < LAKE_Y + 0.04) {
      return LAKE_Y + 0.04;
    }
    return terrainH;
  }

  // Raw terrain bed height (allows underwater depression beneath frozen lake mesh)
  function evalTerrainBedHeight(x, z, proj = null) {
    const p = proj || projectToSpline(x, z, _projScratch);
    const d = p.distanceFromCenter;
    const hw = p.halfWidth;
    const lakeMask = evalLakeBasinMask(x, z);

    const latClamped = clamp(p.signedLateral, -hw * 1.15, hw * 1.15);
    let roadH = p.centerY + latClamped * Math.tan(p.bankAngle);

    const bermRise =
      smoothstep(hw + 2.2, hw + 5.8, d) *
      (1.0 - smoothstep(hw + 8.5, hw + 20.0, d)) *
      1.65 *
      (1.0 - lakeMask) *
      (1.0 - p.isLake);

    const valleyRadial = Math.hypot(x * 0.9, z * 0.85);
    const outerRise = smoothstep(320, 660, valleyRadial) * 44.0;
    const hills = (fbm2D(x * 0.0038 + 4.1, z * 0.0038 - 2.3, 4) - 0.36) * 32.0;
    const ridges = ridgedFbm2D(x * 0.0055 - 1.7, z * 0.0055 + 5.2, 3) * 14.0;
    let naturalH = 12.0 + hills + ridges * smoothstep(220, 520, valleyRadial) + outerRise;

    if (lakeMask > 0.001) {
      naturalH = lerp(naturalH, LAKE_Y - 2.6, lakeMask);
      roadH = lerp(roadH, LAKE_Y - 1.4, smoothstep(0.25, 0.72, lakeMask));
    }

    const blend = smoothstep(hw + 2.0, hw + 28.0, d);
    let h = lerp(roadH + bermRise, naturalH, blend);

    // Push terrain skirt cleanly below road ribbon & snow shoulders so coarse terrain triangles never clip across road
    if (d < hw + 5.0 && p.isLake < 0.5) {
      h -= 0.72 * (1.0 - smoothstep(hw + 0.8, hw + 5.0, d));
    }
    return h;
  }

  // Exact physics & placement API: sampleSurface(x, z)
  const _nProjA = {};
  const _nProjB = {};
  function sampleSurface(x, z, out = {}) {
    const sx = Number.isFinite(x) ? x : 0;
    const sz = Number.isFinite(z) ? z : 0;
    const p = projectToSpline(sx, sz, out);
    const h = evalBaseHeight(sx, sz, p);
    const lakeMask = evalLakeBasinMask(sx, sz);

    // Finite-difference surface normal matching visual meshes
    const eps = 0.45;
    const hx = evalBaseHeight(sx + eps, sz, projectToSpline(sx + eps, sz, _nProjA));
    const hz = evalBaseHeight(sx, sz + eps, projectToSpline(sx, sz + eps, _nProjB));
    let nx = -(hx - h) / eps;
    let ny = 1.0;
    let nz = -(hz - h) / eps;
    const inv = 1.0 / (Math.hypot(nx, ny, nz) || 1.0);
    nx *= inv;
    ny *= inv;
    nz *= inv;

    // Surface classification
    let surface = 'SNOW';
    if ((lakeMask > 0.25 && h <= LAKE_Y + 0.14) || (p.isLake > 0.52 && p.distanceFromCenter < p.halfWidth + 24)) {
      surface = 'ICE';
      nx = 0;
      ny = 1;
      nz = 0;
    } else if (p.distanceFromCenter <= p.halfWidth * 0.94) {
      // Exposed apex gravel patch on tight switchbacks & forest corners
      const insideSign = p.curvature >= 0 ? -1 : 1; // +curvature turns left (-right side is inside)
      if (p.gravelWeight > 0.35 && p.signedLateral * insideSign > p.halfWidth * 0.26) {
        surface = 'GRAVEL';
      } else {
        surface = 'SNOW';
      }
    } else {
      surface = 'DRIFT';
    }

    out.height = h;
    out.normalX = nx;
    out.normalY = ny;
    out.normalZ = nz;
    out.surface = surface;
    out.lakeMask = lakeMask;
    return out;
  }

  // Helper to evaluate world frame at any normalized spline t in [0, 1)
  function sampleSplineAtT(t, out = {}) {
    const safeT = Number.isFinite(t) ? t : 0;
    const wrapped = ((safeT % 1) + 1) % 1;
    const fPos = wrapped * SPLINE_SAMPLES;
    const idx = Math.floor(fPos) % SPLINE_SAMPLES;
    const next = (idx + 1) % SPLINE_SAMPLES;
    const u = fPos - Math.floor(fPos);
    const a = frames[idx];
    const b = frames[next];

    out.x = lerp(a.x, b.x, u);
    out.y = lerp(a.y, b.y, u);
    out.z = lerp(a.z, b.z, u);
    const tx = lerp(a.tx, b.tx, u);
    const ty = lerp(a.ty, b.ty, u);
    const tz = lerp(a.tz, b.tz, u);
    const len = Math.hypot(tx, ty, tz) || 1;
    out.tx = tx / len;
    out.ty = ty / len;
    out.tz = tz / len;
    const rx = lerp(a.rx, b.rx, u);
    const rz = lerp(a.rz, b.rz, u);
    const rLen = Math.hypot(rx, rz) || 1;
    out.rx = rx / rLen;
    out.rz = rz / rLen;
    out.halfWidth = lerp(a.halfWidth, b.halfWidth, u);
    out.curvature = lerp(a.curvature, b.curvature, u);
    out.isLake = lerp(a.isLake, b.isLake, u);
    out.yaw = Math.atan2(out.tx, out.tz);
    return out;
  }

  // ==========================================================================
  // AUTOMATIC CO-DRIVER PACE NOTES (Derived from Spline Curvature & Elevation)
  // ==========================================================================
  const paceNotes = [];
  {
    let inCorner = false;
    let cStart = 0;
    let peakKappa = 0;
    let sumKappa = 0;
    const THRESH = 0.0038;

    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const k = frames[i].curvature;
      const absK = Math.abs(k);
      if (!inCorner && absK >= THRESH) {
        inCorner = true;
        cStart = i;
        peakKappa = k;
        sumKappa = k;
      } else if (inCorner) {
        if (absK >= THRESH * 0.65 && Math.sign(k) === Math.sign(peakKappa)) {
          if (absK > Math.abs(peakKappa)) peakKappa = k;
          sumKappa += k;
        } else {
          const span = i - cStart;
          if (span >= 5) {
            const pAbs = Math.abs(peakKappa);
            let severity = 6;
            if (pAbs > 0.0175) severity = 1;
            else if (pAbs > 0.0135) severity = 2;
            else if (pAbs > 0.0102) severity = 3;
            else if (pAbs > 0.0074) severity = 4;
            else if (pAbs > 0.0052) severity = 5;

            const dir = peakKappa >= 0 ? 'LEFT' : 'RIGHT';
            const midIdx = (cStart + Math.floor(span * 0.4)) % SPLINE_SAMPLES;
            const fMid = frames[midIdx];
            const tags = [];
            if (fMid.isLake > 0.25 || frames[(cStart + 8) % SPLINE_SAMPLES].isLake > 0.25) {
              tags.push('ICE!');
            }
            if (severity <= 2) {
              tags.push('CAUTION');
            }
            const suffix = severity === 1 ? ' HAIRPIN' : severity === 2 ? ' TIGHT' : severity >= 5 ? ' FAST' : '';
            paceNotes.push({
              t: cStart / SPLINE_SAMPLES,
              dir,
              severity,
              label: `${dir} ${severity}${suffix}`,
              tags,
            });
          }
          inCorner = false;
        }
      }
    }

    // Add dedicated JUMP crest callout near P18
    let jumpIdx = 0;
    let bestJumpD = Infinity;
    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const d = Math.hypot(frames[i].x - (-256), frames[i].z - 355);
      if (d < bestJumpD) {
        bestJumpD = d;
        jumpIdx = i;
      }
    }
    paceNotes.push({
      t: ((jumpIdx - 6 + SPLINE_SAMPLES) % SPLINE_SAMPLES) / SPLINE_SAMPLES,
      dir: 'STRAIGHT',
      severity: 4,
      label: 'CREST JUMP',
      tags: ['JUMP'],
    });

    // Add dedicated ICE! lake entry callout near P10
    let iceIdx = 0;
    let bestIceD = Infinity;
    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const d = Math.hypot(frames[i].x - 308, frames[i].z - (-52));
      if (d < bestIceD) {
        bestIceD = d;
        iceIdx = i;
      }
    }
    paceNotes.push({
      t: iceIdx / SPLINE_SAMPLES,
      dir: 'RIGHT',
      severity: 4,
      label: 'LAKE ENTRY',
      tags: ['ICE!', 'CAUTION'],
    });

    paceNotes.sort((a, b) => a.t - b.t);
  }

  function getUpcomingPaceNote(splineT) {
    let bestNote = null;
    let bestDist = Infinity;
    for (let i = 0; i < paceNotes.length; i++) {
      const n = paceNotes[i];
      let dt = n.t - splineT;
      if (dt < 0) dt += 1.0;
      const distMeters = dt * totalLength;
      if (distMeters >= 18 && distMeters <= 185 && distMeters < bestDist) {
        bestDist = distMeters;
        bestNote = n;
      }
    }
    if (!bestNote) {
      return {
        dir: 'STRAIGHT',
        severity: 6,
        label: 'FLAT OUT',
        distance: 150,
        tags: [],
      };
    }
    return {
      dir: bestNote.dir,
      severity: bestNote.severity,
      label: bestNote.label,
      distance: Math.round(bestDist / 10) * 10,
      tags: bestNote.tags,
    };
  }

  // ==========================================================================
  // BUILD WORLD MESHES (Grouped cleanly for Pipeline Stage Toggles)
  // ==========================================================================
  const worldGroup = new THREE.Group();
  scene.add(worldGroup);

  // 1. CONTINUOUS ROAD RIBBON MESH (tapers gracefully beneath Frozen Lake)
  const roadCols = 12;
  const roadRows = SPLINE_SAMPLES + 1;
  const roadPos = new Float32Array(roadRows * (roadCols + 1) * 3);
  const roadUv = new Float32Array(roadRows * (roadCols + 1) * 2);
  const roadDisp = new Float32Array(roadRows * (roadCols + 1));
  const roadThin = new Float32Array(roadRows * (roadCols + 1));
  const roadIndices = [];

  for (let r = 0; r < roadRows; r++) {
    const f = frames[r % SPLINE_SAMPLES];
    const vCoord = ((r / SPLINE_SAMPLES) * totalLength) / 15.0;
    const hw = f.halfWidth + 2.8; // Feathered snow shoulder seamlessly overlapping depressed terrain skirt

    for (let c = 0; c <= roadCols; c++) {
      const u = c / roadCols; // 0..1 across width
      const lat = (u - 0.5) * 2.0 * hw;
      const wx = f.x + f.rx * lat;
      const wz = f.z + f.rz * lat;
      const edgeT = smoothstep(0.66, 1.0, Math.abs(u - 0.5) * 2.0);
      const crown = -0.05 * Math.pow(clamp(lat / f.halfWidth, -1, 1), 2) * (1 - f.isLake);
      let wy = f.y + clamp(lat, -f.halfWidth, f.halfWidth) * Math.tan(f.bankAngle) + crown;
      // Sculpt soft snow lip along outer road edges that tucks smoothly under terrain snowbanks
      wy += Math.sin(edgeT * Math.PI) * 0.24 * (1 - f.isLake) - edgeT * edgeT * 0.58 * (1 - f.isLake);

      // Sink snow road smoothly beneath Frozen Mirror Lake where isLake > 0.12 so lake mirror is pure
      if (f.isLake > 0.12) {
        wy = lerp(wy, LAKE_Y - 0.35, smoothstep(0.12, 0.62, f.isLake));
      }

      const vi = r * (roadCols + 1) + c;
      roadPos[vi * 3] = wx;
      roadPos[vi * 3 + 1] = wy;
      roadPos[vi * 3 + 2] = wz;
      roadUv[vi * 2] = u;
      roadUv[vi * 2 + 1] = vCoord;
      roadDisp[vi] = 0.0; // Never displace driveable road surface
      roadThin[vi] = 0.25 + edgeT * 0.65;
    }
  }

  for (let r = 0; r < SPLINE_SAMPLES; r++) {
    for (let c = 0; c < roadCols; c++) {
      const a = r * (roadCols + 1) + c;
      const b = a + 1;
      const d = (r + 1) * (roadCols + 1) + c;
      const e = d + 1;
      roadIndices.push(a, b, d, b, e, d);
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.BufferAttribute(roadPos, 3));
  roadGeo.setAttribute('uv', new THREE.BufferAttribute(roadUv, 2));
  roadGeo.setAttribute('aNoiseDisp', new THREE.BufferAttribute(roadDisp, 1));
  roadGeo.setAttribute('aThinness', new THREE.BufferAttribute(roadThin, 1));
  roadGeo.setIndex(roadIndices);
  roadGeo.computeVertexNormals();

  const roadMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.road.albedo,
    normalMap: textures.road.normal,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: textures.road.roughness,
    roughness: 1.0,
    metalness: 0.04,
    aoMap: textures.road.ao,
    aoMapIntensity: 0.95,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  enhanceSnowMaterialWithSSS(roadMaterial, sharedUniforms, {
    useDisplacement: true,
    cacheKey: 'frostline_road_sss_v1',
  });

  const roadMesh = new THREE.Mesh(roadGeo, roadMaterial);
  roadMesh.receiveShadow = true;
  worldGroup.add(roadMesh);

  // 2. SCULPTED ALPINE TERRAIN SKIRT (Single-draw-call 190x190 grid with SSS & Stage-1 drift morph)
  const terrainSegs = 190;
  const terrainW = 1420;
  const terrainD = 1420;
  const terrainCx = 20;
  const terrainCz = -25;
  const terrainGeo = new THREE.PlaneGeometry(terrainW, terrainD, terrainSegs, terrainSegs);
  terrainGeo.rotateX(-Math.PI / 2);

  const tPos = terrainGeo.attributes.position;
  const tUv = terrainGeo.attributes.uv;
  const tCount = tPos.count;
  const tNoiseDisp = new Float32Array(tCount);
  const tThinness = new Float32Array(tCount);
  const tProj = {};

  for (let i = 0; i < tCount; i++) {
    const wx = tPos.getX(i) + terrainCx;
    const wz = tPos.getZ(i) + terrainCz;
    tPos.setX(i, wx);
    tPos.setZ(i, wz);

    projectToSpline(wx, wz, tProj);
    const wy = evalTerrainBedHeight(wx, wz, tProj);
    tPos.setY(i, wy);
    tUv.setXY(i, wx * 0.032, wz * 0.032);

    // Sculpted wind-carved snow drift displacement (only off-road & off-lake)
    const offRoadMask = smoothstep(tProj.halfWidth + 2.5, tProj.halfWidth + 13.0, tProj.distanceFromCenter);
    const offLakeMask = 1.0 - evalLakeBasinMask(wx, wz);
    const driftWave =
      (fbm2D(wx * 0.022 + 1.3, wz * 0.022 - 3.7, 3) - 0.45) * 2.4 +
      Math.sin(wx * 0.045 + wz * 0.025) * 0.45;
    tNoiseDisp[i] = driftWave * offRoadMask * offLakeMask;

    // Higher SSS thinness on snowbank berms, crests, and drifts
    const bermBoost = smoothstep(tProj.halfWidth, tProj.halfWidth + 4.5, tProj.distanceFromCenter) *
      (1.0 - smoothstep(tProj.halfWidth + 6.5, tProj.halfWidth + 18.0, tProj.distanceFromCenter));
    const ridgeBoost = smoothstep(10, 38, wy);
    tThinness[i] = clamp(0.32 + bermBoost * 0.65 + ridgeBoost * 0.35, 0.2, 1.0);
  }
  terrainGeo.setAttribute('aNoiseDisp', new THREE.BufferAttribute(tNoiseDisp, 1));
  terrainGeo.setAttribute('aThinness', new THREE.BufferAttribute(tThinness, 1));
  terrainGeo.computeVertexNormals();

  const terrainMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.snow.albedo,
    normalMap: textures.snow.normal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: textures.snow.roughness,
    roughness: 1.0,
    metalness: 0.02,
    aoMap: textures.snow.ao,
    aoMapIntensity: 0.72,
  });
  enhanceSnowMaterialWithSSS(terrainMaterial, sharedUniforms, {
    useDisplacement: true,
    cacheKey: 'frostline_terrain_sss_v1',
  });

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMaterial);
  terrainMesh.receiveShadow = true;
  worldGroup.add(terrainMesh);

  // 3. FROZEN MIRROR LAKE BASIN MESH (Planar Reflection Shader at y = LAKE_Y)
  const lakeSegs = 64;
  const lakeGeo = new THREE.PlaneGeometry(LAKE_RX * 2.35, LAKE_RZ * 2.35, lakeSegs, lakeSegs);
  lakeGeo.rotateX(-Math.PI / 2);
  const lPos = lakeGeo.attributes.position;
  const shoreMask = new Float32Array(lPos.count);
  for (let i = 0; i < lPos.count; i++) {
    const wx = lPos.getX(i) + LAKE_CX;
    const wz = lPos.getZ(i) + LAKE_CZ;
    lPos.setXYZ(i, wx, LAKE_Y, wz);
    const nd = evalLakeNormDist(wx, wz);
    shoreMask[i] = clamp((nd - 0.72) / 0.34, 0, 1);
  }
  lakeGeo.setAttribute('aShoreMask', new THREE.BufferAttribute(shoreMask, 1));

  const lakeMaterial = createFrozenLakeMaterial(textures, mirrorTexture, sharedUniforms);
  const lakeMesh = new THREE.Mesh(lakeGeo, lakeMaterial);
  lakeMesh.renderOrder = 2;
  worldGroup.add(lakeMesh);

  // 4. DUAL-TIER PINE FORESTS (Low-Poly Cones vs Detailed Snow-Laden Pines + Ground AO)
  const rand = createPRNG(56199);
  const pinePlacements = [];
  const treeProj = {};

  // Place scenic forest clusters around track + shoreline (strictly outside track & lake!)
  for (let attempt = 0; attempt < 2600 && pinePlacements.length < 480; attempt++) {
    let x, z;
    if (attempt < 1500) {
      // Corridor-hugging alpine forest framing the rally road
      const fi = Math.floor(rand() * SPLINE_SAMPLES);
      const f = frames[fi];
      const side = rand() > 0.5 ? 1 : -1;
      const dist = f.halfWidth + 8.5 + Math.pow(rand(), 1.45) * 65.0;
      x = f.x + f.rx * side * dist + (rand() - 0.5) * 14;
      z = f.z + f.rz * side * dist + (rand() - 0.5) * 14;
    } else {
      // Broad alpine hillside fill
      x = (rand() - 0.5) * 1160 + terrainCx;
      z = (rand() - 0.5) * 1160 + terrainCz;
    }

    if (evalLakeBasinMask(x, z) > 0.04) continue;
    projectToSpline(x, z, treeProj);
    if (treeProj.distanceFromCenter < treeProj.halfWidth + 7.2) continue;

    // Keep Valley Sweeper view partially open for scenic 70/30 visual rest
    if (x > -20 && x < 240 && z < -310 && z > -465 && rand() < 0.65) continue;

    const y = evalTerrainBedHeight(x, z, treeProj);
    if (y < LAKE_Y + 0.5) continue;

    const scale = 0.72 + rand() * 0.92;
    const rotY = rand() * Math.PI * 2;
    const tiltX = (rand() - 0.5) * 0.06;
    const tiltZ = (rand() - 0.5) * 0.06;
    pinePlacements.push({ x, y, z, scale, rotY, tiltX, tiltZ });
  }

  const pineCount = pinePlacements.length;

  // Low-Poly Baseline Cones (Stage 1 OFF)
  const lpConeGeo = new THREE.ConeGeometry(2.35, 8.2, 6);
  lpConeGeo.translate(0, 5.2, 0);
  const lpTrunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 2.0, 5);
  lpTrunkGeo.translate(0, 1.0, 0);

  const lowPolyConeMat = new THREE.MeshStandardMaterial({
    color: 0x2b593c,
    roughness: 0.9,
    metalness: 0.0,
    flatShading: true,
  });
  const lowPolyTrunkMat = new THREE.MeshStandardMaterial({
    color: 0x5c4232,
    roughness: 0.92,
    flatShading: true,
  });

  const lowPolyCones = new THREE.InstancedMesh(lpConeGeo, lowPolyConeMat, pineCount);
  const lowPolyTrunks = new THREE.InstancedMesh(lpTrunkGeo, lowPolyTrunkMat, pineCount);
  lowPolyCones.castShadow = true;
  lowPolyCones.receiveShadow = true;

  // Detailed Multi-Tiered Snow-Laden Pines (Stage 1 ON)
  const detTrunkGeo = new THREE.CylinderGeometry(0.18, 0.46, 3.4, 7);
  detTrunkGeo.translate(0, 1.7, 0);

  const boughParts = [];
  const snowCapParts = [];
  const tiers = [
    { y: 3.1, r: 2.85, h: 2.8 },
    { y: 5.1, r: 2.35, h: 2.6 },
    { y: 6.9, r: 1.75, h: 2.3 },
    { y: 8.5, r: 1.15, h: 2.1 },
  ];
  for (let ti = 0; ti < tiers.length; ti++) {
    const t = tiers[ti];
    const bough = new THREE.ConeGeometry(t.r, t.h, 8, 2);
    // Droop outer vertices slightly for natural snow-weighed spruce silhouette
    const bp = bough.attributes.position;
    for (let vi = 0; vi < bp.count; vi++) {
      const vx = bp.getX(vi);
      const vy = bp.getY(vi);
      const vz = bp.getZ(vi);
      const rad = Math.hypot(vx, vz);
      if (vy < 0) {
        const angle = Math.atan2(vz, vx);
        const droop = -0.22 * (rad / t.r) + Math.sin(angle * 4.0 + ti) * 0.14;
        bp.setY(vi, vy + droop);
      }
    }
    bough.translate(0, t.y, 0);
    bough.computeVertexNormals();
    boughParts.push(bough);

    // Snow cushion cap draped over upper shoulder of each bough tier
    const cap = new THREE.ConeGeometry(t.r * 0.88, t.h * 0.56, 8);
    cap.translate(0, t.y + t.h * 0.25, 0);
    snowCapParts.push(cap);
  }

  const detBoughGeo = mergeSimpleGeometries(boughParts);
  const detSnowCapGeo = mergeSimpleGeometries(snowCapParts);
  boughParts.forEach((g) => g.dispose());
  snowCapParts.forEach((g) => g.dispose());

  const detTrunkMat = new THREE.MeshStandardMaterial({
    map: textures.bark.albedo,
    normalMap: textures.bark.normal,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughness: 0.92,
  });
  const detFoliageMat = new THREE.MeshStandardMaterial({
    color: 0x1e3f30,
    roughness: 0.88,
    metalness: 0.02,
  });
  const detPineSnowMat = new THREE.MeshStandardMaterial({
    color: 0xf0f6ff,
    map: textures.snow.albedo,
    normalMap: textures.snow.normal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.88,
    metalness: 0.01,
  });

  const detTrunks = new THREE.InstancedMesh(detTrunkGeo, detTrunkMat, pineCount);
  const detBoughs = new THREE.InstancedMesh(detBoughGeo, detFoliageMat, pineCount);
  const detSnowCaps = new THREE.InstancedMesh(detSnowCapGeo, detPineSnowMat, pineCount);
  detTrunks.castShadow = true;
  detBoughs.castShadow = true;
  detBoughs.receiveShadow = true;
  detSnowCaps.castShadow = true;
  detSnowCaps.receiveShadow = true;

  // Ground Contact AO Disks beneath every pine & boulder (Stage 4 AO)
  const aoDiskGeo = new THREE.PlaneGeometry(1, 1);
  aoDiskGeo.rotateX(-Math.PI / 2);
  const aoDiskMat = new THREE.MeshBasicMaterial({
    map: textures.contactAO,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const dummy = new THREE.Object3D();
  const cColor = new THREE.Color();

  for (let i = 0; i < pineCount; i++) {
    const p = pinePlacements[i];
    dummy.position.set(p.x, p.y - 0.25, p.z);
    dummy.rotation.set(p.tiltX, p.rotY, p.tiltZ);
    dummy.scale.set(p.scale, p.scale * (0.92 + (i % 7) * 0.04), p.scale);
    dummy.updateMatrix();

    lowPolyCones.setMatrixAt(i, dummy.matrix);
    lowPolyTrunks.setMatrixAt(i, dummy.matrix);
    detTrunks.setMatrixAt(i, dummy.matrix);
    detBoughs.setMatrixAt(i, dummy.matrix);
    detSnowCaps.setMatrixAt(i, dummy.matrix);

    // Subtle organic conifer color variation
    const tint = 0.85 + (i % 9) * 0.035;
    cColor.setRGB(0.11 * tint, 0.25 * tint, 0.19 * tint);
    detBoughs.setColorAt(i, cColor);
  }
  lowPolyCones.instanceMatrix.needsUpdate = true;
  lowPolyTrunks.instanceMatrix.needsUpdate = true;
  detTrunks.instanceMatrix.needsUpdate = true;
  detBoughs.instanceMatrix.needsUpdate = true;
  detSnowCaps.instanceMatrix.needsUpdate = true;
  if (detBoughs.instanceColor) detBoughs.instanceColor.needsUpdate = true;

  const lowPolyForestGroup = new THREE.Group();
  lowPolyForestGroup.add(lowPolyCones, lowPolyTrunks);
  const detailedForestGroup = new THREE.Group();
  detailedForestGroup.add(detTrunks, detBoughs, detSnowCaps);
  worldGroup.add(lowPolyForestGroup, detailedForestGroup);

  // 5. FACETED SNOW-CAPPED ALPINE ROCKS (InstancedMesh)
  const rockGeo = new THREE.DodecahedronGeometry(1.6, 1);
  const rPos = rockGeo.attributes.position;
  for (let i = 0; i < rPos.count; i++) {
    const vx = rPos.getX(i);
    const vy = rPos.getY(i);
    const vz = rPos.getZ(i);
    const n = fbm2D(vx * 1.4 + 2.1, vz * 1.4 + vy * 0.9, 2);
    const s = 0.78 + n * 0.44;
    rPos.setXYZ(i, vx * s, vy * s * 0.76, vz * s);
  }
  rockGeo.computeVertexNormals();

  const rockMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.rock.albedo,
    normalMap: textures.rock.normal,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: textures.rock.roughness,
    roughness: 1.0,
    metalness: 0.05,
    flatShading: true,
  });

  const rockPlacements = [];
  for (let attempt = 0; attempt < 900 && rockPlacements.length < 130; attempt++) {
    let x, z;
    if (attempt < 350) {
      // Shoreline boulders framing the Frozen Mirror Lake
      const ang = rand() * Math.PI * 2;
      const distR = 0.96 + rand() * 0.16;
      x = LAKE_CX + Math.cos(ang) * LAKE_RX * distR;
      z = LAKE_CZ + Math.sin(ang) * LAKE_RZ * distR;
    } else {
      const fi = Math.floor(rand() * SPLINE_SAMPLES);
      const f = frames[fi];
      const side = rand() > 0.5 ? 1 : -1;
      const dist = f.halfWidth + 5.5 + rand() * 34;
      x = f.x + f.rx * side * dist;
      z = f.z + f.rz * side * dist;
    }
    projectToSpline(x, z, treeProj);
    if (treeProj.distanceFromCenter < treeProj.halfWidth + 4.8) continue;
    const y = evalTerrainBedHeight(x, z, treeProj);
    if (y < LAKE_Y - 0.15) continue;
    rockPlacements.push({
      x,
      y,
      z,
      sx: 0.9 + rand() * 2.2,
      sy: 0.65 + rand() * 1.4,
      sz: 0.9 + rand() * 2.1,
      ry: rand() * Math.PI * 2,
    });
  }

  const rocksInst = new THREE.InstancedMesh(rockGeo, rockMat, rockPlacements.length);
  rocksInst.castShadow = true;
  rocksInst.receiveShadow = true;
  for (let i = 0; i < rockPlacements.length; i++) {
    const r = rockPlacements[i];
    dummy.position.set(r.x, r.y + r.sy * 0.25, r.z);
    dummy.rotation.set(0, r.ry, 0);
    dummy.scale.set(r.sx, r.sy, r.sz);
    dummy.updateMatrix();
    rocksInst.setMatrixAt(i, dummy.matrix);
  }
  rocksInst.instanceMatrix.needsUpdate = true;
  worldGroup.add(rocksInst);

  // Build combined Ground Contact AO Disks for all pines + boulders
  const totalAoDisks = pineCount + rockPlacements.length;
  const propAoInst = new THREE.InstancedMesh(aoDiskGeo, aoDiskMat, totalAoDisks);
  let aoIdx = 0;
  for (let i = 0; i < pineCount; i++) {
    const p = pinePlacements[i];
    dummy.position.set(p.x, p.y + 0.08, p.z);
    dummy.rotation.set(0, 0, 0);
    const rad = 5.4 * p.scale;
    dummy.scale.set(rad, 1, rad);
    dummy.updateMatrix();
    propAoInst.setMatrixAt(aoIdx++, dummy.matrix);
  }
  for (let i = 0; i < rockPlacements.length; i++) {
    const r = rockPlacements[i];
    dummy.position.set(r.x, r.y + 0.08, r.z);
    dummy.rotation.set(0, r.ry, 0);
    dummy.scale.set(r.sx * 3.1, 1, r.sz * 3.1);
    dummy.updateMatrix();
    propAoInst.setMatrixAt(aoIdx++, dummy.matrix);
  }
  propAoInst.instanceMatrix.needsUpdate = true;
  worldGroup.add(propAoInst);

  // 6. APEX CHEVRON BOARDS, LAKE COURSE POLES & WOODEN RALLY FENCES
  const chevronPlacements = [];
  const polePlacements = [];
  const fencePlacements = [];

  for (let i = 0; i < SPLINE_SAMPLES; i += 4) {
    const f = frames[i];
    // High-contrast orange/red corner apex chevron signs on outside of sharp turns
    if (Math.abs(f.curvature) > 0.0068 && f.isLake < 0.3) {
      const outsideSide = f.curvature > 0 ? 1 : -1; // Left turn (+curv) -> outside is right (+rx)
      const dist = f.halfWidth + 2.4;
      const x = f.x + f.rx * outsideSide * dist;
      const z = f.z + f.rz * outsideSide * dist;
      const y = evalBaseHeight(x, z);
      // Face incoming driver
      const yaw = Math.atan2(-f.tx, -f.tz) + outsideSide * 0.25;
      chevronPlacements.push({ x, y, z, yaw });
    }

    // Bright orange snow-poles guiding the sweeping course across the Frozen Mirror Lake
    if (f.isLake > 0.25 && i % 8 === 0) {
      for (const side of [-1, 1]) {
        const dist = f.halfWidth + 0.6;
        const x = f.x + f.rx * side * dist;
        const z = f.z + f.rz * side * dist;
        polePlacements.push({ x, y: LAKE_Y, z });
      }
    }

    // Rustic alpine timber guard fences along cliff/switchback sectors & start straight
    const inFenceSector = (f.t > 0.72 && f.t < 0.94) || (f.t > 0.05 && f.t < 0.16);
    if (inFenceSector && f.isLake < 0.1 && i % 4 === 0) {
      const side = f.curvature >= 0 ? 1 : -1;
      const dist = f.halfWidth + 3.4;
      const x = f.x + f.rx * side * dist;
      const z = f.z + f.rz * side * dist;
      const y = evalBaseHeight(x, z);
      const yaw = Math.atan2(f.tx, f.tz);
      fencePlacements.push({ x, y, z, yaw });
    }
  }

  // Chevron boards (board + dark steel post)
  const chevBoardGeo = new THREE.BoxGeometry(1.75, 0.85, 0.1);
  chevBoardGeo.translate(0, 1.45, 0);
  const chevPostGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.6, 6);
  chevPostGeo.translate(0, 0.8, 0);
  const chevBoardMat = new THREE.MeshStandardMaterial({
    map: textures.chevron,
    roughness: 0.42,
    metalness: 0.12,
    emissive: new THREE.Color(0x4a1204),
    emissiveIntensity: 0.35,
  });
  const chevPostMat = new THREE.MeshStandardMaterial({ color: 0x2a3342, roughness: 0.6, metalness: 0.5 });

  const chevBoardsInst = new THREE.InstancedMesh(chevBoardGeo, chevBoardMat, Math.max(1, chevronPlacements.length));
  const chevPostsInst = new THREE.InstancedMesh(chevPostGeo, chevPostMat, Math.max(1, chevronPlacements.length));
  chevBoardsInst.castShadow = true;
  for (let i = 0; i < chevronPlacements.length; i++) {
    const c = chevronPlacements[i];
    dummy.position.set(c.x, c.y, c.z);
    dummy.rotation.set(0, c.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    chevBoardsInst.setMatrixAt(i, dummy.matrix);
    chevPostsInst.setMatrixAt(i, dummy.matrix);
  }
  chevBoardsInst.instanceMatrix.needsUpdate = true;
  chevPostsInst.instanceMatrix.needsUpdate = true;
  if (chevronPlacements.length > 0) worldGroup.add(chevBoardsInst, chevPostsInst);

  // Frozen Lake Snow-Marker Poles
  const poleGeo = new THREE.CylinderGeometry(0.055, 0.07, 1.95, 6);
  poleGeo.translate(0, 0.975, 0);
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0xf2521d,
    emissive: 0x551804,
    emissiveIntensity: 0.45,
    roughness: 0.45,
  });
  const polesInst = new THREE.InstancedMesh(poleGeo, poleMat, Math.max(1, polePlacements.length));
  polesInst.castShadow = true;
  for (let i = 0; i < polePlacements.length; i++) {
    const p = polePlacements[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    polesInst.setMatrixAt(i, dummy.matrix);
  }
  polesInst.instanceMatrix.needsUpdate = true;
  if (polePlacements.length > 0) worldGroup.add(polesInst);

  // Timber Rail Fences
  const railA = new THREE.BoxGeometry(0.14, 0.16, 4.4);
  railA.translate(0, 1.05, 0);
  const railB = new THREE.BoxGeometry(0.14, 0.16, 4.4);
  railB.translate(0, 0.58, 0);
  const postF = new THREE.BoxGeometry(0.18, 1.35, 0.18);
  postF.translate(0, 0.65, -2.0);
  const fenceGeo = mergeSimpleGeometries([railA, railB, postF]);
  railA.dispose();
  railB.dispose();
  postF.dispose();
  const fenceMat = new THREE.MeshStandardMaterial({
    color: 0x7c5a40,
    map: textures.bark.albedo,
    normalMap: textures.bark.normal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughness: 0.9,
  });
  const fencesInst = new THREE.InstancedMesh(fenceGeo, fenceMat, Math.max(1, fencePlacements.length));
  fencesInst.castShadow = true;
  fencesInst.receiveShadow = true;
  for (let i = 0; i < fencePlacements.length; i++) {
    const fp = fencePlacements[i];
    dummy.position.set(fp.x, fp.y, fp.z);
    dummy.rotation.set(0, fp.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    fencesInst.setMatrixAt(i, dummy.matrix);
  }
  fencesInst.instanceMatrix.needsUpdate = true;
  if (fencePlacements.length > 0) worldGroup.add(fencesInst);

  // 7. ILLUMINATED START / FINISH GANTRY ARCH ("STAGE 01 • FROSTLINE")
  const sf = frames[startIndex];
  const gantryGroup = new THREE.Group();
  gantryGroup.position.set(sf.x, sf.y, sf.z);
  gantryGroup.rotation.y = Math.atan2(sf.tx, sf.tz);

  const gantrySpan = sf.halfWidth * 2.0 + 3.2;
  const gantryHeight = 7.4;
  const trussMat = new THREE.MeshStandardMaterial({ color: 0x222c3d, roughness: 0.45, metalness: 0.72 });
  const redRailMat = new THREE.MeshStandardMaterial({ color: 0xd62436, roughness: 0.35, metalness: 0.3 });

  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.68, gantryHeight, 0.68), trussMat);
    pillar.position.set(side * (gantrySpan * 0.5), gantryHeight * 0.5, 0);
    pillar.castShadow = true;
    gantryGroup.add(pillar);

    const basePad = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.75, 1.3), redRailMat);
    basePad.position.set(side * (gantrySpan * 0.5), 0.375, 0);
    basePad.castShadow = true;
    gantryGroup.add(basePad);
  }

  // Overhead illuminated banner box
  const bannerMat = new THREE.MeshStandardMaterial({
    map: textures.gantryBanner,
    emissiveMap: textures.gantryBanner,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.62,
    roughness: 0.38,
    metalness: 0.15,
  });
  const bannerBox = new THREE.Mesh(new THREE.BoxGeometry(gantrySpan + 0.8, 2.25, 0.78), [
    trussMat, trussMat, trussMat, trussMat, bannerMat, bannerMat,
  ]);
  bannerBox.position.set(0, gantryHeight - 0.85, 0);
  bannerBox.castShadow = true;
  gantryGroup.add(bannerBox);

  // Glowing overhead stadium floodlight bars (HDR emissive for selective bloom)
  const floodMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.9, 1.3), toneMapped: false });
  for (let li = -2; li <= 2; li++) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.18, 0.32), floodMat);
    lamp.position.set(li * 2.8, gantryHeight - 2.04, 0);
    gantryGroup.add(lamp);
  }

  // Checkered snow start/finish line painted across road surface
  const sfLineCanvas = document.createElement('canvas');
  sfLineCanvas.width = 256;
  sfLineCanvas.height = 64;
  const sCtx = sfLineCanvas.getContext('2d');
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 16; c++) {
      sCtx.fillStyle = (r + c) % 2 === 0 ? 'rgba(244,248,255,0.86)' : 'rgba(18,26,38,0.82)';
      sCtx.fillRect(c * 16, r * 32, 16, 32);
    }
  }
  const sfLineTex = new THREE.CanvasTexture(sfLineCanvas);
  sfLineTex.colorSpace = THREE.SRGBColorSpace;
  const sfLineMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(sf.halfWidth * 1.92, 2.6),
    new THREE.MeshBasicMaterial({
      map: sfLineTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    })
  );
  sfLineMesh.rotation.x = -Math.PI / 2;
  sfLineMesh.position.set(0, 0.05, 0);
  gantryGroup.add(sfLineMesh);
  worldGroup.add(gantryGroup);

  // 8. DISTANT ALPINE MOUNTAIN RING (Low-Poly Pyramids vs Rugged Snow-Streaked Peaks)
  const mRand = createPRNG(8842);
  const peakCount = 34;

  // Low-poly baseline peaks (Stage 1 OFF)
  const lpPeakGeo = new THREE.ConeGeometry(130, 190, 4);
  lpPeakGeo.translate(0, 82, 0);
  const lpPeakMat = new THREE.MeshStandardMaterial({
    color: 0x8ea3ba,
    roughness: 0.92,
    flatShading: true,
  });
  const lowPolyMountains = new THREE.InstancedMesh(lpPeakGeo, lpPeakMat, peakCount);

  // Detailed rugged fBM snow-capped alpine massif ring (Stage 1 ON)
  const detPeakGeo = new THREE.ConeGeometry(155, 225, 14, 7);
  detPeakGeo.translate(0, 96, 0);
  const dpPos = detPeakGeo.attributes.position;
  const dpColors = new Float32Array(dpPos.count * 3);
  for (let i = 0; i < dpPos.count; i++) {
    let vx = dpPos.getX(i);
    let vy = dpPos.getY(i);
    let vz = dpPos.getZ(i);
    const hNorm = clamp(vy / 210, 0, 1);
    const rFactor = 1.0 - hNorm * 0.72;
    const ridgeN = ridgedFbm2D(vx * 0.015 + 3.2, vz * 0.015 - 1.9, 3);
    vx += (ridgeN - 0.5) * 44 * rFactor;
    vz += (fbm2D(vx * 0.014 - 2.4, vz * 0.014 + 4.1, 3) - 0.5) * 44 * rFactor;
    vy += (ridgeN - 0.35) * 28 * hNorm;
    dpPos.setXYZ(i, vx, vy, vz);

    // Granite lower slopes -> crisp snow-covered alpine summits
    const snowLine = smoothstep(0.32, 0.64, hNorm + (ridgeN - 0.5) * 0.22);
    dpColors[i * 3] = lerp(0.16, 0.88, snowLine);
    dpColors[i * 3 + 1] = lerp(0.21, 0.92, snowLine);
    dpColors[i * 3 + 2] = lerp(0.29, 0.98, snowLine);
  }
  detPeakGeo.setAttribute('color', new THREE.BufferAttribute(dpColors, 3));
  detPeakGeo.computeVertexNormals();

  const detPeakMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.03,
    flatShading: true,
  });
  const detailedMountains = new THREE.InstancedMesh(detPeakGeo, detPeakMat, peakCount);

  for (let i = 0; i < peakCount; i++) {
    const ang = (i / peakCount) * Math.PI * 2 + (mRand() - 0.5) * 0.12;
    const rad = 790 + mRand() * 210;
    const px = terrainCx + Math.cos(ang) * rad;
    const pz = terrainCz + Math.sin(ang) * rad;
    const sy = 0.75 + mRand() * 1.18;
    const sx = 0.85 + mRand() * 0.9;
    const sz = 0.85 + mRand() * 0.9;

    dummy.position.set(px, -18, pz);
    dummy.rotation.set(0, mRand() * Math.PI * 2, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    lowPolyMountains.setMatrixAt(i, dummy.matrix);
    detailedMountains.setMatrixAt(i, dummy.matrix);
  }
  lowPolyMountains.instanceMatrix.needsUpdate = true;
  detailedMountains.instanceMatrix.needsUpdate = true;
  worldGroup.add(lowPolyMountains, detailedMountains);

  // ==========================================================================
  // Pipeline Stage Reactive Material Updater (Zero-hitch map swapping!)
  // ==========================================================================
  function applyPipelineStages(stages) {
    const noiseOn = stages.noise;
    const normalOn = stages.normal;
    const roughOn = stages.roughness;
    const aoOn = stages.ao;

    // Stage 1: Procedural noise (albedo textures + low-poly vs detailed pines & peaks)
    roadMaterial.map = noiseOn ? textures.road.albedo : textures.flatRoad;
    terrainMaterial.map = noiseOn ? textures.snow.albedo : textures.flatSnow;
    rockMat.map = noiseOn ? textures.rock.albedo : textures.flatRock;
    lowPolyForestGroup.visible = !noiseOn;
    detailedForestGroup.visible = noiseOn;
    lowPolyMountains.visible = !noiseOn;
    detailedMountains.visible = noiseOn;

    // Stage 2: Normal maps (instant uniform normalScale toggle — zero recompile!)
    roadMaterial.normalScale.set(normalOn ? 1.25 : 0, normalOn ? 1.25 : 0);
    terrainMaterial.normalScale.set(normalOn ? 1.15 : 0, normalOn ? 1.15 : 0);
    rockMat.normalScale.set(normalOn ? 1.4 : 0, normalOn ? 1.4 : 0);
    detTrunkMat.normalScale.set(normalOn ? 1.2 : 0, normalOn ? 1.2 : 0);
    detPineSnowMat.normalScale.set(normalOn ? 0.75 : 0, normalOn ? 0.75 : 0);
    fenceMat.normalScale.set(normalOn ? 0.8 : 0, normalOn ? 0.8 : 0);

    // Stage 3: Roughness map (glossy packed tire ruts vs uniform matte baseline)
    roadMaterial.roughnessMap = roughOn ? textures.road.roughness : textures.flatRoughMatte;
    terrainMaterial.roughnessMap = roughOn ? textures.snow.roughness : textures.flatRoughMatte;
    rockMat.roughnessMap = roughOn ? textures.rock.roughness : textures.flatRoughMatte;

    // Stage 4: Ambient occlusion (tire-rut groove darkening + pine/rock ground AO disks)
    roadMaterial.aoMapIntensity = aoOn ? 0.98 : 0.0;
    terrainMaterial.aoMapIntensity = aoOn ? 0.75 : 0.0;
    propAoInst.visible = aoOn;
  }

  return {
    curve,
    frames,
    totalLength,
    startT,
    startIndex,
    lakeCenter: new THREE.Vector3(LAKE_CX, LAKE_Y, LAKE_CZ),
    lakeRadius: Math.max(LAKE_RX, LAKE_RZ),
    lakeMesh,
    lakeMaterial,
    worldGroup,
    projectToSpline,
    sampleSurface,
    sampleSplineAtT,
    getUpcomingPaceNote,
    applyPipelineStages,
    paceNotes,
  };
}
