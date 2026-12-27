import * as THREE from 'three';
import { clamp, createPRNG, lerp, smoothstep, tileableFbm2D } from './core.js';

// ============================================================================
// FROSTLINE 56 — 100% Procedural Canvas PBR Texture Library
// Generates tileable albedo, Sobel tangent-space normals, roughness, AO,
// cracked frozen lake ice, car liveries (#56, #12, #27, #41), tire treads,
// contact AO decals, particle sprites, chevron signs & gantry banners.
// ============================================================================

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function configureTexture(tex, { repeatX = 1, repeatY = 1, srgb = false, wrap = THREE.RepeatWrapping, aniso = 4 } = {}) {
  tex.wrapS = wrap;
  tex.wrapT = wrap;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = aniso;
  tex.needsUpdate = true;
  return tex;
}

function makeSolidTexture(r, g, b, srgb = false) {
  const c = makeCanvas(4, 4);
  const ctx = c.getContext('2d');
  ctx.fillStyle = `rgb(${r},${g},${b})`;
  ctx.fillRect(0, 0, 4, 4);
  return configureTexture(new THREE.CanvasTexture(c), { srgb, aniso: 1 });
}

// ============================================================================
// Sobel 3x3 Heightmap -> Tangent-Space Normal Map Converter
// ============================================================================
function heightToSobelNormalCanvas(heightField, size, strength = 3.2) {
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const mask = size - 1;

  const sample = (x, y) => heightField[((y & mask) * size) + (x & mask)];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);

      let nx = -dx * strength;
      let ny = -dy * strength;
      let nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// ============================================================================
// 1. Snowfield PBR Set (512x512)
// ============================================================================
function buildSnowPBR() {
  const size = 512;
  const height = new Float32Array(size * size);
  const albCanvas = makeCanvas(size, size);
  const roughCanvas = makeCanvas(size, size);
  const aoCanvas = makeCanvas(size, size);

  const albCtx = albCanvas.getContext('2d');
  const roughCtx = roughCanvas.getContext('2d');
  const aoCtx = aoCanvas.getContext('2d');

  const albImg = albCtx.createImageData(size, size);
  const roughImg = roughCtx.createImageData(size, size);
  const aoImg = aoCtx.createImageData(size, size);
  const rand = createPRNG(101);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Wind-swept snow ripples + multi-octave powdery drifts
      const base = tileableFbm2D(u, v, 6, 4);
      const fine = tileableFbm2D(u + 0.37, v + 0.19, 24, 3);
      const windWave = 0.5 + 0.5 * Math.sin((u * 4.0 + v * 1.0 + base * 0.7) * Math.PI * 2);
      const h = clamp(base * 0.62 + windWave * 0.24 + fine * 0.14, 0, 1);
      height[y * size + x] = h;

      // Subtle micro crystalline glints
      const sparkle = rand() > 0.992 ? 1.0 : 0.0;
      const idx = (y * size + x) * 4;

      // Crisp snow albedo with cool troughs & bright sun-kissed crests
      const lum = lerp(218, 248, h);
      albImg.data[idx] = clamp(Math.round(lum - (1 - h) * 8 + sparkle * 10), 0, 255);
      albImg.data[idx + 1] = clamp(Math.round(lum - (1 - h) * 3 + sparkle * 10), 0, 255);
      albImg.data[idx + 2] = clamp(Math.round(lum + 6 + sparkle * 10), 0, 255);
      albImg.data[idx + 3] = 255;

      // Calibrated snow roughness: matte powder 0.85-0.96, tiny wind-glazed spots & sparkles lower
      const roughVal = sparkle > 0.5 ? 0.22 : lerp(0.95, 0.80, windWave * 0.6 + fine * 0.4);
      const rByte = Math.round(clamp(roughVal, 0, 1) * 255);
      roughImg.data[idx] = rByte;
      roughImg.data[idx + 1] = rByte;
      roughImg.data[idx + 2] = rByte;
      roughImg.data[idx + 3] = 255;

      // Concave snow drift AO
      const aoVal = Math.round(lerp(202, 255, smoothstep(0.18, 0.78, h)));
      aoImg.data[idx] = aoVal;
      aoImg.data[idx + 1] = aoVal;
      aoImg.data[idx + 2] = aoVal;
      aoImg.data[idx + 3] = 255;
    }
  }

  albCtx.putImageData(albImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  aoCtx.putImageData(aoImg, 0, 0);
  const normCanvas = heightToSobelNormalCanvas(height, size, 4.2);

  return {
    albedo: configureTexture(new THREE.CanvasTexture(albCanvas), { srgb: true, repeatX: 2, repeatY: 2 }),
    normal: configureTexture(new THREE.CanvasTexture(normCanvas), { repeatX: 2, repeatY: 2 }),
    roughness: configureTexture(new THREE.CanvasTexture(roughCanvas), { repeatX: 2, repeatY: 2 }),
    ao: configureTexture(new THREE.CanvasTexture(aoCanvas), { repeatX: 2, repeatY: 2 }),
  };
}

