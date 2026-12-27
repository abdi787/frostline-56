import * as THREE from 'three';
import {
  CAMERA_MODES,
  FIXED_DT,
  GAME_STATES,
  HERO_LIVERIES,
  LAKE_Y,
  MAX_FRAME_DT,
  MOOD_PRESETS,
  PIPELINE_STAGES,
  QUALITY_PRESETS,
  clamp,
  damp,
  lerp,
  loadRecords,
  saveRecords,
} from './core.js';
import { createTextureLibrary } from './textures.js';
import {
  createBloomBlurMaterial,
  createBloomExtractMaterial,
  createPostProcessMaterial,
  createSkyDomeMaterial,
} from './shaders.js';
import { createTrackWorld } from './track.js';
import { createVehicleManager } from './vehicles.js';
import { createFXSystem } from './fx.js';
import { createAudioEngine } from './audio.js';
import { createUI } from './ui.js';

// ============================================================================
// FROSTLINE 56 — Master Engine, 12-Stage Render Pipeline, Camera Rig & Loop
// ============================================================================

const canvas = document.getElementById('game-canvas');
const records = loadRecords();

// Initialize WebGLRenderer (Single tone mapping happens in custom post shader!)
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false,
  powerPreference: 'high-performance',
  stencil: false,
});
renderer.toneMapping = THREE.NoToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.autoClear = false;

const isWebGL2 = renderer.capabilities.isWebGL2;
const supportsHalfFloat =
  isWebGL2 &&
  (Boolean(renderer.extensions.get('EXT_color_buffer_float')) ||
    Boolean(renderer.extensions.get('EXT_color_buffer_half_float')));
const rtType = supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

// Active quality, mood & car livery settings
const MOOD_ORDER = ['dusk', 'noon', 'midnight'];
const QUALITY_ORDER = ['auto', 'balanced', 'cinematic'];
let currentMoodId = records.mood || 'dusk';
let currentQualityId = records.quality || 'auto';
let currentLiveryId = records.livery || 'classic';
let currentMood = MOOD_PRESETS[currentMoodId];
let currentQuality = QUALITY_PRESETS[currentQualityId];

// Scene, Main Camera & Planar Mirror Camera
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(currentMood.fogColor.getHex(), currentMood.fogDensity);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.25, 2200);
const mirrorCamera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.25, 2200);
const LAKE_CLIP_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), -LAKE_Y + 0.04);
const EMPTY_CLIP_PLANES = [];

// Shared GPU Uniforms synchronized across Snow SSS, Frozen Lake & Sky
const sharedUniforms = {
  uNoiseStage: { value: 1.0 },
  uNormalStage: { value: 1.0 },
  uRoughStage: { value: 1.0 },
  uHdriStage: { value: 1.0 },
  uReflectionStage: { value: 1.0 },
  uSssStrength: { value: 1.0 },
  uClipBelowY: { value: -1e6 },
  uSunDir: { value: currentMood.sunDir.clone() },
  uSunColor: { value: currentMood.sunColor.clone() },
  uSssWarm: { value: currentMood.sssWarm.clone() },
  uSssCool: { value: currentMood.sssCool.clone() },
  uSkyHorizon: { value: currentMood.skyHorizon.clone() },
  uSkyZenith: { value: currentMood.skyZenith.clone() },
  uFogColor: { value: currentMood.fogColor.clone() },
  uFogDensity: { value: currentMood.fogDensity },
  uTime: { value: 0.0 },
};

// ============================================================================
// Lighting Rig (Texel-Stabilized Directional Sun + Alpine Hemisphere Fill)
// ============================================================================
const sunLight = new THREE.DirectionalLight(currentMood.sunColor, currentMood.sunIntensity);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(currentQuality.shadowSize, currentQuality.shadowSize);
const SHADOW_FRUSTUM = 84;
sunLight.shadow.camera.left = -SHADOW_FRUSTUM;
sunLight.shadow.camera.right = SHADOW_FRUSTUM;
sunLight.shadow.camera.top = SHADOW_FRUSTUM;
sunLight.shadow.camera.bottom = -SHADOW_FRUSTUM;
sunLight.shadow.camera.near = 10;
sunLight.shadow.camera.far = 360;
sunLight.shadow.bias = -0.00045;
sunLight.shadow.normalBias = 0.045;
scene.add(sunLight);
scene.add(sunLight.target);

const hemiLight = new THREE.HemisphereLight(
  currentMood.hemiSky,
  currentMood.hemiGround,
  currentMood.hemiIntensity
);
scene.add(hemiLight);

// ============================================================================
// Procedural HDR Twilight Sky Dome & PMREM Environment Baker
// ============================================================================
const skyDomeMat = createSkyDomeMaterial(currentMood);
const skyDomeMesh = new THREE.Mesh(new THREE.SphereGeometry(1550, 36, 24), skyDomeMat);
skyDomeMesh.frustumCulled = false;
scene.add(skyDomeMesh);

const pmremGenerator = new THREE.PMREMGenerator(renderer);
const skyBakeScene = new THREE.Scene();
const skyBakeMat = createSkyDomeMaterial(currentMood);
skyBakeMat.uniforms.uVolumetricHaze.value = 0.0;
const skyBakeSphere = new THREE.Mesh(new THREE.SphereGeometry(60, 28, 18), skyBakeMat);
skyBakeScene.add(skyBakeSphere);

let envPMREM = null;

function syncSkyUniforms(mat, mood, hdriOn, volOn) {
  mat.uniforms.uSunDir.value.copy(mood.sunDir);
  mat.uniforms.uSkyZenith.value.copy(mood.skyZenith);
  mat.uniforms.uSkyMid.value.copy(mood.skyMid);
  mat.uniforms.uSkyHorizon.value.copy(mood.skyHorizon);
  mat.uniforms.uSkyGround.value.copy(mood.skyGround);
  mat.uniforms.uSunGlowColor.value.copy(mood.sunGlowColor);
  mat.uniforms.uStarStrength.value = mood.starStrength;
  mat.uniforms.uAuroraStrength.value = mood.auroraStrength;
  mat.uniforms.uHazeColor.value.copy(mood.hazeColor);
  mat.uniforms.uHazeStrength.value = mood.hazeStrength;
  mat.uniforms.uHdriMode.value = hdriOn ? 1.0 : 0.0;
  mat.uniforms.uVolumetricHaze.value = volOn ? 1.0 : 0.0;
}

