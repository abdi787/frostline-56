import {
  GAME_STATES,
  MOOD_PRESETS,
  PIPELINE_STAGES,
  QUALITY_PRESETS,
  SURFACE_SPECS,
  clamp,
  formatDelta,
  formatRaceTime,
} from './core.js';

// ============================================================================
// FROSTLINE 56 — Motorsport UI Controller
// Main Menu, Garage Setup, Collapsible 12-Stage Graphics Lab, Fullscreen API,
// WRC Co-Driver Pace Notes, Track Minimap, Desktop Tachometer, Mobile LED Dash
// & Multi-Touch Slide-Steer / Racing Pedal Controls
// ============================================================================

function buildPaceArrowSvg(dir, severity) {
  if (dir === 'STRAIGHT') {
    return `
      <path d="M24 38 L24 12 M15 20 L24 10 L33 20"
            fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" />
    `;
  }
  const flip = dir === 'LEFT' ? 'transform="translate(48,0) scale(-1,1)"' : '';
  if (severity <= 1) {
    return `
      <g ${flip}>
        <path d="M16 39 L16 17 C16 9 32 9 32 17 L32 34 M24 27 L32 36 L40 27"
              fill="none" stroke="currentColor" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round" />
      </g>
    `;
  }
  if (severity <= 3) {
    return `
      <g ${flip}>
        <path d="M16 38 L16 20 C16 15 20 14 25 14 L36 14 M28 7 L37 14 L28 21"
              fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" />
      </g>
    `;
  }
  return `
    <g ${flip}>
      <path d="M18 38 C18 24 22 18 35 12 M25 9 L36 11 L31 22"
            fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" />
    </g>
  `;
}

