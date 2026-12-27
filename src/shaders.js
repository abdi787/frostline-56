import * as THREE from 'three';

// ============================================================================
// FROSTLINE 56 — Custom GLSL Shader Library
// 1. Procedural HDR Twilight Sky Dome (also baked into PMREM environment)
// 2. Snow Subsurface Scattering (SSS) + Noise Displacement Material Hook
// 3. Planar Reflection Cracked Frozen Lake Shader
// 4. Volumetric Headlight Cone & Horizon Haze Shaders
// 5. Selective HDR Bloom + Radial Motion Blur + ACES Filmic Post-Process Suite
// ============================================================================

const GLSL_NOISE_UTILS = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbmSky(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise2(p);
    p = rot * p * 2.03;
    a *= 0.5;
  }
  return v;
}
`;

// ============================================================================
// 1. Procedural Equirectangular HDR Twilight Sky Dome Shader
// ============================================================================
export function createSkyDomeMaterial(mood) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uSunDir: { value: mood.sunDir.clone() },
      uSkyZenith: { value: mood.skyZenith.clone() },
      uSkyMid: { value: mood.skyMid.clone() },
      uSkyHorizon: { value: mood.skyHorizon.clone() },
      uSkyGround: { value: mood.skyGround.clone() },
      uSunGlowColor: { value: mood.sunGlowColor.clone() },
      uHdriMode: { value: 1.0 },
      uStarStrength: { value: mood.starStrength },
      uAuroraStrength: { value: mood.auroraStrength },
      uVolumetricHaze: { value: 1.0 },
      uHazeColor: { value: mood.hazeColor.clone() },
      uHazeStrength: { value: mood.hazeStrength },
      uTime: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uSunDir;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uSkyGround;
      uniform vec3 uSunGlowColor;
      uniform float uHdriMode;
      uniform float uStarStrength;
      uniform float uAuroraStrength;
      uniform float uVolumetricHaze;
      uniform vec3 uHazeColor;
      uniform float uHazeStrength;
      uniform float uTime;
      varying vec3 vDir;
      ${GLSL_NOISE_UTILS}

      void main() {
        vec3 dir = normalize(vDir);
        float y = dir.y;

        // Baseline low-poly overcast sky when Stage 5 (HDRI sky) is OFF
        vec3 baseTop = vec3(0.46, 0.60, 0.78);
        vec3 baseHoriz = vec3(0.76, 0.84, 0.92);
        vec3 baseGround = vec3(0.54, 0.62, 0.72);
        vec3 flatSky = y >= 0.0
          ? mix(baseHoriz, baseTop, smoothstep(0.0, 0.58, y))
          : mix(baseHoriz, baseGround, smoothstep(0.0, -0.35, y));

        // Full procedural HDR twilight sky
        float upperT = clamp(y, 0.0, 1.0);
        vec3 col = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.24, upperT));
        col = mix(col, uSkyZenith, smoothstep(0.18, 0.82, upperT));
        if (y < 0.0) {
          col = mix(uSkyHorizon, uSkyGround, smoothstep(0.0, -0.32, y));
        }

        vec3 sunDir = normalize(uSunDir);
        float sunDot = max(dot(dir, sunDir), 0.0);

        // Warm horizon sunset band concentrated around sun azimuth
        float horizonMask = exp(-abs(y) * 9.5);
        float sunAzimuthGlow = pow(sunDot, 3.0) * horizonMask;
        col += uSunGlowColor * sunAzimuthGlow * 0.95;

        // Soft Mie scattering aura + crisp HDR solar disc
        float mie = pow(sunDot, 16.0) * 0.85 + pow(sunDot, 140.0) * 2.2;
        float sunDisc = smoothstep(0.9986, 0.9996, sunDot) * 7.5;
        col += uSunGlowColor * (mie + sunDisc) * smoothstep(-0.08, 0.04, y);

        // High-altitude alpine twilight cirrus streaks
        if (y > 0.02) {
          vec2 cloudUv = dir.xz / (y + 0.24) * 1.15 + vec2(uTime * 0.004, -uTime * 0.002);
          float c1 = fbmSky(cloudUv);
          float c2 = fbmSky(cloudUv * 2.1 + vec2(3.7, 1.4));
          float cloudMask = smoothstep(0.46, 0.78, c1 * 0.7 + c2 * 0.3) * smoothstep(0.02, 0.16, y) * (1.0 - smoothstep(0.55, 0.95, y));
          vec3 cloudLit = mix(uSkyMid * 0.85, uSunGlowColor * 1.45, pow(sunDot, 2.0) * 0.75 + 0.15);
          col = mix(col, cloudLit, cloudMask * 0.55);
        }

        // Crisp polar zenith starfield (dusk & midnight)
        if (uStarStrength > 0.01 && y > 0.14) {
          vec2 starUv = floor(dir.xz / (y + 0.45) * 170.0);
          float starSeed = hash21(starUv);
          float star = smoothstep(0.994, 0.9995, starSeed) * smoothstep(0.14, 0.45, y);
          float twinkle = 0.72 + 0.28 * sin(uTime * 2.6 + starSeed * 62.0);
          col += vec3(0.85, 0.92, 1.0) * star * twinkle * uStarStrength * 1.8;
        }

        // Subtle Arctic Aurora veil in Midnight Blizzard preset
        if (uAuroraStrength > 0.01 && y > 0.08) {
          vec2 aUv = vec2(dir.x * 2.4 + sin(dir.z * 3.0 + uTime * 0.15) * 0.4, dir.z * 1.5);
          float curtain = smoothstep(0.48, 0.78, fbmSky(aUv * 1.8 + vec2(uTime * 0.03, 0.0)));
          float band = exp(-pow((y - 0.32) * 5.2, 2.0));
          vec3 auroraCol = mix(vec3(0.12, 0.95, 0.65), vec3(0.22, 0.55, 1.0), smoothstep(0.22, 0.48, y));
          col += auroraCol * curtain * band * uAuroraStrength * 0.9;
        }

        // Stage 10 Volumetric Horizon Sun-Haze Glow
        if (uVolumetricHaze > 0.01) {
          float hazeBand = exp(-abs(y - 0.03) * 13.0) * (0.28 + 0.72 * pow(sunDot, 2.4));
          col += uHazeColor * hazeBand * uHazeStrength * uVolumetricHaze * 1.15;
        }

        vec3 finalCol = mix(flatSky, col, uHdriMode);
        gl_FragColor = vec4(finalCol, 1.0);
      }
    `,
  });
}