function bakeEnvironment(mood) {
  syncSkyUniforms(skyBakeMat, mood, true, false);
  const nextEnv = pmremGenerator.fromScene(skyBakeScene, 0.0, 0.1, 200);
  if (envPMREM) envPMREM.dispose();
  envPMREM = nextEnv;
}

// ============================================================================
// Offscreen Render Targets & Fullscreen Post-Processing Quad
// ============================================================================
let sceneRT = null;
let mirrorRT = null;
let bloomExtractRT = null;
let bloomBlurH_RT = null;
let bloomBlurV_RT = null;

const postScene = new THREE.Scene();
const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const postQuadGeo = new THREE.PlaneGeometry(2, 2);
const bloomExtractMat = createBloomExtractMaterial();
const bloomBlurMat = createBloomBlurMaterial();
const postProcessMat = createPostProcessMaterial();
const postQuad = new THREE.Mesh(postQuadGeo, postProcessMat);
postQuad.frustumCulled = false;
postScene.add(postQuad);

let rtWidth = 1;
let rtHeight = 1;

function createRenderTargets() {
  const dpr = Math.min(window.devicePixelRatio || 1, currentQuality.maxDpr);
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);

  rtWidth = Math.max(2, Math.floor(window.innerWidth * dpr));
  rtHeight = Math.max(2, Math.floor(window.innerHeight * dpr));

  const mirrorW = Math.max(128, Math.floor(rtWidth * currentQuality.mirrorScale));
  const mirrorH = Math.max(128, Math.floor(rtHeight * currentQuality.mirrorScale));
  const bloomW = Math.max(64, Math.floor(rtWidth * 0.25));
  const bloomH = Math.max(64, Math.floor(rtHeight * 0.25));

  if (sceneRT) sceneRT.dispose();
  if (mirrorRT) mirrorRT.dispose();
  if (bloomExtractRT) bloomExtractRT.dispose();
  if (bloomBlurH_RT) bloomBlurH_RT.dispose();
  if (bloomBlurV_RT) bloomBlurV_RT.dispose();

  const samples = isWebGL2 && currentQuality.samples > 0 ? currentQuality.samples : 0;

  sceneRT = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
    type: rtType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    samples,
  });

  mirrorRT = new THREE.WebGLRenderTarget(mirrorW, mirrorH, {
    type: rtType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    samples: 0,
  });

  const bloomOpts = {
    type: rtType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  };
  bloomExtractRT = new THREE.WebGLRenderTarget(bloomW, bloomH, bloomOpts);
  bloomBlurH_RT = new THREE.WebGLRenderTarget(bloomW, bloomH, bloomOpts);
  bloomBlurV_RT = new THREE.WebGLRenderTarget(bloomW, bloomH, bloomOpts);

  bloomExtractMat.uniforms.tScene.value = sceneRT.texture;
  bloomBlurMat.uniforms.uTexelSize.value.set(1 / bloomW, 1 / bloomH);
  postProcessMat.uniforms.tScene.value = sceneRT.texture;
  postProcessMat.uniforms.tBloom.value = bloomBlurV_RT.texture;

  if (track && track.lakeMaterial) {
    track.lakeMaterial.uniforms.tMirror.value = mirrorRT.texture;
  }

  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}

// ============================================================================
// Build Core World Systems (Textures, Track, Vehicles, FX, Audio)
// ============================================================================
const textures = createTextureLibrary();
let track = null;
createRenderTargets();
bakeEnvironment(currentMood);

track = createTrackWorld(scene, textures, sharedUniforms, mirrorRT.texture);
const vehicles = createVehicleManager(scene, track, textures);
const fx = createFXSystem(scene, textures);
const audio = createAudioEngine();

// ============================================================================
// 12-Stage Interactive Graphics Pipeline State + Cascade + Compare (B)
// ============================================================================
const stages = {};
PIPELINE_STAGES.forEach((s) => {
  stages[s.id] = true;
});

let comparingBaseline = false;
const cascade = {
  active: false,
  nextIdx: 0,
  timer: 0,
  interval: 2.5,
};

function getEffectiveStages() {
  if (!comparingBaseline) return stages;
  const off = {};
  for (let i = 0; i < PIPELINE_STAGES.length; i++) {
    off[PIPELINE_STAGES[i].id] = false;
  }
  return off;
}

function applyAllPipelineStates() {
  const eff = getEffectiveStages();
  const mood = currentMood;

  // Shared GPU uniforms
  sharedUniforms.uNoiseStage.value = eff.noise ? 1.0 : 0.0;
  sharedUniforms.uNormalStage.value = eff.normal ? 1.0 : 0.0;
  sharedUniforms.uRoughStage.value = eff.roughness ? 1.0 : 0.0;
  sharedUniforms.uHdriStage.value = eff.hdri ? 1.0 : 0.0;
  sharedUniforms.uReflectionStage.value = eff.reflection ? 1.0 : 0.0;
  sharedUniforms.uSssStrength.value = eff.sss ? 1.0 : 0.0;

  sharedUniforms.uSunDir.value.copy(mood.sunDir);
  sharedUniforms.uSunColor.value.copy(eff.hdri ? mood.sunColor : mood.baselineSunColor);
  sharedUniforms.uSssWarm.value.copy(mood.sssWarm);
  sharedUniforms.uSssCool.value.copy(mood.sssCool);
  sharedUniforms.uSkyHorizon.value.copy(mood.skyHorizon);
  sharedUniforms.uSkyZenith.value.copy(mood.skyZenith);

  // Stage 5: HDRI Sky & PMREM Environment
  scene.environment = eff.hdri ? envPMREM.texture : null;
  syncSkyUniforms(skyDomeMat, mood, eff.hdri, eff.volumetric);

  sunLight.color.copy(eff.hdri ? mood.sunColor : mood.baselineSunColor);
  sunLight.intensity = eff.hdri ? mood.sunIntensity : mood.baselineSunIntensity;
  hemiLight.color.copy(eff.hdri ? mood.hemiSky : new THREE.Color(0xcbdbf0));
  hemiLight.groundColor.copy(eff.hdri ? mood.hemiGround : new THREE.Color(0x8899ad));
  hemiLight.intensity = eff.hdri ? mood.hemiIntensity : mood.baselineHemiIntensity;

  scene.fog.color.copy(eff.hdri ? mood.fogColor : mood.baselineFogColor);
  scene.fog.density = eff.hdri ? mood.fogDensity : mood.baselineFogDensity;
  sharedUniforms.uFogColor.value.copy(scene.fog.color);
  sharedUniforms.uFogDensity.value = scene.fog.density;

  // Stage 6: Soft Shadows
  const shadowsChanged = renderer.shadowMap.enabled !== eff.shadows;
  renderer.shadowMap.enabled = eff.shadows;
  sunLight.castShadow = eff.shadows;
  if (shadowsChanged) {
    renderer.shadowMap.needsUpdate = true;
  }

  // World, Vehicles & Particles
  track.applyPipelineStages(eff);
  vehicles.applyPipelineStages(eff, mood, elapsedTime);
  fx.applyPipelineStage(eff.particles);

  // Stage 11 & 12: Post-processing
  postProcessMat.uniforms.uMotionBlur.value = eff.motionBlur ? 1.0 : 0.0;
  postProcessMat.uniforms.uColorGrade.value = eff.colorGrade ? 1.0 : 0.0;
  postProcessMat.uniforms.uExposure.value = mood.exposure;
  postProcessMat.uniforms.uGradeShadow.value.copy(mood.gradeShadow);
  postProcessMat.uniforms.uGradeHighlight.value.copy(mood.gradeHighlight);

  ui.syncPipelineUI(stages, comparingBaseline, cascade.active);
}

