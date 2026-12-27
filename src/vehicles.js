import * as THREE from 'three';
import {
  CAR_ROSTER,
  SURFACE_SPECS,
  clamp,
  damp,
  lerp,
  wrapAngle,
} from './core.js';
import { createCarLiveryTexture, createDynamicDirtLayer } from './textures.js';
import { createVolumetricBeamMaterial } from './shaders.js';

// ============================================================================
// FROSTLINE 56 — Procedural Group B / WRC Rally Vehicles, Arcade-Sim Physics,
// Pooled Skid-Mark Ribbons & 3 Intelligent AI Rally Opponents (#12, #27, #41)
// Coordinate convention: +Z = Nose/Front, -Z = Tail/Rear, +X = Left, +Y = Up
// ============================================================================

const WHEEL_RADIUS = 0.36;
const WHEEL_WIDTH = 0.28;
const WHEEL_OFFSETS = [
  { name: 'FL', x: 0.86, y: WHEEL_RADIUS, z: 1.32, isFront: true, side: 1 },
  { name: 'FR', x: -0.86, y: WHEEL_RADIUS, z: 1.32, isFront: true, side: -1 },
  { name: 'RL', x: 0.86, y: WHEEL_RADIUS, z: -1.28, isFront: false, side: 1 },
  { name: 'RR', x: -0.86, y: WHEEL_RADIUS, z: -1.28, isFront: false, side: -1 },
];

const GEAR_MAX_SPEEDS = [0, 14.5, 22.5, 31.0, 39.5, 47.0, 56.5];

// Pre-allocated scratch objects for zero-GC physics updates
const _surfScratch = {};
const _wheelSurf = {};
const _splineTarget = {};
const _splineCurv = {};
const _upVec = new THREE.Vector3(0, 1, 0);
const _surfNormal = new THREE.Vector3(0, 1, 0);
const _carForward = new THREE.Vector3();
const _carRight = new THREE.Vector3();
const _carUp = new THREE.Vector3();
const _rotMat = new THREE.Matrix4();
const _targetQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _pitchRollEuler = new THREE.Euler(0, 0, 0, 'YXZ');

// ============================================================================
// Pooled Dynamic Tire Skid-Mark Ribbon System (Single Draw Call)
// ============================================================================
export class SkidMarkPool {
  constructor(scene, maxQuads = 1200) {
    this.maxQuads = maxQuads;
    this.head = 0;

    const vertCount = maxQuads * 4;
    const idxCount = maxQuads * 6;
    this.positions = new Float32Array(vertCount * 3);
    this.colors = new Float32Array(vertCount * 4);
    const indices = new Uint32Array(idxCount);

    for (let i = 0; i < maxQuads; i++) {
      const v = i * 4;
      const t = i * 6;
      indices[t] = v;
      indices[t + 1] = v + 1;
      indices[t + 2] = v + 2;
      indices[t + 3] = v + 1;
      indices[t + 4] = v + 3;
      indices[t + 5] = v + 2;
    }

    this.geometry = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.colors, 4);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('color', this.colAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1200);

    this.material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    scene.add(this.mesh);
  }

  addSegment(ax, ay, az, bx, by, bz, rx, rz, width, r, g, b, alpha) {
    const q = this.head;
    this.head = (this.head + 1) % this.maxQuads;
    const hw = width * 0.5;
    const ox = rx * hw;
    const oz = rz * hw;

    const pBase = q * 12;
    // v0: A-left, v1: A-right, v2: B-left, v3: B-right
    this.positions[pBase] = ax - ox;
    this.positions[pBase + 1] = ay + 0.045;
    this.positions[pBase + 2] = az - oz;

    this.positions[pBase + 3] = ax + ox;
    this.positions[pBase + 4] = ay + 0.045;
    this.positions[pBase + 5] = az + oz;

    this.positions[pBase + 6] = bx - ox;
    this.positions[pBase + 7] = by + 0.045;
    this.positions[pBase + 8] = bz - oz;

    this.positions[pBase + 9] = bx + ox;
    this.positions[pBase + 10] = by + 0.045;
    this.positions[pBase + 11] = bz + oz;

    const cBase = q * 16;
    for (let k = 0; k < 4; k++) {
      this.colors[cBase + k * 4] = r;
      this.colors[cBase + k * 4 + 1] = g;
      this.colors[cBase + k * 4 + 2] = b;
      this.colors[cBase + k * 4 + 3] = alpha;
    }

    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
  }

  clear() {
    this.positions.fill(0);
    this.colors.fill(0);
    this.head = 0;
    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
  }
}