// ============================================================================
// 2. Snow Subsurface Scattering (SSS) + Noise Displacement + Mirror Clipping
// Safely augments MeshStandardMaterial while preserving full PCF shadows & PMREM
// ============================================================================
export function enhanceSnowMaterialWithSSS(material, sharedUniforms, options = {}) {
  const { useDisplacement = true, cacheKey = 'frostline_snow_sss_v1' } = options;

  material.customProgramCacheKey = () => cacheKey;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uNoiseStage = sharedUniforms.uNoiseStage;
    shader.uniforms.uSssStrength = sharedUniforms.uSssStrength;
    shader.uniforms.uClipBelowY = sharedUniforms.uClipBelowY;
    shader.uniforms.uSunDir = sharedUniforms.uSunDir;
    shader.uniforms.uSssWarm = sharedUniforms.uSssWarm;
    shader.uniforms.uSssCool = sharedUniforms.uSssCool;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        ${useDisplacement ? 'attribute float aNoiseDisp;' : ''}
        attribute float aThinness;
        uniform float uNoiseStage;
        varying vec3 vFrostWorldPos;
        varying vec3 vFrostWorldNormal;
        varying float vFrostThinness;
        `
      )
      .replace(
        '#include <beginnormal_vertex>',
        /* glsl */ `
        #include <beginnormal_vertex>
        vFrostWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        ${useDisplacement ? 'transformed.y += aNoiseDisp * uNoiseStage;' : ''}
        vFrostThinness = aThinness;
        `
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
        #include <project_vertex>
        vFrostWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uSssStrength;
        uniform float uClipBelowY;
        uniform vec3 uSunDir;
        uniform vec3 uSssWarm;
        uniform vec3 uSssCool;
        varying vec3 vFrostWorldPos;
        varying vec3 vFrostWorldNormal;
        varying float vFrostThinness;
        `
      )
      .replace(
        '#include <dithering_fragment>',
        /* glsl */ `
        if (vFrostWorldPos.y < uClipBelowY) discard;

        if (uSssStrength > 0.001) {
          vec3 N = normalize(vFrostWorldNormal);
          vec3 V = normalize(cameraPosition - vFrostWorldPos);
          vec3 L = normalize(uSunDir);

          // Backlit snow-drift transmission + soft wrap lighting
          vec3 H_back = normalize(-L + N * 0.44);
          float backScatter = pow(clamp(dot(V, H_back), 0.0, 1.0), 2.8);
          float ndotl = dot(N, L);
          float wrapLight = clamp((ndotl + 0.52) / 1.52, 0.0, 1.0);
          float grazingRim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.2);

          // Warm amber-peach backlit snow translucency on sunlit ridges/drifts
          vec3 warmGlow = uSssWarm * (backScatter * 0.62 + wrapLight * grazingRim * 0.34 + max(ndotl, 0.0) * 0.10) * vFrostThinness;
          // Cool glacial-cyan scatter inside snow shadows
          vec3 coolBounce = uSssCool * (1.0 - wrapLight) * 0.22 * (0.45 + 0.55 * vFrostThinness);

          gl_FragColor.rgb += (warmGlow + coolBounce) * uSssStrength;
        }
        #include <dithering_fragment>
        `
      );
  };
  material.needsUpdate = true;
  return material;
}

