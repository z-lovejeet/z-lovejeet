import * as THREE from 'three';

/**
 * Star point-cloud shader for the deep-space field.
 *  • depth-attenuated size (near stars larger)
 *  • per-star twinkle (brightness + subtle size pulse)
 *  • zero-g positional drift
 *  • depth-weighted mouse parallax (near stars parallax more than far)
 *  • additive soft-round glow with a bright core
 *  • gentle fade as the scroll journey deepens
 */
export const StarShaderMaterial = {
  uniforms: {
    uTime: { value: 0 },
    uSize: { value: 26 },
    uPixelRatio: { value: 1 },
    uParallax: { value: new THREE.Vector2(0, 0) },
    uDrift: { value: 0.18 },
    // Set by the light story: dimmer beside a full moon, brighter in totality
    uBrightness: { value: 1 },
  },
  vertexShader: /* glsl */ `
    uniform float uTime;
    uniform float uSize;
    uniform float uPixelRatio;
    uniform vec2 uParallax;
    uniform float uDrift;

    attribute float aScale;    // per-star base size
    attribute vec3  aColor;    // per-star color temperature
    attribute vec2  aTwinkle;  // x = twinkle speed, y = phase offset
    attribute float aDepth;    // 0 (near) .. 1 (far)

    varying vec3  vColor;
    varying float vTwinkle;
    varying float vBrightnessScale;

    void main() {
      vColor = aColor;

      vec3 p = position;

      // Zero-gravity drift — extremely slow, phase-varied per star
      p.x += sin(uTime * 0.05 + aTwinkle.y) * uDrift;
      p.y += cos(uTime * 0.04 + aTwinkle.y * 1.3) * uDrift;

      // Depth-weighted parallax: near stars (aDepth→0) shift more than far ones
      p.xy += uParallax * (1.0 - aDepth) * 2.0;

      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;

      // Twinkle: 0.8 .. 1.0 brightness for a much more subtle, realistic twinkle
      float tw = 0.8 + 0.2 * sin(uTime * aTwinkle.x + aTwinkle.y);
      vTwinkle = tw;

      // Size: base * pixelRatio * distance attenuation * subtle twinkle pulse
      float sizePulse = 0.85 + 0.15 * tw;
      float targetSize = aScale * uSize * uPixelRatio * (1.0 / -mv.z) * sizePulse;

      // Never let a star fall below ~1.4px, or it shimmers/flickers when it drifts
      float clampedSize = max(targetSize, 1.4 * uPixelRatio);
      gl_PointSize = clampedSize;

      // Energy conservation: if we artificially clamp the point larger to prevent shimmering,
      // we MUST dim its brightness proportionally so it still reads as a faint, distant star
      // instead of a harsh white dot. This allows tiny stars to blend perfectly into the Milky Way.
      vBrightnessScale = min(1.0, (targetSize * targetSize) / (clampedSize * clampedSize));
    }
  `,
  fragmentShader: /* glsl */ `
    uniform float uBrightness;
    varying vec3  vColor;
    varying float vTwinkle;
    varying float vBrightnessScale;

    void main() {
      vec2 uv = gl_PointCoord - 0.5;
      float d = length(uv);
      if (d > 0.5) discard;

      // Soft round falloff with a bright, tight core
      float soft = smoothstep(0.5, 0.0, d);
      float core = pow(soft, 3.0);

      // Softer intensity calculation so they blend into space rather than pierce it
      float intensity = core * 0.8 + pow(soft, 1.5) * 0.4;

      // Apply the brightness scale to dim artificially enlarged stars
      float alpha = intensity * vTwinkle * vBrightnessScale * uBrightness;

      // Brighter stars read whiter/hotter at the core (more contrast in temperature)
      // Modulate this by brightness scale so faint distant stars keep their original color
      vec3 col = mix(vColor, vec3(1.0), core * 0.6 * vBrightnessScale);
      col *= 1.0 + core * 0.35 * vBrightnessScale;

      gl_FragColor = vec4(col, alpha);
    }
  `,
};