// ============================================================================
// 2. Rally Snow Road Tire-Rut PBR Set (512x512, U = across road, V = along road)
// ============================================================================
function buildRoadPBR() {
  const size = 512;
  const height = new Float32Array(size * size);
  const albCanvas = makeCanvas(size, size);
  const roughCanvas = makeCanvas(size, size);
  const aoCanvas = makeCanvas(size, size);

  const albCtx = albCanvas.getContext('2d');
  const roughCtx = roughCanvas.getContext('2d');
  const aoCtx = aoCanvas.getContext('2d');

  const albImg = albCtx.createImageData(size, size);
  const roughImg = roughCtx.createImageData(size, size);
  const aoImg = aoCtx.createImageData(size, size);
  const rand = createPRNG(202);

  // Two lane pairs of wheel tracks across road width
  const rutCenters = [0.23, 0.37, 0.63, 0.77];

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const nBig = tileableFbm2D(u, v, 8, 4);
      const nFine = tileableFbm2D(u + 0.17, v + 0.43, 32, 3);
      const chatter = 0.5 + 0.5 * Math.sin(v * Math.PI * 2 * 48 + nBig * 3.0);

      // Compute recessed tire rut mask
      let rutDepth = 0;
      let rutLip = 0;
      const meander = (nBig - 0.5) * 0.025;
      for (let i = 0; i < rutCenters.length; i++) {
        const d = Math.abs(u + meander - rutCenters[i]);
        const groove = Math.exp(-(d * d) / (0.042 * 0.042));
        const shoulder = Math.exp(-Math.pow(d - 0.052, 2) / (0.022 * 0.022));
        rutDepth = Math.max(rutDepth, groove);
        rutLip = Math.max(rutLip, shoulder);
      }

      // Snowbanks along outer road edges
      const edgeSnow = smoothstep(0.36, 0.50, Math.abs(u - 0.5));
      const h = clamp(0.58 - rutDepth * 0.34 + rutLip * 0.12 + edgeSnow * 0.26 + (nFine - 0.5) * 0.12 + rutDepth * (chatter - 0.5) * 0.04, 0, 1);
      height[y * size + x] = h;

      // Occasional tiny grit specks inside tracks
      const grit = (rutDepth > 0.35 && rand() > 0.96) ? 1 : 0;

      // Albedo: slick blue-slate compressed snow inside ruts, bright white center ridge & shoulders
      const snowR = lerp(228, 246, nFine);
      const snowG = lerp(234, 249, nFine);
      const snowB = lerp(244, 254, nFine);

      const packedR = 148 + nFine * 24 - grit * 45;
      const packedG = 166 + nFine * 24 - grit * 45;
      const packedB = 190 + nFine * 22 - grit * 40;

      const idx = (y * size + x) * 4;
      const rMix = clamp(rutDepth * 0.88 * (1 - edgeSnow * 0.7), 0, 1);
      albImg.data[idx] = clamp(Math.round(lerp(snowR, packedR, rMix)), 0, 255);
      albImg.data[idx + 1] = clamp(Math.round(lerp(snowG, packedG, rMix)), 0, 255);
      albImg.data[idx + 2] = clamp(Math.round(lerp(snowB, packedB, rMix)), 0, 255);
      albImg.data[idx + 3] = 255;

      // Roughness: slick specular compressed tire ruts (0.14-0.24) vs powdery snow (0.88-0.95)
      const roughVal = lerp(lerp(0.86, 0.95, nFine), lerp(0.14, 0.25, nFine), rMix);
      const rByte = Math.round(clamp(roughVal, 0, 1) * 255);
      roughImg.data[idx] = rByte;
      roughImg.data[idx + 1] = rByte;
      roughImg.data[idx + 2] = rByte;
      roughImg.data[idx + 3] = 255;

      // AO: deepened occlusion in recessed tire ruts
      const aoVal = Math.round(clamp(lerp(255, 138, rutDepth * 0.85) * lerp(0.92, 1.0, nFine), 115, 255));
      aoImg.data[idx] = aoVal;
      aoImg.data[idx + 1] = aoVal;
      aoImg.data[idx + 2] = aoVal;
      aoImg.data[idx + 3] = 255;
    }
  }

  albCtx.putImageData(albImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  aoCtx.putImageData(aoImg, 0, 0);
  const normCanvas = heightToSobelNormalCanvas(height, size, 5.2);

  return {
    albedo: configureTexture(new THREE.CanvasTexture(albCanvas), { srgb: true, repeatX: 1, repeatY: 1 }),
    normal: configureTexture(new THREE.CanvasTexture(normCanvas), { repeatX: 1, repeatY: 1 }),
    roughness: configureTexture(new THREE.CanvasTexture(roughCanvas), { repeatX: 1, repeatY: 1 }),
    ao: configureTexture(new THREE.CanvasTexture(aoCanvas), { repeatX: 1, repeatY: 1 }),
  };
}