// ============================================================================
// 3. Planar Reflection Frozen Mirror Lake Shader
// ============================================================================
export function createFrozenLakeMaterial(textures, mirrorTexture, sharedUniforms) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    toneMapped: false,
    uniforms: {
      tIceAlbedo: { value: textures.ice.albedo },
      tIceNormal: { value: textures.ice.normal },
      tIceRoughness: { value: textures.ice.roughness },
      tMirror: { value: mirrorTexture },
      uMirrorMatrix: { value: new THREE.Matrix4() },
      uNoiseStage: sharedUniforms.uNoiseStage,
      uNormalStage: sharedUniforms.uNormalStage,
      uRoughStage: sharedUniforms.uRoughStage,
      uHdriStage: sharedUniforms.uHdriStage,
      uReflectionStage: sharedUniforms.uReflectionStage,
      uSssStage: sharedUniforms.uSssStrength,
      uSunDir: sharedUniforms.uSunDir,
      uSunColor: sharedUniforms.uSunColor,
      uSkyHorizon: sharedUniforms.uSkyHorizon,
      uSkyZenith: sharedUniforms.uSkyZenith,
      uFogColor: sharedUniforms.uFogColor,
      uFogDensity: sharedUniforms.uFogDensity,
      uTime: sharedUniforms.uTime,
    },
    vertexShader: /* glsl */ `
      attribute float aShoreMask;
      uniform mat4 uMirrorMatrix;
      varying vec3 vWorldPos;
      varying vec2 vWorldUv;
      varying vec4 vReflClip;
      varying float vShoreMask;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldUv = worldPos.xz * 0.032;
        vReflClip = uMirrorMatrix * worldPos;
        vShoreMask = aShoreMask;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tIceAlbedo;
      uniform sampler2D tIceNormal;
      uniform sampler2D tIceRoughness;
      uniform sampler2D tMirror;

      uniform float uNoiseStage;
      uniform float uNormalStage;
      uniform float uRoughStage;
      uniform float uHdriStage;
      uniform float uReflectionStage;
      uniform float uSssStage;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uSkyZenith;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying vec2 vWorldUv;
      varying vec4 vReflClip;
      varying float vShoreMask;

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        // Two-scale tiled cracked ice sampling to prevent visible repetition
        vec2 uv1 = vWorldUv;
        vec2 uv2 = vWorldUv * 0.37 + vec2(0.19, 0.41);

        vec3 iceTex = mix(
          texture2D(tIceAlbedo, uv1).rgb,
          texture2D(tIceAlbedo, uv2).rgb,
          0.38
        );
        // Convert sampled sRGB texture to linear (CanvasTexture with SRGBColorSpace decodes automatically in WebGL2 SRGB8_ALPHA8,
        // wait: ShaderMaterial reads directly as linear when internalFormat is SRGB8_ALPHA8; keep balanced linear ice tint)
        vec3 flatIceBase = vec3(0.24, 0.42, 0.58);
        vec3 baseAlbedo = mix(flatIceBase, iceTex * 0.72, uNoiseStage);

        // Sobel normal relief for frozen cracks & surface undulations
        vec3 n1 = texture2D(tIceNormal, uv1).xyz * 2.0 - 1.0;
        vec3 n2 = texture2D(tIceNormal, uv2).xyz * 2.0 - 1.0;
        vec3 nComb = normalize(vec3((n1.xy + n2.xy * 0.65) * 0.55 * uNormalStage, 1.0));
        vec3 N = normalize(vec3(nComb.x, nComb.z, nComb.y));

        // Roughness variation: glazed ice vs frosted patches
        float roughTex = mix(
          texture2D(tIceRoughness, uv1).r,
          texture2D(tIceRoughness, uv2).r,
          0.42
        );
        float rough = mix(0.84, mix(0.08, 0.76, roughTex), uRoughStage);
        float smoothness = 1.0 - rough;

        // Diffuse + ambient icy body lighting
        float ndotl = max(dot(N, L), 0.0);
        vec3 ambientSky = mix(vec3(0.36, 0.48, 0.62), mix(uSkyHorizon, uSkyZenith, 0.55) * 0.75, uHdriStage);
        vec3 direct = uSunColor * (0.28 + 0.55 * ndotl);
        vec3 iceColor = baseAlbedo * (ambientSky * 0.72 + direct * 0.58);

        // Subtle glacial depth glow when SSS is active
        if (uSssStage > 0.01) {
          float depthGlow = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 1.8);
          iceColor += vec3(0.08, 0.24, 0.36) * depthGlow * uSssStage * 0.65;
        }

        // Specular sun glint across glazed ice
        vec3 H = normalize(L + V);
        float specPow = mix(12.0, 220.0, smoothness * smoothness);
        float spec = pow(max(dot(N, H), 0.0), specPow) * mix(0.08, 1.65, smoothness);
        iceColor += uSunColor * spec;

        // Planar mirror reflection pass (Stage 7)
        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = 0.09 + 0.91 * pow(1.0 - ndotv, 3.4);
        float mirrorWeight = clamp(fresnel * mix(0.42, 0.94, smoothness), 0.0, 0.92);

        if (uReflectionStage > 0.01) {
          vec2 projUv = (vReflClip.xy / max(vReflClip.w, 0.0001)) * 0.5 + 0.5;
          // Subtle crack-driven distortion + faint wind frost shimmer
          float shimmer = sin(vWorldPos.x * 0.28 + uTime * 0.9) * 0.0012;
          vec2 distOffset = vec2(N.x + shimmer, N.z) * (0.016 + 0.022 * uNormalStage);
          vec2 reflUv = clamp(projUv + distOffset, vec2(0.003), vec2(0.997));
          vec3 reflCol = texture2D(tMirror, reflUv).rgb;
          iceColor = mix(iceColor, reflCol * 0.95 + uSunColor * spec * 0.45, mirrorWeight * uReflectionStage);
        } else if (uHdriStage > 0.5 && uRoughStage > 0.5) {
          // Subtle sky gradient sheen when HDRI+Roughness are ON but Planar Reflection is OFF
          vec3 R = reflect(-V, N);
          vec3 fakeSky = mix(uSkyHorizon, uSkyZenith, clamp(R.y * 1.4, 0.0, 1.0));
          iceColor = mix(iceColor, fakeSky, fresnel * 0.28 * smoothness);
        }

        // Snowy shoreline frost transition so lake blends seamlessly into terrain
        vec3 shoreSnow = mix(vec3(0.76, 0.83, 0.92), vec3(0.84, 0.90, 0.97), uNoiseStage) * (ambientSky * 0.7 + direct * 0.5);
        float shoreBlend = smoothstep(0.68, 1.0, vShoreMask);
        iceColor = mix(iceColor, shoreSnow, shoreBlend * 0.85);

        // Exponential scene fog match (FogExp2)
        float dist = length(cameraPosition - vWorldPos);
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        iceColor = mix(iceColor, uFogColor, clamp(fogFactor, 0.0, 1.0));

        float alpha = 1.0 - smoothstep(0.82, 1.0, vShoreMask);
        gl_FragColor = vec4(iceColor, alpha);
      }
    `,
  });
}

