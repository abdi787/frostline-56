import * as THREE from 'three';
import { clamp, lerp } from './core.js';

// ============================================================================
// FROSTLINE 56 — Pooled Particle FX Systems
// - Upgraded Mode (Stage 9 ON): Soft alpha-textured snow roostertails,
//   shimmering ice chips, gravel grit, exhaust backfire sparks & ambient
//   wind-blown alpine snowfall.
// - Baseline Mode (Stage 9 OFF): Chunky low-poly faceted white sphere puffs.
// ============================================================================

const MAX_SPRAY = 960;
const MAX_LOWPOLY_PUFFS = 150;
const SNOWFALL_COUNT = 1400;
const SNOW_BOX = 76;
const SNOW_HEIGHT = 36;

const _dummy = new THREE.Object3D();

export function createFXSystem(scene, textures) {
  // ==========================================================================
  // 1. Upgraded Billboard Spray Pool (Snow Plumes, Ice Chips, Sparks)
  // ==========================================================================
  const sprayPos = new Float32Array(MAX_SPRAY * 3);
  const sprayCol = new Float32Array(MAX_SPRAY * 3);
  const spraySize = new Float32Array(MAX_SPRAY);
  const sprayAlpha = new Float32Array(MAX_SPRAY);

  // Per-particle simulation arrays (zero-GC struct-of-arrays)
  const spVx = new Float32Array(MAX_SPRAY);
  const spVy = new Float32Array(MAX_SPRAY);
  const spVz = new Float32Array(MAX_SPRAY);
  const spAge = new Float32Array(MAX_SPRAY);
  const spLife = new Float32Array(MAX_SPRAY);
  const spStartSize = new Float32Array(MAX_SPRAY);
  const spEndSize = new Float32Array(MAX_SPRAY);
  const spGravity = new Float32Array(MAX_SPRAY);
  const spDrag = new Float32Array(MAX_SPRAY);
  const spMaxAlpha = new Float32Array(MAX_SPRAY);
  let spHead = 0;

  // Initialize dead offscreen
  for (let i = 0; i < MAX_SPRAY; i++) {
    spAge[i] = 99;
    spLife[i] = 1;
    sprayPos[i * 3 + 1] = -999;
    sprayAlpha[i] = 0;
    spraySize[i] = 0;
  }

  const sprayGeo = new THREE.BufferGeometry();
  const spPosAttr = new THREE.BufferAttribute(sprayPos, 3);
  const spColAttr = new THREE.BufferAttribute(sprayCol, 3);
  const spSizeAttr = new THREE.BufferAttribute(spraySize, 1);
  const spAlphaAttr = new THREE.BufferAttribute(sprayAlpha, 1);
  spPosAttr.setUsage(THREE.DynamicDrawUsage);
  spColAttr.setUsage(THREE.DynamicDrawUsage);
  spSizeAttr.setUsage(THREE.DynamicDrawUsage);
  spAlphaAttr.setUsage(THREE.DynamicDrawUsage);

  sprayGeo.setAttribute('position', spPosAttr);
  sprayGeo.setAttribute('aColor', spColAttr);
  sprayGeo.setAttribute('aSize', spSizeAttr);
  sprayGeo.setAttribute('aAlpha', spAlphaAttr);
  sprayGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 2000);

  const sprayMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      tSprite: { value: textures.particleSprite },
      uPixelScale: { value: 380.0 },
      uTint: { value: new THREE.Color(0xdce6f5) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      uniform float uPixelScale;
      varying vec3 vColor;
      varying float vAlpha;

      void main() {
        vColor = aColor;
        vAlpha = aAlpha;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        float dist = max(-mvPosition.z, 1.0);
        gl_PointSize = clamp(aSize * (uPixelScale / dist), 1.0, 128.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      precision mediump float;
      uniform sampler2D tSprite;
      uniform vec3 uTint;
      varying vec3 vColor;
      varying float vAlpha;

      void main() {
        if (vAlpha <= 0.004) discard;
        vec4 tex = texture2D(tSprite, gl_PointCoord);
        float a = tex.a * vAlpha;
        if (a <= 0.004) discard;
        gl_FragColor = vec4(vColor * uTint * tex.rgb, a);
      }
    `,
  });

  const sprayPoints = new THREE.Points(sprayGeo, sprayMat);
  sprayPoints.frustumCulled = false;
  sprayPoints.renderOrder = 5;
  scene.add(sprayPoints);

  // ==========================================================================
  // 2. Baseline Low-Poly Chunky Sphere Puff Pool (Stage 9 OFF)
  // ==========================================================================
  const lpGeo = new THREE.IcosahedronGeometry(0.42, 0);
  const lpMat = new THREE.MeshStandardMaterial({
    color: 0xf0f4fa,
    roughness: 0.92,
    flatShading: true,
  });
  const lpMesh = new THREE.InstancedMesh(lpGeo, lpMat, MAX_LOWPOLY_PUFFS);
  lpMesh.frustumCulled = false;

  const lpPx = new Float32Array(MAX_LOWPOLY_PUFFS);
  const lpPy = new Float32Array(MAX_LOWPOLY_PUFFS);
  const lpPz = new Float32Array(MAX_LOWPOLY_PUFFS);
  const lpVx = new Float32Array(MAX_LOWPOLY_PUFFS);
  const lpVy = new Float32Array(MAX_LOWPOLY_PUFFS);
  const lpVz = new Float32Array(MAX_LOWPOLY_PUFFS);
  const lpAge = new Float32Array(MAX_LOWPOLY_PUFFS);
  const lpLife = new Float32Array(MAX_LOWPOLY_PUFFS);
  let lpHead = 0;

  for (let i = 0; i < MAX_LOWPOLY_PUFFS; i++) {
    lpAge[i] = 99;
    lpLife[i] = 1;
    _dummy.position.set(0, -999, 0);
    _dummy.scale.set(0.0001, 0.0001, 0.0001);
    _dummy.updateMatrix();
    lpMesh.setMatrixAt(i, _dummy.matrix);
  }
  lpMesh.instanceMatrix.needsUpdate = true;
  scene.add(lpMesh);

  // ==========================================================================
  // 3. Ambient Wind-Blown Alpine Snowfall (Camera-wrapped 3D volume)
  // ==========================================================================
  const snowPos = new Float32Array(SNOWFALL_COUNT * 3);
  const snowSeed = new Float32Array(SNOWFALL_COUNT * 3);
  for (let i = 0; i < SNOWFALL_COUNT; i++) {
    snowPos[i * 3] = (Math.random() - 0.5) * SNOW_BOX;
    snowPos[i * 3 + 1] = Math.random() * SNOW_HEIGHT;
    snowPos[i * 3 + 2] = (Math.random() - 0.5) * SNOW_BOX;
    snowSeed[i * 3] = 0.65 + Math.random() * 0.9; // fall speed
    snowSeed[i * 3 + 1] = Math.random() * Math.PI * 2; // sway phase
    snowSeed[i * 3 + 2] = 0.25 + Math.random() * 0.45; // flake size
  }
  const snowGeo = new THREE.BufferGeometry();
  const snowPosAttr = new THREE.BufferAttribute(snowPos, 3);
  snowPosAttr.setUsage(THREE.DynamicDrawUsage);
  snowGeo.setAttribute('position', snowPosAttr);
  snowGeo.setAttribute('aSeed', new THREE.BufferAttribute(snowSeed, 3));
  snowGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 2000);

  const snowMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      tSprite: { value: textures.particleSprite },
      uColor: { value: new THREE.Color(0xdce8fa) },
      uOpacity: { value: 0.68 },
      uPixelScale: { value: 185.0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      uniform float uPixelScale;
      varying float vFade;
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        float dist = max(-mvPosition.z, 1.0);
        gl_PointSize = clamp(aSeed.z * (uPixelScale / dist), 1.5, 11.0);
        vFade = smoothstep(42.0, 12.0, dist) * smoothstep(1.2, 4.5, dist);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      precision mediump float;
      uniform sampler2D tSprite;
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vFade;
      void main() {
        vec4 t = texture2D(tSprite, gl_PointCoord);
        float a = t.a * uOpacity * vFade;
        if (a <= 0.01) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });

  const snowfallPoints = new THREE.Points(snowGeo, snowMat);
  snowfallPoints.frustumCulled = false;
  snowfallPoints.renderOrder = 6;
  scene.add(snowfallPoints);

  let upgradedMode = true;
  let emitAccum = 0;

  function spawnSpray(x, y, z, vx, vy, vz, r, g, b, startSize, endSize, life, gravity, drag, maxAlpha) {
    const i = spHead;
    spHead = (spHead + 1) % MAX_SPRAY;
    sprayPos[i * 3] = x;
    sprayPos[i * 3 + 1] = y;
    sprayPos[i * 3 + 2] = z;
    sprayCol[i * 3] = r;
    sprayCol[i * 3 + 1] = g;
    sprayCol[i * 3 + 2] = b;
    spVx[i] = vx;
    spVy[i] = vy;
    spVz[i] = vz;
    spAge[i] = 0;
    spLife[i] = life;
    spStartSize[i] = startSize;
    spEndSize[i] = endSize;
    spGravity[i] = gravity;
    spDrag[i] = drag;
    spMaxAlpha[i] = maxAlpha;
    spraySize[i] = startSize;
    sprayAlpha[i] = maxAlpha;
  }

  function spawnLowPolyPuff(x, y, z, vx, vy, vz, life) {
    const i = lpHead;
    lpHead = (lpHead + 1) % MAX_LOWPOLY_PUFFS;
    lpPx[i] = x;
    lpPy[i] = y;
    lpPz[i] = z;
    lpVx[i] = vx;
    lpVy[i] = vy;
    lpVz[i] = vz;
    lpAge[i] = 0;
    lpLife[i] = life;
  }

  function emitFromCars(cars, dt) {
    emitAccum += dt;
    const emitNow = emitAccum >= 0.022;
    if (emitNow) emitAccum = 0;

    for (let c = 0; c < cars.length; c++) {
      const car = cars[c];
      if (!car.active) continue;

      const cosY = Math.cos(car.yaw);
      const sinY = Math.sin(car.yaw);
      const speed = car.speed;

      // Exhaust backfire glowing sparks burst
      if (car.events.backfire && upgradedMode) {
        for (let side = -1; side <= 1; side += 2) {
          const ex = car.pos.x + (side * 0.36) * cosY - 2.2 * sinY;
          const ey = car.pos.y + 0.38;
          const ez = car.pos.z - (side * 0.36) * sinY - 2.2 * cosY;
          for (let k = 0; k < 7; k++) {
            const spread = 2.5;
            spawnSpray(
              ex, ey, ez,
              car.vel.x * 0.45 - sinY * (7 + Math.random() * 6) + (Math.random() - 0.5) * spread,
              1.0 + Math.random() * 2.2,
              car.vel.z * 0.45 - cosY * (7 + Math.random() * 6) + (Math.random() - 0.5) * spread,
              2.8, 1.15, 0.28,
              0.22, 0.06, 0.28 + Math.random() * 0.16, 9.5, 1.2, 0.95
            );
          }
        }
      }

      // Landing snow explosion puff
      if (car.events.landImpact > 0.2) {
        const count = upgradedMode ? 18 : 6;
        for (let k = 0; k < count; k++) {
          const ang = (k / count) * Math.PI * 2;
          const spd = 3.5 + Math.random() * 4.5 * car.events.landImpact;
          if (upgradedMode) {
            spawnSpray(
              car.pos.x + Math.cos(ang) * 1.1,
              car.pos.y + 0.22,
              car.pos.z + Math.sin(ang) * 1.4,
              car.vel.x * 0.35 + Math.cos(ang) * spd,
              1.6 + Math.random() * 2.2,
              car.vel.z * 0.35 + Math.sin(ang) * spd,
              0.92, 0.96, 1.0,
              0.85, 3.1, 0.72, 3.6, 2.5, 0.62
            );
          } else {
            spawnLowPolyPuff(
              car.pos.x + Math.cos(ang) * 1.0,
              car.pos.y + 0.35,
              car.pos.z + Math.sin(ang) * 1.0,
              Math.cos(ang) * spd, 2.0, Math.sin(ang) * spd, 0.55
            );
          }
        }
      }

      if (!emitNow || car.airborne || speed < 4.5) continue;

      const slipFactor = clamp(Math.abs(car.slipAngle) * 2.4 + car.handbrake * 0.8 + (car.surface === 'DRIFT' ? 0.95 : 0), 0.15, 1.6);
      const speedNorm = clamp(speed / 38, 0.15, 1.2);
      const isPlayer = car.spec.isPlayer;

      // Emit from rear wheels (plus fronts during heavy drift/deep snow)
      const wheelIndices = (slipFactor > 0.65 && isPlayer) ? [0, 1, 2, 3] : [2, 3];
      for (let wi = 0; wi < wheelIndices.length; wi++) {
        const w = car.rig.wheels[wheelIndices[wi]].def;
        const wx = car.pos.x + w.x * cosY + w.z * sinY;
        const wy = car.pos.y + 0.22;
        const wz = car.pos.z - w.x * sinY + w.z * cosY;

        // Backward + upward tire roostertail velocity
        const kickBack = (3.5 + speed * 0.18) * (0.7 + Math.random() * 0.5);
        const vx = car.vel.x * 0.32 - sinY * kickBack + (Math.random() - 0.5) * 2.8 * slipFactor;
        const vy = (1.4 + speedNorm * 2.4 + slipFactor * 1.5) * (0.65 + Math.random() * 0.55);
        const vz = car.vel.z * 0.32 - cosY * kickBack + (Math.random() - 0.5) * 2.8 * slipFactor;

        if (!upgradedMode) {
          if (Math.random() < (isPlayer ? 0.65 : 0.35)) {
            spawnLowPolyPuff(wx, wy + 0.15, wz, vx * 0.45, vy * 0.65, vz * 0.45, 0.48 + Math.random() * 0.25);
          }
          continue;
        }

        const count = isPlayer ? (car.surface === 'DRIFT' ? 3 : 2) : 1;
        for (let p = 0; p < count; p++) {
          if (car.surface === 'ICE') {
            // Shimmering icy crystal chips + cold vapor mist
            const isChip = Math.random() < 0.52;
            spawnSpray(
              wx, wy, wz,
              vx * (isChip ? 1.25 : 0.7),
              vy * (isChip ? 1.15 : 0.65),
              vz * (isChip ? 1.25 : 0.7),
              isChip ? 0.78 : 0.86,
              isChip ? 0.94 : 0.95,
              1.05,
              isChip ? 0.16 : 0.65,
              isChip ? 0.10 : 2.15,
              isChip ? 0.42 : 0.68,
              isChip ? 14.5 : 2.2,
              isChip ? 0.6 : 2.4,
              isChip ? 0.88 : 0.34
            );
          } else if (car.surface === 'GRAVEL') {
            // Dark gritty frozen gravel chunks + powdery snow mix
            const isGrit = Math.random() < 0.6;
            spawnSpray(
              wx, wy, wz,
              vx * 1.1, vy * 1.15, vz * 1.1,
              isGrit ? 0.34 : 0.85,
              isGrit ? 0.29 : 0.89,
              isGrit ? 0.25 : 0.95,
              isGrit ? 0.22 : 0.7,
              isGrit ? 0.14 : 2.4,
              isGrit ? 0.52 : 0.75,
              isGrit ? 16.0 : 3.2,
              isGrit ? 0.5 : 2.2,
              isGrit ? 0.9 : 0.48
            );
          } else {
            // Billowing alpine snow roostertails (extra massive in deep DRIFT)
            const driftMult = car.surface === 'DRIFT' ? 1.48 : 1.0;
            spawnSpray(
              wx + (Math.random() - 0.5) * 0.35,
              wy,
              wz + (Math.random() - 0.5) * 0.35,
              vx * driftMult,
              vy * driftMult,
              vz * driftMult,
              0.92, 0.96, 1.02,
              0.58 * driftMult,
              (2.35 + slipFactor * 0.9) * driftMult,
              0.68 + Math.random() * 0.42,
              3.2,
              2.25,
              clamp(0.36 + slipFactor * 0.22, 0.34, 0.68)
            );
          }
        }
      }
    }
  }

  function update(dt, elapsedTime, cars, cameraPos, mood, viewportHeight) {
    emitFromCars(cars, dt);

    sprayMat.uniforms.uPixelScale.value = viewportHeight * 0.52;
    sprayMat.uniforms.uTint.value.copy(mood.snowTint);
    snowMat.uniforms.uPixelScale.value = viewportHeight * 0.26;
    snowMat.uniforms.uColor.value.copy(mood.snowTint);
    snowMat.uniforms.uOpacity.value = mood.id === 'midnight' ? 0.85 : 0.62;

    // 1. Update upgraded billboard spray pool
    if (upgradedMode) {
      const windX = mood.id === 'midnight' ? 4.8 : 1.6;
      const windZ = mood.id === 'midnight' ? 2.4 : 0.8;

      for (let i = 0; i < MAX_SPRAY; i++) {
        if (spAge[i] >= spLife[i]) continue;
        spAge[i] += dt;
        const lifeT = spAge[i] / spLife[i];
        if (lifeT >= 1.0) {
          sprayAlpha[i] = 0;
          sprayPos[i * 3 + 1] = -999;
          continue;
        }

        const dampF = Math.exp(-spDrag[i] * dt);
        spVx[i] = spVx[i] * dampF + windX * 0.14 * dt;
        spVy[i] = (spVy[i] - spGravity[i] * dt) * (1.0 - spDrag[i] * 0.2 * dt);
        spVz[i] = spVz[i] * dampF + windZ * 0.14 * dt;

        sprayPos[i * 3] += spVx[i] * dt;
        sprayPos[i * 3 + 1] += spVy[i] * dt;
        sprayPos[i * 3 + 2] += spVz[i] * dt;

        spraySize[i] = lerp(spStartSize[i], spEndSize[i], Math.pow(lifeT, 0.72));
        const fadeIn = Math.min(lifeT * 7.0, 1.0);
        const fadeOut = Math.pow(1.0 - lifeT, 1.55);
        sprayAlpha[i] = spMaxAlpha[i] * fadeIn * fadeOut;
      }

      spPosAttr.needsUpdate = true;
      spColAttr.needsUpdate = true;
      spSizeAttr.needsUpdate = true;
      spAlphaAttr.needsUpdate = true;

      // 2. Update ambient camera-wrapped snowfall
      const cx = cameraPos.x;
      const cy = cameraPos.y;
      const cz = cameraPos.z;
      const halfBox = SNOW_BOX * 0.5;
      const windMul = mood.id === 'midnight' ? 2.3 : 1.0;

      for (let i = 0; i < SNOWFALL_COUNT; i++) {
        const i3 = i * 3;
        const fallSpd = snowSeed[i3];
        const phase = snowSeed[i3 + 1];

        let sx = snowPos[i3] + (3.2 * windMul + Math.sin(elapsedTime * 1.4 + phase) * 1.1) * dt;
        let sy = snowPos[i3 + 1] - (3.6 * fallSpd * (mood.id === 'midnight' ? 1.45 : 1.0)) * dt;
        let sz = snowPos[i3 + 2] + (1.8 * windMul + Math.cos(elapsedTime * 1.1 + phase) * 0.9) * dt;

        // Seamless toroidal wrap around active camera
        if (sx < cx - halfBox) sx += SNOW_BOX;
        else if (sx > cx + halfBox) sx -= SNOW_BOX;
        if (sz < cz - halfBox) sz += SNOW_BOX;
        else if (sz > cz + halfBox) sz -= SNOW_BOX;
        if (sy < cy - 10) sy += SNOW_HEIGHT;
        else if (sy > cy + SNOW_HEIGHT - 10) sy -= SNOW_HEIGHT;

        snowPos[i3] = sx;
        snowPos[i3 + 1] = sy;
        snowPos[i3 + 2] = sz;
      }
      snowPosAttr.needsUpdate = true;
    } else {
      // 3. Update baseline chunky low-poly puff spheres
      for (let i = 0; i < MAX_LOWPOLY_PUFFS; i++) {
        if (lpAge[i] >= lpLife[i]) continue;
        lpAge[i] += dt;
        const t = lpAge[i] / lpLife[i];
        if (t >= 1.0) {
          _dummy.position.set(0, -999, 0);
          _dummy.scale.set(0.0001, 0.0001, 0.0001);
          _dummy.updateMatrix();
          lpMesh.setMatrixAt(i, _dummy.matrix);
          continue;
        }
        lpVy[i] -= 3.8 * dt;
        lpPx[i] += lpVx[i] * dt;
        lpPy[i] += lpVy[i] * dt;
        lpPz[i] += lpVz[i] * dt;

        const s = lerp(0.55, 1.65, t) * (1.0 - t * 0.72);
        _dummy.position.set(lpPx[i], lpPy[i], lpPz[i]);
        _dummy.rotation.set(t * 2.0, t * 2.4, 0);
        _dummy.scale.set(s, s, s);
        _dummy.updateMatrix();
        lpMesh.setMatrixAt(i, _dummy.matrix);
      }
      lpMesh.instanceMatrix.needsUpdate = true;
    }
  }

  function applyPipelineStage(particlesOn) {
    upgradedMode = particlesOn;
    sprayPoints.visible = particlesOn;
    snowfallPoints.visible = particlesOn;
    lpMesh.visible = !particlesOn;
  }

  function reset() {
    for (let i = 0; i < MAX_SPRAY; i++) {
      spAge[i] = 99;
      sprayAlpha[i] = 0;
      sprayPos[i * 3 + 1] = -999;
    }
    spPosAttr.needsUpdate = true;
    spAlphaAttr.needsUpdate = true;

    for (let i = 0; i < MAX_LOWPOLY_PUFFS; i++) {
      lpAge[i] = 99;
      _dummy.position.set(0, -999, 0);
      _dummy.scale.set(0.0001, 0.0001, 0.0001);
      _dummy.updateMatrix();
      lpMesh.setMatrixAt(i, _dummy.matrix);
    }
    lpMesh.instanceMatrix.needsUpdate = true;
  }

  return {
    update,
    applyPipelineStage,
    reset,
    sprayPoints,
    snowfallPoints,
    lpMesh,
  };
}