function setPreset(mode) {
  stopCascade();
  const val = mode === 'max';
  for (let i = 0; i < PIPELINE_STAGES.length; i++) {
    stages[PIPELINE_STAGES[i].id] = val;
  }
  applyAllPipelineStates();
  audio.playUiClick(val);
}

function startCascade() {
  for (let i = 0; i < PIPELINE_STAGES.length; i++) {
    stages[PIPELINE_STAGES[i].id] = false;
  }
  cascade.active = true;
  cascade.nextIdx = 0;
  cascade.timer = 0.85; // First stage pops in quickly after baseline preview
  applyAllPipelineStates();
  ui.showEventToast('LOW-POLY BASELINE → DEMO CASCADE', 1.8);
}

function stopCascade() {
  if (!cascade.active) return;
  cascade.active = false;
  ui.showCascadeStage(0, null);
  ui.syncPipelineUI(stages, comparingBaseline, false);
}

function setMood(moodId) {
  if (!MOOD_PRESETS[moodId]) return;
  currentMoodId = moodId;
  currentMood = MOOD_PRESETS[moodId];
  records.mood = moodId;
  saveRecords(records);
  bakeEnvironment(currentMood);
  applyAllPipelineStates();
  ui.syncMoodAndQuality(currentMoodId, currentQualityId, currentLiveryId);
}

function setQuality(qualityId) {
  if (!QUALITY_PRESETS[qualityId]) return;
  currentQualityId = qualityId;
  currentQuality = QUALITY_PRESETS[qualityId];
  records.quality = qualityId;
  saveRecords(records);

  if (sunLight.shadow.map) {
    sunLight.shadow.map.dispose();
    sunLight.shadow.map = null;
  }
  sunLight.shadow.mapSize.set(currentQuality.shadowSize, currentQuality.shadowSize);
  createRenderTargets();
  applyAllPipelineStates();
  ui.syncMoodAndQuality(currentMoodId, currentQualityId, currentLiveryId);
  ui.showEventToast(`QUALITY: ${currentQuality.label}`, 1.4);
}

function cycleQuality() {
  const idx = (QUALITY_ORDER.indexOf(currentQualityId) + 1) % QUALITY_ORDER.length;
  setQuality(QUALITY_ORDER[idx]);
}

function setLivery(liveryId) {
  if (!HERO_LIVERIES[liveryId]) return;
  currentLiveryId = liveryId;
  records.livery = liveryId;
  saveRecords(records);
  vehicles.setPlayerLivery(HERO_LIVERIES[liveryId]);
  ui.syncMoodAndQuality(currentMoodId, currentQualityId, currentLiveryId);
  audio.playUiClick(true);
}

// ============================================================================
// Game State Machine & Race Session Management
// ============================================================================
let gameState = GAME_STATES.TITLE;
let isFreeRoam = false;
let totalLaps = 2;
let raceTime = 0;
let countdownTimer = 0;
let lastCountdownStep = -1;
let prevPlayerRank = 4;
let prevPlayerLap = 1;
let lastSectorIdx = 0;
let cameraModeIdx = 0;
let elapsedTime = 0;
let accumulator = 0;
let contextLost = false;

// Photo / Pause orbit spherical state
const photoOrbit = {
  theta: 0.65,
  phi: 1.24,
  radius: 7.4,
  dragging: false,
  lastX: 0,
  lastY: 0,
};

function beginSession(freeRoamMode, cfg) {
  audio.unlock();
  isFreeRoam = freeRoamMode;
  totalLaps = cfg ? cfg.laps : totalLaps;
  raceTime = 0;
  prevPlayerRank = freeRoamMode ? 1 : 4;
  prevPlayerLap = 1;
  lastSectorIdx = 0;

  vehicles.placeOnGrid(freeRoamMode);
  fx.reset();
  snapCameraToCar();

  if (cfg) {
    if (cfg.startPipe === 'baseline') setPreset('baseline');
    else if (cfg.startPipe === 'cascade') startCascade();
    else setPreset('max');
  }

  audio.setPaused(false);

  if (freeRoamMode) {
    gameState = GAME_STATES.RACING;
    ui.setGameState(gameState, true);
    ui.showEventToast('FREE ROAM · TAP ❚❚ FOR PHOTO ORBIT', 2.2);
  } else {
    gameState = GAME_STATES.COUNTDOWN;
    countdownTimer = 3.2;
    lastCountdownStep = 4;
    ui.setGameState(gameState, false);
  }
}