// ============================================================================
// 4. Volumetric Headlight Cone Shader (Stage 10)
// ============================================================================
export function createVolumetricBeamMaterial(colorHex = 0xffcf88) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uIntensity: { value: 1.0 },
      uTime: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vec4 mvPos = viewMatrix * worldPos;
        vViewNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uColor;
      uniform float uIntensity;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;
      ${GLSL_NOISE_UTILS}

      void main() {
        // Cylinder/cone UV.y: 1 at headlight lens (apex), 0 at far wide end
        float along = 1.0 - vUv.y;
        float axialFade = smoothstep(0.0, 0.06, along) * pow(1.0 - along, 1.85);

        // Fresnel edge softness eliminates hard cone outlines
        float edge = pow(abs(dot(normalize(vViewNormal), normalize(vViewDir))), 1.9);

        // Animated cold arctic mist drifting through headlight beams
        vec2 mistUv1 = vWorldPos.xz * 0.14 + vec2(uTime * 0.32, uTime * 0.18);
        vec2 mistUv2 = vWorldPos.xy * 0.22 - vec2(uTime * 0.21, uTime * 0.26);
        float mist = 0.62 + 0.38 * (vnoise2(mistUv1) * 0.6 + vnoise2(mistUv2) * 0.4);

        float alpha = axialFade * edge * mist * 0.24 * uIntensity;
        gl_FragColor = vec4(uColor * (1.25 * uIntensity), alpha);
      }
    `,
  });
}

// ============================================================================
// 5. Post-Processing Suite: Selective HDR Bloom + Radial Motion Blur + Grade
// ============================================================================
const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export function createBloomExtractMaterial() {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      tScene: { value: null },
      uThreshold: { value: 0.92 },
      uKnee: { value: 0.45 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tScene;
      uniform float uThreshold;
      uniform float uKnee;
      varying vec2 vUv;

      void main() {
        vec3 col = texture2D(tScene, vUv).rgb;
        float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
        float soft = clamp((lum - uThreshold + uKnee) / (2.0 * uKnee), 0.0, 1.0);
        float contrib = max(lum - uThreshold, 0.0) + soft * soft * uKnee;
        vec3 bright = col * (contrib / max(lum, 0.0001));
        gl_FragColor = vec4(min(bright, vec3(8.0)), 1.0);
      }
    `,
  });
}

