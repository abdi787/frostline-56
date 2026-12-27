import { clamp, lerp } from './core.js';

// ============================================================================
// FROSTLINE 56 — 100% Procedural Web Audio API Rally Sound Engine
// - Layered 6-speed boxer/rally engine synth + waveshaper saturation
// - High-RPM lift-off turbo flutter & off-throttle backfire pops
// - Surface-reactive tire noise (SNOW crunch, ICE hiss, DRIFT whoosh, GRAVEL)
// - Landing/bump thumps, ambient arctic wind & motorsport stingers
// ============================================================================

export function createAudioEngine() {
  let ctx = null;
  let masterGain = null;
  let muted = false;
  let paused = false;
  let ready = false;

  // Continuous sound nodes
  let engOscA = null;
  let engOscB = null;
  let engSub = null;
  let engFilter = null;
  let engGain = null;

  let tireFilter = null;
  let tireGain = null;
  let windFilter = null;
  let windGain = null;
  let noiseBuffer = null;

  function makeDistortionCurve(amount = 36) {
    const n = 256;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }

  function createNoiseBuffer(audioCtx, seconds = 2.0) {
    const len = Math.floor(audioCtx.sampleRate * seconds);
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      // Slight pink-tinted snow/wind noise spectrum
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = clamp((b0 + b1 + b2 + white * 0.35) * 0.65, -1, 1);
    }
    return buf;
  }

  function unlock() {
    if (ready) {
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
      return;
    }
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      ctx = new AudioCtx();

      masterGain = ctx.createGain();
      masterGain.gain.value = muted ? 0.0 : 0.42;
      masterGain.connect(ctx.destination);

      noiseBuffer = createNoiseBuffer(ctx, 2.5);

      // 1. Boxer/Rally Dual-Oscillator + Sub Engine Chain
      engOscA = ctx.createOscillator();
      engOscB = ctx.createOscillator();
      engSub = ctx.createOscillator();
      engOscA.type = 'sawtooth';
      engOscB.type = 'triangle';
      engSub.type = 'sine';

      const shaper = ctx.createWaveShaper();
      shaper.curve = makeDistortionCurve(28);
      shaper.oversample = '2x';

      engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 420;
      engFilter.Q.value = 2.2;

      engGain = ctx.createGain();
      engGain.gain.value = 0.0;

      const oscAGain = ctx.createGain();
      oscAGain.gain.value = 0.48;
      const oscBGain = ctx.createGain();
      oscBGain.gain.value = 0.38;
      const subGain = ctx.createGain();
      subGain.gain.value = 0.32;

      engOscA.connect(oscAGain);
      engOscB.connect(oscBGain);
      engSub.connect(subGain);
      oscAGain.connect(shaper);
      oscBGain.connect(shaper);
      subGain.connect(engFilter);
      shaper.connect(engFilter);
      engFilter.connect(engGain);
      engGain.connect(masterGain);

      engOscA.start();
      engOscB.start();
      engSub.start();

      // 2. Surface-Reactive Tire Noise Loop
      const tireSrc = ctx.createBufferSource();
      tireSrc.buffer = noiseBuffer;
      tireSrc.loop = true;

      tireFilter = ctx.createBiquadFilter();
      tireFilter.type = 'bandpass';
      tireFilter.frequency.value = 800;
      tireFilter.Q.value = 1.4;

      tireGain = ctx.createGain();
      tireGain.gain.value = 0.0;

      tireSrc.connect(tireFilter);
      tireFilter.connect(tireGain);
      tireGain.connect(masterGain);
      tireSrc.start();

      // 3. Ambient Arctic Wind Bed
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = noiseBuffer;
      windSrc.loop = true;

      windFilter = ctx.createBiquadFilter();
      windFilter.type = 'lowpass';
      windFilter.frequency.value = 340;
      windFilter.Q.value = 0.9;

      windGain = ctx.createGain();
      windGain.gain.value = 0.05;

      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(masterGain);
      windSrc.start();

      ready = true;
    } catch {
      // Browser blocked or unsupported Web Audio
    }
  }

  function update(car, mood, isRacing) {
    if (!ready || !ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;

    const targetMaster = muted ? 0.0 : (paused ? 0.06 : 0.42);
    masterGain.gain.setTargetAtTime(targetMaster, now, 0.06);

    if (!car) return;

    // Engine frequency & harmonic growl from simulated RPM + load
    const rpmNorm = clamp((car.rpm - 1200) / 7000, 0, 1);
    const baseHz = 38 + rpmNorm * 138;
    const shiftDip = car.shiftTimer > 0 ? 0.86 : 1.0;

    engOscA.frequency.setTargetAtTime(baseHz * shiftDip, now, 0.03);
    // Slightly detuned 1.5x boxer harmonic fifth
    engOscB.frequency.setTargetAtTime(baseHz * 1.495 * shiftDip, now, 0.03);
    engSub.frequency.setTargetAtTime(baseHz * 0.5, now, 0.03);

    const filterCut = lerp(280, 1950, rpmNorm) * (0.72 + car.throttle * 0.48);
    engFilter.frequency.setTargetAtTime(filterCut, now, 0.04);

    const engineVol = isRacing ? lerp(0.11, 0.28, rpmNorm * 0.65 + car.throttle * 0.35) : 0.055;
    engGain.gain.setTargetAtTime(engineVol, now, 0.05);

    // Surface-reactive tire audio
    const speedNorm = clamp(car.speed / 44, 0, 1);
    const slipNorm = clamp(Math.abs(car.slipAngle) * 2.2 + car.handbrake * 0.65, 0, 1.2);
    let tireFreq = 780;
    let tireQ = 1.2;
    let tireLevel = 0;

    if (!car.airborne && car.speed > 2.0 && isRacing) {
      if (car.surface === 'ICE') {
        // Crystalline high-frequency ice scrape/hiss
        tireFreq = lerp(2100, 4200, slipNorm * 0.7 + speedNorm * 0.3);
        tireQ = 2.6;
        tireLevel = clamp(speedNorm * 0.10 + slipNorm * 0.24, 0, 0.32);
      } else if (car.surface === 'DRIFT') {
        // Deep muffled heavy powder snow whoosh
        tireFreq = lerp(260, 560, speedNorm);
        tireQ = 0.8;
        tireLevel = clamp(speedNorm * 0.26 + slipNorm * 0.16, 0, 0.38);
      } else if (car.surface === 'GRAVEL') {
        // Crisp gritty gravel bite
        tireFreq = lerp(1300, 2500, slipNorm);
        tireQ = 1.5;
        tireLevel = clamp(speedNorm * 0.14 + slipNorm * 0.22, 0, 0.32);
      } else {
        // Packed rally snow crunch
        tireFreq = lerp(520, 1180, slipNorm * 0.6 + speedNorm * 0.4);
        tireQ = 1.15;
        tireLevel = clamp(speedNorm * 0.12 + slipNorm * 0.20, 0, 0.30);
      }
    }

    tireFilter.frequency.setTargetAtTime(tireFreq, now, 0.05);
    tireFilter.Q.setTargetAtTime(tireQ, now, 0.06);
    tireGain.gain.setTargetAtTime(tireLevel, now, 0.05);

    // Ambient arctic wind + speed rush
    const blizzardBoost = mood && mood.id === 'midnight' ? 1.55 : 1.0;
    windFilter.frequency.setTargetAtTime(lerp(240, 820, speedNorm) * blizzardBoost, now, 0.08);
    windGain.gain.setTargetAtTime((0.045 + speedNorm * 0.11) * blizzardBoost, now, 0.08);

    // Trigger one-shot rally physics events
    if (car.events.turboFlutter) playTurboFlutter();
    if (car.events.backfire) playBackfire();
    if (car.events.landImpact > 0.15) playImpactThump(car.events.landImpact, true);
    if (car.events.bumpImpact > 0.15) playImpactThump(car.events.bumpImpact, false);
  }

  function playTurboFlutter() {
    if (!ready || !ctx || muted || paused || !noiseBuffer) return;
    const now = ctx.currentTime;
    // 4-pulse iconic rally blow-off valve flutter ("stu-tu-tu-tu")
    for (let i = 0; i < 4; i++) {
      const t0 = now + i * 0.055;
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1950 - i * 240, t0);
      bp.frequency.exponentialRampToValueAtTime(920 - i * 110, t0 + 0.048);
      bp.Q.value = 5.5;

      const g = ctx.createGain();
      const peak = 0.18 * (1 - i * 0.18);
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.05);

      src.connect(bp);
      bp.connect(g);
      g.connect(masterGain);
      src.start(t0);
      src.stop(t0 + 0.055);
    }
  }

  function playBackfire() {
    if (!ready || !ctx || muted || paused || !noiseBuffer) return;
    const now = ctx.currentTime;
    const count = Math.random() < 0.45 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const t0 = now + i * 0.075;
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1150, t0);
      lp.frequency.exponentialRampToValueAtTime(160, t0 + 0.08);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.32, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.09);

      src.connect(lp);
      lp.connect(g);
      g.connect(masterGain);
      src.start(t0);
      src.stop(t0 + 0.095);
    }
  }

  function playImpactThump(strength, isLanding) {
    if (!ready || !ctx || muted || paused) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isLanding ? 115 : 92, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);

    const g = ctx.createGain();
    g.gain.setValueAtTime(clamp(strength * 0.42, 0.08, 0.42), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    osc.connect(g);
    g.connect(masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  function playTone(freq, duration, type = 'triangle', vol = 0.2, delay = 0) {
    if (!ready || !ctx || muted) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + duration);

    osc.connect(g);
    g.connect(masterGain);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  function playCountdownBeep(isGo = false) {
    playTone(isGo ? 880 : 440, isGo ? 0.38 : 0.18, 'triangle', isGo ? 0.28 : 0.22);
    if (isGo) playTone(1320, 0.34, 'sine', 0.16, 0.04);
  }

  function playOvertakeStinger() {
    playTone(587.3, 0.12, 'triangle', 0.18, 0);
    playTone(880.0, 0.22, 'triangle', 0.20, 0.09);
  }

  function playLapChime() {
    playTone(659.25, 0.14, 'sine', 0.18, 0);
    playTone(987.77, 0.26, 'sine', 0.20, 0.11);
  }

  function playFinishFanfare() {
    playTone(523.25, 0.18, 'triangle', 0.20, 0.0);
    playTone(659.25, 0.18, 'triangle', 0.20, 0.12);
    playTone(783.99, 0.20, 'triangle', 0.22, 0.24);
    playTone(1046.5, 0.55, 'triangle', 0.24, 0.36);
  }

  function playUiClick(on = true) {
    playTone(on ? 720 : 420, 0.055, 'sine', 0.09);
  }

  return {
    unlock,
    update,
    setMuted(val) {
      muted = Boolean(val);
      if (masterGain && ctx) {
        masterGain.gain.setTargetAtTime(muted ? 0.0 : 0.42, ctx.currentTime, 0.04);
      }
    },
    isMuted() {
      return muted;
    },
    setPaused(val) {
      paused = Boolean(val);
    },
    playCountdownBeep,
    playOvertakeStinger,
    playLapChime,
    playFinishFanfare,
    playUiClick,
  };
}
