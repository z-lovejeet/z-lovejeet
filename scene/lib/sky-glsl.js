export const skyVertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vDir = world.xyz - cameraPosition;
    gl_Position = projectionMatrix * viewMatrix * world;
    gl_Position.z = gl_Position.w * 0.99999; // always at the back
  }
`;

export const skyFragment = /* glsl */ `
  uniform vec2 uRes;    // drawing-buffer size (px)
  uniform mat3 uSkyRot; // world → panorama (with the slow drift and pointer lean)
  uniform mat3 uView;   // world → camera (rotation only)
  uniform float uWide;  // sky lens widening
  uniform sampler2D uMap;
  uniform float uGain;
  uniform float uStars;
  uniform float uRadPx; // radians per drawing-buffer pixel
  uniform float uPx;    // device pixel ratio
  uniform float uTime;
  varying vec3 vDir;

  const float PI = 3.14159265359;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  vec2 hash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }
  float starLayer(vec2 p, float cell, float density, float size, float seed) {
    vec2 g = floor(p / cell);
    vec2 f = p - g * cell;
    if (hash12(g + seed) > density) return 0.0;
    vec2 pos = (0.2 + 0.6 * hash22(g + seed * 1.7)) * cell;
    float b = hash12(g + seed * 3.1);
    float d = length(f - pos);
    float twinkle = 0.7 + 0.3 * sin(uTime * (0.5 + b * 1.8) + b * 40.0);
    return exp(-d * d / (size * size * (0.35 + b))) * (0.18 + 0.82 * b * b * b) * twinkle;
  }

  void main() {
    // The sky has its own lens, centred on the frame whatever the Moon is doing. It is stereographic,
    // so stars stay round all the way to the corners.
    vec2 p = (gl_FragCoord.xy - 0.5 * uRes) * uRadPx * uWide;
    float q = dot(p, p) * 0.25;
    vec3 v = vec3(p, q - 1.0) / (1.0 + q);
    vec3 dir = uSkyRot * (v * uView);
    float lon = atan(dir.x, -dir.z);
    float lat = asin(clamp(dir.y, -1.0, 1.0));
    vec2 uv = vec2(lon / (2.0 * PI) + 0.5, lat / PI + 0.5);
    vec3 sky = texture2D(uMap, uv).rgb;

    // the photo's own stars scintillate: split them from the glow and let each flicker
    vec3 glow = textureLod(uMap, uv, 3.0).rgb;
    vec3 detail = max(sky - glow, 0.0);
    float h = hash12(floor(uv * vec2(3000.0, 1500.0)));
    float flicker = 0.72 + 0.5 * sin(uTime * (0.7 + 2.6 * h) + h * 60.0);
    sky = min(sky, glow) + detail * flicker;

    float band = clamp(dot(glow, vec3(0.2126, 0.7152, 0.0722)) * 4.0, 0.0, 1.0);
    vec3 col = sky * uGain;

    // a sparse layer of crisp stars, a little denser in the band, to sharpen the photo
    vec2 sp = vec2(lon * cos(lat), lat) / uRadPx;
    float px = uPx;
    float stars = starLayer(sp, 11.0 * px, 0.04 + 0.12 * band, 0.5 * px, 1.0)
                + starLayer(sp, 29.0 * px, 0.05, 0.85 * px, 7.0);
    col += vec3(0.9, 0.93, 1.0) * stars * 0.55 * uStars;

    gl_FragColor = vec4(col, 1.0);
  }
`;