function enterPauseOrPhoto() {
  if (gameState === GAME_STATES.RACING) {
    gameState = GAME_STATES.PHOTO;
    audio.setPaused(true);
    photoOrbit.theta = vehicles.playerCar.yaw + 2.45;
    photoOrbit.phi = 1.26;
    photoOrbit.radius = 7.2;
    ui.setGameState(gameState, isFreeRoam);
  } else if (gameState === GAME_STATES.PAUSED || gameState === GAME_STATES.PHOTO) {
    gameState = GAME_STATES.RACING;
    audio.setPaused(false);
    ui.setGameState(gameState, isFreeRoam);
  }
}

function returnToTitle() {
  stopCascade();
  gameState = GAME_STATES.TITLE;
  isFreeRoam = false;
  raceTime = 0;
  audio.setPaused(true);
  vehicles.placeOnGrid(false);
  fx.reset();
  ui.setGameState(gameState, false);
}

// ============================================================================
// UI Binding
// ============================================================================
const ui = createUI(track, {
  onToggleStage(stageId) {
    audio.unlock();
    stopCascade();
    stages[stageId] = !stages[stageId];
    applyAllPipelineStates();
    audio.playUiClick(stages[stageId]);
  },
  onSetPreset(mode) {
    audio.unlock();
    setPreset(mode);
  },
  onToggleCascade() {
    audio.unlock();
    if (cascade.active) stopCascade();
    else startCascade();
  },
  onCompareHold(holding) {
    if (comparingBaseline !== holding) {
      comparingBaseline = holding;
      applyAllPipelineStates();
    }
  },
  onCycleMood() {
    audio.unlock();
    const nextIdx = (MOOD_ORDER.indexOf(currentMoodId) + 1) % MOOD_ORDER.length;
    setMood(MOOD_ORDER[nextIdx]);
    ui.showEventToast(`ATMOSPHERE: ${currentMood.name}`, 1.5);
  },
  onSelectMood(moodId) {
    audio.unlock();
    setMood(moodId);
  },
  onSelectLivery(liveryId) {
    audio.unlock();
    setLivery(liveryId);
  },
  onSelectQuality(qualityId) {
    audio.unlock();
    setQuality(qualityId);
  },
  onCycleQuality() {
    audio.unlock();
    cycleQuality();
  },
  onStartRace(cfg) {
    beginSession(false, cfg);
  },
  onStartFreeRoam(cfg) {
    beginSession(true, cfg);
  },
  onCycleCamera() {
    cameraModeIdx = (cameraModeIdx + 1) % CAMERA_MODES.length;
    ui.showEventToast(`CAMERA: ${CAMERA_MODES[cameraModeIdx]}`, 1.1);
  },
  onToggleMute() {
    audio.unlock();
    audio.setMuted(!audio.isMuted());
    ui.syncMuteUI(audio.isMuted());
  },
  onTogglePause() {
    enterPauseOrPhoto();
  },
  onResetCar() {
    if (gameState === GAME_STATES.RACING) {
      vehicles.resetCarToTrack(vehicles.playerCar);
      ui.showEventToast('RESET TO STAGE CENTERLINE', 1.2);
    }
  },
  onRestart() {
    beginSession(isFreeRoam, null);
  },
  onBackToTitle() {
    returnToTitle();
  },
});

ui.syncRecords(records);
vehicles.setPlayerLivery(HERO_LIVERIES[currentLiveryId] || HERO_LIVERIES.classic);
ui.syncMoodAndQuality(currentMoodId, currentQualityId, currentLiveryId);
ui.syncMuteUI(audio.isMuted());

// Place cars on grid for the live orbiting Main Menu immediately
vehicles.placeOnGrid(false);
applyAllPipelineStates();
ui.setGameState(GAME_STATES.TITLE, false);

// ============================================================================
// Input Handling (Keyboard + Photo Orbit Pointer Drag/Zoom)
// ============================================================================
const keys = Object.create(null);

const STAGE_HOTKEYS = {};
PIPELINE_STAGES.forEach((s) => {
  STAGE_HOTKEYS[s.key] = s.id;
});

window.addEventListener('keydown', (e) => {
  audio.unlock();
  const code = e.code;
  const key = e.key;

  if (
    code === 'Space' ||
    code === 'ArrowUp' ||
    code === 'ArrowDown' ||
    code === 'ArrowLeft' ||
    code === 'ArrowRight'
  ) {
    e.preventDefault();
  }

  keys[code] = true;

  if (e.repeat) return;

  // Hold B for instant Before/After raw low-poly comparison
  if (code === 'KeyB') {
    if (!comparingBaseline) {
      comparingBaseline = true;
      applyAllPipelineStates();
    }
    return;
  }

  // Hotkeys 1..9, 0, -, = toggle graphics stages 1..12
  if (STAGE_HOTKEYS[key]) {
    stopCascade();
    const id = STAGE_HOTKEYS[key];
    stages[id] = !stages[id];
    applyAllPipelineStates();
    audio.playUiClick(stages[id]);
    return;
  }

  if (code === 'KeyF') {
    ui.toggleFullscreen();
    return;
  }

  if (code === 'KeyM') {
    audio.setMuted(!audio.isMuted());
    ui.syncMuteUI(audio.isMuted());
    return;
  }

  if (code === 'KeyC' && (gameState === GAME_STATES.RACING || gameState === GAME_STATES.COUNTDOWN)) {
    cameraModeIdx = (cameraModeIdx + 1) % CAMERA_MODES.length;
    ui.showEventToast(`CAMERA: ${CAMERA_MODES[cameraModeIdx]}`, 1.1);
    return;
  }

  if (code === 'KeyR' && gameState === GAME_STATES.RACING) {
    vehicles.resetCarToTrack(vehicles.playerCar);
    ui.showEventToast('RESET TO STAGE CENTERLINE', 1.2);
    return;
  }

  if (code === 'KeyP' || code === 'Escape') {
    if (gameState === GAME_STATES.RACING || gameState === GAME_STATES.PAUSED || gameState === GAME_STATES.PHOTO) {
      enterPauseOrPhoto();
    }
    return;
  }

  if (code === 'KeyH' && (gameState === GAME_STATES.PAUSED || gameState === GAME_STATES.PHOTO)) {
    ui.toggleCleanPhotoUI();
  }
});

window.addEventListener('keyup', (e) => {
  keys[e.code] = false;
  if (e.code === 'KeyB' && comparingBaseline) {
    comparingBaseline = false;
    applyAllPipelineStates();
  }
});