// ============================================================================
// 3. Cracked Frozen Lake Ice PBR Set (512x512, Voronoi Fractures + Frost)
// ============================================================================
function buildIcePBR() {
  const size = 512;
  const height = new Float32Array(size * size);
  const albCanvas = makeCanvas(size, size);
  const roughCanvas = makeCanvas(size, size);
  const albCtx = albCanvas.getContext('2d');
  const roughCtx = roughCanvas.getContext('2d');

  const albImg = albCtx.createImageData(size, size);
  const roughImg = roughCtx.createImageData(size, size);

  // Tileable Voronoi seeds for glacial pressure cracks
  const rand = createPRNG(303);
  const cellCount = 18;
  const pts = [];
  for (let i = 0; i < cellCount; i++) {
    pts.push({ x: rand(), y: rand() });
  }

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const warpX = (tileableFbm2D(u + 0.11, v + 0.23, 6, 3) - 0.5) * 0.05;
      const warpY = (tileableFbm2D(u + 0.61, v + 0.17, 6, 3) - 0.5) * 0.05;
      const wu = (u + warpX + 1) % 1;
      const wv = (v + warpY + 1) % 1;

      let d1 = 99;
      let d2 = 99;
      for (let i = 0; i < pts.length; i++) {
        let dx = Math.abs(wu - pts[i].x);
        let dy = Math.abs(wv - pts[i].y);
        if (dx > 0.5) dx = 1 - dx;
        if (dy > 0.5) dy = 1 - dy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < d1) {
          d2 = d1;
          d1 = dist;
        } else if (dist < d2) {
          d2 = dist;
        }
      }

      const edgeDist = d2 - d1;
      const crack = 1.0 - smoothstep(0.002, 0.017, edgeDist);
      const subCrack = 1.0 - smoothstep(0.008, 0.042, edgeDist);
      const frostNoise = tileableFbm2D(u, v, 8, 4);
      const micro = tileableFbm2D(u + 0.5, v + 0.2, 24, 3);
      const frostMask = smoothstep(0.56, 0.80, frostNoise);

      const h = clamp(0.56 - crack * 0.38 + frostMask * 0.14 + (micro - 0.5) * 0.08, 0, 1);
      height[y * size + x] = h;

      // Deep glacial blue-teal clear ice + crisp white fracture seams + milky frost drift
      const iceR = lerp(42, 76, frostNoise);
      const iceG = lerp(84, 128, frostNoise);
      const iceB = lerp(124, 168, frostNoise);

      const frostR = 206 + micro * 26;
      const frostG = 224 + micro * 20;
      const frostB = 242 + micro * 12;

      let r = lerp(iceR, frostR, frostMask * 0.72);
      let g = lerp(iceG, frostG, frostMask * 0.72);
      let b = lerp(iceB, frostB, frostMask * 0.72);

      // Fracture lines bright icy white-cyan
      r = lerp(r, 232, crack * 0.88 + subCrack * 0.25);
      g = lerp(g, 244, crack * 0.88 + subCrack * 0.25);
      b = lerp(b, 254, crack * 0.90 + subCrack * 0.25);

      const idx = (y * size + x) * 4;
      albImg.data[idx] = clamp(Math.round(r), 0, 255);
      albImg.data[idx + 1] = clamp(Math.round(g), 0, 255);
      albImg.data[idx + 2] = clamp(Math.round(b), 0, 255);
      albImg.data[idx + 3] = 255;

      // Roughness: clear black/blue ice is ultra-slick (0.09-0.18), frost patches rough (0.68-0.84)
      const roughVal = clamp(lerp(0.11, 0.20, micro) + frostMask * 0.62 + crack * 0.45, 0.08, 0.92);
      const rByte = Math.round(roughVal * 255);
      roughImg.data[idx] = rByte;
      roughImg.data[idx + 1] = rByte;
      roughImg.data[idx + 2] = rByte;
      roughImg.data[idx + 3] = 255;
    }
  }

  albCtx.putImageData(albImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  const normCanvas = heightToSobelNormalCanvas(height, size, 4.6);

  return {
    albedo: configureTexture(new THREE.CanvasTexture(albCanvas), { srgb: true }),
    normal: configureTexture(new THREE.CanvasTexture(normCanvas)),
    roughness: configureTexture(new THREE.CanvasTexture(roughCanvas)),
  };
}

