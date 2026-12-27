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
// FROSTLINE 56 — Motorsport HUD, 12-Stage Pipeline Bar, Co-Driver Pace Notes,
// 2D Canvas Track Minimap, Radial Tachometer, Overlays & Touch Controls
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
    // Tight U-Turn Hairpin
    return `
      <g ${flip}>
        <path d="M16 39 L16 17 C16 9 32 9 32 17 L32 34 M24 27 L32 36 L40 27"
              fill="none" stroke="currentColor" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round" />
      </g>
    `;
  }
  if (severity <= 3) {
    // Sharp 90-degree rally corner
    return `
      <g ${flip}>
        <path d="M16 38 L16 20 C16 15 20 14 25 14 L36 14 M28 7 L37 14 L28 21"
              fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" />
      </g>
    `;
  }
  // Sweeping fast bend (4-6)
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
    pipelineBar: $('pipeline-bar'),
    pipelineSegments: $('pipeline-segments'),
    pipelineCount: $('pipeline-count'),
    pipelineHoverName: $('pipeline-hover-name'),
    btnBaseline: $('btn-preset-baseline'),
    btnMax: $('btn-preset-max'),
    btnCascade: $('btn-demo-cascade'),
    btnHoldCompare: $('btn-hold-compare'),
    btnMoodCycle: $('btn-mood-cycle'),
    btnQualityCycle: $('btn-quality-cycle'),

    hud: $('hud'),
    hudPos: $('hud-pos'),
    hudPosTotal: $('hud-pos-total'),
    hudLap: $('hud-lap'),
    hudTime: $('hud-time'),
    hudDelta: $('hud-delta'),
    btnCam: $('btn-cam'),
    btnMute: $('btn-mute'),
    btnPause: $('btn-pause'),

    paceArrowWrap: $('pace-arrow-wrap'),
    paceArrowSvg: $('pace-arrow-svg'),
    paceCall: $('pace-call'),
    paceDist: $('pace-dist'),
    paceTags: $('pace-tags'),

    minimapCanvas: $('minimap-canvas'),
    tachCanvas: $('tach-canvas'),
    hudGear: $('hud-gear'),
    hudSpeed: $('hud-speed'),
    hudDrift: $('hud-drift'),
    hudFps: $('hud-fps'),
    surfaceBadge: $('surface-badge'),
    boostFill: $('boost-fill'),

    titleOverlay: $('title-overlay'),
    btnStartRace: $('btn-start-race'),
    btnFreeRoam: $('btn-free-roam'),
    lapSelector: $('lap-selector'),
    startPipeSelector: $('start-pipe-selector'),
    moodSelector: $('mood-selector'),
    pbBestLap: $('pb-best-lap'),
    pbBestRace: $('pb-best-race'),

    pauseOverlay: $('pause-overlay'),
    pausePanel: document.querySelector('.pause-panel'),
    btnResume: $('btn-resume'),
    btnPhotoClean: $('btn-photo-clean'),
    btnRestartRace: $('btn-restart-race'),
    btnBackTitle: $('btn-back-title'),
    btnExitCleanPhoto: $('btn-exit-clean-photo'),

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

    countdownDisplay: $('countdown-display'),
    wrongWayBanner: $('wrong-way-banner'),
    eventToast: $('event-toast'),
    compareBadge: $('compare-badge'),
    cascadeToast: $('cascade-toast'),
    cascadeStepNum: $('cascade-step-num'),
    cascadeStepTitle: $('cascade-step-title'),
    cascadeStepDesc: $('cascade-step-desc'),
    contextLostBanner: $('context-lost-banner'),
    btnReloadPage: $('btn-reload-page'),

    touchControls: $('touch-controls'),
  };

  // Build 12 interactive stage pills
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

  let defaultPipelineLabel = 'All 12 Stages Active';
  let toastTimer = 0;
  let cascadeToastTimer = 0;
  let lastPaceKey = '';
  let photoCleanMode = false;

  // Bind pipeline toolbar buttons
  els.btnBaseline.addEventListener('click', () => callbacks.onSetPreset('baseline'));
  els.btnMax.addEventListener('click', () => callbacks.onSetPreset('max'));
  els.btnCascade.addEventListener('click', () => callbacks.onToggleCascade());
  els.btnMoodCycle.addEventListener('click', () => callbacks.onCycleMood());
  els.btnQualityCycle.addEventListener('click', () => callbacks.onCycleQuality());

  // Hold [B] Compare works on pointer press & release
  const startHoldCompare = (e) => {
    e.preventDefault();
    callbacks.onCompareHold(true);
  };
  const endHoldCompare = () => callbacks.onCompareHold(false);
  els.btnHoldCompare.addEventListener('pointerdown', startHoldCompare);
  window.addEventListener('pointerup', endHoldCompare);
  els.btnHoldCompare.addEventListener('pointerleave', endHoldCompare);

  // Title screen configuration state
  const config = {
    laps: 2,
    startPipe: 'max',
    mood: 'dusk',
  };

  function wireSegGroup(container, attr, onSelect) {
    const btns = container.querySelectorAll('.seg-btn');
    btns.forEach((b) => {
      b.addEventListener('click', () => {
        btns.forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        onSelect(b.dataset[attr]);
      });
    });
  }

  wireSegGroup(els.lapSelector, 'laps', (val) => {
    config.laps = parseInt(val, 10) || 2;
  });
  wireSegGroup(els.startPipeSelector, 'mode', (val) => {
    config.startPipe = val;
    if (val === 'baseline') callbacks.onSetPreset('baseline');
    else if (val === 'max') callbacks.onSetPreset('max');
  });
  wireSegGroup(els.moodSelector, 'mood', (val) => {
    config.mood = val;
    callbacks.onSelectMood(val);
  });

  els.btnStartRace.addEventListener('click', () => callbacks.onStartRace(config));
  els.btnFreeRoam.addEventListener('click', () => callbacks.onStartFreeRoam(config));

  els.btnCam.addEventListener('click', () => callbacks.onCycleCamera());
  els.btnMute.addEventListener('click', () => callbacks.onToggleMute());
  els.btnPause.addEventListener('click', () => callbacks.onTogglePause());

  els.btnResume.addEventListener('click', () => callbacks.onTogglePause());
  els.btnPhotoClean.addEventListener('click', () => toggleCleanPhotoUI());
  els.btnExitCleanPhoto.addEventListener('click', () => toggleCleanPhotoUI(false));
  els.btnRestartRace.addEventListener('click', () => callbacks.onRestart());
  els.btnBackTitle.addEventListener('click', () => callbacks.onBackToTitle());

  els.btnRaceAgain.addEventListener('click', () => callbacks.onRestart());
  els.btnPodiumRoam.addEventListener('click', () => callbacks.onStartFreeRoam(config));
  els.btnPodiumMenu.addEventListener('click', () => callbacks.onBackToTitle());
  els.btnReloadPage.addEventListener('click', () => window.location.reload());

  // Mobile Touch Controls (auto-shown on coarse pointer devices during racing)
  const touchState = { left: false, right: false, gas: false, brake: false, handbrake: false };
  const isTouchDevice = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

  function bindTouchHold(id, key) {
    const el = $(id);
    if (!el) return;
    const down = (e) => {
      e.preventDefault();
      touchState[key] = true;
      el.classList.add('pressed');
    };
    const up = (e) => {
      e.preventDefault();
      touchState[key] = false;
      el.classList.remove('pressed');
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', up);
  }

  bindTouchHold('touch-left', 'left');
  bindTouchHold('touch-right', 'right');
  bindTouchHold('touch-gas', 'gas');
  bindTouchHold('touch-brake', 'brake');
  bindTouchHold('touch-handbrake', 'handbrake');

  const touchReset = $('touch-reset');
  const touchCam = $('touch-cam');
  if (touchReset) touchReset.addEventListener('click', () => callbacks.onResetCar());
  if (touchCam) touchCam.addEventListener('click', () => callbacks.onCycleCamera());

  // ==========================================================================
  // Precompute 2D Track Minimap Bounds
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
  const mmPad = 14;
  const mmScale = Math.min((mmW - mmPad * 2) / (maxX - minX), (mmH - mmPad * 2) / (maxZ - minZ));
  const mmOffX = (mmW - (maxX - minX) * mmScale) * 0.5;
  const mmOffY = (mmH - (maxZ - minZ) * mmScale) * 0.5;

  function worldToMapX(wx) {
    return mmOffX + (wx - minX) * mmScale;
  }
  function worldToMapY(wz) {
    return mmOffY + (wz - minZ) * mmScale;
  }

  function renderMinimap(cars) {
    mmCtx.clearRect(0, 0, mmW, mmH);

    // Subtle frozen lake silhouette on minimap
    mmCtx.save();
    mmCtx.fillStyle = 'rgba(92, 200, 255, 0.16)';
    mmCtx.strokeStyle = 'rgba(92, 200, 255, 0.34)';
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

    // Base road ribbon outline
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
    mmCtx.strokeStyle = 'rgba(220, 234, 250, 0.25)';
    mmCtx.lineWidth = 5.2;
    mmCtx.stroke();
    mmCtx.strokeStyle = 'rgba(226, 238, 252, 0.72)';
    mmCtx.lineWidth = 2.0;
    mmCtx.stroke();

    // Highlight Frozen Mirror Lake ice track section in ice-cyan
    mmCtx.beginPath();
    let drawingIce = false;
    for (let i = 0; i < track.frames.length; i += 2) {
      const f = track.frames[i];
      if (f.isLake > 0.35) {
        const mx = worldToMapX(f.x);
        const my = worldToMapY(f.z);
        if (!drawingIce) {
          mmCtx.moveTo(mx, my);
          drawingIce = true;
        } else {
          mmCtx.lineTo(mx, my);
        }
      } else {
        drawingIce = false;
      }
    }
    mmCtx.strokeStyle = '#5cc8ff';
    mmCtx.lineWidth = 2.8;
    mmCtx.stroke();

    // Start/Finish line tick
    const sf = track.frames[track.startIndex];
    const sfx = worldToMapX(sf.x);
    const sfy = worldToMapY(sf.z);
    mmCtx.strokeStyle = '#e03140';
    mmCtx.lineWidth = 3;
    mmCtx.beginPath();
    mmCtx.moveTo(sfx - sf.rx * 6, sfy - sf.rz * 6);
    mmCtx.lineTo(sfx + sf.rx * 6, sfy + sf.rz * 6);
    mmCtx.stroke();

    // Draw AI opponent dots
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      if (!c.active || c.spec.isPlayer) continue;
      const mx = worldToMapX(c.pos.x);
      const my = worldToMapY(c.pos.z);
      mmCtx.fillStyle = c.spec.secondaryAccent;
      mmCtx.beginPath();
      mmCtx.arc(mx, my, 3.2, 0, Math.PI * 2);
      mmCtx.fill();
      mmCtx.strokeStyle = '#09101a';
      mmCtx.lineWidth = 1;
      mmCtx.stroke();
    }

    // Draw hero car #56 oriented chevron
    const p = cars[0];
    if (p && p.active) {
      const px = worldToMapX(p.pos.x);
      const py = worldToMapY(p.pos.z);
      // World forward = (sin(yaw), cos(yaw)) mapped to map (+X, +Z)
      const angle = Math.atan2(Math.cos(p.yaw), Math.sin(p.yaw));
      mmCtx.save();
      mmCtx.translate(px, py);
      mmCtx.rotate(angle);
      mmCtx.fillStyle = '#e03140';
      mmCtx.strokeStyle = '#ffffff';
      mmCtx.lineWidth = 1.4;
      mmCtx.beginPath();
      mmCtx.moveTo(6.5, 0);
      mmCtx.lineTo(-4.5, -4.2);
      mmCtx.lineTo(-2.4, 0);
      mmCtx.lineTo(-4.5, 4.2);
      mmCtx.closePath();
      mmCtx.fill();
      mmCtx.stroke();
      mmCtx.restore();
    }
  }

  // ==========================================================================
  // Radial Motorsport Tachometer Canvas Renderer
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

    // Track arc background
    tachCtx.lineCap = 'round';
    tachCtx.lineWidth = 10;
    tachCtx.strokeStyle = 'rgba(214, 232, 255, 0.12)';
    tachCtx.beginPath();
    tachCtx.arc(cx, cy, r, startA, endA);
    tachCtx.stroke();

    // Redline sector (6800 - 8250 RPM)
    const redStart = startA + (6800 / 8250) * span;
    tachCtx.lineWidth = 10;
    tachCtx.strokeStyle = 'rgba(224, 49, 64, 0.34)';
    tachCtx.beginPath();
    tachCtx.arc(cx, cy, r, redStart, endA);
    tachCtx.stroke();

    // Active RPM arc fill
    const activeEnd = startA + rpmNorm * span;
    const grad = tachCtx.createLinearGradient(cx - r, cy, cx + r, cy);
    grad.addColorStop(0.0, '#5cc8ff');
    grad.addColorStop(0.68, '#f5a623');
    grad.addColorStop(0.88, '#e03140');
    tachCtx.lineWidth = 10;
    tachCtx.strokeStyle = grad;
    tachCtx.beginPath();
    tachCtx.arc(cx, cy, r, startA, activeEnd);
    tachCtx.stroke();

    // Tick marks (0..8 x1000)
    tachCtx.lineWidth = 1.6;
    for (let t = 0; t <= 8; t++) {
      const a = startA + (t / 8.25) * span;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      tachCtx.strokeStyle = t >= 7 ? '#e03140' : 'rgba(235, 244, 255, 0.55)';
      tachCtx.beginPath();
      tachCtx.moveTo(cx + cos * (r - 12), cy + sin * (r - 12));
      tachCtx.lineTo(cx + cos * (r - 4), cy + sin * (r - 4));
      tachCtx.stroke();
    }

    // Crisp needle pointer tip on outer ring
    const nx = cx + Math.cos(activeEnd) * r;
    const ny = cy + Math.sin(activeEnd) * r;
    tachCtx.fillStyle = rpm > 6900 ? '#ff4655' : '#ffffff';
    tachCtx.beginPath();
    tachCtx.arc(nx, ny, 4.2, 0, Math.PI * 2);
    tachCtx.fill();
  }

  // ==========================================================================
  // Public UI State & Sync Helpers
  // ==========================================================================
  function toggleCleanPhotoUI(force) {
    photoCleanMode = typeof force === 'boolean' ? force : !photoCleanMode;
    els.pausePanel.classList.toggle('hidden', photoCleanMode);
    els.pipelineBar.classList.toggle('hidden', photoCleanMode);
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

    els.pipelineCount.textContent = comparing ? '0 / 12' : `${activeCount} / 12`;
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
    els.btnCascade.textContent = cascadeActive ? 'STOP CASCADE' : 'DEMO CASCADE';
    els.compareBadge.classList.toggle('hidden', !comparing);
  }

  function syncMoodAndQuality(moodId, qualityId) {
    const mood = MOOD_PRESETS[moodId] || MOOD_PRESETS.dusk;
    const q = QUALITY_PRESETS[qualityId] || QUALITY_PRESETS.auto;
    els.btnMoodCycle.textContent = mood.label;
    els.btnQualityCycle.textContent = q.label;

    const moodBtns = els.moodSelector.querySelectorAll('.seg-btn');
    moodBtns.forEach((b) => b.classList.toggle('active', b.dataset.mood === moodId));
  }

  function syncRecords(records) {
    els.pbBestLap.textContent = records.bestLap ? formatRaceTime(records.bestLap) : '--:--.--';
    els.pbBestRace.textContent = records.bestRace ? formatRaceTime(records.bestRace) : '--:--.--';
  }

  function setGameState(state, isFreeRoam) {
    photoCleanMode = false;
    els.pipelineBar.classList.remove('hidden');
    els.pausePanel.classList.remove('hidden');
    els.btnExitCleanPhoto.classList.add('hidden');

    els.titleOverlay.classList.toggle('hidden', state !== GAME_STATES.TITLE);
    els.pauseOverlay.classList.toggle('hidden', state !== GAME_STATES.PAUSED && state !== GAME_STATES.PHOTO);
    els.podiumOverlay.classList.toggle('hidden', state !== GAME_STATES.FINISHED);

    const showHud = state === GAME_STATES.COUNTDOWN || state === GAME_STATES.RACING;
    els.hud.classList.toggle('hidden', !showHud);
    els.touchControls.classList.toggle('hidden', !(isTouchDevice && state === GAME_STATES.RACING));

    if (state !== GAME_STATES.COUNTDOWN) {
      els.countdownDisplay.classList.add('hidden');
    }
    if (state !== GAME_STATES.RACING) {
      els.wrongWayBanner.classList.add('hidden');
    }

    if (isFreeRoam) {
      els.hudPos.textContent = 'FREE';
      els.hudPosTotal.textContent = '';
    }
  }

  function showCountdown(text, isGo = false) {
    if (!text) {
      els.countdownDisplay.classList.add('hidden');
      return;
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

    // Top-left Race Badge
    if (isFreeRoam) {
      els.hudPos.textContent = 'ROAM';
      els.hudPosTotal.textContent = '';
      els.hudLap.textContent = `LAP ${Math.max(1, playerCar.lap)}`;
    } else {
      els.hudPos.textContent = `P${position}`;
      els.hudPosTotal.textContent = `/${totalCars}`;
      els.hudLap.textContent = `${clamp(Math.max(1, playerCar.lap), 1, totalLaps)} / ${totalLaps}`;
    }

    els.hudTime.textContent = formatRaceTime(raceTime);
    if (Number.isFinite(splitDelta)) {
      els.hudDelta.textContent = formatDelta(splitDelta);
      els.hudDelta.className = `mono-val ${splitDelta <= 0 ? 'delta-faster' : 'delta-slower'}`;
    } else {
      els.hudDelta.textContent = '--.--';
      els.hudDelta.className = 'mono-val delta-neutral';
    }

    // Quick labels
    els.btnCam.textContent = `CAM: ${cameraLabel}`;
    els.btnMute.textContent = muted ? 'SFX OFF' : 'SFX ON';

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

    // Wrong Way Banner
    els.wrongWayBanner.classList.toggle('hidden', !playerCar.isWrongWay);

    // Bottom-right Instrument Cluster
    const kmh = Math.round(playerCar.speed * 3.6);
    els.hudSpeed.textContent = String(kmh);
    els.hudGear.textContent = playerCar.gear === -1 ? 'R' : String(playerCar.gear);
    els.hudDrift.textContent = `${Math.round(playerCar.driftDist)} m`;
    els.hudFps.textContent = String(Math.round(fps));

    const surfSpec = SURFACE_SPECS[playerCar.surface] || SURFACE_SPECS.SNOW;
    els.surfaceBadge.textContent = surfSpec.label;
    els.surfaceBadge.className = `surface-badge ${surfSpec.cssClass}`;

    const boostPct = clamp((playerCar.boostTimer / 1.25) * 100, 0, 100);
    els.boostFill.style.width = `${boostPct.toFixed(0)}%`;

    renderTachometer(playerCar.rpm);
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
    syncPipelineUI,
    syncMoodAndQuality,
    syncRecords,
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