window.addEventListener('blur', () => {
  for (const k in keys) keys[k] = false;
  if (comparingBaseline) {
    comparingBaseline = false;
    applyAllPipelineStates();
  }
});

// Pointer drag & wheel orbit in Pause / Photo Mode
canvas.addEventListener('pointerdown', (e) => {
  audio.unlock();
  if (gameState === GAME_STATES.PHOTO || gameState === GAME_STATES.PAUSED) {
    photoOrbit.dragging = true;
    photoOrbit.lastX = e.clientX;
    photoOrbit.lastY = e.clientY;
  }
});

window.addEventListener('pointermove', (e) => {
  if (!photoOrbit.dragging) return;
  const dx = e.clientX - photoOrbit.lastX;
  const dy = e.clientY - photoOrbit.lastY;
  photoOrbit.lastX = e.clientX;
  photoOrbit.lastY = e.clientY;
  photoOrbit.theta -= dx * 0.0065;
  photoOrbit.phi = clamp(photoOrbit.phi - dy * 0.0055, 0.22, 1.48);
});

window.addEventListener('pointerup', () => {
  photoOrbit.dragging = false;
});

canvas.addEventListener(
  'wheel',
  (e) => {
    if (gameState === GAME_STATES.PHOTO || gameState === GAME_STATES.PAUSED) {
      e.preventDefault();
      photoOrbit.radius = clamp(photoOrbit.radius + e.deltaY * 0.006, 3.6, 22.0);
    }
  },
  { passive: false }
);

// Resize & WebGL Context-Loss Handlers
window.addEventListener('resize', () => {
  if (!contextLost) createRenderTargets();
});

canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  contextLost = true;
  ui.showContextLost(true);
});

canvas.addEventListener('webglcontextrestored', () => {
  contextLost = false;
  ui.showContextLost(false);
  createRenderTargets();
  bakeEnvironment(currentMood);
  applyAllPipelineStates();
});

// ============================================================================
// Spring-Damped Multi-Mode Camera Rig (Pre-allocated Scratch Vectors)
// ============================================================================
const camPosCur = new THREE.Vector3();
const camLookCur = new THREE.Vector3();
const _camPosDes = new THREE.Vector3();
const _camLookDes = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _mirrorLook = new THREE.Vector3();
const _mirrorVP = new THREE.Matrix4();
const _sunFocus = new THREE.Vector3();
const _sunUp = new THREE.Vector3(0, 1, 0);
const _sunRight = new THREE.Vector3();
const _sunOrthoUp = new THREE.Vector3();
const _camSurf = {};
const _playerScreen = new THREE.Vector3();
let camLandingPunch = 0;

function snapCameraToCar() {
  const car = vehicles.playerCar;
  const fx = Math.sin(car.yaw);
  const fz = Math.cos(car.yaw);
  camPosCur.set(car.pos.x - fx * 7.6, car.pos.y + 3.1, car.pos.z - fz * 7.6);
  camLookCur.set(car.pos.x + fx * 6.0, car.pos.y + 1.25, car.pos.z + fz * 6.0);
  camera.position.copy(camPosCur);
  camera.lookAt(camLookCur);
}

snapCameraToCar();