// ============================================================================
// Detailed Procedural Group B / WRC Hatchback Rally Car Mesh Builder
// ============================================================================
function buildRallyCarMesh(spec, textures, isPlayer) {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const liveryTex = createCarLiveryTexture(spec);
  const dirtLayer = createDynamicDirtLayer();

  // Primary clearcoat rally body material
  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: liveryTex,
    normalMap: textures.carPanels.normal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: textures.carPanels.roughness,
    roughness: 0.42,
    metalness: 0.24,
    clearcoat: 0.92,
    clearcoatRoughness: 0.14,
  });

  const accentPrimaryMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(spec.primaryAccent),
    roughness: 0.28,
    metalness: 0.22,
    clearcoat: 0.85,
    clearcoatRoughness: 0.16,
  });

  const accentSecondaryMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(spec.secondaryAccent),
    roughness: 0.30,
    metalness: 0.18,
    clearcoat: 0.82,
    clearcoatRoughness: 0.18,
  });

  const darkTrimMat = new THREE.MeshStandardMaterial({
    color: 0x161c26,
    roughness: 0.72,
    metalness: 0.18,
  });

  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xdbe3ee,
    roughness: 0.18,
    metalness: 0.88,
  });

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0b1524,
    roughness: 0.06,
    metalness: 0.1,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    transparent: true,
    opacity: 0.86,
  });

  // 1. Sculpted Main Lower Body Silhouette (ExtrudeGeometry along X, nose = +Z, tail = -Z)
  const hullShape = new THREE.Shape();
  hullShape.moveTo(-2.06, 0.36);  // Rear diffuser bottom
  hullShape.lineTo(2.08, 0.34);   // Front chin splitter
  hullShape.lineTo(2.14, 0.56);   // Front bumper face
  hullShape.lineTo(1.96, 0.84);   // Wedge nose top
  hullShape.lineTo(0.86, 0.98);   // Base of windshield
  hullShape.lineTo(-1.82, 1.00);  // Rear beltline
  hullShape.lineTo(-2.08, 0.88);  // Rear hatch upper bumper
  hullShape.lineTo(-2.12, 0.52);  // Rear bumper face
  hullShape.closePath();

  const hullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 1.72,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.07,
    bevelSegments: 2,
  });
  // Map Shape (X_shape=Z_car, Y_shape=Y_car, Z_extrude=X_car) into car space:
  // Rotate around Y by -PI/2 so X_shape -> +Z_car, Z_extrude -> -X_car, then center X!
  hullGeo.translate(0, 0, -0.86);
  hullGeo.rotateY(-Math.PI / 2);

  // Clean planar/box UV projection for crisp rally livery mapping
  const hPos = hullGeo.attributes.position;
  const hNorm = hullGeo.attributes.normal;
  const hUv = hullGeo.attributes.uv;
  for (let i = 0; i < hPos.count; i++) {
    const px = hPos.getX(i);
    const py = hPos.getY(i);
    const pz = hPos.getZ(i);
    const rawNx = hNorm.getX(i);
    const rawNz = hNorm.getZ(i);
    const nx = Math.abs(rawNx);
    const ny = Math.abs(hNorm.getY(i));
    const vSide = clamp((py - 0.30) / 0.74, 0.02, 0.98);
    if (ny > 0.65) {
      // Top hood / roof UV (nose at top of canvas v=1)
      hUv.setXY(i, clamp(1.0 - (px + 0.96) / 1.92, 0.02, 0.98), clamp((pz + 2.15) / 4.3, 0.02, 0.98));
    } else if (nx > 0.5) {
      // Side doors & flanks UV (right-side-up, left-to-right readable on both +X and -X doors)
      const uRaw = clamp((pz + 2.15) / 4.3, 0.02, 0.98);
      hUv.setXY(i, rawNx > 0 ? 1.0 - uRaw : uRaw, vSide);
    } else {
      // Front/rear fascia UV (upright & unmirrored from behind)
      const uRaw = clamp((px + 0.96) / 1.92, 0.02, 0.98);
      hUv.setXY(i, rawNz < 0 ? 1.0 - uRaw : uRaw, vSide);
    }
  }
  hullGeo.computeVertexNormals();

  const hullMesh = new THREE.Mesh(hullGeo, bodyMat);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  bodyGroup.add(hullMesh);

  // Dynamic snow/grime splatter weathering overlay around lower rocker panels
  const dirtMat = new THREE.MeshStandardMaterial({
    map: dirtLayer.texture,
    transparent: true,
    opacity: 0.92,
    roughness: 0.92,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const dirtMesh = new THREE.Mesh(hullGeo, dirtMat);
  dirtMesh.scale.set(1.006, 1.004, 1.005);
  bodyGroup.add(dirtMesh);

  // 2. Sculpted Hatchback Cabin Greenhouse + Visible Roll-Cage + Pillars + Wipers
  const cabShape = new THREE.Shape();
  cabShape.moveTo(-1.72, 0.94);  // Rear hatch base
  cabShape.lineTo(0.86, 0.92);   // Windshield base
  cabShape.lineTo(0.26, 1.46);   // Windshield top
  cabShape.lineTo(-1.16, 1.46);  // Roof trailing edge
  cabShape.closePath();

  const cabGeo = new THREE.ExtrudeGeometry(cabShape, {
    depth: 1.38,
    bevelEnabled: true,
    bevelThickness: 0.07,
    bevelSize: 0.05,
    bevelSegments: 2,
  });
  cabGeo.translate(0, 0, -0.69);
  cabGeo.rotateY(-Math.PI / 2);
  const cabGlassMesh = new THREE.Mesh(cabGeo, glassMat);
  cabGlassMesh.castShadow = true;
  bodyGroup.add(cabGlassMesh);

  // Roof cap painted in livery primary color + roof air scoop + whip antenna
  const roofCap = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.08, 1.46), bodyMat);
  roofCap.position.set(0, 1.48, -0.45);
  roofCap.castShadow = true;
  bodyGroup.add(roofCap);

  const roofScoop = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.48), accentPrimaryMat);
  roofScoop.position.set(0, 1.56, -0.05);
  roofScoop.castShadow = true;
  bodyGroup.add(roofScoop);

  const scoopMouth = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.09, 0.06), darkTrimMat);
  scoopMouth.position.set(0, 1.56, 0.19);
  bodyGroup.add(scoopMouth);

  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.014, 0.56, 5), darkTrimMat);
  antenna.position.set(0.0, 1.78, -0.96);
  antenna.rotation.x = -0.32;
  bodyGroup.add(antenna);

  // Visible Interior Tubular Roll-Cage Bars behind glass
  const cageMat = new THREE.MeshStandardMaterial({ color: 0xf4f6f9, roughness: 0.4, metalness: 0.4 });
  const cageTubeGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.62, 6);
  for (const sx of [-0.56, 0.56]) {
    const frontBar = new THREE.Mesh(cageTubeGeo, cageMat);
    frontBar.position.set(sx, 1.22, 0.45);
    frontBar.rotation.x = 0.62;
    bodyGroup.add(frontBar);

    const rearBar = new THREE.Mesh(cageTubeGeo, cageMat);
    rearBar.position.set(sx, 1.22, -0.92);
    rearBar.rotation.x = -0.52;
    bodyGroup.add(rearBar);
  }
  const crossBar = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 1.16, 6), cageMat);
  crossBar.rotation.z = Math.PI / 2;
  crossBar.position.set(0, 1.38, -0.55);
  bodyGroup.add(crossBar);

  // Dual Windshield Wipers
  for (const wx of [-0.28, 0.28]) {
    const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.022, 0.028), darkTrimMat);
    wiper.position.set(wx, 1.01, 0.84);
    wiper.rotation.set(0.6, 0.12, 0.16);
    bodyGroup.add(wiper);
  }

  // 3. Flared Widebody Box-Fender Wheel Arches (4 Corners)
  const archGeo = new THREE.BoxGeometry(0.28, 0.44, 0.98);
  for (const w of WHEEL_OFFSETS) {
    const arch = new THREE.Mesh(archGeo, accentPrimaryMat);
    arch.position.set(w.side * 0.91, 0.64, w.z);
    arch.castShadow = true;
    arch.receiveShadow = true;
    bodyGroup.add(arch);

    // Dark recessed wheel well liner
    const well = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.34, 12, 1, false, 0, Math.PI), darkTrimMat);
    well.rotation.z = Math.PI / 2;
    well.rotation.x = Math.PI / 2;
    well.position.set(w.side * 0.80, 0.44, w.z);
    bodyGroup.add(well);
  }

  // 4. Hood Bulge & Air Intake Scoop + Side Mirrors
  const hoodScoop = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.11, 0.62), accentPrimaryMat);
  hoodScoop.position.set(0, 0.96, 1.34);
  hoodScoop.rotation.x = 0.11;
  hoodScoop.castShadow = true;
  bodyGroup.add(hoodScoop);

  const hoodVent = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.06, 0.10), darkTrimMat);
  hoodVent.position.set(0, 0.99, 1.63);
  bodyGroup.add(hoodVent);

  for (const side of [-1, 1]) {
    const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, 0.07), darkTrimMat);
    stalk.position.set(side * 0.86, 1.04, 0.56);
    bodyGroup.add(stalk);

    const mirrorCap = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.10, 0.14), accentSecondaryMat);
    mirrorCap.position.set(side * 0.96, 1.07, 0.54);
    mirrorCap.castShadow = true;
    bodyGroup.add(mirrorCap);
  }

  // 5. Wide Multi-Plane WRC Rear Wing Spoiler
  const wingGroup = new THREE.Group();
  wingGroup.position.set(0, 1.48, -1.78);
  const wingMain = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.07, 0.34), accentPrimaryMat);
  wingMain.rotation.x = 0.14;
  wingMain.castShadow = true;
  wingGroup.add(wingMain);

  const wingFlap = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.05, 0.16), accentSecondaryMat);
  wingFlap.position.set(0, 0.11, -0.10);
  wingFlap.rotation.x = 0.28;
  wingFlap.castShadow = true;
  wingGroup.add(wingFlap);

  for (const side of [-1, 1]) {
    const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.34, 0.46), accentPrimaryMat);
    endplate.position.set(side * 0.89, 0.02, -0.02);
    endplate.castShadow = true;
    wingGroup.add(endplate);

    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.44, 0.18), darkTrimMat);
    strut.position.set(side * 0.52, -0.22, 0.08);
    strut.rotation.x = 0.25;
    wingGroup.add(strut);
  }
  bodyGroup.add(wingGroup);

  // 6. Front Splitter, Grille, Swept Headlights & 4-Lens Rally Spotlight Pod
  const frontGrille = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.24, 0.08), darkTrimMat);
  frontGrille.position.set(0, 0.56, 2.13);
  bodyGroup.add(frontGrille);

  const frontLip = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.08, 0.24), darkTrimMat);
  frontLip.position.set(0, 0.32, 2.08);
  bodyGroup.add(frontLip);

  const towHook = new THREE.Mesh(new THREE.TorusGeometry(0.065, 0.018, 6, 12), accentSecondaryMat);
  towHook.position.set(-0.56, 0.39, 2.17);
  bodyGroup.add(towHook);

  const headLampMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.6, 2.05, 1.35),
    toneMapped: false,
  });
  for (const side of [-1, 1]) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.13, 0.08), headLampMat);
    lamp.position.set(side * 0.66, 0.72, 2.10);
    lamp.rotation.y = side * 0.18;
    bodyGroup.add(lamp);
  }

  // Iconic 4-lens rally spotlight pod mounted on front nose
  const podHousing = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.19, 0.18), darkTrimMat);
  podHousing.position.set(0, 0.80, 2.06);
  podHousing.castShadow = true;
  bodyGroup.add(podHousing);

  const spotLensGeo = new THREE.CylinderGeometry(0.085, 0.085, 0.05, 12);
  spotLensGeo.rotateX(Math.PI / 2);
  for (const ox of [-0.34, -0.115, 0.115, 0.34]) {
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.098, 0.098, 0.07, 12), darkTrimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.set(ox, 0.81, 2.14);
    bodyGroup.add(rim);

    const lens = new THREE.Mesh(spotLensGeo, headLampMat);
    lens.position.set(ox, 0.81, 2.165);
    bodyGroup.add(lens);
  }

  // 7. Volumetric Headlight Mist Cones (Stage 10)
  const beamGroup = new THREE.Group();
  const beamMat = createVolumetricBeamMaterial(0xffcf88);
  const beamLen = isPlayer ? 36.0 : 20.0;
  const beamGeo = new THREE.CylinderGeometry(0.24, isPlayer ? 4.4 : 2.6, beamLen, 18, 1, true);
  // Orient cylinder so narrow apex (top, uv.y=1) is at origin and beam projects along +Z
  beamGeo.rotateX(-Math.PI / 2);
  beamGeo.translate(0, 0, beamLen * 0.5);

  for (const side of [-1, 1]) {
    const cone = new THREE.Mesh(beamGeo, beamMat);
    cone.position.set(side * 0.56, 0.74, 2.16);
    cone.rotation.x = 0.055; // Slight downward aim onto snow road
    cone.rotation.y = side * -0.045;
    cone.renderOrder = 6;
    beamGroup.add(cone);
  }
  bodyGroup.add(beamGroup);

  // 8. Rear Brake Light Bar, Diffuser, Dual Mudflaps & Twin Exhausts + Backfire Flames
  const brakeLightMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.4, 0.12, 0.12),
    toneMapped: false,
  });
  const brakeBar = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.13, 0.07), brakeLightMat);
  brakeBar.position.set(0, 0.82, -2.11);
  bodyGroup.add(brakeBar);

  // Rear Number Plate (#56 etc.)
  const plateCanvas = document.createElement('canvas');
  plateCanvas.width = 128;
  plateCanvas.height = 64;
  const pCtx = plateCanvas.getContext('2d');
  pCtx.fillStyle = '#f4f7fb';
  pCtx.fillRect(0, 0, 128, 64);
  pCtx.fillStyle = spec.secondaryAccent;
  pCtx.fillRect(0, 0, 22, 64);
  pCtx.fillStyle = '#0f1726';
  pCtx.font = '900 38px ui-monospace, monospace';
  pCtx.textAlign = 'center';
  pCtx.textBaseline = 'middle';
  pCtx.fillText(`#${spec.number}`, 74, 34);
  const plateTex = new THREE.CanvasTexture(plateCanvas);
  plateTex.colorSpace = THREE.SRGBColorSpace;
  const rearPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.46, 0.22),
    new THREE.MeshBasicMaterial({ map: plateTex })
  );
  rearPlate.position.set(0, 0.62, -2.13);
  rearPlate.rotation.y = Math.PI;
  bodyGroup.add(rearPlate);

  // Rear snow diffuser
  const diffuser = new THREE.Mesh(new THREE.BoxGeometry(1.46, 0.20, 0.18), darkTrimMat);
  diffuser.position.set(0, 0.36, -2.06);
  bodyGroup.add(diffuser);

  // Dual articulated rally mudflaps behind rear tires
  const mudflaps = [];
  const flapMat = new THREE.MeshStandardMaterial({
    color: isPlayer ? 0xb81d2d : 0x1e2530,
    roughness: 0.85,
  });
  for (const side of [-1, 1]) {
    const flapPivot = new THREE.Group();
    flapPivot.position.set(side * 0.84, 0.44, -1.78);
    const flapMesh = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32, 0.03), flapMat);
    flapMesh.position.set(0, -0.15, 0);
    flapPivot.add(flapMesh);
    bodyGroup.add(flapPivot);
    mudflaps.push(flapPivot);
  }

  // Twin Chrome Exhaust Tips + Animated Backfire Flame Cones
  const flameMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(3.6, 1.35, 0.35),
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const flameGeo = new THREE.ConeGeometry(0.085, 0.62, 8);
  flameGeo.rotateX(-Math.PI / 2);
  flameGeo.translate(0, 0, -0.31);
  const exhaustFlames = [];
  for (const ox of [-0.36, 0.36]) {
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 0.22, 10), chromeMat);
    tip.rotation.x = Math.PI / 2;
    tip.position.set(ox, 0.36, -2.14);
    bodyGroup.add(tip);

    const flame = new THREE.Mesh(flameGeo, flameMat);
    flame.position.set(ox, 0.36, -2.22);
    flame.visible = false;
    bodyGroup.add(flame);
    exhaustFlames.push(flame);
  }

  // 9. Four Articulated Wheels + Visible Suspension Arms, Brake Discs & Calipers
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.tire.albedo,
    normalMap: textures.tire.normal,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughness: 0.9,
    metalness: 0.04,
  });
  const sidewallMat = new THREE.MeshStandardMaterial({ color: 0x1b2028, roughness: 0.92 });
  const rimMat = new THREE.MeshStandardMaterial({
    color: spec.rimColor,
    roughness: 0.28,
    metalness: 0.68,
  });
  const discMat = new THREE.MeshStandardMaterial({ color: 0x8d97a6, roughness: 0.34, metalness: 0.85 });
  const caliperMat = new THREE.MeshStandardMaterial({ color: 0xd42232, roughness: 0.35, metalness: 0.35 });
  const strutMat = new THREE.MeshStandardMaterial({ color: 0xc92534, roughness: 0.4, metalness: 0.5 });

  const wheelTreadGeo = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, WHEEL_WIDTH, 20, 1, true);
  wheelTreadGeo.rotateZ(Math.PI / 2);
  const wheelSideGeo = new THREE.CylinderGeometry(WHEEL_RADIUS * 0.99, WHEEL_RADIUS * 0.99, WHEEL_WIDTH * 0.96, 18);
  wheelSideGeo.rotateZ(Math.PI / 2);
  const rimRingGeo = new THREE.CylinderGeometry(WHEEL_RADIUS * 0.64, WHEEL_RADIUS * 0.64, WHEEL_WIDTH + 0.015, 16);
  rimRingGeo.rotateZ(Math.PI / 2);
  const spokeGeo = new THREE.BoxGeometry(WHEEL_WIDTH + 0.022, WHEEL_RADIUS * 1.18, 0.055);
  const brakeDiscGeo = new THREE.CylinderGeometry(WHEEL_RADIUS * 0.48, WHEEL_RADIUS * 0.48, 0.04, 14);
  brakeDiscGeo.rotateZ(Math.PI / 2);

  const wheels = [];
  for (const w of WHEEL_OFFSETS) {
    const hub = new THREE.Group();
    hub.position.set(w.x, w.y, w.z);
    root.add(hub);

    // Visible upper suspension strut & lower control arm
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.055, 0.09), darkTrimMat);
    arm.position.set(-w.side * 0.24, 0.02, 0);
    hub.add(arm);

    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.36, 7), strutMat);
    strut.position.set(-w.side * 0.14, 0.22, 0);
    hub.add(strut);

    // Stationary brake caliper inside hub
    const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.14, 0.12), caliperMat);
    caliper.position.set(-w.side * 0.04, 0.04, w.isFront ? -0.12 : 0.12);
    hub.add(caliper);

    // Spinning tire + deep spoked rally alloy rim + brake rotor
    const spinGroup = new THREE.Group();
    hub.add(spinGroup);

    const tireTread = new THREE.Mesh(wheelTreadGeo, tireMat);
    tireTread.castShadow = true;
    spinGroup.add(tireTread);

    const tireCore = new THREE.Mesh(wheelSideGeo, sidewallMat);
    spinGroup.add(tireCore);

    const rimBarrel = new THREE.Mesh(rimRingGeo, darkTrimMat);
    spinGroup.add(rimBarrel);

    const rotor = new THREE.Mesh(brakeDiscGeo, discMat);
    rotor.position.x = -w.side * 0.03;
    spinGroup.add(rotor);

    for (let s = 0; s < 3; s++) {
      const spoke = new THREE.Mesh(spokeGeo, rimMat);
      spoke.rotation.x = (s / 3) * Math.PI;
      spinGroup.add(spoke);
    }

    const centerCap = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, WHEEL_WIDTH + 0.03, 10), rimMat);
    centerCap.rotation.z = Math.PI / 2;
    spinGroup.add(centerCap);

    wheels.push({
      def: w,
      hub,
      spinGroup,
      spinAngle: 0,
      compression: 0,
      prevWorldX: 0,
      prevWorldY: 0,
      prevWorldZ: 0,
      hasPrev: false,
    });
  }

  // 10. Ground Contact Ambient Occlusion Shadow Decal (Stage 4)
  const aoGeo = new THREE.PlaneGeometry(2.65, 4.95);
  aoGeo.rotateX(-Math.PI / 2);
  const aoMat = new THREE.MeshBasicMaterial({
    map: textures.contactAO,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  const contactAO = new THREE.Mesh(aoGeo, aoMat);
  contactAO.renderOrder = 2;

  // 11. Warm Forward Headlight Road Illumination (Player Car #56)
  let headSpotLight = null;
  if (isPlayer) {
    headSpotLight = new THREE.SpotLight(0xffcf88, 18.0, 52, 0.56, 0.76, 1.45);
    headSpotLight.position.set(0, 0.88, 2.2);
    headSpotLight.target.position.set(0, -0.35, 19.0);
    bodyGroup.add(headSpotLight);
    bodyGroup.add(headSpotLight.target);
  }

  return {
    root,
    bodyGroup,
    contactAO,
    headSpotLight,
    wheels,
    mudflaps,
    exhaustFlames,
    beamGroup,
    beamMat,
    brakeLightMat,
    headLampMat,
    bodyMat,
    accentPrimaryMat,
    accentSecondaryMat,
    rimMat,
    flapMat,
    tireMat,
    dirtLayer,
    dirtMesh,
  };
}

// ============================================================================
// Vehicle Manager (Player #56 + 3 AI Opponents + Rally Physics + Race Progress)
// ============================================================================
export function createVehicleManager(scene, track, textures) {
  const skidPool = new SkidMarkPool(scene, 1200);
  const cars = [];

  for (let i = 0; i < CAR_ROSTER.length; i++) {
    const spec = CAR_ROSTER[i];
    const rig = buildRallyCarMesh(spec, textures, spec.isPlayer);
    scene.add(rig.root);
    scene.add(rig.contactAO);

    cars.push({
      spec,
      rig,
      active: true,
      // Physics kinematics
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      yaw: 0,
      yawRate: 0,
      steerAngle: 0,
      pitch: 0,
      roll: 0,
      heave: 0,
      heaveVel: 0,
      airborne: false,
      airTime: 0,
      totalAirTime: 0,
      // Drivetrain & telemetry
      speed: 0,
      forwardSpeed: 0,
      lateralSpeed: 0,
      slipAngle: 0,
      gear: 1,
      rpm: 1500,
      shiftTimer: 0,
      throttle: 0,
      brake: 0,
      handbrake: 0,
      boostTimer: 0,
      driftTimer: 0,
      driftDist: 0,
      currentDriftDist: 0,
      topSpeedKmh: 0,
      surface: 'SNOW',
      groundHeight: 0,
      groundNormal: new THREE.Vector3(0, 1, 0),
      // Spline & Race progression
      splineT: 0,
      prevRelT: 0,
      lap: 1,
      progress: 0,
      finished: false,
      finishTime: 0,
      lapStartTime: 0,
      bestLapTime: Infinity,
      wrongWayTimer: 0,
      isWrongWay: false,
      resetInvuln: 0,
      // FX / Audio one-shot event flags consumed each physics step
      backfireTimer: 0,
      events: {
        backfire: false,
        turboFlutter: false,
        boostTriggered: false,
        landImpact: 0,
        bumpImpact: 0,
        shift: false,
      },
      prevThrottle: 0,
      dirtAccumTimer: 0,
      // AI state
      aiLaneOffset: (i % 2 === 0 ? -1 : 1) * 2.1,
      aiLaneTimer: 2 + i * 1.3,
      aiStuckTimer: 0,
    });
  }

  // Place all 4 cars onto the staggered starting grid just behind the Start/Finish gantry
  function placeOnGrid(freeRoam = false) {
    skidPool.clear();
    const startT = track.startT;
    const len = track.totalLength;

    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      car.active = freeRoam ? car.spec.isPlayer : true;
      car.rig.root.visible = car.active;
      car.rig.contactAO.visible = car.active;
      car.rig.dirtLayer.reset();

      const slot = freeRoam ? 0 : car.spec.gridSlot;
      // Place grid slots 8m, 15.5m, 23m, 30.5m behind start gantry
      const metersBack = 8.5 + slot * 7.5;
      const t = ((startT - metersBack / len) % 1 + 1) % 1;
      track.sampleSplineAtT(t, _splineTarget);
      const sideOffset = freeRoam ? 0 : (slot % 2 === 0 ? -2.35 : 2.35);

      const x = _splineTarget.x + _splineTarget.rx * sideOffset;
      const z = _splineTarget.z + _splineTarget.rz * sideOffset;
      track.sampleSurface(x, z, _surfScratch);

      car.pos.set(x, _surfScratch.height, z);
      car.vel.set(0, 0, 0);
      car.yaw = _splineTarget.yaw;
      car.yawRate = 0;
      car.steerAngle = 0;
      car.pitch = 0;
      car.roll = 0;
      car.heave = 0;
      car.heaveVel = 0;
      car.airborne = false;
      car.airTime = 0;
      car.totalAirTime = 0;
      car.speed = 0;
      car.forwardSpeed = 0;
      car.lateralSpeed = 0;
      car.slipAngle = 0;
      car.gear = 1;
      car.rpm = 1450;
      car.shiftTimer = 0;
      car.throttle = 0;
      car.brake = 0;
      car.handbrake = 0;
      car.boostTimer = 0;
      car.driftTimer = 0;
      car.driftDist = 0;
      car.topSpeedKmh = 0;
      car.surface = _surfScratch.surface;
      car.groundHeight = _surfScratch.height;
      car.groundNormal.set(_surfScratch.normalX, _surfScratch.normalY, _surfScratch.normalZ);

      car.splineT = t;
      car.prevRelT = ((t - startT) % 1 + 1) % 1; // ~0.99 behind start line
      car.lap = 0; // Crosses start line immediately to enter Lap 1 (or treated as Lap 1 in HUD!)
      car.progress = car.prevRelT - 1.0; // Negative meters behind line until crossing
      car.finished = false;
      car.finishTime = 0;
      car.lapStartTime = 0;
      car.bestLapTime = Infinity;
      car.wrongWayTimer = 0;
      car.isWrongWay = false;
      car.resetInvuln = 0;
      car.backfireTimer = 0;
      car.aiStuckTimer = 0;

      for (const w of car.rig.wheels) {
        w.hasPrev = false;
        w.compression = 0;
      }

      syncCarVisuals(car, 0.016, 0);
    }
  }

  // Clean upright recovery onto nearest centerline spline point (R key or stuck AI)
  function resetCarToTrack(car) {
    track.projectToSpline(car.pos.x, car.pos.z, _surfScratch);
    track.sampleSplineAtT(_surfScratch.splineT, _splineTarget);
    track.sampleSurface(_splineTarget.x, _splineTarget.z, _surfScratch);

    car.pos.set(_splineTarget.x, _surfScratch.height + 0.15, _splineTarget.z);
    car.vel.set(0, 0, 0);
    car.yaw = _splineTarget.yaw;
    car.yawRate = 0;
    car.steerAngle = 0;
    car.pitch = 0;
    car.roll = 0;
    car.heave = 0;
    car.heaveVel = 0;
    car.airborne = false;
    car.airTime = 0;
    car.gear = 1;
    car.rpm = 1600;
    car.wrongWayTimer = 0;
    car.isWrongWay = false;
    car.resetInvuln = 1.6;
    car.aiStuckTimer = 0;
    for (const w of car.rig.wheels) w.hasPrev = false;
  }

  // Compute AI control inputs (spline look-ahead, braking zones, passing lanes, fair pacing)
  function computeAIControls(car, playerCar, dt) {
    car.aiLaneTimer -= dt;
    if (car.aiLaneTimer <= 0) {
      car.aiLaneTimer = 2.6 + Math.random() * 3.2;
      car.aiLaneOffset = (Math.random() - 0.5) * 6.0;
    }

    const len = track.totalLength;
    const lookAheadM = clamp(18 + car.speed * 0.72, 18, 52);
    const targetT = (car.splineT + lookAheadM / len) % 1;
    track.sampleSplineAtT(targetT, _splineTarget);

    // Inspect upcoming curvature 20m..95m ahead for realistic braking zones
    let maxCurv = 0;
    let upcomingIce = false;
    for (let step = 1; step <= 4; step++) {
      const scanT = (car.splineT + (step * 22) / len) % 1;
      track.sampleSplineAtT(scanT, _splineCurv);
      maxCurv = Math.max(maxCurv, Math.abs(_splineCurv.curvature));
      if (_splineCurv.isLake > 0.35) upcomingIce = true;
    }

    // Clamp lane offset inside track width
    const laneLim = _splineTarget.halfWidth * 0.52;
    const lane = clamp(car.aiLaneOffset, -laneLim, laneLim);
    const tx = _splineTarget.x + _splineTarget.rx * lane;
    const tz = _splineTarget.z + _splineTarget.rz * lane;

    const toX = tx - car.pos.x;
    const toZ = tz - car.pos.z;
    const desiredYaw = Math.atan2(toX, toZ);
    const yawErr = wrapAngle(desiredYaw - car.yaw);

    const steer = clamp(yawErr * 2.1, -1, 1);

    // Curvature-based target speed
    let targetSpeed = 48.0 * car.spec.aiSkill;
    if (maxCurv > 0.014) targetSpeed = 22.0;
    else if (maxCurv > 0.010) targetSpeed = 28.5;
    else if (maxCurv > 0.0068) targetSpeed = 35.5;
    else if (maxCurv > 0.0042) targetSpeed = 42.0;

    if (upcomingIce || car.surface === 'ICE') {
      targetSpeed = Math.min(targetSpeed, 34.5 * car.spec.aiSkill);
    }

    // Gentle fair catch-up/pacing envelope relative to player so races stay close & exciting
    if (playerCar && playerCar.active) {
      const progressDiff = car.progress - playerCar.progress; // >0 means AI is ahead
      if (progressDiff > 0.14) {
        targetSpeed *= 0.87;
      } else if (progressDiff < -0.10) {
        targetSpeed *= 1.07;
      }
    }

    let throttle = 0;
    let brake = 0;
    let handbrake = 0;

    if (car.forwardSpeed < targetSpeed - 1.2) {
      throttle = clamp((targetSpeed - car.forwardSpeed) * 0.25, 0.35, 1.0);
    } else if (car.forwardSpeed > targetSpeed + 2.5) {
      brake = clamp((car.forwardSpeed - targetSpeed) * 0.18, 0.2, 1.0);
    }

    if (Math.abs(yawErr) > 0.58 && car.forwardSpeed > 20) {
      handbrake = 0.7;
      throttle = 0.35;
    }

    // AI stuck recovery
    if (car.speed < 2.2) {
      car.aiStuckTimer += dt;
      if (car.aiStuckTimer > 2.6) {
        resetCarToTrack(car);
      }
    } else {
      car.aiStuckTimer = 0;
    }

    return { throttle, brake, steer, handbrake };
  }

  // Core Arcade-Sim Rally Physics Step (Fixed 1/60s)
  function stepCarPhysics(car, ctrl, dt, raceTime, totalLaps, isFreeRoam, allowDriving) {
    car.events.backfire = false;
    car.events.turboFlutter = false;
    car.events.boostTriggered = false;
    car.events.landImpact = 0;
    car.events.bumpImpact = 0;
    car.events.shift = false;

    const rawThrottle = clamp(ctrl.throttle, 0, 1);
    const throttle = allowDriving ? rawThrottle : 0;
    const brake = allowDriving ? clamp(ctrl.brake, 0, 1) : 1;
    const handbrake = allowDriving ? clamp(ctrl.handbrake, 0, 1) : 0;
    const steerIn = allowDriving ? clamp(ctrl.steer, -1, 1) : 0;

    car.throttle = allowDriving ? throttle : rawThrottle;
    car.brake = brake;
    car.handbrake = handbrake;

    // Sample shared terrain/road/lake surface beneath car center
    track.sampleSurface(car.pos.x, car.pos.z, _surfScratch);
    car.groundHeight = _surfScratch.height;
    car.surface = _surfScratch.surface;
    car.groundNormal.set(_surfScratch.normalX, _surfScratch.normalY, _surfScratch.normalZ);
    car.splineT = _surfScratch.splineT;

    const surf = SURFACE_SPECS[car.surface] || SURFACE_SPECS.SNOW;

    // Basis vectors in XZ (+Z forward, -X right when yaw=0)
    const fwdX = Math.sin(car.yaw);
    const fwdZ = Math.cos(car.yaw);
    const rightX = -Math.cos(car.yaw);
    const rightZ = Math.sin(car.yaw);

    const vFwd = car.vel.x * fwdX + car.vel.z * fwdZ;
    const vRight = car.vel.x * rightX + car.vel.z * rightZ;
    const horizSpeed = Math.hypot(car.vel.x, car.vel.z);

    // Speed-sensitive steering curve
    const maxSteer = lerp(0.58, 0.25, clamp(horizSpeed / 48, 0, 1));
    const targetSteer = steerIn * maxSteer;
    car.steerAngle = damp(car.steerAngle, targetSteer, 14.5, dt);

    // Airborne detection & ballistic gravity
    const clearance = car.pos.y - car.groundHeight;
    if (clearance > 0.16 || car.vel.y > 1.8) {
      car.airborne = true;
    }

    if (car.airborne) {
      car.airTime += dt;
      car.totalAirTime += dt;
      car.vel.y -= 23.5 * dt;
      car.pos.y += car.vel.y * dt;

      if (car.pos.y <= car.groundHeight) {
        const impact = Math.abs(car.vel.y);
        car.pos.y = car.groundHeight;
        car.vel.y = 0;
        car.airborne = false;
        if (car.airTime > 0.18) {
          car.heaveVel -= clamp(impact * 0.28, 0.35, 1.8);
          car.events.landImpact = clamp(impact / 10, 0.2, 1.0);
        }
        car.airTime = 0;
      }
    } else {
      // Smoothly hug terrain contour, or launch when cresting a hilltop at high speed
      const slopeVy =
        (car.vel.x * (-_surfScratch.normalX / Math.max(_surfScratch.normalY, 0.25))) +
        (car.vel.z * (-_surfScratch.normalZ / Math.max(_surfScratch.normalY, 0.25)));
      const prevY = car.pos.y;
      const expectedNextY = prevY + car.vel.y * dt;
      if (expectedNextY > car.groundHeight + 0.20 && horizSpeed > 22) {
        car.airborne = true;
        car.vel.y -= 23.5 * dt;
        car.pos.y += car.vel.y * dt;
      } else {
        car.pos.y = car.groundHeight;
        car.vel.y = damp(car.vel.y, slopeVy, 18, dt);
      }
    }

    // Boost timer & drift tracking
    if (car.boostTimer > 0) car.boostTimer = Math.max(0, car.boostTimer - dt);
    if (car.shiftTimer > 0) car.shiftTimer = Math.max(0, car.shiftTimer - dt);
    if (car.resetInvuln > 0) car.resetInvuln = Math.max(0, car.resetInvuln - dt);
    if (car.backfireTimer > 0) car.backfireTimer = Math.max(0, car.backfireTimer - dt);

    // Longitudinal & Lateral Tire Forces (when grounded)
    let longAccel = 0;
    let latAccel = 0;

    if (!car.airborne) {
      const boostMult = car.boostTimer > 0 ? 1.18 : 1.0;
      const shiftDip = car.shiftTimer > 0 ? 0.62 : 1.0;

      // Snappy AWD rally torque curve peaking across launch & mid-range
      const speedRatio = clamp(Math.abs(vFwd) / surf.maxSpeed, 0, 1.15);
      const engineForce = (25.2 * (1.0 - 0.54 * speedRatio * speedRatio)) * surf.accelMult * boostMult * shiftDip;

      if (throttle > 0.02) {
        longAccel += throttle * engineForce;
      }

      // Brake vs Reverse logic
      if (brake > 0.02) {
        if (vFwd > 1.8) {
          longAccel -= brake * 32.0 * surf.grip;
        } else if (allowDriving) {
          // Engage Reverse cleanly
          longAccel -= brake * 14.0 * surf.accelMult;
        }
      }

      if (handbrake > 0.1 && Math.abs(vFwd) > 1.0) {
        longAccel -= Math.sign(vFwd) * handbrake * 11.5 * surf.grip;
      }

      // Gravity component along road slope
      const slopeForward = -(fwdX * _surfScratch.normalX + fwdZ * _surfScratch.normalZ) * 16.5;
      longAccel += slopeForward;

      // Aerodynamic + rolling snow/drift drag
      const aeroDrag = 0.0038 * vFwd * Math.abs(vFwd);
      const rollDrag = surf.rollingDrag * vFwd * (1.0 + Math.abs(vRight) * 0.07);
      longAccel -= aeroDrag + rollDrag;

      // Lateral tire grip (bicycle / slip-angle rally model)
      const effectiveLatGrip = surf.latGrip * (1.0 - handbrake * 0.66);
      const latGripRate = (car.surface === 'ICE' ? 3.25 : 6.8) * effectiveLatGrip;
      latAccel = -vRight * latGripRate;

      // AWD rally pull-out stability when applying throttle during a slide
      if (throttle > 0.25 && Math.abs(vRight) > 2.0) {
        longAccel += 2.4 * surf.grip;
      }

      // Apply forward/right accelerations back to world XZ velocity
      let newVFwd = vFwd + longAccel * dt;
      const newVRight = vRight + latAccel * dt;

      // Clamp reverse & top speed softly
      newVFwd = clamp(newVFwd, -15.5, surf.maxSpeed * boostMult + 4.5);
      if (Math.abs(newVFwd) < 0.08 && throttle < 0.02 && brake < 0.02) {
        newVFwd = 0;
      }

      car.vel.x = fwdX * newVFwd + rightX * newVRight;
      car.vel.z = fwdZ * newVFwd + rightZ * newVRight;

      // Yaw dynamics: crisp steering + Scandinavian flick handbrake rotation
      const dirSign = vFwd >= -0.4 ? 1 : -1;
      const speedTurnScale = clamp(horizSpeed / 6.0, 0, 1);
      const driftYawBoost = 1.0 + handbrake * 0.88 + (car.surface === 'ICE' ? 0.16 : 0);
      const targetYawRate = car.steerAngle * 3.55 * speedTurnScale * dirSign * driftYawBoost;
      const yawDamp = car.surface === 'ICE' ? 5.6 : 10.2;
      car.yawRate = damp(car.yawRate, targetYawRate, yawDamp, dt);
      car.yaw = wrapAngle(car.yaw + car.yawRate * dt);
    } else {
      // Gentle airborne yaw damping
      car.yawRate = damp(car.yawRate, 0, 2.0, dt);
      car.yaw = wrapAngle(car.yaw + car.yawRate * dt);
    }

    // Integrate horizontal world position
    car.pos.x += car.vel.x * dt;
    car.pos.z += car.vel.z * dt;

    // Smooth Snowbank Berm Containment (keeps cars cleanly off pine trees and sliding back onto stage!)
    const maxAllowedDist = _surfScratch.isLake > 0.35
      ? _surfScratch.halfWidth + 22.0
      : _surfScratch.halfWidth + 2.6;
    if (_surfScratch.distanceFromCenter > maxAllowedDist) {
      const overshoot = _surfScratch.distanceFromCenter - maxAllowedDist;
      const pushDir = _surfScratch.signedLateral >= 0 ? -1 : 1; // Push back toward centerline
      const nx = _surfScratch.rightX * pushDir;
      const nz = _surfScratch.rightZ * pushDir;
      const pushStep = Math.min(overshoot * 0.72, 1.35);
      car.pos.x += nx * pushStep;
      car.pos.z += nz * pushStep;

      const outwardVel = -(car.vel.x * nx + car.vel.z * nz);
      if (outwardVel > 0) {
        car.vel.x += nx * outwardVel * 1.18;
        car.vel.z += nz * outwardVel * 1.18;
        // Soft snowbank scrub + subtle tangential alignment assist
        car.vel.x *= 0.94;
        car.vel.z *= 0.94;
        if (outwardVel > 4.2) {
          car.events.bumpImpact = clamp(outwardVel / 18, 0.15, 0.9);
        }
      }
    }

    // Update post-step velocities & telemetry
    const fX2 = Math.sin(car.yaw);
    const fZ2 = Math.cos(car.yaw);
    const rX2 = -Math.cos(car.yaw);
    const rZ2 = Math.sin(car.yaw);
    car.forwardSpeed = car.vel.x * fX2 + car.vel.z * fZ2;
    car.lateralSpeed = car.vel.x * rX2 + car.vel.z * rZ2;
    car.speed = Math.hypot(car.vel.x, car.vel.z);
    car.slipAngle = car.speed > 2.5 ? Math.atan2(car.lateralSpeed, Math.abs(car.forwardSpeed) + 0.5) : 0;

    const kmh = car.speed * 3.6;
    if (kmh > car.topSpeedKmh) car.topSpeedKmh = kmh;

    // Drift detection & clean drift-exit Turbo Boost reward
    const isDrifting = !car.airborne && car.speed > 10.5 && Math.abs(car.slipAngle) > 0.20;
    if (isDrifting) {
      car.driftTimer += dt;
      const dStep = car.speed * dt;
      car.driftDist += dStep;
      car.currentDriftDist += dStep;
    } else {
      if (car.driftTimer > 0.75 && throttle > 0.45 && car.forwardSpeed > 12.0) {
        car.boostTimer = 1.45;
        car.events.turboFlutter = true;
        car.events.boostTriggered = true;
        car.events.backfire = true;
        car.backfireTimer = 0.18;
      }
      car.driftTimer = 0;
      car.currentDriftDist = 0;
    }

    // 6-Speed Automatic Gearbox & RPM simulation
    const absFwd = Math.abs(car.forwardSpeed);
    let targetGear = car.gear;
    if (car.forwardSpeed < -0.6 && brake > 0.1) {
      targetGear = -1;
    } else {
      if (targetGear < 1) targetGear = 1;
      while (targetGear < 6 && absFwd > GEAR_MAX_SPEEDS[targetGear] * 0.92) {
        targetGear++;
      }
      while (targetGear > 1 && absFwd < GEAR_MAX_SPEEDS[targetGear - 1] * 0.68) {
        targetGear--;
      }
    }

    if (targetGear !== car.gear) {
      const upshift = targetGear > car.gear && car.gear >= 1;
      car.gear = targetGear;
      car.shiftTimer = 0.10;
      car.events.shift = true;
      if (upshift && car.rpm > 6200) {
        car.events.backfire = true;
        car.backfireTimer = 0.14;
      }
    }

    // High-RPM lift-off turbo flutter & exhaust crackle
    if (car.prevThrottle > 0.72 && car.throttle < 0.18 && car.rpm > 5400 && (car.speed > 16 || !allowDriving)) {
      car.events.turboFlutter = true;
      if (Math.random() < 0.68) {
        car.events.backfire = true;
        car.backfireTimer = 0.13;
      }
    }
    car.prevThrottle = car.throttle;

    const gMin = car.gear > 1 ? GEAR_MAX_SPEEDS[car.gear - 1] * 0.55 : 0;
    const gMax = car.gear > 0 ? GEAR_MAX_SPEEDS[car.gear] : 16;
    const gearNorm = clamp((absFwd - gMin) / Math.max(gMax - gMin, 1), 0, 1.08);
    const wheelSlipRev = (throttle > 0.4 && (car.surface === 'ICE' || car.surface === 'DRIFT')) ? 750 : 0;
    const targetRpm = allowDriving
      ? clamp(1450 + gearNorm * 6450 + throttle * 450 + wheelSlipRev, 1300, 8250)
      : clamp(1450 + rawThrottle * 5100, 1300, 7200);
    car.rpm = damp(car.rpm, targetRpm, 12.5, dt);

    // Visual chassis pitch, roll & suspension heave response
    const targetPitch = clamp(-longAccel * 0.0055, -0.075, 0.085);
    const targetRoll = clamp(car.yawRate * car.forwardSpeed * 0.0042, -0.095, 0.095);
    car.pitch = damp(car.pitch, targetPitch, 9.0, dt);
    car.roll = damp(car.roll, targetRoll, 9.5, dt);

    // Spring-damper body heave
    const springF = -48.0 * car.heave - 10.5 * car.heaveVel;
    car.heaveVel += springF * dt;
    car.heave = clamp(car.heave + car.heaveVel * dt, -0.14, 0.14);

    // Accumulate realistic snow/mud weathering splatters onto lower body
    if (car.speed > 8 && !car.airborne) {
      car.dirtAccumTimer += dt;
      if (car.dirtAccumTimer > 0.45) {
        car.dirtAccumTimer = 0;
        const rate = car.surface === 'DRIFT' ? 0.045 : car.surface === 'GRAVEL' ? 0.035 : 0.012;
        car.rig.dirtLayer.addSplatter(rate, car.surface);
      }
    }

    // Wrong-Way detection
    const alignDot = fX2 * _surfScratch.tangentX + fZ2 * _surfScratch.tangentZ;
    const velAlongTrack = car.vel.x * _surfScratch.tangentX + car.vel.z * _surfScratch.tangentZ;
    if (allowDriving && (velAlongTrack < -3.5 || (alignDot < -0.45 && car.speed > 2.5))) {
      car.wrongWayTimer += dt;
    } else {
      car.wrongWayTimer = Math.max(0, car.wrongWayTimer - dt * 2.5);
    }
    car.isWrongWay = car.wrongWayTimer > 1.15;

    // Lap & Race Progress tracking
    const relT = ((car.splineT - track.startT) % 1 + 1) % 1;
    let deltaT = relT - car.prevRelT;
    if (deltaT < -0.5) {
      // Crossed Start/Finish line forward!
      deltaT += 1.0;
      if (car.lap === 0) {
        car.lap = 1;
        car.lapStartTime = raceTime;
      } else if (!car.finished) {
        const lapDuration = raceTime - car.lapStartTime;
        if (lapDuration > 15 && lapDuration < car.bestLapTime) {
          car.bestLapTime = lapDuration;
        }
        car.lapStartTime = raceTime;
        car.lap++;
        if (!isFreeRoam && car.lap > totalLaps) {
          car.finished = true;
          car.finishTime = raceTime;
        }
      }
    } else if (deltaT > 0.5) {
      // Crossed backward
      car.lap = Math.max(0, car.lap - 1);
    }
    car.prevRelT = relT;
    car.progress = car.lap === 0 ? relT - 1.0 : (car.lap - 1) + relT;
  }

  // Synchronize 3D car transforms, articulated wheels, mudflaps, lights & skid marks
  function syncCarVisuals(car, dt, elapsedTime) {
    const { rig } = car;
    rig.root.position.copy(car.pos);

    // Orient root to ground normal + yaw
    _surfNormal.copy(car.groundNormal).normalize();
    _carForward.set(Math.sin(car.yaw), 0, Math.cos(car.yaw));
    // Project forward onto surface tangent plane
    const dotN = _carForward.dot(_surfNormal);
    _carForward.addScaledVector(_surfNormal, -dotN).normalize();
    _carRight.crossVectors(_surfNormal, _carForward).normalize(); // Left (+X)
    _carUp.crossVectors(_carForward, _carRight).normalize();

    _rotMat.makeBasis(_carRight, _carUp, _carForward);
    _targetQuat.setFromRotationMatrix(_rotMat);
    if (dt > 0.0001) {
      rig.root.quaternion.slerp(_targetQuat, clamp(dt * 14, 0, 1));
    } else {
      rig.root.quaternion.copy(_targetQuat);
    }

    // Apply independent suspension pitch, roll & heave to bodyGroup
    rig.bodyGroup.position.y = car.heave;
    _pitchRollEuler.set(car.pitch, 0, car.roll);
    rig.bodyGroup.quaternion.setFromEuler(_pitchRollEuler);

    // Smooth subtle emissive pulse during reset invulnerability (never hides chassis)
    rig.bodyGroup.visible = true;
    if (car.resetInvuln > 0) {
      const pulse = 0.22 + 0.22 * Math.sin(elapsedTime * 22);
      rig.bodyMat.emissive.setRGB(pulse * 0.7, pulse * 0.85, pulse);
    } else {
      rig.bodyMat.emissive.setRGB(0, 0, 0);
    }

    // Articulated wheel steering, spin, suspension tracking & skid marks
    const cosY = Math.cos(car.yaw);
    const sinY = Math.sin(car.yaw);
    const rightX = -cosY;
    const rightZ = sinY;
    const slipMag = Math.abs(car.slipAngle);
    const leaveSkid =
      !car.airborne &&
      car.speed > 5.5 &&
      (slipMag > 0.16 || car.handbrake > 0.25 || (car.brake > 0.5 && car.speed > 12));

    for (let i = 0; i < rig.wheels.length; i++) {
      const w = rig.wheels[i];
      const def = w.def;

      // Steering front wheels
      w.hub.rotation.y = def.isFront ? car.steerAngle : 0;

      // Spin wheels proportional to forward linear speed (plus wheelspin on ice/throttle)
      const wheelSpinBoost = (car.throttle > 0.5 && (car.surface === 'ICE' || car.surface === 'DRIFT')) ? 1.35 : 1.0;
      w.spinAngle += (car.forwardSpeed * wheelSpinBoost / WHEEL_RADIUS) * dt;
      w.spinGroup.rotation.x = w.spinAngle;

      // World position of wheel contact patch
      const wx = car.pos.x + def.x * cosY + def.z * sinY;
      const wz = car.pos.z - def.x * sinY + def.z * cosY;
      track.sampleSurface(wx, wz, _wheelSurf);

      const targetHubY = clamp(def.y + (_wheelSurf.height - car.pos.y), 0.22, 0.52);
      w.hub.position.y = damp(w.hub.position.y, targetHubY, 20, dt);

      // Etch pooled tire skid-mark ribbons onto snow & frozen lake ice
      if (leaveSkid && w.hasPrev) {
        const segDist = Math.hypot(wx - w.prevWorldX, wz - w.prevWorldZ);
        if (segDist > 0.35 && segDist < 5.0) {
          let sr = 0.26, sg = 0.34, sb = 0.44, sa = 0.38;
          if (car.surface === 'ICE') {
            sr = 0.72; sg = 0.86; sb = 0.96; sa = 0.32; // White etched skate/tire scratch on mirror ice!
          } else if (car.surface === 'GRAVEL') {
            sr = 0.22; sg = 0.18; sb = 0.15; sa = 0.44;
          }
          const intensity = clamp(slipMag * 1.4 + car.handbrake * 0.5 + car.brake * 0.35, 0.25, 0.85);
          skidPool.addSegment(
            w.prevWorldX, w.prevWorldY, w.prevWorldZ,
            wx, _wheelSurf.height, wz,
            rightX, rightZ,
            0.29, sr, sg, sb, sa * intensity
          );
          w.prevWorldX = wx;
          w.prevWorldY = _wheelSurf.height;
          w.prevWorldZ = wz;
        }
      } else {
        w.prevWorldX = wx;
        w.prevWorldY = _wheelSurf.height;
        w.prevWorldZ = wz;
        w.hasPrev = true;
      }
    }

    // Dynamic mudflap sway with car speed
    const flapAngle = clamp(car.forwardSpeed * 0.018, -0.15, 0.62);
    for (let i = 0; i < rig.mudflaps.length; i++) {
      rig.mudflaps[i].rotation.x = flapAngle;
    }

    // Crimson HDR brake light bar boost when braking or handbraking
    const braking = car.brake > 0.1 || car.handbrake > 0.2;
    rig.brakeLightMat.color.setRGB(
      braking ? 5.2 : 1.35,
      braking ? 0.18 : 0.08,
      braking ? 0.16 : 0.08
    );

    // Exhaust backfire flames
    const showFlame = car.backfireTimer > 0;
    for (let i = 0; i < rig.exhaustFlames.length; i++) {
      const f = rig.exhaustFlames[i];
      f.visible = showFlame;
      if (showFlame) {
        const s = 0.75 + Math.random() * 0.65;
        f.scale.set(0.9, 0.9, s);
      }
    }

    // Ground Contact AO Decal oriented cleanly beneath car
    const alt = Math.max(0, car.pos.y - car.groundHeight);
    rig.contactAO.position.set(car.pos.x, car.groundHeight + 0.035, car.pos.z);
    rig.contactAO.quaternion.copy(rig.root.quaternion);
    rig.contactAO.material.opacity = clamp(0.76 * (1.0 - alt * 0.28), 0.0, 0.76);
    const shadowSpread = 1.0 + alt * 0.16;
    rig.contactAO.scale.set(shadowSpread, 1, shadowSpread);
  }

  // Elastic car-to-car collision separation
  function resolveVehicleCollisions() {
    const minDist = 2.45;
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i];
      if (!a.active || a.resetInvuln > 0) continue;
      for (let j = i + 1; j < cars.length; j++) {
        const b = cars[j];
        if (!b.active || b.resetInvuln > 0) continue;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const dSq = dx * dx + dz * dz;
        if (dSq > 0.0001 && dSq < minDist * minDist) {
          const d = Math.sqrt(dSq);
          const nx = dx / d;
          const nz = dz / d;
          const overlap = (minDist - d) * 0.52;
          a.pos.x -= nx * overlap;
          a.pos.z -= nz * overlap;
          b.pos.x += nx * overlap;
          b.pos.z += nz * overlap;

          const rvx = b.vel.x - a.vel.x;
          const rvz = b.vel.z - a.vel.z;
          const relNorm = rvx * nx + rvz * nz;
          if (relNorm < 0) {
            const imp = -relNorm * 0.65;
            a.vel.x -= nx * imp;
            a.vel.z -= nz * imp;
            b.vel.x += nx * imp;
            b.vel.z += nz * imp;
            if (Math.abs(relNorm) > 3.5) {
              const hit = clamp(Math.abs(relNorm) / 18, 0.2, 0.9);
              a.events.bumpImpact = Math.max(a.events.bumpImpact, hit);
              b.events.bumpImpact = Math.max(b.events.bumpImpact, hit);
            }
          }
        }
      }
    }
  }

  function update(dt, elapsedTime, playerCtrl, raceTime, totalLaps, isFreeRoam, allowDriving) {
    const playerCar = cars[0];

    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car.active) continue;
      const ctrl = car.spec.isPlayer
        ? (car.finished ? computeAIControls(car, null, dt) : playerCtrl)
        : computeAIControls(car, playerCar, dt);
      stepCarPhysics(car, ctrl, dt, raceTime, totalLaps, isFreeRoam, allowDriving);
    }

    resolveVehicleCollisions();

    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car.active) continue;
      syncCarVisuals(car, dt, elapsedTime);
    }
  }

  // Pipeline stage & mood visuals for all vehicles
  function applyPipelineStages(stages, mood, elapsedTime) {
    for (let i = 0; i < cars.length; i++) {
      const { rig } = cars[i];
      // Stage 1: weathering splatter layer
      rig.dirtMesh.visible = stages.noise;

      // Stage 2: panel seams & tire tread normal maps
      rig.bodyMat.normalScale.set(stages.normal ? 0.78 : 0, stages.normal ? 0.78 : 0);
      rig.tireMat.normalScale.set(stages.normal ? 1.4 : 0, stages.normal ? 1.4 : 0);

      // Stage 3: clearcoat & calibrated roughness
      rig.bodyMat.roughnessMap = stages.roughness ? textures.carPanels.roughness : textures.flatRoughCar;
      rig.bodyMat.roughness = stages.roughness ? 0.42 : 0.72;
      rig.bodyMat.clearcoat = stages.roughness ? 0.92 : 0.0;
      rig.accentPrimaryMat.clearcoat = stages.roughness ? 0.85 : 0.0;
      rig.accentPrimaryMat.roughness = stages.roughness ? 0.28 : 0.75;
      rig.accentSecondaryMat.clearcoat = stages.roughness ? 0.82 : 0.0;
      rig.accentSecondaryMat.roughness = stages.roughness ? 0.30 : 0.75;

      // Stage 4: ground contact AO shadows
      rig.contactAO.visible = cars[i].active && stages.ao;

      // Stage 10: volumetric headlight mist cones + warm ground road illumination
      rig.beamGroup.visible = stages.volumetric;
      rig.beamMat.uniforms.uIntensity.value = mood.headlightIntensity;
      rig.beamMat.uniforms.uTime.value = elapsedTime;
      if (rig.headSpotLight) {
        rig.headSpotLight.intensity = mood.headlightIntensity * (stages.hdri ? 22.0 : 8.0);
      }
    }
  }

  function setPlayerLivery(liveryPreset) {
    const p = cars[0];
    if (!p || !liveryPreset) return;
    p.spec.baseColor = liveryPreset.baseColor;
    p.spec.primaryAccent = liveryPreset.primaryAccent;
    p.spec.secondaryAccent = liveryPreset.secondaryAccent;
    p.spec.rimColor = liveryPreset.rimColor;

    const prevMap = p.rig.bodyMat.map;
    p.rig.bodyMat.map = createCarLiveryTexture(p.spec);
    p.rig.bodyMat.needsUpdate = true;
    if (prevMap && prevMap.dispose) prevMap.dispose();

    p.rig.accentPrimaryMat.color.set(liveryPreset.primaryAccent);
    p.rig.accentSecondaryMat.color.set(liveryPreset.secondaryAccent);
    p.rig.rimMat.color.setHex(liveryPreset.rimColor);
    p.rig.flapMat.color.set(liveryPreset.secondaryAccent);
  }

  function updateVolumetricTime(elapsedTime, mood) {
    for (let i = 0; i < cars.length; i++) {
      cars[i].rig.beamMat.uniforms.uTime.value = elapsedTime;
      cars[i].rig.beamMat.uniforms.uIntensity.value = mood.headlightIntensity;
    }
  }

  function getStandings() {
    const activeCars = cars.filter((c) => c.active);
    activeCars.sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.progress - a.progress;
    });
    return activeCars;
  }

  return {
    cars,
    playerCar: cars[0],
    skidPool,
    placeOnGrid,
    resetCarToTrack,
    update,
    applyPipelineStages,
    setPlayerLivery,
    updateVolumetricTime,
    getStandings,
  };
}
