import * as THREE from 'three';

/**
 * Solar corona seen around the Moon at totality, drawn on a camera-facing quad that
 * sits at the Moon's centre plane (the Moon's own depth hides the middle).
 *
 *  • streamers: 2D simplex fbm sampled on the angle circle (seamless), stretched outward
 *  • inner corona: bright pearl-white falloff hugging the limb
 *  • chromosphere: a thin pink rim with a few prominences
 *  • uSunOffset brightens the side where the Sun is about to break out (diamond ring)
 * Additive, HDR (values > 1 feed the bloom pass), very slow drift.
 */
export function createCoronaMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uInner: { value: 0.3 },
      uSunOffset: { value: new THREE.Vector2(0, 0) },
    },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime;
      uniform float uIntensity;
      uniform float uInner;
      uniform vec2 uSunOffset;
      varying vec2 vUv;

      // Ashima/Gustavson 2D simplex noise
      vec3 permute(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
      float snoise(vec2 v) {
        const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
        vec2 i = floor(v + dot(v, C.yy));
        vec2 x0 = v - i + dot(i, C.xx);
        vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
        vec4 x12 = x0.xyxy + C.xxzz;
        x12.xy -= i1;
        i = mod(i, 289.0);
        vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
        vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
        m = m * m;
        m = m * m;
        vec3 x = 2.0 * fract(p * C.www) - 1.0;
        vec3 h = abs(x) - 0.5;
        vec3 ox = floor(x + 0.5);
        vec3 a0 = x - ox;
        m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
        vec3 g;
        g.x = a0.x * x0.x + h.x * x0.y;
        g.yz = a0.yz * x12.xz + h.yz * x12.yw;
        return 130.0 * dot(m, g);
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * snoise(p);
          p *= 2.03;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float rn = r / uInner;           // 1.0 exactly at the Moon's limb
        if (rn < 0.97 || r > 1.0) discard;

        float ang = atan(p.y, p.x);
        vec2 dir = vec2(cos(ang), sin(ang));
        float d = max(rn - 1.0, 0.0);

        // Streamers: a few coarse helmets + fine filaments, drifting almost imperceptibly
        float n1 = fbm(dir * 2.1 + vec2(uTime * 0.008, 0.0));
        float n2 = fbm(dir * 6.5 + vec2(0.0, -uTime * 0.005) + 7.3);
        float helmets = pow(smoothstep(0.05, 0.85, n1), 2.2);
        float filaments = pow(smoothstep(0.2, 0.95, n2), 3.0);
        float streak = helmets * 0.8 + filaments * 0.45;
        // Streamers fall off slower along their length than the diffuse glow
        float rays = streak * pow(1.0 / (1.0 + d * (1.6 - 0.7 * streak)), 2.6);

        float inner = exp(-d * 15.0);
        float outer = pow(1.0 / (1.0 + d * 3.2), 3.2);
        float ring = exp(-pow((rn - 1.0) * 70.0, 2.0));

        // Chromosphere + prominences: thin, pink, only right at the edge
        float prom = smoothstep(0.42, 0.9, fbm(dir * 9.0 + 3.1)) * exp(-d * 34.0);

        // Brighter toward the emerging Sun (diamond-ring side)
        float sunAmt = length(uSunOffset);
        float sunSide = 1.0 + 2.4 * sunAmt * pow(max(dot(dir, uSunOffset / max(sunAmt, 1e-4)), 0.0), 6.0);

        vec3 pearl = vec3(0.90, 0.94, 1.0);
        vec3 col = pearl * (inner * 0.95 + outer * 0.16 + rays * 0.5)
                 + vec3(1.0, 0.95, 0.86) * ring * 1.15
                 + vec3(1.0, 0.36, 0.48) * prom * 0.9;
        col *= sunSide;

        // Feather the quad's outer edge so it never shows
        col *= smoothstep(1.0, 0.62, r);
        // Mostly black sky with a bright, delicate corona: keep the overall level low
        // and let the bloom pass lift only the inner ring.
        gl_FragColor = vec4(col * uIntensity * 0.55, 1.0);
      }
    `,
  });
}

/** The Sun itself: a small HDR core (bloom does the rest), a soft halo and faint shafts. */
export function createSunMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uIntensity: { value: 1 } },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime;
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 1.0) discard;
        float core = smoothstep(0.075, 0.0, r) * 7.0;
        float halo = pow(1.0 - r, 7.0) * 1.4 + pow(1.0 - r, 2.2) * 0.16;
        float ang = atan(p.y, p.x);
        float spokes = (0.5 + 0.5 * sin(ang * 13.0 + uTime * 0.08)) * (0.5 + 0.5 * sin(ang * 7.0 - uTime * 0.05 + 1.3));
        float shafts = pow(spokes, 3.0) * smoothstep(1.0, 0.1, r) * smoothstep(0.03, 0.22, r) * 0.32;
        gl_FragColor = vec4(vec3(1.0, 0.95, 0.86) * (core + halo + shafts) * uIntensity, 1.0);
      }
    `,
  });
}