// ============================================================================
// 4. Pine Bark (256x256) & Faceted Alpine Granite Rock (512x512)
// ============================================================================
function buildBarkPBR() {
  const size = 256;
  const height = new Float32Array(size * size);
  const albCanvas = makeCanvas(size, size);
  const albCtx = albCanvas.getContext('2d');
  const albImg = albCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const furrow = tileableFbm2D(u * 2.5, v * 0.45, 8, 4);
      const grain = tileableFbm2D(u, v, 24, 3);
      const h = clamp(furrow * 0.72 + grain * 0.28, 0, 1);
      height[y * size + x] = h;

      const idx = (y * size + x) * 4;
      albImg.data[idx] = Math.round(lerp(42, 88, h));
      albImg.data[idx + 1] = Math.round(lerp(30, 62, h));
      albImg.data[idx + 2] = Math.round(lerp(24, 48, h));
      albImg.data[idx + 3] = 255;
    }
  }
  albCtx.putImageData(albImg, 0, 0);
  const normCanvas = heightToSobelNormalCanvas(height, size, 5.5);

  return {
    albedo: configureTexture(new THREE.CanvasTexture(albCanvas), { srgb: true, repeatX: 2, repeatY: 3 }),
    normal: configureTexture(new THREE.CanvasTexture(normCanvas), { repeatX: 2, repeatY: 3 }),
  };
}