function updateCamera(dt) {
  const car = vehicles.playerCar;
  const fx = Math.sin(car.yaw);
  const fz = Math.cos(car.yaw);

  if (gameState === GAME_STATES.TITLE) {
    // Graceful cinematic orbit showcasing car #56 cleanly to the right of the Main Menu
    const angle = elapsedTime * 0.22 + car.yaw + 0.58;
    const rad = window.innerWidth > window.innerHeight ? 6.8 : 7.4;
    const isLandscape = window.innerWidth > window.innerHeight;
    const leftShift = isLandscape ? 1.55 : 0.0;
    const upShift = isLandscape ? 0.92 : 0.35;
    _camPosDes.set(
      car.pos.x + Math.sin(angle) * rad,
      car.pos.y + 1.95 + Math.sin(elapsedTime * 0.45) * 0.22,
      car.pos.z + Math.cos(angle) * rad
    );
    _camLookDes.set(
      car.pos.x - Math.cos(angle) * leftShift,
      car.pos.y + upShift,
      car.pos.z + Math.sin(angle) * leftShift
    );
    camPosCur.lerp(_camPosDes, clamp(dt * 5.0, 0, 1));
    camLookCur.lerp(_camLookDes, clamp(dt * 6.0, 0, 1));
    camera.fov = damp(camera.fov, isLandscape ? 50 : 56, 4, dt);
    camera.updateProjectionMatrix();
    camera.position.copy(camPosCur);
    camera.lookAt(camLookCur);
    return;
  }

  if (gameState === GAME_STATES.PHOTO || gameState === GAME_STATES.PAUSED) {
    const sinP = Math.sin(photoOrbit.phi);
    _camPosDes.set(
      car.pos.x + Math.sin(photoOrbit.theta) * sinP * photoOrbit.radius,
      car.pos.y + 0.9 + Math.cos(photoOrbit.phi) * photoOrbit.radius,
      car.pos.z + Math.cos(photoOrbit.theta) * sinP * photoOrbit.radius
    );
    track.sampleSurface(_camPosDes.x, _camPosDes.z, _camSurf);
    if (_camPosDes.y < _camSurf.height + 0.55) _camPosDes.y = _camSurf.height + 0.55;
    _camLookDes.set(car.pos.x, car.pos.y + 0.95, car.pos.z);

    camPosCur.lerp(_camPosDes, clamp(dt * 12, 0, 1));
    camLookCur.lerp(_camLookDes, clamp(dt * 12, 0, 1));
    camera.fov = damp(camera.fov, 54, 6, dt);
    camera.updateProjectionMatrix();
    camera.position.copy(camPosCur);
    camera.lookAt(camLookCur);
    return;
  }

  if (gameState === GAME_STATES.FINISHED) {
    const angle = elapsedTime * 0.35 + car.yaw + 0.8;
    _camPosDes.set(
      car.pos.x + Math.sin(angle) * 8.2,
      car.pos.y + 2.8,
      car.pos.z + Math.cos(angle) * 8.2
    );
    _camLookDes.set(car.pos.x, car.pos.y + 1.0, car.pos.z);
    camPosCur.lerp(_camPosDes, clamp(dt * 4, 0, 1));
    camLookCur.lerp(_camLookDes, clamp(dt * 5, 0, 1));
    camera.position.copy(camPosCur);
    camera.lookAt(camLookCur);
    return;
  }

  // Driving camera modes: CHASE, HOOD, BUMPER
  const mode = CAMERA_MODES[cameraModeIdx];
  const speedNorm = clamp(car.speed / 48, 0, 1);
  if (car.events.landImpact > 0.15) {
    camLandingPunch = Math.max(camLandingPunch, car.events.landImpact * 0.35);
  }
  camLandingPunch = damp(camLandingPunch, 0, 10, dt);

  if (mode === 'HOOD') {
    const hoodX = car.pos.x + fx * 0.55;
    const hoodY = car.pos.y + 1.44 + car.heave * 0.7 - camLandingPunch * 0.4;
    const hoodZ = car.pos.z + fz * 0.55;
    camera.position.set(hoodX, hoodY, hoodZ);
    camera.lookAt(car.pos.x + fx * 28, car.pos.y + 1.25 - car.pitch * 8, car.pos.z + fz * 28);
    camera.fov = damp(camera.fov, 66 + speedNorm * 10 + (car.boostTimer > 0 ? 4 : 0), 6, dt);
    camera.updateProjectionMatrix();
    return;
  }

  if (mode === 'BUMPER') {
    const bumpX = car.pos.x + fx * 2.15;
    const bumpY = car.pos.y + 0.76 + car.heave * 0.6 - camLandingPunch * 0.35;
    const bumpZ = car.pos.z + fz * 2.15;
    camera.position.set(bumpX, bumpY, bumpZ);
    camera.lookAt(car.pos.x + fx * 30, car.pos.y + 0.85, car.pos.z + fz * 30);
    camera.fov = damp(camera.fov, 72 + speedNorm * 11 + (car.boostTimer > 0 ? 4 : 0), 6, dt);
    camera.updateProjectionMatrix();
    return;
  }

  // CHASE: Spring-damped rally cam that swings slightly with drift velocity to show sideways stance
  let dirX = fx;
  let dirZ = fz;
  if (car.speed > 6.5 && car.forwardSpeed > 2.0) {
    const vxN = car.vel.x / car.speed;
    const vzN = car.vel.z / car.speed;
    dirX = lerp(fx, vxN, 0.34);
    dirZ = lerp(fz, vzN, 0.34);
    const dLen = Math.hypot(dirX, dirZ) || 1;
    dirX /= dLen;
    dirZ /= dLen;
  }

  const widePhone = camera.aspect > 1.85 && window.innerHeight < 520;
  const dist = lerp(widePhone ? 6.4 : 7.0, widePhone ? 7.45 : 8.15, speedNorm) + (car.boostTimer > 0 ? 0.55 : 0);
  const height = lerp(widePhone ? 2.45 : 2.75, widePhone ? 2.85 : 3.15, speedNorm) - camLandingPunch;
  _camPosDes.set(car.pos.x - dirX * dist, car.pos.y + height, car.pos.z - dirZ * dist);

  // Keep chase camera smoothly above snowbanks & terrain hills
  track.sampleSurface(_camPosDes.x, _camPosDes.z, _camSurf);
  if (_camPosDes.y < _camSurf.height + 1.15) {
    _camPosDes.y = _camSurf.height + 1.15;
  }

  _camLookDes.set(car.pos.x + fx * 7.5, car.pos.y + (widePhone ? 1.12 : 1.25), car.pos.z + fz * 7.5);

  const posLambda = 8.5 + speedNorm * 4.5;
  camPosCur.lerp(_camPosDes, 1 - Math.exp(-posLambda * dt));
  camLookCur.lerp(_camLookDes, 1 - Math.exp(-14.0 * dt));

  const targetFov = (widePhone ? 64 : 60) + speedNorm * 13 + (car.boostTimer > 0 ? 4.5 : 0);
  camera.fov = damp(camera.fov, targetFov, 5.5, dt);
  camera.updateProjectionMatrix();
  camera.position.copy(camPosCur);
  camera.lookAt(camLookCur);
}

// ============================================================================
// Texel-Stabilized Directional Shadow Map Follow
// ============================================================================
function updateShadowFrustum() {
  if (!sunLight.castShadow) return;
  const car = vehicles.playerCar;
  const fx = Math.sin(car.yaw);
  const fz = Math.cos(car.yaw);
  _sunFocus.set(car.pos.x + fx * 22, car.pos.y, car.pos.z + fz * 22);

  // Snap focus point in light-space texel increments to completely eliminate shadow swimming
  const sunDir = currentMood.sunDir;
  _sunRight.crossVectors(_sunUp, sunDir).normalize();
  _sunOrthoUp.crossVectors(sunDir, _sunRight).normalize();

  const texelSize = (SHADOW_FRUSTUM * 2) / currentQuality.shadowSize;
  const uProj = Math.round(_sunFocus.dot(_sunRight) / texelSize) * texelSize;
  const vProj = Math.round(_sunFocus.dot(_sunOrthoUp) / texelSize) * texelSize;
  const dProj = _sunFocus.dot(sunDir);

  sunLight.target.position
    .copy(_sunRight)
    .multiplyScalar(uProj)
    .addScaledVector(_sunOrthoUp, vProj)
    .addScaledVector(sunDir, dProj);
  sunLight.position.copy(sunLight.target.position).addScaledVector(sunDir, 155);
  sunLight.target.updateMatrixWorld();
}

// ============================================================================
// Player Control Polling (Keyboard + Continuous Multi-Touch Slide-Steer)
// ============================================================================
const playerCtrl = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

function pollPlayerControls() {
  const t = ui.touchState;
  const gas = (keys.KeyW || keys.ArrowUp || t.gas) ? 1 : 0;
  const brk = (keys.KeyS || keys.ArrowDown || t.brake) ? 1 : 0;
  const keySteer = ((keys.KeyA || keys.ArrowLeft) ? 1 : 0) - ((keys.KeyD || keys.ArrowRight) ? 1 : 0);
  const steer = keySteer !== 0 ? keySteer : (Math.abs(t.steerAnalog) > 0.01 ? t.steerAnalog : (t.left ? 1 : 0) - (t.right ? 1 : 0));
  const hb = (keys.Space || t.handbrake) ? 1 : 0;

  playerCtrl.throttle = gas;
  playerCtrl.brake = brk;
  playerCtrl.steer = clamp(steer, -1, 1);
  playerCtrl.handbrake = hb;
}