export function createUI(track, callbacks) {
  const $ = (id) => document.getElementById(id);

  const els = {
    // Collapsible 12-Stage Graphics Lab Drawer
    pipelineDrawer: $('pipeline-drawer'),
    pipelineSegments: $('pipeline-segments'),
    pipelineCount: $('pipeline-count'),
    pipelineHoverName: $('pipeline-hover-name'),
    btnBaseline: $('btn-preset-baseline'),
    btnMax: $('btn-preset-max'),
    btnCascade: $('btn-demo-cascade'),
    btnHoldCompare: $('btn-hold-compare'),
    btnMoodCycle: $('btn-mood-cycle'),
    btnQualityCycle: $('btn-quality-cycle'),
    btnClosePipeline: $('btn-close-pipeline'),

    // Main Menu & Garage
    titleOverlay: $('title-overlay'),
    btnStartRace: $('btn-start-race'),
    btnFreeRoam: $('btn-free-roam'),
    btnOpenGarage: $('btn-open-garage'),
    btnCloseGarage: $('btn-close-garage'),
    btnGarageStart: $('btn-garage-start'),
    garageModal: $('garage-modal'),
    menuRaceSub: $('menu-race-sub'),
    btnMenuFx: $('btn-menu-fx'),
    menuFxCount: $('menu-fx-count'),
    btnMenuMute: $('btn-menu-mute'),
    btnMenuFs: $('btn-menu-fs'),
    btnMenuCascade: $('btn-menu-cascade'),
    liverySelector: $('livery-selector'),
    lapSelector: $('lap-selector'),
    startPipeSelector: $('start-pipe-selector'),
    moodSelector: $('mood-selector'),
    qualitySelector: $('quality-selector'),
    pbBestLap: $('pb-best-lap'),
    pbBestRace: $('pb-best-race'),

    // In-Game HUD
    hud: $('hud'),
    hudPos: $('hud-pos'),
    hudPosTotal: $('hud-pos-total'),
    posPill: document.querySelector('.pos-pill'),
    hudLap: $('hud-lap'),
    hudTime: $('hud-time'),
    hudDelta: $('hud-delta'),
    btnHudFx: $('btn-hud-fx'),
    hudFxCount: $('hud-fx-count'),
    btnCam: $('btn-cam'),
    btnHudReset: $('btn-hud-reset'),
    btnMute: $('btn-mute'),
    btnHudFs: $('btn-hud-fs'),
    btnPause: $('btn-pause'),

    // Pace Note & Minimap
    paceArrowWrap: $('pace-arrow-wrap'),
    paceArrowSvg: $('pace-arrow-svg'),
    paceCall: $('pace-call'),
    paceDist: $('pace-dist'),
    paceTags: $('pace-tags'),
    minimapCanvas: $('minimap-canvas'),

    // Desktop Tachometer
    tachCanvas: $('tach-canvas'),
    hudGear: $('hud-gear'),
    hudSpeed: $('hud-speed'),
    hudDrift: $('hud-drift'),
    hudFps: $('hud-fps'),
    surfaceBadge: $('surface-badge'),
    boostFill: $('boost-fill'),

    // Mobile Compact WRC Dash
    mobileRpmLeds: $('mobile-rpm-leds'),
    mSurfaceBadge: $('m-surface-badge'),
    mHudGear: $('m-hud-gear'),
    mHudSpeed: $('m-hud-speed'),
    mBoostFill: $('m-boost-fill'),

    // Pause / Photo Mode
    pauseOverlay: $('pause-overlay'),
    pausePanel: document.querySelector('.pause-panel'),
    btnResume: $('btn-resume'),
    btnPauseFx: $('btn-pause-fx'),
    btnPhotoClean: $('btn-photo-clean'),
    btnRestartRace: $('btn-restart-race'),
    btnPauseFs: $('btn-pause-fs'),
    btnBackTitle: $('btn-back-title'),
    btnExitCleanPhoto: $('btn-exit-clean-photo'),

    // Podium
    podiumOverlay: $('podium-overlay'),
    podiumHeading: $('podium-heading'),
    podiumRecordBadge: $('podium-record-badge'),
    statTotalTime: $('stat-total-time'),
    statBestLap: $('stat-best-lap'),
    statTopSpeed: $('stat-top-speed'),
    statDriftDist: $('stat-drift-dist'),
    statAirtime: $('stat-airtime'),
    podiumStandings: $('podium-standings'),
    btnRaceAgain: $('btn-race-again'),
    btnPodiumRoam: $('btn-podium-roam'),
    btnPodiumMenu: $('btn-podium-menu'),

    // Alerts & Touch
    startLights: $('start-lights'),
    slamps: [$('slamp-1'), $('slamp-2'), $('slamp-3')],
    countdownDisplay: $('countdown-display'),
    wrongWayBanner: $('wrong-way-banner'),
    driftLiveBanner: $('drift-live-banner'),
    driftLiveMeters: $('drift-live-meters'),
    eventToast: $('event-toast'),
    compareBadge: $('compare-badge'),
    cascadeToast: $('cascade-toast'),
    cascadeStepNum: $('cascade-step-num'),
    cascadeStepTitle: $('cascade-step-title'),
    cascadeStepDesc: $('cascade-step-desc'),
    contextLostBanner: $('context-lost-banner'),
    btnReloadPage: $('btn-reload-page'),

    touchControls: $('touch-controls'),
    touchSteerPad: $('touch-steer-pad'),
    touchLeftBtn: $('touch-left'),
    touchRightBtn: $('touch-right'),
  };

  // Build 12 interactive stage pills inside collapsible Graphics Lab drawer
  const segButtons = [];
  PIPELINE_STAGES.forEach((stage, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pipe-seg on tier-${stage.tier}`;
    btn.dataset.stageId = stage.id;
    btn.title = `[${stage.key}] ${idx + 1}. ${stage.name} — ${stage.desc}`;
    btn.innerHTML = `
      <span class="pipe-seg-bar"></span>
      <span class="pipe-seg-num">${idx + 1}</span>
      <span class="pipe-seg-short">${stage.short}</span>
    `;
    btn.addEventListener('click', () => callbacks.onToggleStage(stage.id));
    btn.addEventListener('mouseenter', () => {
      els.pipelineHoverName.textContent = `[${stage.key}] ${stage.name}`;
    });
    btn.addEventListener('mouseleave', () => {
      els.pipelineHoverName.textContent = defaultPipelineLabel;
    });
    els.pipelineSegments.appendChild(btn);
    segButtons.push({ btn, stage });
  });

  // Build 12 mobile WRC RPM shift LEDs
  const rpmLedEls = [];
  for (let i = 0; i < 12; i++) {
    const led = document.createElement('span');
    led.className = 'm-rpm-led';
    els.mobileRpmLeds.appendChild(led);
    rpmLedEls.push(led);
  }

  let defaultPipelineLabel = 'Cinematic Max';
  let pipelineOpen = false;
  let toastTimer = 0;
  let cascadeToastTimer = 0;
  let lastPaceKey = '';
  let photoCleanMode = false;

  let isTouchDevice =
    (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
    'ontouchstart' in window ||
    navigator.maxTouchPoints > 0;
  let lastHudVisible = false;

  const shouldShowTouchControls = () =>
    isTouchDevice || window.innerHeight <= 480 || window.innerWidth <= 680;

  window.addEventListener(
    'touchstart',
    () => {
      isTouchDevice = true;
      if (lastHudVisible) els.touchControls.classList.remove('hidden');
    },
    { once: true, passive: true }
  );

  window.addEventListener('resize', () => {
    if (lastHudVisible) {
      els.touchControls.classList.toggle('hidden', !shouldShowTouchControls());
    }
  });

  // ==========================================================================
  // Fullscreen API Controller (with Mobile Landscape Orientation Lock)
  // ==========================================================================
  function isFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function updateFullscreenButtons() {
    const fs = isFullscreen();
    els.btnMenuFs.classList.toggle('active-fs', fs);
    const fsSpan = els.btnMenuFs.querySelector('.fs-label');
    if (fsSpan) fsSpan.textContent = fs ? 'EXIT FS' : 'FULLSCREEN';
    els.btnHudFs.classList.toggle('active', fs);
    els.btnHudFs.textContent = fs ? '⤢' : '⛶';
    els.btnPauseFs.textContent = fs ? 'EXIT FULLSCREEN' : 'FULLSCREEN';
  }

  async function toggleFullscreen() {
    try {
      if (!isFullscreen()) {
        const el = document.documentElement;
        if (el.requestFullscreen) {
          await el.requestFullscreen({ navigationUI: 'hide' }).catch(() => el.requestFullscreen());
        } else if (el.webkitRequestFullscreen) {
          el.webkitRequestFullscreen();
        }
        // Best-effort landscape lock on touch phones for full racing immersion
        if (isTouchDevice && screen.orientation && screen.orientation.lock) {
          screen.orientation.lock('landscape').catch(() => {});
        }
      } else {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      }
    } catch {
      showEventToast('FULLSCREEN NOT SUPPORTED ON THIS BROWSER', 1.6);
    }
    updateFullscreenButtons();
  }

  document.addEventListener('fullscreenchange', updateFullscreenButtons);
  document.addEventListener('webkitfullscreenchange', updateFullscreenButtons);

  els.btnMenuFs.addEventListener('click', toggleFullscreen);
  els.btnHudFs.addEventListener('click', toggleFullscreen);
  els.btnPauseFs.addEventListener('click', toggleFullscreen);

  // ==========================================================================
  // Collapsible 12-Stage Graphics Lab Drawer Controls
  // ==========================================================================
  function setPipelineOpen(open) {
    pipelineOpen = Boolean(open);
    els.pipelineDrawer.classList.toggle('hidden', !pipelineOpen);
    els.btnHudFx.classList.toggle('active', pipelineOpen);
    els.btnMenuFx.classList.toggle('active-fs', pipelineOpen);
  }

  els.btnMenuFx.addEventListener('click', () => setPipelineOpen(!pipelineOpen));
  els.btnHudFx.addEventListener('click', () => setPipelineOpen(!pipelineOpen));
  els.btnPauseFx.addEventListener('click', () => setPipelineOpen(!pipelineOpen));
  els.btnClosePipeline.addEventListener('click', () => setPipelineOpen(false));

  els.btnBaseline.addEventListener('click', () => callbacks.onSetPreset('baseline'));
  els.btnMax.addEventListener('click', () => callbacks.onSetPreset('max'));
  els.btnCascade.addEventListener('click', () => callbacks.onToggleCascade());
  els.btnMoodCycle.addEventListener('click', () => callbacks.onCycleMood());
  els.btnQualityCycle.addEventListener('click', () => callbacks.onCycleQuality());

  const startHoldCompare = (e) => {
    e.preventDefault();
    callbacks.onCompareHold(true);
  };
  const endHoldCompare = () => callbacks.onCompareHold(false);
  els.btnHoldCompare.addEventListener('pointerdown', startHoldCompare);
  window.addEventListener('pointerup', endHoldCompare);
  els.btnHoldCompare.addEventListener('pointerleave', endHoldCompare);

  // ==========================================================================
  // Main Menu & Garage Configuration State
  // ==========================================================================
  const config = {
    laps: 2,
    startPipe: 'max',
    mood: 'dusk',
    livery: 'classic',
    quality: 'auto',
  };

  function refreshMenuRaceSub() {
    const moodName = (MOOD_PRESETS[config.mood] || MOOD_PRESETS.dusk).name;
    const lapStr = config.laps === 1 ? '1 Lap' : `${config.laps} Laps`;
    els.menuRaceSub.textContent = `${lapStr} · P4 Grid vs 3 AI Rivals · ${moodName}`;
  }

  function wireSegGroup(container, attr, onSelect) {
    if (!container) return;
    const btns = container.querySelectorAll('button');
    btns.forEach((b) => {
      b.addEventListener('click', () => {
        btns.forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        onSelect(b.dataset[attr]);
      });
    });
  }

  wireSegGroup(els.liverySelector, 'livery', (val) => {
    config.livery = val;
    callbacks.onSelectLivery(val);
  });
  wireSegGroup(els.lapSelector, 'laps', (val) => {
    config.laps = parseInt(val, 10) || 2;
    refreshMenuRaceSub();
  });
  wireSegGroup(els.startPipeSelector, 'mode', (val) => {
    config.startPipe = val;
    if (val === 'baseline') callbacks.onSetPreset('baseline');
    else if (val === 'max') callbacks.onSetPreset('max');
  });
  wireSegGroup(els.moodSelector, 'mood', (val) => {
    config.mood = val;
    callbacks.onSelectMood(val);
    refreshMenuRaceSub();
  });
  wireSegGroup(els.qualitySelector, 'quality', (val) => {
    config.quality = val;
    callbacks.onSelectQuality(val);
  });

  function setGarageOpen(open) {
    els.garageModal.classList.toggle('hidden', !open);
  }

  els.btnOpenGarage.addEventListener('click', () => setGarageOpen(true));
  els.btnCloseGarage.addEventListener('click', () => setGarageOpen(false));
  els.garageModal.addEventListener('click', (e) => {
    if (e.target === els.garageModal) setGarageOpen(false);
  });
  els.btnGarageStart.addEventListener('click', () => {
    setGarageOpen(false);
    setPipelineOpen(false);
    callbacks.onStartRace(config);
  });

  els.btnStartRace.addEventListener('click', () => {
    setGarageOpen(false);
    setPipelineOpen(false);
    callbacks.onStartRace(config);
  });
  els.btnFreeRoam.addEventListener('click', () => {
    setGarageOpen(false);
    setPipelineOpen(false);
    callbacks.onStartFreeRoam(config);
  });
  els.btnMenuCascade.addEventListener('click', () => {
    setPipelineOpen(true);
    callbacks.onToggleCascade();
  });

  els.btnMenuMute.addEventListener('click', () => callbacks.onToggleMute());
  els.btnCam.addEventListener('click', () => callbacks.onCycleCamera());
  els.btnHudReset.addEventListener('click', () => callbacks.onResetCar());
  els.btnMute.addEventListener('click', () => callbacks.onToggleMute());
  els.btnPause.addEventListener('click', () => callbacks.onTogglePause());

  els.btnResume.addEventListener('click', () => callbacks.onTogglePause());
  els.btnPhotoClean.addEventListener('click', () => toggleCleanPhotoUI(true));
  els.btnExitCleanPhoto.addEventListener('click', () => toggleCleanPhotoUI(false));
  els.btnRestartRace.addEventListener('click', () => {
    setPipelineOpen(false);
    callbacks.onRestart();
  });
  els.btnBackTitle.addEventListener('click', () => {
    setPipelineOpen(false);
    callbacks.onBackToTitle();
  });

  els.btnRaceAgain.addEventListener('click', () => callbacks.onRestart());
  els.btnPodiumRoam.addEventListener('click', () => callbacks.onStartFreeRoam(config));
  els.btnPodiumMenu.addEventListener('click', () => callbacks.onBackToTitle());
  els.btnReloadPage.addEventListener('click', () => window.location.reload());

  // ==========================================================================
  // Multi-Touch Slide-Steer Left Pad + Independent Right Racing Pedals
  // ==========================================================================
  const touchState = { left: false, right: false, steerAnalog: 0, gas: false, brake: false, handbrake: false };
  let steerPointerId = null;

  function updateSteerFromPointer(clientX) {
    const rect = els.touchSteerPad.getBoundingClientRect();
    const norm = clamp(((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1, -1, 1); // -1 left, +1 right
    // Apply slight center deadzone and responsive full lock
    const mag = Math.abs(norm) < 0.08 ? 0 : Math.sign(norm) * clamp((Math.abs(norm) - 0.05) / 0.72, 0.35, 1.0);
    // Game steer convention: +1 = LEFT, -1 = RIGHT
    touchState.steerAnalog = -mag;
    touchState.left = mag < -0.1;
    touchState.right = mag > 0.1;
    els.touchLeftBtn.classList.toggle('pressed', touchState.left);
    els.touchRightBtn.classList.toggle('pressed', touchState.right);
  }

  function clearSteerTouch() {
    steerPointerId = null;
    touchState.steerAnalog = 0;
    touchState.left = false;
    touchState.right = false;
    els.touchLeftBtn.classList.remove('pressed');
    els.touchRightBtn.classList.remove('pressed');
  }

  els.touchSteerPad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    steerPointerId = e.pointerId;
    if (els.touchSteerPad.setPointerCapture) {
      try { els.touchSteerPad.setPointerCapture(e.pointerId); } catch {}
    }
    updateSteerFromPointer(e.clientX);
  });

  els.touchSteerPad.addEventListener('pointermove', (e) => {
    if (e.pointerId !== steerPointerId) return;
    e.preventDefault();
    updateSteerFromPointer(e.clientX);
  });

  els.touchSteerPad.addEventListener('pointerup', (e) => {
    if (e.pointerId === steerPointerId) clearSteerTouch();
  });
  els.touchSteerPad.addEventListener('pointercancel', (e) => {
    if (e.pointerId === steerPointerId) clearSteerTouch();
  });

  function bindTouchPedal(id, key) {
    const el = $(id);
    if (!el) return;
    const activeIds = new Set();
    const sync = () => {
      const pressed = activeIds.size > 0;
      touchState[key] = pressed;
      el.classList.toggle('pressed', pressed);
    };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      activeIds.add(e.pointerId);
      if (el.setPointerCapture) {
        try { el.setPointerCapture(e.pointerId); } catch {}
      }
      sync();
    });
    const release = (e) => {
      activeIds.delete(e.pointerId);
      sync();
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
  }

  bindTouchPedal('touch-gas', 'gas');
  bindTouchPedal('touch-brake', 'brake');
  bindTouchPedal('touch-handbrake', 'handbrake');

  // ==========================================================================
  // 2D Canvas Track Minimap
  // ==========================================================================
  const mmCtx = els.minimapCanvas.getContext('2d');
  const mmW = els.minimapCanvas.width;
  const mmH = els.minimapCanvas.height;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < track.frames.length; i++) {
    const f = track.frames[i];
    if (f.x < minX) minX = f.x;
    if (f.x > maxX) maxX = f.x;
    if (f.z < minZ) minZ = f.z;
    if (f.z > maxZ) maxZ = f.z;
  }
  const mmPad = 12;
  const mmScale = Math.min((mmW - mmPad * 2) / (maxX - minX), (mmH - mmPad * 2) / (maxZ - minZ));
  const mmOffX = (mmW - (maxX - minX) * mmScale) * 0.5;
  const mmOffY = (mmH - (maxZ - minZ) * mmScale) * 0.5;

  const worldToMapX = (wx) => mmOffX + (wx - minX) * mmScale;
  const worldToMapY = (wz) => mmOffY + (wz - minZ) * mmScale;

  function renderMinimap(cars) {
    mmCtx.clearRect(0, 0, mmW, mmH);

    // Frozen lake silhouette
    mmCtx.save();
    mmCtx.fillStyle = 'rgba(92, 200, 255, 0.18)';
    mmCtx.strokeStyle = 'rgba(92, 200, 255, 0.36)';
    mmCtx.lineWidth = 1;
    mmCtx.beginPath();
    mmCtx.ellipse(
      worldToMapX(track.lakeCenter.x),
      worldToMapY(track.lakeCenter.z),
      192 * mmScale * 0.9,
      148 * mmScale * 0.9,
      0, 0, Math.PI * 2
    );
    mmCtx.fill();
    mmCtx.stroke();
    mmCtx.restore();

    // Circuit ribbon
    mmCtx.lineCap = 'round';
    mmCtx.lineJoin = 'round';
    mmCtx.beginPath();
    for (let i = 0; i < track.frames.length; i += 3) {
      const f = track.frames[i];
      const mx = worldToMapX(f.x);
      const my = worldToMapY(f.z);
      if (i === 0) mmCtx.moveTo(mx, my);
      else mmCtx.lineTo(mx, my);
    }
    mmCtx.closePath();
    mmCtx.strokeStyle = 'rgba(220, 234, 250, 0.28)';
    mmCtx.lineWidth = 4.6;
    mmCtx.stroke();
    mmCtx.strokeStyle = 'rgba(232, 242, 255, 0.78)';
    mmCtx.lineWidth = 1.9;
    mmCtx.stroke();

    // Ice section highlight
    mmCtx.beginPath();
    let drawingIce = false;
    for (let i = 0; i < track.frames.length; i += 2) {
      const f = track.frames[i];
      if (f.isLake > 0.35) {
        const mx = worldToMapX(f.x);
        const my = worldToMapY(f.z);
        if (!drawingIce) { mmCtx.moveTo(mx, my); drawingIce = true; }
        else mmCtx.lineTo(mx, my);
      } else {
        drawingIce = false;
      }
    }
    mmCtx.strokeStyle = '#5cc8ff';
    mmCtx.lineWidth = 2.6;
    mmCtx.stroke();

    // Start line tick
    const sf = track.frames[track.startIndex];
    const sfx = worldToMapX(sf.x);
    const sfy = worldToMapY(sf.z);
    mmCtx.strokeStyle = '#e03140';
    mmCtx.lineWidth = 2.6;
    mmCtx.beginPath();
    mmCtx.moveTo(sfx - sf.rx * 5, sfy - sf.rz * 5);
    mmCtx.lineTo(sfx + sf.rx * 5, sfy + sf.rz * 5);
    mmCtx.stroke();

    // AI cars
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      if (!c.active || c.spec.isPlayer) continue;
      mmCtx.fillStyle = c.spec.secondaryAccent;
      mmCtx.beginPath();
      mmCtx.arc(worldToMapX(c.pos.x), worldToMapY(c.pos.z), 3.0, 0, Math.PI * 2);
      mmCtx.fill();
    }

    // Hero Car #56 oriented chevron
    const p = cars[0];
    if (p && p.active) {
      const angle = Math.atan2(Math.cos(p.yaw), Math.sin(p.yaw));
      mmCtx.save();
      mmCtx.translate(worldToMapX(p.pos.x), worldToMapY(p.pos.z));
      mmCtx.rotate(angle);
      mmCtx.fillStyle = '#e03140';
      mmCtx.strokeStyle = '#ffffff';
      mmCtx.lineWidth = 1.4;
      mmCtx.beginPath();
      mmCtx.moveTo(6.0, 0);
      mmCtx.lineTo(-4.0, -3.8);
      mmCtx.lineTo(-2.0, 0);
      mmCtx.lineTo(-4.0, 3.8);
      mmCtx.closePath();
      mmCtx.fill();
      mmCtx.stroke();
      mmCtx.restore();
    }
  }

  // ==========================================================================
  // Desktop Radial Tachometer + Mobile 12-LED Shift Lights
  // ==========================================================================
  const tachCtx = els.tachCanvas.getContext('2d');

  function renderTachometer(rpm) {
    const w = els.tachCanvas.width;
    const h = els.tachCanvas.height;
    tachCtx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.72;
    const r = Math.min(w * 0.44, h * 0.64);
    const startA = Math.PI * 0.85;
    const endA = Math.PI * 2.15;
    const span = endA - startA;
    const rpmNorm = clamp(rpm / 8250, 0, 1);

    tachCtx.lineCap = 'round';
    tachCtx.lineWidth = 9;
    tachCtx.strokeStyle = 'rgba(214, 232, 255, 0.12)';
    tachCtx.beginPath();
    tachCtx.arc(cx, cy, r, startA, endA);
    tachCtx.stroke();

    const redStart = startA + (6800 / 8250) * span;
    tachCtx.lineWidth = 9;
    tachCtx.strokeStyle = 'rgba(224, 49, 64, 0.34)';
    tachCtx.beginPath();
    tachCtx.arc(cx, cy, r, redStart, endA);
    tachCtx.stroke();

    const activeEnd = startA + rpmNorm * span;
    const grad = tachCtx.createLinearGradient(cx - r, cy, cx + r, cy);
    grad.addColorStop(0.0, '#5cc8ff');
    grad.addColorStop(0.68, '#f5a623');
    grad.addColorStop(0.88, '#e03140');
    tachCtx.lineWidth = 9;
    tachCtx.strokeStyle = grad;
    tachCtx.beginPath();
    tachCtx.arc(cx, cy, r, startA, activeEnd);
    tachCtx.stroke();

    tachCtx.lineWidth = 1.5;
    for (let t = 0; t <= 8; t++) {
      const a = startA + (t / 8.25) * span;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      tachCtx.strokeStyle = t >= 7 ? '#e03140' : 'rgba(235, 244, 255, 0.55)';
      tachCtx.beginPath();
      tachCtx.moveTo(cx + cos * (r - 11), cy + sin * (r - 11));
      tachCtx.lineTo(cx + cos * (r - 4), cy + sin * (r - 4));
      tachCtx.stroke();
    }

    tachCtx.fillStyle = rpm > 6900 ? '#ff4655' : '#ffffff';
    tachCtx.beginPath();
    tachCtx.arc(cx + Math.cos(activeEnd) * r, cy + Math.sin(activeEnd) * r, 3.8, 0, Math.PI * 2);
    tachCtx.fill();
  }

  function updateMobileRpmLeds(rpm) {
    const litCount = Math.round(clamp((rpm - 1200) / 7050, 0, 1) * 12);
    for (let i = 0; i < 12; i++) {
      const el = rpmLedEls[i];
      if (i < litCount) {
        el.className = i >= 9 ? 'm-rpm-led lit-red' : i >= 6 ? 'm-rpm-led lit-amber' : 'm-rpm-led lit-ice';
      } else {
        el.className = 'm-rpm-led';
      }
    }
  }

  // ==========================================================================
  // Public State Sync & HUD Updates
  // ==========================================================================
  function toggleCleanPhotoUI(force) {
    photoCleanMode = typeof force === 'boolean' ? force : !photoCleanMode;
    els.pausePanel.classList.toggle('hidden', photoCleanMode);
    if (photoCleanMode) setPipelineOpen(false);
    els.btnExitCleanPhoto.classList.toggle('hidden', !photoCleanMode);
  }

  function syncPipelineUI(stages, comparing, cascadeActive) {
    let activeCount = 0;
    for (let i = 0; i < segButtons.length; i++) {
      const { btn, stage } = segButtons[i];
      const on = Boolean(stages[stage.id]);
      if (on) activeCount++;
      btn.classList.toggle('on', on && !comparing);
      btn.classList.toggle('comparing', comparing);
    }

    const dispCount = comparing ? 0 : activeCount;
    els.pipelineCount.textContent = `${dispCount} / 12`;
    els.menuFxCount.textContent = `${dispCount}/12`;
    els.hudFxCount.textContent = String(dispCount);

    defaultPipelineLabel = comparing
      ? 'Baseline Compare'
      : activeCount === 12
        ? 'Cinematic Max'
        : activeCount === 0
          ? 'Low-Poly Baseline'
          : `${activeCount} Active`;
    els.pipelineHoverName.textContent = defaultPipelineLabel;

    els.btnBaseline.classList.toggle('active', activeCount === 0 && !comparing);
    els.btnMax.classList.toggle('active', activeCount === 12 && !comparing);
    els.btnCascade.classList.toggle('running', cascadeActive);
    els.btnCascade.textContent = cascadeActive ? 'STOP' : 'CASCADE';
    els.compareBadge.classList.toggle('hidden', !comparing);
  }

  function syncMoodAndQuality(moodId, qualityId, liveryId) {
    const mood = MOOD_PRESETS[moodId] || MOOD_PRESETS.dusk;
    const q = QUALITY_PRESETS[qualityId] || QUALITY_PRESETS.auto;
    config.mood = moodId;
    config.quality = qualityId;
    if (liveryId) config.livery = liveryId;

    els.btnMoodCycle.textContent = mood.label;
    els.btnQualityCycle.textContent = q.label;

    els.moodSelector.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.mood === moodId));
    els.qualitySelector.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.quality === qualityId));
    if (liveryId) {
      els.liverySelector.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.livery === liveryId));
    }
    refreshMenuRaceSub();
  }

  function syncRecords(records) {
    els.pbBestLap.textContent = records.bestLap ? formatRaceTime(records.bestLap) : '--:--.--';
    els.pbBestRace.textContent = records.bestRace ? formatRaceTime(records.bestRace) : '--:--.--';
  }

  function syncMuteUI(muted) {
    els.btnMenuMute.textContent = muted ? 'SFX OFF' : 'SFX ON';
    els.btnMute.textContent = muted ? '🔇' : '🔊';
  }

  function setGameState(state, isFreeRoam) {
    photoCleanMode = false;
    setGarageOpen(false);
    els.pausePanel.classList.remove('hidden');
    els.btnExitCleanPhoto.classList.add('hidden');

    els.titleOverlay.classList.toggle('hidden', state !== GAME_STATES.TITLE);
    els.pauseOverlay.classList.toggle('hidden', state !== GAME_STATES.PAUSED && state !== GAME_STATES.PHOTO);
    els.podiumOverlay.classList.toggle('hidden', state !== GAME_STATES.FINISHED);

    const showHud = state === GAME_STATES.COUNTDOWN || state === GAME_STATES.RACING;
    lastHudVisible = showHud;
    els.hud.classList.toggle('hidden', !showHud);
    els.touchControls.classList.toggle('hidden', !(shouldShowTouchControls() && showHud));

    if (state !== GAME_STATES.COUNTDOWN) {
      els.countdownDisplay.classList.add('hidden');
      els.startLights.classList.add('hidden');
    }
    if (state !== GAME_STATES.RACING) {
      els.wrongWayBanner.classList.add('hidden');
      els.driftLiveBanner.classList.add('hidden');
      clearSteerTouch();
      touchState.gas = false;
      touchState.brake = false;
      touchState.handbrake = false;
    }

    if (isFreeRoam) {
      els.hudPos.textContent = 'FREE';
      els.hudPosTotal.textContent = '';
    }
  }

  function showCountdown(stepNum, text, isGo = false) {
    if (!text) {
      els.countdownDisplay.classList.add('hidden');
      els.startLights.classList.add('hidden');
      return;
    }
    els.startLights.classList.remove('hidden');
    for (let i = 0; i < 3; i++) {
      const lamp = els.slamps[i];
      if (!lamp) continue;
      if (isGo) {
        lamp.className = 's-lamp green';
      } else {
        // Light 1 lamp at 3, 2 lamps at 2, 3 lamps at 1!
        const lit = i < (4 - stepNum);
        lamp.className = lit ? 's-lamp red' : 's-lamp';
      }
    }
    els.countdownDisplay.textContent = text;
    els.countdownDisplay.classList.toggle('go', isGo);
    els.countdownDisplay.classList.remove('hidden');
  }

  function showEventToast(message, duration = 2.0) {
    els.eventToast.textContent = message;
    els.eventToast.classList.remove('hidden');
    toastTimer = duration;
  }

  function showCascadeStage(index, stage) {
    if (!stage) {
      els.cascadeToast.classList.add('hidden');
      cascadeToastTimer = 0;
      return;
    }
    els.cascadeStepNum.textContent = `STAGE ${String(index + 1).padStart(2, '0')} / 12`;
    els.cascadeStepTitle.textContent = stage.name;
    els.cascadeStepDesc.textContent = stage.desc;
    els.cascadeToast.classList.remove('hidden');
    cascadeToastTimer = 2.35;
  }

  function updateHUD(dt, data) {
    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) els.eventToast.classList.add('hidden');
    }
    if (cascadeToastTimer > 0) {
      cascadeToastTimer -= dt;
      if (cascadeToastTimer <= 0) els.cascadeToast.classList.add('hidden');
    }

    const { playerCar, cars, position, totalCars, totalLaps, isFreeRoam, raceTime, splitDelta, fps, cameraLabel, muted } = data;
    if (!playerCar) return;

    // Top-left Race Telemetry
    if (isFreeRoam) {
      els.hudPos.textContent = 'ROAM';
      els.hudPosTotal.textContent = '';
      els.posPill.classList.remove('p1');
      els.hudLap.textContent = `L${Math.max(1, playerCar.lap)}`;
    } else {
      els.hudPos.textContent = `P${position}`;
      els.hudPosTotal.textContent = `/${totalCars}`;
      els.posPill.classList.toggle('p1', position === 1);
      els.hudLap.textContent = `${clamp(Math.max(1, playerCar.lap), 1, totalLaps)}/${totalLaps}`;
    }

    els.hudTime.textContent = formatRaceTime(raceTime);
    if (Number.isFinite(splitDelta)) {
      els.hudDelta.textContent = formatDelta(splitDelta);
      els.hudDelta.className = `mono-val ${splitDelta <= 0 ? 'delta-faster' : 'delta-slower'}`;
    } else {
      els.hudDelta.textContent = '--.--';
      els.hudDelta.className = 'mono-val delta-neutral';
    }

    els.btnCam.textContent = cameraLabel.slice(0, 4);
    syncMuteUI(muted);

    // Co-Driver Pace Note
    const note = track.getUpcomingPaceNote(playerCar.splineT);
    const paceKey = `${note.dir}_${note.severity}_${note.label}_${note.tags.join(',')}`;
    if (paceKey !== lastPaceKey) {
      lastPaceKey = paceKey;
      els.paceArrowWrap.className = `pace-arrow-wrap sev-${note.severity}`;
      els.paceArrowSvg.innerHTML = buildPaceArrowSvg(note.dir, note.severity);
      els.paceCall.textContent = note.label;
      els.paceTags.innerHTML = note.tags
        .map((tag) => {
          const cls = tag.includes('ICE') ? 'pace-tag-ice' : tag.includes('JUMP') ? 'pace-tag-jump' : 'pace-tag-caution';
          return `<span class="pace-tag ${cls}">${tag}</span>`;
        })
        .join('');
    }
    els.paceDist.textContent = `${note.distance}m`;

    // Wrong Way & Live Drift Indicator
    els.wrongWayBanner.classList.toggle('hidden', !playerCar.isWrongWay);
    const activeDrift = playerCar.currentDriftDist >= 8 && !playerCar.isWrongWay;
    els.driftLiveBanner.classList.toggle('hidden', !activeDrift);
    if (activeDrift) {
      els.driftLiveMeters.textContent = `+${Math.round(playerCar.currentDriftDist)}m`;
    }

    // Instrument Readouts (Desktop Radial + Mobile Compact WRC Strip)
    const kmh = String(Math.round(playerCar.speed * 3.6));
    const gearStr = playerCar.gear === -1 ? 'R' : String(playerCar.gear);
    const surfSpec = SURFACE_SPECS[playerCar.surface] || SURFACE_SPECS.SNOW;
    const boostPct = `${clamp((playerCar.boostTimer / 1.45) * 100, 0, 100).toFixed(0)}%`;

    els.hudSpeed.textContent = kmh;
    els.hudGear.textContent = gearStr;
    els.hudDrift.textContent = `${Math.round(playerCar.driftDist)} m`;
    els.hudFps.textContent = String(Math.round(fps));
    els.surfaceBadge.textContent = surfSpec.label;
    els.surfaceBadge.className = `surface-badge ${surfSpec.cssClass}`;
    els.boostFill.style.width = boostPct;

    els.mHudSpeed.textContent = kmh;
    els.mHudGear.textContent = gearStr;
    els.mSurfaceBadge.textContent = surfSpec.label;
    els.mSurfaceBadge.className = `surface-badge ${surfSpec.cssClass}`;
    els.mBoostFill.style.width = boostPct;

    renderTachometer(playerCar.rpm);
    updateMobileRpmLeds(playerCar.rpm);
    renderMinimap(cars);
  }

  function showPodium(summary) {
    const ordinals = ['1ST PLACE', '2ND PLACE', '3RD PLACE', '4TH PLACE'];
    els.podiumHeading.textContent = ordinals[summary.position - 1] || `P${summary.position}`;
    els.podiumRecordBadge.classList.toggle('hidden', !summary.isNewRecord);

    els.statTotalTime.textContent = formatRaceTime(summary.totalTime);
    els.statBestLap.textContent = Number.isFinite(summary.bestLap) ? formatRaceTime(summary.bestLap) : '--:--.--';
    els.statTopSpeed.textContent = `${Math.round(summary.topSpeed)} KM/H`;
    els.statDriftDist.textContent = `${Math.round(summary.driftDist)} m`;
    els.statAirtime.textContent = `${summary.airTime.toFixed(1)} s`;

    els.podiumStandings.innerHTML = summary.standings
      .map((car, idx) => {
        const timeStr = car.finished
          ? formatRaceTime(car.finishTime)
          : `+${Math.max(0.5, (summary.standings[0].progress - car.progress) * 72).toFixed(1)}s`;
        return `
          <div class="standing-row ${car.spec.isPlayer ? 'is-player' : ''}">
            <span class="standing-pos">P${idx + 1}</span>
            <span class="standing-num">#${car.spec.number}</span>
            <span>${car.spec.driver}</span>
            <span class="standing-time">${timeStr}</span>
          </div>
        `;
      })
      .join('');
  }

  function showContextLost(lost) {
    els.contextLostBanner.classList.toggle('hidden', !lost);
  }

  return {
    config,
    touchState,
    toggleFullscreen,
    setPipelineOpen,
    syncPipelineUI,
    syncMoodAndQuality,
    syncRecords,
    syncMuteUI,
    setGameState,
    showCountdown,
    showEventToast,
    showCascadeStage,
    updateHUD,
    showPodium,
    toggleCleanPhotoUI,
    showContextLost,
    isPhotoClean: () => photoCleanMode,
  };
}