function buildRockPBR() {
  const size = 512;
  const height = new Float32Array(size * size);
  const albCanvas = makeCanvas(size, size);
  const roughCanvas = makeCanvas(size, size);
  const albCtx = albCanvas.getContext('2d');
  const roughCtx = roughCanvas.getContext('2d');
  const albImg = albCtx.createImageData(size, size);
  const roughImg = roughCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = tileableFbm2D(u, v, 6, 4);
      const strata = Math.abs(Math.sin((v * 5.0 + macro * 1.4) * Math.PI));
      const detail = tileableFbm2D(u + 0.3, v + 0.7, 24, 3);
      const h = clamp(macro * 0.52 + strata * 0.28 + detail * 0.20, 0, 1);
      height[y * size + x] = h;

      const snowPocket = smoothstep(0.68, 0.86, h);
      const rockR = lerp(52, 108, h);
      const rockG = lerp(58, 115, h);
      const rockB = lerp(68, 128, h);

      const idx = (y * size + x) * 4;
      albImg.data[idx] = Math.round(lerp(rockR, 232, snowPocket));
      albImg.data[idx + 1] = Math.round(lerp(rockG, 240, snowPocket));
      albImg.data[idx + 2] = Math.round(lerp(rockB, 250, snowPocket));
      albImg.data[idx + 3] = 255;

      const rByte = Math.round(lerp(0.76, 0.94, detail * 0.5 + snowPocket * 0.5) * 255);
      roughImg.data[idx] = rByte;
      roughImg.data[idx + 1] = rByte;
      roughImg.data[idx + 2] = rByte;
      roughImg.data[idx + 3] = 255;
    }
  }
  albCtx.putImageData(albImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  const normCanvas = heightToSobelNormalCanvas(height, size, 6.2);

  return {
    albedo: configureTexture(new THREE.CanvasTexture(albCanvas), { srgb: true, repeatX: 2, repeatY: 2 }),
    normal: configureTexture(new THREE.CanvasTexture(normCanvas), { repeatX: 2, repeatY: 2 }),
    roughness: configureTexture(new THREE.CanvasTexture(roughCanvas), { repeatX: 2, repeatY: 2 }),
  };
}

// ============================================================================
// 5. Rally Car Livery (1024x1024), Panel Normal Map & Roughness Map
// ============================================================================
export function createCarLiveryTexture(spec) {
  const size = 1024;
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');

  // Base cream/alpine lacquer
  ctx.fillStyle = spec.baseColor;
  ctx.fillRect(0, 0, size, size);

  // Lower motorsport cobalt/primary belt band
  ctx.fillStyle = spec.primaryAccent;
  ctx.fillRect(0, size * 0.62, size, size * 0.38);

  // Diagonal dynamic motorsport slash stripes
  ctx.save();
  ctx.fillStyle = spec.primaryAccent;
  ctx.beginPath();
  ctx.moveTo(0, size * 0.54);
  ctx.lineTo(size * 0.62, size * 0.18);
  ctx.lineTo(size * 0.78, size * 0.18);
  ctx.lineTo(size * 0.16, size * 0.64);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = spec.secondaryAccent;
  ctx.beginPath();
  ctx.moveTo(0, size * 0.60);
  ctx.lineTo(size * 0.68, size * 0.21);
  ctx.lineTo(size * 0.75, size * 0.21);
  ctx.lineTo(size * 0.08, size * 0.65);
  ctx.closePath();
  ctx.fill();

  // Horizontal racing pinstripe
  ctx.fillStyle = spec.secondaryAccent;
  ctx.fillRect(0, size * 0.595, size, size * 0.028);
  ctx.restore();

  // Race number plate & bold race number (center door & hood/roof)
  const drawNumberPlate = (cx, cy, w, h, numText) => {
    ctx.save();
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#111926';
    ctx.lineWidth = 8;
    ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
    ctx.strokeRect(cx - w / 2, cy - h / 2, w, h);

    // Top rally header bar
    ctx.fillStyle = spec.secondaryAccent;
    ctx.fillRect(cx - w / 2, cy - h / 2, w, h * 0.24);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 22px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FROSTLINE RALLY', cx, cy - h * 0.38);

    ctx.fillStyle = '#0e1624';
    ctx.font = '900 132px system-ui, sans-serif';
    ctx.fillText(numText, cx, cy + h * 0.11);
    ctx.restore();
  };

  drawNumberPlate(size * 0.50, size * 0.44, 240, 210, spec.number);

  // Sponsor wordmarks along rocker panel
  ctx.fillStyle = '#f4f7fb';
  ctx.font = '900 44px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('NORDIC · APEX · STAGE 01', size * 0.5, size * 0.78);

  // Subtle dark panel seams
  ctx.strokeStyle = 'rgba(12, 18, 28, 0.34)';
  ctx.lineWidth = 4;
  ctx.strokeRect(24, 24, size - 48, size - 48);
  ctx.beginPath();
  ctx.moveTo(size * 0.32, 0);
  ctx.lineTo(size * 0.32, size);
  ctx.moveTo(size * 0.68, 0);
  ctx.lineTo(size * 0.68, size);
  ctx.moveTo(0, size * 0.62);
  ctx.lineTo(size, size * 0.62);
  ctx.stroke();

  return configureTexture(new THREE.CanvasTexture(c), { srgb: true });
}

