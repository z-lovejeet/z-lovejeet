export const surfaceVertex = /* glsl */ `
        varying vec2 vUv;
        varying vec3 vN;
        varying vec3 vView;
        varying vec3 vPos;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vPos = wp.xyz;
          vN = normalize(mat3(modelMatrix) * normal);
          vView = normalize(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `;

export const surfaceFragment = /* glsl */ `
        uniform sampler2D uDay;
        uniform sampler2D uNight;
        uniform sampler2D uNormalMap;
        uniform vec3 uSunDir;
        uniform vec3 uAtmo;

        varying vec2 vUv;
        varying vec3 vN;
        varying vec3 vView;
        varying vec3 vPos;

        // Derivative-based cotangent frame (no precomputed tangents)
        mat3 cotangentFrame(vec3 N, vec3 p, vec2 uv) {
          vec3 dp1 = dFdx(p);
          vec3 dp2 = dFdy(p);
          vec2 duv1 = dFdx(uv);
          vec2 duv2 = dFdy(uv);
          vec3 dp2perp = cross(dp2, N);
          vec3 dp1perp = cross(N, dp1);
          vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
          vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
          float invmax = inversesqrt(max(dot(T, T), dot(B, B)));
          return mat3(T * invmax, B * invmax, N);
        }

        void main() {
          vec3 N = normalize(vN);

          // Perturb normal with the surface relief map
          vec3 nTex = texture2D(uNormalMap, vUv).xyz * 2.0 - 1.0;
          nTex.xy *= 0.75;
          mat3 TBN = cotangentFrame(N, vPos, vUv);
          vec3 Np = normalize(TBN * nTex);

          float diff = dot(Np, uSunDir);
          float day = smoothstep(0.04, 0.34, diff); // clean terminator (~35% night)
          float lit = clamp(diff, 0.0, 1.0);

          // Day = blue-marble, with contrast + saturation so Earth reads vivid, not dull
          vec3 dayTex = texture2D(uDay, vUv).rgb;
          dayTex = (dayTex - 0.5) * 1.2 + 0.5;                       // contrast
          float luma = dot(dayTex, vec3(0.299, 0.587, 0.114));
          dayTex = clamp(mix(vec3(luma), dayTex, 1.28), 0.0, 1.0);   // saturation
          vec3 dayCol = dayTex * (0.05 + 1.18 * lit);

          // Night = pure night texture (city lights), bright — NO foggy base wash
          vec3 nightCol = texture2D(uNight, vUv).rgb * 3.6;

          vec3 col = mix(nightCol, dayCol, day);

          // Thin but clearly visible atmospheric limb (blue glow at the edge)
          float fres = pow(1.0 - max(dot(N, vView), 0.0), 3.2);
          float limbLit = smoothstep(-0.25, 0.55, dot(N, uSunDir));
          col += vec3(0.35, 0.56, 1.0) * fres * (0.35 + limbLit * 0.75);

          gl_FragColor = vec4(col, 1.0);
        }
      `;

export const cloudVertex = /* glsl */ `
        varying vec2 vUv;
        varying vec3 vN;
        void main() {
          vUv = uv;
          vN = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
        }
      `;

export const cloudFragment = /* glsl */ `
        uniform sampler2D uClouds;
        uniform vec3 uSunDir;
        varying vec2 vUv;
        varying vec3 vN;
        void main() {
          float c = texture2D(uClouds, vUv).r;
          float sun = dot(normalize(vN), uSunDir);
          float dayMask = smoothstep(0.0, 0.4, sun); // 0 on the night side → no fog there
          float lit = clamp(sun, 0.0, 1.0);
          float alpha = c * dayMask * 0.9;           // clouds only on the sunlit side
          vec3 col = vec3(1.0) * (0.25 + 0.75 * lit);
          gl_FragColor = vec4(col, alpha);
        }
      `;
