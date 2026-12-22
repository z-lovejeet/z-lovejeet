import { Effect } from 'postprocessing';
import { Uniform, Vector2 } from 'three';

/**
 * Live state written by <Sun /> every frame: where the Sun is on screen (0..1 UV)
 * and how much of it is visible past the Moon (0..1).
 */
export const flareState = { uv: new Vector2(0.5, 0.5), visible: 0, grade: 1, bloom: 0 };

const fragmentShader = /* glsl */ `
uniform vec2 uSun;
uniform float uSunVis;
uniform float uGrade;

// Anamorphic streak + lens ghosts from a bright source at uSun, then a gentle
// filmic grade (warm highlights, soft S-curve) and fine grain in the light only.
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 col = inputColor.rgb;
  vec2 px = resolution;

  if (uSunVis > 0.001) {
    vec2 d = (uv - uSun) * px;
    // horizontal streak (anamorphic): razor thin vertically, long horizontally
    float streak = exp(-abs(d.y) / 1.6) * exp(-abs(d.x) / (px.x * 0.28));
    float wide = exp(-abs(d.y) / 9.0) * exp(-abs(d.x) / (px.x * 0.12)) * 0.35;
    col += vec3(0.72, 0.82, 1.0) * (streak + wide) * 0.9 * uSunVis;

    // veiling glare around the source
    float glare = exp(-length(d) / (px.y * 0.08)) * 0.6 + exp(-length(d) / (px.y * 0.35)) * 0.08;
    col += vec3(1.0, 0.95, 0.88) * glare * uSunVis;

    // ghosts mirrored through the centre of the frame
    vec2 axis = vec2(0.5) - uSun;
    for (int i = 0; i < 5; i++) {
      float fi = float(i);
      vec2 gp = uSun + axis * (0.45 + fi * 0.38);
      float r = 0.018 + 0.022 * mod(fi * 1.7, 3.0);
      vec2 gd = (uv - gp) * vec2(aspect, 1.0);
      float g = smoothstep(r, r * 0.55, length(gd));
      vec3 tint = mod(fi, 2.0) < 1.0 ? vec3(0.55, 0.45, 1.0) : vec3(1.0, 0.72, 0.42);
      col += tint * g * 0.045 * uSunVis;
    }
  }

  // Film grade: warm highlights and a gentle S-curve. Space stays true black: no lift.
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col *= mix(vec3(1.0), vec3(1.035, 1.0, 0.965), smoothstep(0.35, 1.2, l) * uGrade); // warm highlights
  // gentle S-curve on the 0..1 range only; HDR highlights (the Sun) pass through
  vec3 c1 = clamp(col, 0.0, 1.0);
  col = mix(col, c1 * c1 * (3.0 - 2.0 * c1) + max(col - 1.0, 0.0), 0.12 * uGrade);

  // Fine, moving film grain that lives in the light only, never in the black of space
  float n = rand(uv * resolution * 0.5 + fract(time) * 117.0) - 0.5;
  col += n * 0.012 * smoothstep(0.0, 0.12, l);

  outputColor = vec4(col, inputColor.a);
}
`;

export class LensEffect extends Effect {
  constructor() {
    super('LensEffect', fragmentShader, {
      uniforms: new Map                 ([
        ['uSun', new Uniform(new Vector2(0.5, 0.5))],
        ['uSunVis', new Uniform(0)],
        ['uGrade', new Uniform(1)],
      ]),
    });
  }

  update() {
    (this.uniforms.get('uSun')                    ).value.copy(flareState.uv);
    (this.uniforms.get('uSunVis')                   ).value = flareState.visible;
    (this.uniforms.get('uGrade')                   ).value = flareState.grade;
  }
}