// ============================================================================
// Multi-Pass Render Pipeline (Planar Mirror -> Scene -> Selective Bloom -> Post)
// ============================================================================
function renderFrame() {
  const eff = getEffectiveStages();
  const car = vehicles.playerCar;

  // Keep sky dome horizontally centered on camera so horizon & lake reflections are infinite
  skyDomeMesh.position.set(camera.position.x, LAKE_Y, camera.position.z);
  skyDomeMat.uniforms.uTime.value = elapsedTime;
  sharedUniforms.uTime.value = elapsedTime;
  vehicles.updateVolumetricTime(elapsedTime, currentMood);

  updateShadowFrustum();

  // PASS 1: Planar Lake Mirror Reflection Pass (Stage 7)
  // Skipped completely when Stage 7 OFF or camera is far from Frozen Mirror Lake
  const distToLake = camera.position.distanceTo(track.lakeCenter);
  if (eff.reflection && distToLake < 640 && camera.position.y > LAKE_Y + 0.12) {
    mirrorCamera.fov = camera.fov;
    mirrorCamera.aspect = camera.aspect;
    mirrorCamera.near = camera.near;
    mirrorCamera.far = camera.far;
    mirrorCamera.position.set(
      camera.position.x,
      2.0 * LAKE_Y - camera.position.y,
      camera.position.z
    );

    camera.getWorldDirection(_camFwd);
    _mirrorLook.set(
      camera.position.x + _camFwd.x * 50,
      2.0 * LAKE_Y - (camera.position.y + _camFwd.y * 50),
      camera.position.z + _camFwd.z * 50
    );
    mirrorCamera.up.set(0, 1, 0);
    mirrorCamera.lookAt(_mirrorLook);
    mirrorCamera.updateMatrixWorld();
    mirrorCamera.updateProjectionMatrix();

    _mirrorVP.multiplyMatrices(mirrorCamera.projectionMatrix, mirrorCamera.matrixWorldInverse);
    track.lakeMaterial.uniforms.uMirrorMatrix.value.copy(_mirrorVP);

    // Hide lake mesh & skip shadow re-render to guarantee zero recursive artifacts & fast FPS
    track.lakeMesh.visible = false;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    sharedUniforms.uClipBelowY.value = LAKE_Y - 0.06;
    renderer.clippingPlanes = [LAKE_CLIP_PLANE];

    renderer.setRenderTarget(mirrorRT);
    renderer.clear(true, true, false);
    renderer.render(scene, mirrorCamera);

    // Restore main pass state cleanly
    renderer.clippingPlanes = EMPTY_CLIP_PLANES;
    sharedUniforms.uClipBelowY.value = -1e6;
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    track.lakeMesh.visible = true;
  }

  // PASS 2: Main Linear HDR Scene Render Pass -> sceneRT
  renderer.setRenderTarget(sceneRT);
  renderer.clear(true, true, false);
  renderer.render(scene, camera);

  // PASS 3: Selective Quarter-Res HDR Bloom (when Stage 12 Color Grade is ON)
  if (eff.colorGrade) {
    postQuad.material = bloomExtractMat;
    renderer.setRenderTarget(bloomExtractRT);
    renderer.render(postScene, postCamera);

    postQuad.material = bloomBlurMat;
    bloomBlurMat.uniforms.tInput.value = bloomExtractRT.texture;
    bloomBlurMat.uniforms.uDirection.value.set(1, 0);
    renderer.setRenderTarget(bloomBlurH_RT);
    renderer.render(postScene, postCamera);

    bloomBlurMat.uniforms.tInput.value = bloomBlurH_RT.texture;
    bloomBlurMat.uniforms.uDirection.value.set(0, 1);
    renderer.setRenderTarget(bloomBlurV_RT);
    renderer.render(postScene, postCamera);
  }

  // PASS 4: Master Fullscreen Post-Process (Motion Blur + ACES + Grade + sRGB) -> Screen
  const speedNorm =
    gameState === GAME_STATES.RACING ? clamp(car.speed / 48, 0, 1) : 0;
  const steerBlur =
    gameState === GAME_STATES.RACING ? clamp(car.yawRate * 0.45, -1, 1) : 0;

  // Project player car center onto screen space so radial blur keeps #56 crisp
  _playerScreen.set(car.pos.x, car.pos.y + 0.9, car.pos.z).project(camera);
  const focusX = clamp(_playerScreen.x * 0.5 + 0.5, 0.32, 0.68);
  const focusY = clamp(_playerScreen.y * 0.5 + 0.5, 0.28, 0.62);

  postProcessMat.uniforms.uSpeedNorm.value = speedNorm;
  postProcessMat.uniforms.uSteerBlur.value = steerBlur;
  postProcessMat.uniforms.uBlurCenter.value.set(focusX, focusY);
  postProcessMat.uniforms.uTime.value = elapsedTime;

  postQuad.material = postProcessMat;
  renderer.setRenderTarget(null);
  renderer.render(postScene, postCamera);
}

// ============================================================================
// Fixed-Timestep Simulation & Main Animation Loop
// ============================================================================
let lastTime = performance.now();
let smoothFps = 60;