function buildCarPanelPBR() {
  const size = 512;
  const height = new Float32Array(size * size);
  height.fill(0.55);

  const carveLine = (x0, y0, x1, y1, w = 2, depth = 0.25) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2;
    for (let s = 0; s <= steps; s++) {
      const t = steps > 0 ? s / steps : 0;
      const cx = Math.round(lerp(x0, x1, t));
      const cy = Math.round(lerp(y0, y1, t));
      for (let oy = -w; oy <= w; oy++) {
        for (let ox = -w; ox <= w; ox++) {
          const px = (cx + ox + size) % size;
          const py = (cy + oy + size) % size;
          height[py * size + px] = Math.min(height[py * size + px], 0.55 - depth);
        }
      }
    }
  };

  // Door & hood panel seam grooves + cooling louver slats
  carveLine(164, 0, 164, size - 1, 2, 0.35);
  carveLine(348, 0, 348, size - 1, 2, 0.35);
  carveLine(0, 318, size - 1, 318, 2, 0.30);
  for (let i = 0; i < 6; i++) {
    carveLine(210, 68 + i * 14, 302, 68 + i * 14, 2, 0.32);
  }

  const normCanvas = heightToSobelNormalCanvas(height, size, 4.5);

  const roughCanvas = makeCanvas(size, size);
  const rCtx = roughCanvas.getContext('2d');
  // Glossy painted upper body (0.22) vs satin lower rocker/trim (0.58)
  rCtx.fillStyle = 'rgb(56, 56, 56)';
  rCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = 'rgb(148, 148, 148)';
  rCtx.fillRect(0, Math.round(size * 0.84), size, Math.round(size * 0.16));
  // Matte panel seams
  rCtx.fillStyle = 'rgb(210, 210, 210)';
  rCtx.fillRect(162, 0, 4, size);
  rCtx.fillRect(346, 0, 4, size);

  return {
    normal: configureTexture(new THREE.CanvasTexture(normCanvas)),
    roughness: configureTexture(new THREE.CanvasTexture(roughCanvas)),
  };
}