export function createBloomBlurMaterial() {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      tInput: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / 320, 1 / 180) },
      uDirection: { value: new THREE.Vector2(1, 0) },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tInput;
      uniform vec2 uTexelSize;
      uniform vec2 uDirection;
      varying vec2 vUv;

      void main() {
        vec2 stepUv = uTexelSize * uDirection * 1.45;
        vec3 sum = texture2D(tInput, vUv).rgb * 0.227027;
        sum += texture2D(tInput, vUv + stepUv * 1.0).rgb * 0.1945946;
        sum += texture2D(tInput, vUv - stepUv * 1.0).rgb * 0.1945946;
        sum += texture2D(tInput, vUv + stepUv * 2.0).rgb * 0.1216216;
        sum += texture2D(tInput, vUv - stepUv * 2.0).rgb * 0.1216216;
        sum += texture2D(tInput, vUv + stepUv * 3.0).rgb * 0.054054;
        sum += texture2D(tInput, vUv - stepUv * 3.0).rgb * 0.054054;
        sum += texture2D(tInput, vUv + stepUv * 4.0).rgb * 0.016216;
        sum += texture2D(tInput, vUv - stepUv * 4.0).rgb * 0.016216;
        gl_FragColor = vec4(sum, 1.0);
      }
    `,
  });
}

export function createPostProcessMaterial() {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      tScene: { value: null },
      tBloom: { value: null },
      uMotionBlur: { value: 1.0 },
      uColorGrade: { value: 1.0 },
      uSpeedNorm: { value: 0.0 },
      uSteerBlur: { value: 0.0 },
      uBlurCenter: { value: new THREE.Vector2(0.5, 0.44) },
      uExposure: { value: 1.06 },
      uBloomStrength: { value: 0.34 },
      uGradeShadow: { value: new THREE.Color(0x0b1f33) },
      uGradeHighlight: { value: new THREE.Color(0xffe1b8) },
      uTime: { value: 0.0 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tScene;
      uniform sampler2D tBloom;
      uniform float uMotionBlur;
      uniform float uColorGrade;
      uniform float uSpeedNorm;
      uniform float uSteerBlur;
      uniform vec2 uBlurCenter;
      uniform float uExposure;
      uniform float uBloomStrength;
      uniform vec3 uGradeShadow;
      uniform vec3 uGradeHighlight;
      uniform float uTime;
      varying vec2 vUv;

      vec3 acesFilm(vec3 x) {
        const float a = 2.51;
        const float b = 0.03;
        const float c = 2.43;
        const float d = 0.59;
        const float e = 0.14;
        return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
      }

      vec3 linearToSRGB(vec3 c) {
        c = max(c, vec3(0.0));
        vec3 lo = c * 12.92;
        vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
        return mix(lo, hi, step(vec3(0.0031308), c));
      }

      float grainHash(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      void main() {
        vec2 uv = vUv;
        vec2 radial = uv - uBlurCenter;
        float radialDist = length(radial);

        // Stage 11: Radial speed + steer velocity blur (focal center stays sharp on hero car #56)
        vec3 col = texture2D(tScene, uv).rgb;
        float blurAmt = uMotionBlur * clamp(uSpeedNorm * 0.032 + abs(uSteerBlur) * 0.015, 0.0, 0.044);
        float edgeMask = smoothstep(0.14, 0.68, radialDist);

        if (blurAmt * edgeMask > 0.0005) {
          vec2 tang = vec2(-radial.y, radial.x) * (uSteerBlur * 0.35);
          vec2 dir = (radial + tang) * blurAmt * edgeMask;
          vec3 accum = col * 0.22;
          accum += texture2D(tScene, clamp(uv - dir * 0.25, 0.001, 0.999)).rgb * 0.18;
          accum += texture2D(tScene, clamp(uv - dir * 0.50, 0.001, 0.999)).rgb * 0.16;
          accum += texture2D(tScene, clamp(uv - dir * 0.78, 0.001, 0.999)).rgb * 0.13;
          accum += texture2D(tScene, clamp(uv - dir * 1.08, 0.001, 0.999)).rgb * 0.10;
          accum += texture2D(tScene, clamp(uv + dir * 0.25, 0.001, 0.999)).rgb * 0.11;
          accum += texture2D(tScene, clamp(uv + dir * 0.55, 0.001, 0.999)).rgb * 0.10;
          col = accum;
        }

        // Stage 12: Clean linear->sRGB bypass when Color Grade is OFF
        if (uColorGrade < 0.5) {
          gl_FragColor = vec4(linearToSRGB(clamp(col, 0.0, 1.0)), 1.0);
          return;
        }

        // Subtle high-speed edge chromatic aberration
        float caStrength = (0.0012 + uSpeedNorm * 0.0038) * smoothstep(0.28, 0.85, radialDist);
        if (caStrength > 0.0004) {
          vec2 caDir = normalize(radial + vec2(0.0001)) * caStrength;
          float rSample = texture2D(tScene, clamp(uv + caDir, 0.001, 0.999)).r;
          float bSample = texture2D(tScene, clamp(uv - caDir, 0.001, 0.999)).b;
          col.r = mix(col.r, rSample, 0.55);
          col.b = mix(col.b, bSample, 0.55);
        }

        // Selective HDR bloom composite (in linear space before ACES)
        vec3 bloom = texture2D(tBloom, uv).rgb;
        col += bloom * uBloomStrength;

        // ACES Filmic tone mapping
        col = acesFilm(col * uExposure);

        // Alpine split-toning color grade (cool teal-slate shadows, warm amber highlights)
        float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
        vec3 shadowTint = mix(vec3(1.0), uGradeShadow * 1.65 + vec3(0.78, 0.86, 0.95), (1.0 - smoothstep(0.0, 0.48, luma)) * 0.34);
        vec3 highTint = mix(vec3(1.0), uGradeHighlight * 0.36 + vec3(0.72), smoothstep(0.45, 1.0, luma) * 0.28);
        col *= shadowTint * highTint;

        // Crisp subtle S-curve contrast & saturation balance
        col = mix(col, col * col * (3.0 - 2.0 * col), 0.14);
        float lumaPost = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col = mix(vec3(lumaPost), col, 1.09);

        // Gentle lens vignette
        vec2 vigUv = (uv - 0.5) * vec2(1.25, 1.0);
        float vig = 1.0 - smoothstep(0.42, 1.02, dot(vigUv, vigUv)) * 0.34;
        col *= vig;

        // Subtle animated micro film grain
        float grain = (grainHash(uv * 900.0 + fract(uTime * 17.3)) - 0.5) * 0.018;
        col = clamp(col + grain, 0.0, 1.0);

        gl_FragColor = vec4(linearToSRGB(col), 1.0);
      }
    `,
  });
}