function tick(now) {
  requestAnimationFrame(tick);
  if (contextLost) return;

  const rawDt = Math.min((now - lastTime) * 0.001, MAX_FRAME_DT);
  lastTime = now;
  const dt = Math.max(rawDt, 0.0001);
  smoothFps = damp(smoothFps, 1 / dt, 4.0, dt);

  const isPaused = gameState === GAME_STATES.PAUSED || gameState === GAME_STATES.PHOTO;
  if (!isPaused) {
    elapsedTime += dt;
  }

  // Update Demo Cascade Sequencer (works while racing, on title, or in photo mode!)
  if (cascade.active) {
    cascade.timer -= dt;
    if (cascade.timer <= 0) {
      if (cascade.nextIdx < PIPELINE_STAGES.length) {
        const st = PIPELINE_STAGES[cascade.nextIdx];
        stages[st.id] = true;
        ui.showCascadeStage(cascade.nextIdx, st);
        audio.playUiClick(true);
        cascade.nextIdx++;
        cascade.timer = cascade.interval;
        applyAllPipelineStates();
      } else {
        cascade.active = false;
        ui.syncPipelineUI(stages, comparingBaseline, false);
        ui.showEventToast('ALL 12 STAGES ACTIVE — CINEMATIC MAX', 2.2);
      }
    }
  }

  // Handle FIA Start Lights & 3-2-1-GO! Countdown
  if (gameState === GAME_STATES.COUNTDOWN) {
    countdownTimer -= dt;
    const step = Math.ceil(countdownTimer);
    if (step !== lastCountdownStep) {
      lastCountdownStep = step;
      if (step >= 1 && step <= 3) {
        ui.showCountdown(step, String(step), false);
        audio.playCountdownBeep(false);
      } else if (step <= 0) {
        ui.showCountdown(0, 'GO!', true);
        audio.playCountdownBeep(true);
        gameState = GAME_STATES.RACING;
        ui.setGameState(gameState, false);
        ui.showEventToast('STAGE 01 · GO!', 1.2);
      }
    }
  }

  // Fixed-timestep 1/60s rally physics simulation
  if (!isPaused) {
    accumulator = Math.min(accumulator + dt, MAX_FRAME_DT * 2);
    pollPlayerControls();

    while (accumulator >= FIXED_DT) {
      accumulator -= FIXED_DT;
      const allowDrive = gameState === GAME_STATES.RACING || gameState === GAME_STATES.FINISHED;
      if (gameState === GAME_STATES.RACING) {
        raceTime += FIXED_DT;
      }

      vehicles.update(
        FIXED_DT,
        elapsedTime,
        playerCtrl,
        raceTime,
        totalLaps,
        isFreeRoam,
        allowDrive
      );

      // Drift-exit Turbo Boost & Sector announcements (both Race & Free Roam!)
      if (gameState === GAME_STATES.RACING) {
        const pCar = vehicles.playerCar;
        if (pCar.events.boostTriggered) {
          ui.showEventToast('DRIFT EXIT · TURBO BOOST!', 1.15);
        }

        const relT = ((pCar.splineT - track.startT) % 1 + 1) % 1;
        const secIdx = relT > 0.72 ? 3 : relT > 0.50 ? 2 : relT > 0.28 ? 1 : 0;
        if (secIdx !== lastSectorIdx && raceTime > 4.0) {
          lastSectorIdx = secIdx;
          if (secIdx === 1) ui.showEventToast('SECTOR 2 · ALPINE VALLEY', 1.6);
          else if (secIdx === 2) ui.showEventToast('SECTOR 3 · FROZEN MIRROR LAKE', 1.9);
          else if (secIdx === 3) ui.showEventToast('SECTOR 4 · SWITCHBACK CREST', 1.6);
        }
      }

      // Check race events (Overtake, Lap Complete, Finish!)
      if (gameState === GAME_STATES.RACING && !isFreeRoam) {
        const standings = vehicles.getStandings();
        const playerPos = standings.indexOf(vehicles.playerCar) + 1;
        if (playerPos < prevPlayerRank && raceTime > 3.5) {
          ui.showEventToast(`OVERTAKE! P${playerPos}`, 1.7);
          audio.playOvertakeStinger();
        }
        prevPlayerRank = playerPos;

        const curLap = Math.max(1, vehicles.playerCar.lap);
        if (curLap > prevPlayerLap && curLap <= totalLaps) {
          prevPlayerLap = curLap;
          ui.showEventToast(curLap === totalLaps ? 'FINAL LAP!' : `LAP ${curLap} / ${totalLaps}`, 1.9);
          audio.playLapChime();
        }

        if (vehicles.playerCar.finished) {
          gameState = GAME_STATES.FINISHED;
          audio.playFinishFanfare();

          const p = vehicles.playerCar;
          let isNewRecord = false;
          if (Number.isFinite(p.bestLapTime) && (!records.bestLap || p.bestLapTime < records.bestLap)) {
            records.bestLap = p.bestLapTime;
            isNewRecord = true;
          }
          if (totalLaps === 2 && (!records.bestRace || p.finishTime < records.bestRace)) {
            records.bestRace = p.finishTime;
            isNewRecord = true;
          }
          if (isNewRecord) {
            saveRecords(records);
            ui.syncRecords(records);
          }

          ui.setGameState(gameState, false);
          ui.showPodium({
            position: playerPos,
            totalTime: p.finishTime,
            bestLap: p.bestLapTime,
            topSpeed: p.topSpeedKmh,
            driftDist: p.driftDist,
            airTime: p.totalAirTime,
            standings,
            isNewRecord,
          });
        }
      }
    }

    // Update camera before particles so ambient snowfall wraps accurately around camera
    updateCamera(dt);
    fx.update(dt, elapsedTime, vehicles.cars, camera.position, currentMood, rtHeight);
    audio.update(vehicles.playerCar, currentMood, gameState === GAME_STATES.RACING || gameState === GAME_STATES.COUNTDOWN);
  } else {
    updateCamera(dt);
    audio.update(vehicles.playerCar, currentMood, false);
  }

  // Update HUD Telemetry
  if (gameState === GAME_STATES.RACING || gameState === GAME_STATES.COUNTDOWN) {
    const standings = vehicles.getStandings();
    const pos = standings.indexOf(vehicles.playerCar) + 1;

    // Live split delta compared against stored personal best lap
    let splitDelta = NaN;
    if (records.bestLap && vehicles.playerCar.lap >= 1 && gameState === GAME_STATES.RACING) {
      const lapElapsed = raceTime - vehicles.playerCar.lapStartTime;
      const relT = ((vehicles.playerCar.splineT - track.startT) % 1 + 1) % 1;
      if (relT > 0.05 && relT < 0.98) {
        splitDelta = lapElapsed - records.bestLap * relT;
      }
    }

    ui.updateHUD(dt, {
      playerCar: vehicles.playerCar,
      cars: vehicles.cars,
      position: pos,
      totalCars: standings.length,
      totalLaps,
      isFreeRoam,
      raceTime,
      splitDelta,
      fps: smoothFps,
      cameraLabel: CAMERA_MODES[cameraModeIdx],
      muted: audio.isMuted(),
    });
  }

  renderFrame();
}

requestAnimationFrame(tick);