// ============================================================================
// 6. Winter Rally Knobbly Tire Tread (256x256)
// ============================================================================
function buildTirePBR() {
  const size = 256;
  const height = new Float32Array(size * size);
  const albCanvas = makeCanvas(size, size);
  const albCtx = albCanvas.getContext('2d');
  const albImg = albCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Directional V-chevron rally winter snow blocks
      const symU = Math.abs(u - 0.5) * 2.0; // 0 at center, 1 at shoulder
      const vShift = (v * 14 + symU * 1.4) % 1;
      const centerGroove = Math.abs(u - 0.5) < 0.045 ? 1 : 0;
      const sideGroove = Math.abs(symU - 0.48) < 0.045 ? 1 : 0;
      const lug = (vShift > 0.24 && !centerGroove && !sideGroove) ? 1 : 0;

      // Tiny metallic ice studs near tire shoulders
      const stud = (lug && Math.abs(symU - 0.72) < 0.045 && Math.abs(vShift - 0.62) < 0.07) ? 1 : 0;
      // Packed snow caught in tread grooves
      const snowInGroove = !lug ? 0.55 : 0.0;

      const h = lug ? (stud ? 0.96 : 0.80) : 0.16;
      height[y * size + x] = h;

      const idx = (y * size + x) * 4;
      if (stud) {
        albImg.data[idx] = 196;
        albImg.data[idx + 1] = 204;
        albImg.data[idx + 2] = 214;
      } else {
        const rubber = lug ? 30 : 22;
        albImg.data[idx] = Math.round(lerp(rubber, 210, snowInGroove));
        albImg.data[idx + 1] = Math.round(lerp(rubber + 2, 222, snowInGroove));
        albImg.data[idx + 2] = Math.round(lerp(rubber + 6, 236, snowInGroove));
      }
      albImg.data[idx + 3] = 255;
    }
  }
  albCtx.putImageData(albImg, 0, 0);
  const normCanvas = heightToSobelNormalCanvas(height, size, 6.0);

  return {
    albedo: configureTexture(new THREE.CanvasTexture(albCanvas), { srgb: true, repeatX: 1, repeatY: 4 }),
    normal: configureTexture(new THREE.CanvasTexture(normCanvas), { repeatX: 1, repeatY: 4 }),
  };
}

// ============================================================================
// 7. Utility Sprites, Contact AO, Chevron Boards, Finish Gantry Banner
// ============================================================================
function buildParticleSprite() {
  const size = 128;
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size * 0.5, size * 0.5, 2, size * 0.5, size * 0.5, size * 0.48);
  g.addColorStop(0.0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.35, 'rgba(244,249,255,0.68)');
  g.addColorStop(0.72, 'rgba(220,235,250,0.22)');
  g.addColorStop(1.0, 'rgba(200,220,245,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return configureTexture(new THREE.CanvasTexture(c), { srgb: true, wrap: THREE.ClampToEdgeWrapping, aniso: 1 });
}

function buildContactAOTexture() {
  const size = 256;
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  const g = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.08, size * 0.5, size * 0.5, size * 0.49);
  g.addColorStop(0.0, 'rgba(5, 11, 22, 0.88)');
  g.addColorStop(0.55, 'rgba(8, 16, 30, 0.55)');
  g.addColorStop(0.84, 'rgba(10, 20, 36, 0.16)');
  g.addColorStop(1.0, 'rgba(10, 20, 36, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return configureTexture(new THREE.CanvasTexture(c), { srgb: true, wrap: THREE.ClampToEdgeWrapping, aniso: 1 });
}

function buildChevronTexture() {
  const w = 256;
  const h = 128;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#e0421b';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#f8fafc';
  for (let i = -1; i < 4; i++) {
    const ox = i * 86;
    ctx.beginPath();
    ctx.moveTo(ox, 0);
    ctx.lineTo(ox + 38, 0);
    ctx.lineTo(ox + 82, h * 0.5);
    ctx.lineTo(ox + 38, h);
    ctx.lineTo(ox, h);
    ctx.lineTo(ox + 44, h * 0.5);
    ctx.closePath();
    ctx.fill();
  }

  // Dark metal border
  ctx.strokeStyle = '#1b2432';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, w - 8, h - 8);
  return configureTexture(new THREE.CanvasTexture(c), { srgb: true, wrap: THREE.ClampToEdgeWrapping });
}

