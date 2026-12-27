# FROSTLINE 56

A 100% procedural **3D alpine snow rally racing game** built with HTML5, CSS3, Vanilla JavaScript (ES Modules), and core **Three.js** (`0.170.0` via importmap)—with zero build step, zero external assets, and a live **12-stage interactive WebGL graphics pipeline**.

## Features
- **~2.8 km Closed Alpine Circuit** with 4 distinct sectors: Start/Finish Straight & Pine Forest S-Curves, Alpine Valley Sweepers, Frozen Mirror Lake Crossing, and Uphill Switchbacks & Jump Crest.
- **12-Stage Interactive Graphics Pipeline** (live toggles `1`–`9`, `0`, `-`, `=`, `LOW-POLY BASELINE` / `CINEMATIC MAX` presets, `DEMO CASCADE` sequencer, and hold `B` instant Before/After comparison):
  1. Procedural noise (fBM snow drifts, tire-rut albedo, rugged peaks, detailed snow-laden pines, dynamic car weathering)
  2. Sobel tangent-space normal maps
  3. Calibrated PBR roughness maps & clearcoat lacquer
  4. Ground & tire-rut ambient occlusion
  5. Procedural equirectangular HDR sky dome baked via `PMREMGenerator`
  6. Texel-stabilized `PCFSoftShadowMap` soft shadows
  7. Live clipped planar reflection pass on the Frozen Mirror Lake
  8. Custom GLSL snow subsurface scattering (SSS)
  9. Surface-reactive billboard snow/ice/gravel particles, backfire sparks & ambient snowfall (vs low-poly puffs)
  10. Volumetric headlight mist cones & horizon haze
  11. Speed- and steer-driven radial velocity motion blur
  12. Selective HDR bloom, ACES Filmic tone mapping, alpine split-toning, vignette, edge CA & micro film grain
- **Arcade-Sim Rally Physics & 3 AI Opponents**: Hero car `#56` starts P4 chasing `#12`, `#27`, and `#41` with 6-speed gearbox, slip-angle surface grip (`SNOW`, `ICE`, `DRIFT`, `GRAVEL`), Scandinavian flick handbrake, drift-exit turbo boost, pooled skid marks, co-driver pace notes, and `localStorage` personal bests.
- **Procedural Web Audio Engine**: Boxer/rally engine synth, turbo flutter, exhaust backfire crackles, surface-reactive tire audio, arctic wind, and race stingers.

## Controls
| Input | Action |
|---|---|
| `W` / `S` or `↑` / `↓` | Throttle / Brake & Reverse |
| `A` / `D` or `←` / `→` | Steer |
| `Space` | Handbrake (Scandinavian flick drift) |
| `R` | Reset upright to stage centerline |
| `C` | Cycle camera (`Chase` / `Hood` / `Bumper`) |
| `P` / `Esc` | Pause & Interactive Photo Orbit (`H` hides UI) |
| `M` | Mute / Unmute audio |
| `B` (hold) | Instant Low-Poly Baseline Before/After compare |
| `1`–`9`, `0`, `-`, `=` | Toggle graphics pipeline stages 1–12 |

Responsive touch controls are displayed automatically on touch devices.

## Running Locally
Serve the repository root with any static HTTP server:

```bash
python3 -m http.server 8000
# or
npx serve
```

Then open `http://localhost:8000` in your browser.