function buildGantryBannerTexture() {
  const w = 1024;
  const h = 256;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');

  // Deep alpine navy banner with crisp rally red/white accents
  ctx.fillStyle = '#0e192b';
  ctx.fillRect(0, 0, w, h);

  // Checkered edge columns (2 squares wide = 64px each side)
  const sq = 32;
  for (let row = 0; row < h / sq; row++) {
    for (let col = 0; col < 2; col++) {
      ctx.fillStyle = (row + col) % 2 === 0 ? '#f4f7fb' : '#141c28';
      ctx.fillRect(col * sq, row * sq, sq, sq);
      ctx.fillRect(w - (col + 1) * sq, row * sq, sq, sq);
    }
  }

  // Crimson top/bottom accent rails
  ctx.fillStyle = '#d92638';
  ctx.fillRect(72, 16, w - 144, 14);
  ctx.fillRect(72, h - 30, w - 144, 14);

  // Main title text with generous side margins
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 56px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('STAGE 01  •  FROSTLINE', w * 0.5, h * 0.44);

  ctx.fillStyle = '#f5a623';
  ctx.font = '800 24px ui-monospace, monospace';
  ctx.fillText('ALPINE SNOW RALLY  //  ELEV 1,840 M  //  2.8 KM', w * 0.5, h * 0.72);

  return configureTexture(new THREE.CanvasTexture(c), { srgb: true, wrap: THREE.ClampToEdgeWrapping });
}

// ============================================================================
// Dynamic Car Weathering / Snow & Grime Splatter Canvas
// ============================================================================
export function createDynamicDirtLayer() {
  const size = 512;
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  const tex = configureTexture(new THREE.CanvasTexture(c), { srgb: true, wrap: THREE.ClampToEdgeWrapping });
  const rand = createPRNG(5600);
  let level = 0;

  return {
    texture: tex,
    reset() {
      level = 0;
      ctx.clearRect(0, 0, size, size);
      tex.needsUpdate = true;
    },
    addSplatter(amount, surface) {
      if (level >= 1.0) return;
      level = Math.min(1.0, level + amount);
      const count = Math.max(1, Math.round(amount * 55));
      for (let i = 0; i < count; i++) {
        const x = rand() * size;
        // Concentrate splatters on lower rocker panels & wheel arches
        const y = size * (0.66 + rand() * 0.34);
        const rx = 3 + rand() * 14;
        const ry = 2 + rand() * 7;
        if (surface === 'GRAVEL') {
          ctx.fillStyle = `rgba(62, 54, 48, ${(0.12 + rand() * 0.22).toFixed(2)})`;
        } else if (surface === 'DRIFT') {
          ctx.fillStyle = `rgba(226, 236, 248, ${(0.18 + rand() * 0.26).toFixed(2)})`;
        } else {
          ctx.fillStyle = `rgba(176, 192, 210, ${(0.14 + rand() * 0.2).toFixed(2)})`;
        }
        ctx.beginPath();
        ctx.ellipse(x, y, rx, ry, (rand() - 0.5) * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
      tex.needsUpdate = true;
    },
  };
}

// ============================================================================
// Master Texture Library Builder
// ============================================================================
export function createTextureLibrary() {
  return {
    flatWhite: makeSolidTexture(242, 246, 252, true),
    flatSnow: makeSolidTexture(230, 238, 248, true),
    flatRoad: makeSolidTexture(196, 208, 222, true),
    flatIce: makeSolidTexture(110, 158, 194, true),
    flatRock: makeSolidTexture(104, 114, 128, true),
    flatRoughMatte: makeSolidTexture(230, 230, 230, false),
    flatRoughCar: makeSolidTexture(152, 152, 152, false),
    flatNormal: makeSolidTexture(128, 128, 255, false),
    flatAO: makeSolidTexture(255, 255, 255, false),

    snow: buildSnowPBR(),
    road: buildRoadPBR(),
    ice: buildIcePBR(),
    bark: buildBarkPBR(),
    rock: buildRockPBR(),
    carPanels: buildCarPanelPBR(),
    tire: buildTirePBR(),

    particleSprite: buildParticleSprite(),
    contactAO: buildContactAOTexture(),
    chevron: buildChevronTexture(),
    gantryBanner: buildGantryBannerTexture(),
  };
}
