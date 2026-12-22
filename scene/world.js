// The sky, Moon, Sun and Earth of lovejeet.dev (3D mode), set up to be photographed one frame at a time.
// Nothing here runs on a clock: every frame is a pure function of what it is told to show.
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { BloomEffect, ChromaticAberrationEffect, EffectComposer, EffectPass, RenderPass, VignetteEffect } from 'postprocessing'
import { createCoronaMaterial, createSunMaterial } from './lib/corona.js'
import { LensEffect, flareState } from './lib/lens.js'
import { mergeByMaterial } from './lib/merge.js'
import { StarShaderMaterial } from './lib/stars.js'
import { skyFragment, skyVertex } from './lib/sky-glsl.js'
import { cloudFragment, cloudVertex, surfaceFragment, surfaceVertex } from './lib/earth-glsl.js'

const DEG = Math.PI / 180
const SKY_FOCAL = 727 // CSS pixels per unit of the sky's own lens, so the galaxy keeps one size everywhere
const MOON_R = 3.2, SUN_DISTANCE = 110, SUN_SIZE = 34, CORONA_REACH = 3.2, SKY_WIDE = 2
const SUNLIGHT = 4.1
const { lerp, smoothstep, clamp } = THREE.MathUtils

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * `delta` is how far the Sun stands from the Moon, in degrees: 0 is totality, 90 a quarter, 180 full.
 * Its sign says which side: + lights the right (waxing), - the left (waning).
 */
export function lunar(delta) {
  const d = Math.abs(delta), phase = 180 - d
  const corona = smoothstep(phase, 150, 179)
  return {
    phase, corona, tilt: delta >= 0 ? 22 : 160, lit: (1 + Math.cos(phase * DEG)) / 2,
    earthshine: 0.035 + 0.1 * smoothstep(phase, 80, 172),
    stars: 0.82 + 0.55 * corona - 0.22 * (1 - smoothstep(phase, 0, 45)),
  }
}

export class World {
  static async load(canvas) {
    const w = new World()
    w.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
    w.renderer.toneMapping = THREE.NoToneMapping
    w.scene = new THREE.Scene()
    w.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 250)
    const textures = new THREE.TextureLoader()
    const texture = async (name, srgb = true) => {
      const t = await textures.loadAsync(`/scene/assets/${name}`)
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
      t.anisotropy = 8
      return t
    }
    const draco = new DRACOLoader().setDecoderPath('/node_modules/three/examples/jsm/libs/draco/gltf/')
    const [moon, sky, day, night, clouds, relief] = await Promise.all([
      new GLTFLoader().setDRACOLoader(draco).loadAsync('/scene/assets/moon.glb'), texture('sky.webp'),
      texture('2k_earth_daymap.jpg'), texture('2k_earth_nightmap.jpg'), texture('2k_earth_clouds.webp', false), texture('2k_earth_normal_map.webp', false),
    ])
    w.#moon(moon.scene)
    w.#sky(sky)
    w.#stars()
    w.#sun()
    w.#earth(day, night, clouds, relief)
    w.scene.add(new THREE.AmbientLight('#b4bccb', 0.012))
    w.#lens()
    return w
  }

  #moon(source) {
    const { group } = mergeByMaterial(source)
    const box = new THREE.Box3().setFromObject(group), size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3())
    const s = (MOON_R * 2) / Math.max(size.x, size.y, size.z)
    group.scale.setScalar(s)
    group.position.copy(center).multiplyScalar(-s)
    group.traverse((o) => {
      if (!o.isMesh) return
      const m = o.material
      Object.assign(m, { roughness: 1, metalness: 0, envMapIntensity: 0.05, side: THREE.FrontSide })
      if (m.map) { m.map.anisotropy = this.renderer.capabilities.getMaxAnisotropy(); m.map.needsUpdate = true }
      // Lunar photometry (Lommel–Seeliger blended with Lambert), as on the site
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_pars_fragment>',
          THREE.ShaderChunk.lights_physical_pars_fragment.replace('vec3 irradiance = dotNL * directLight.color;',
            `float dotNVls = saturate( dot( geometryNormal, geometryViewDir ) );
             vec3 irradiance = mix( 2.0 * dotNL / ( dotNL + dotNVls + 1e-4 ), dotNL, 0.55 ) * directLight.color;`))
      }
    })
    this.spin = new THREE.Group().add(group)
    this.moon = new THREE.Group().add(this.spin)
    this.scene.add(this.moon)
  }

  /**
   * A year of days as a ring around the Moon: each week is one spoke, Sunday innermost, and each bar's height is
   * that day's count. The newest week faces the camera when the ring's turn is 0. `months` are flat labels outside it.
   */
  buildRing(weeks, months, label) {
    const inner = 5.3, pitch = 0.72, tall = 3.4, slots = weeks.length + 2 // a gap between today and a year ago
    const step = (2 * Math.PI) / slots, max = Math.max(...weeks.flat().map((d) => d.count), 1), total = weeks.flat().length
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
    const level = new Float32Array(total), slot = new Float32Array(total)
    this.ringFront = { value: 0 }
    const material = new THREE.MeshStandardMaterial({ color: '#b4aea4', roughness: 0.9, metalness: 0 })
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uFront = this.ringFront
      shader.uniforms.uSlots = { value: slots }
      shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
        attribute float aLevel; attribute float aSlot; varying float vLevel; varying float vSlot; varying float vUp;`)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n vLevel = aLevel; vSlot = aSlot; vUp = position.y;')
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
        uniform float uFront; uniform float uSlots; varying float vLevel; varying float vSlot; varying float vUp;`)
        .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= vLevel > 0.0 ? 1.0 : 0.13;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          // Days with work in them carry their own light, like cities at night: one hue, brighter with height.
          float away = abs(mod(vSlot - uFront + uSlots * 0.5, uSlots) - uSlots * 0.5);
          float front = exp(-away * away * 1.6);
          float lamp = mix(0.015, 1.0, pow(vUp, 5.0)) * (0.12 + 0.7 * vLevel + front * (0.3 + 0.5 * vLevel));
          // The busiest day is the one bar in the page's accent colour.
          totalEmissiveRadiance += vLevel > 0.9999 ? vec3(0.5, 0.38, 1.0) * (0.3 + 1.3 * vUp * vUp) : vec3(1.0, 0.84, 0.62) * step(0.0001, vLevel) * lamp;`)
    }
    const bars = new THREE.InstancedMesh(box, material, total)
    bars.frustumCulled = false
    bars.castShadow = bars.receiveShadow = true
    const m = new THREE.Object3D()
    let i = 0, crowned = false // one busiest day, even if another ties with it
    weeks.forEach((week, w) => week.forEach((d) => {
      const r = inner + d.weekday * pitch, a = (w - weeks.length + 1) * step
      m.position.set(r * Math.sin(a), 0, r * Math.cos(a))
      m.rotation.set(0, a, 0)
      const wide = clamp(r * step * 0.54, 0.3, 0.5), empty = d.count ? 1 : 0.8
      m.scale.set(wide * empty, d.count ? 0.08 + (tall - 0.08) * (d.count / max) : 0.03, 0.42 * empty)
      m.updateMatrix()
      bars.setMatrixAt(i, m.matrix)
      level[i] = d.count === max && crowned ? 0.999 : d.count / max
      crowned ||= d.count === max
      slot[i++] = w
    }))
    box.setAttribute('aLevel', new THREE.InstancedBufferAttribute(level, 1))
    box.setAttribute('aSlot', new THREE.InstancedBufferAttribute(slot, 1))
    this.ring = new THREE.Group().add(bars)
    this.plates = []
    for (const { week, text } of months) {
      const { image, width, height } = label(text), map = new THREE.CanvasTexture(image)
      map.colorSpace = THREE.SRGBColorSpace
      map.anisotropy = 16
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(width, height).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }))
      const a = (week - weeks.length + 1) * step, r = inner + 7 * pitch + 0.45
      plate.position.set(r * Math.sin(a), 0, r * Math.cos(a))
      plate.rotation.y = a
      plate.userData.angle = a
      this.ring.add(plate)
      this.plates.push(plate)
    }
    // A thin disc of dust under the bars. It quiets the stars behind them, for the eye and for the size of the film.
    const dust = new THREE.Mesh(new THREE.RingGeometry(3.2, 11.6, 128, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, vertexShader: 'varying float vR; void main() { vR = length(position.xz); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying float vR; void main() { gl_FragColor = vec4(vec3(0.0025, 0.0024, 0.003), 0.94 * smoothstep(3.2, 4.4, vR) * smoothstep(11.6, 9.9, vR)); }',
    }))
    dust.position.y = -0.03
    this.ringTilt = new THREE.Group().add(this.ring, dust)
    this.ringTilt.rotation.z = -0.11
    this.ringTilt.visible = false
    this.scene.add(this.ringTilt)
    this.ringSlots = slots
    this.ringWeeks = weeks.length

    // Real shadows, used in this shot only: bars on bars, the Moon on the ring, the ring on the Moon.
    const shadow = this.key.shadow
    Object.assign(shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 5, far: 60 })
    shadow.mapSize.set(4096, 4096)
    shadow.normalBias = 0.03
    this.moon.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true })
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
  }

  /** Turns the ring once per `t` = 0..1 and says which week is at the front. */
  turnRing(t) {
    const passed = (t % 1) * this.ringSlots
    this.ring.rotation.y = (-passed * 2 * Math.PI) / this.ringSlots
    // Month names fade out as they go round the back, where they would read upside down.
    for (const p of this.plates) p.material.opacity = smoothstep(Math.cos(p.userData.angle + this.ring.rotation.y), -0.05, 0.45)
    this.ringFront.value = (this.ringWeeks - 1 + passed) % this.ringSlots
    return this.ringFront.value
  }

  #sky(map) {
    map.wrapS = THREE.RepeatWrapping
    this.skyMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: map }, uGain: { value: 0.8 }, uStars: { value: 1 }, uRadPx: { value: 0.001 }, uPx: { value: 1 }, uTime: { value: 3 },
        uRes: { value: new THREE.Vector2(1, 1) }, uSkyRot: { value: new THREE.Matrix3() }, uView: { value: new THREE.Matrix3() }, uWide: { value: SKY_WIDE },
      },
      vertexShader: skyVertex, fragmentShader: skyFragment, side: THREE.BackSide, depthWrite: false, depthTest: false, toneMapped: false,
    })
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(200, 48, 24), this.skyMaterial)
    Object.assign(this.skyMesh, { renderOrder: -1000, frustumCulled: false })
    this.scene.add(this.skyMesh)
  }

  #stars() {
    const colors = ['#eaf2ff', '#9fb2d4', '#ffe6c0'].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255))
    const layers = [
      { count: 6000, size: 16, rMin: 34, rMax: 78, lo: 0.15, hi: 0.7 },
      { count: 2200, size: 28, rMin: 20, rMax: 52, lo: 0.3, hi: 1 },
      { count: 220, size: 60, rMin: 13, rMax: 24, lo: 0.8, hi: 2 },
    ]
    const rnd = random(11)
    this.points = []
    this.starMaterials = layers.map((l) => {
      const P = [], S = [], C = [], T = [], D = []
      for (let i = 0; i < l.count; i++) {
        const theta = 2 * Math.PI * rnd(), phi = Math.acos(2 * rnd() - 1), r = l.rMin + rnd() * (l.rMax - l.rMin)
        P.push(r * Math.sin(phi) * Math.cos(theta), r * Math.sin(phi) * Math.sin(theta), r * Math.cos(phi))
        const q = rnd(), c = rnd()
        S.push(l.lo + q * q * (l.hi - l.lo))
        C.push(...colors[c < 0.74 ? 0 : c < 0.93 ? 1 : 2])
        T.push(0.2 + rnd() * 0.8, rnd() * Math.PI * 2)
        D.push(clamp((r - 10) / 64, 0, 1))
      }
      const g = new THREE.BufferGeometry()
      for (const [name, a, n] of [['position', P, 3], ['aScale', S, 1], ['aColor', C, 3], ['aTwinkle', T, 2], ['aDepth', D, 1]])
        g.setAttribute(name, new THREE.Float32BufferAttribute(a, n))
      const m = new THREE.ShaderMaterial({ ...StarShaderMaterial, uniforms: THREE.UniformsUtils.clone(StarShaderMaterial.uniforms), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
      m.uniforms.uSize.value = l.size
      m.uniforms.uDrift.value = 0
      const points = new THREE.Points(g, m)
      points.frustumCulled = false
      this.scene.add(points)
      this.points.push(points)
      return m
    })
  }

  #sun() {
    this.target = new THREE.Object3D()
    this.key = new THREE.DirectionalLight('#fff3e0', SUNLIGHT)
    this.shine = new THREE.DirectionalLight('#9dbaff', 0.08)
    this.key.target = this.shine.target = this.target
    this.sunMaterial = createSunMaterial()
    this.coronaMaterial = createCoronaMaterial()
    this.sunMesh = new THREE.Mesh(new THREE.PlaneGeometry(SUN_SIZE, SUN_SIZE), this.sunMaterial)
    this.coronaMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.coronaMaterial)
    this.sunMesh.renderOrder = -60
    this.coronaMesh.renderOrder = -50
    this.scene.add(this.target, this.key, this.shine, this.sunMesh, this.coronaMesh)
  }

  #earth(day, night, clouds, relief) {
    this.earthSun = new THREE.Vector3(0, 0, 1)
    const surface = new THREE.ShaderMaterial({
      uniforms: { uDay: { value: day }, uNight: { value: night }, uNormalMap: { value: relief }, uSunDir: { value: this.earthSun }, uAtmo: { value: new THREE.Color('#88b4ff') } },
      vertexShader: surfaceVertex, fragmentShader: surfaceFragment,
    })
    const cloud = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { uClouds: { value: clouds }, uSunDir: { value: this.earthSun } }, vertexShader: cloudVertex, fragmentShader: cloudFragment })
    this.globe = new THREE.Mesh(new THREE.SphereGeometry(4.2, 128, 96), surface)
    this.clouds = new THREE.Mesh(new THREE.SphereGeometry(4.2 * 1.012, 128, 96), cloud)
    this.earth = new THREE.Group().add(this.globe, this.clouds)
    this.earth.visible = false
    this.scene.add(this.earth)
  }

  #lens() {
    this.composer = new EffectComposer(this.renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 4 })
    this.bloom = new BloomEffect({ intensity: 0.9, luminanceThreshold: 0.7, luminanceSmoothing: 0.4, mipmapBlur: true, radius: 0.76 })
    const fringe = new ChromaticAberrationEffect({ offset: new THREE.Vector2(0.00035, 0.00035), radialModulation: true, modulationOffset: 0.35 })
    this.vignette = new VignetteEffect({ eskil: false, offset: 0.32, darkness: 0.5 })
    this.composer.addPass(new RenderPass(this.scene, this.camera))
    this.composer.addPass(new EffectPass(this.camera, this.bloom, new LensEffect(), this.vignette))
    this.composer.addPass(new EffectPass(this.camera, fringe))
  }

  /**
   * Frames a shot. Positions and sizes are in CSS pixels, from the top left:
   *   moon: { x, y, r, distance, azimuth, elevation, turn }   where the Moon sits and how it is turned
   *   ring: true                                                  the year of days around the Moon (see buildRing)
   *   globe: { x, y, r, turn }                                 Earth, in a shot without the Moon
   *   sky:  { x, y, angle, gain }                             where the galaxy's core sits and how the band leans
   * `earthrise: true` uses the site's closing shot instead of `moon`.
   */
  frame({ width, height, dpr, moon, globe, sky, earthrise, ring = false }) {
    Object.assign(this, { width, height, dpr, gain: sky.gain ?? 1 })
    this.renderer.setPixelRatio(1)
    this.composer.setSize(width * dpr, height * dpr, false)
    const cam = this.camera
    cam.clearViewOffset()
    cam.up.set(0, 1, 0)
    cam.aspect = width / height
    let focal // CSS pixels per unit tangent
    this.earth.visible = !!(earthrise || globe)
    this.earth.scale.setScalar(1)
    this.moon.visible = !!(earthrise || moon)
    this.earthrise = !!earthrise
    if (this.ringTilt) this.ringTilt.visible = ring
    this.renderer.shadowMap.enabled = this.key.castShadow = ring
    for (const p of this.points) p.visible = !ring // the camera stands among them there; the photograph has its own stars
    this.moon.scale.setScalar(earthrise ? 4.2 : 1)
    this.moon.position.set(0, earthrise ? -11.5 : 0, earthrise ? -7 : 0)
    if (earthrise) {
      cam.position.set(0, 0.95, 9.6)
      cam.lookAt(earthrise.look?.[0] ?? -0.15, earthrise.look?.[1] ?? 1.85, -13)
      cam.fov = earthrise.fov ?? 52
      this.earth.position.set(...(earthrise.earth ?? [4.6, 5.6, -13]))
      this.globe.rotation.set(0.35, earthrise.turn ?? 0, 0)
      this.clouds.rotation.set(0.35, (earthrise.turn ?? 0) * 1.1, 0)
      focal = height / 2 / Math.tan((cam.fov * DEG) / 2)
      cam.updateProjectionMatrix()
    } else {
      const { x, y, r, distance = 13.6, azimuth = 0, elevation = 3 } = moon ?? { x: width / 2, y: height / 2, r: 620 } // no Moon: a long lens, so Earth stays round
      const az = azimuth * DEG, el = elevation * DEG
      cam.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(distance)
      cam.lookAt(0, 0, 0)
      focal = r / Math.tan(Math.asin(MOON_R / distance))
      cam.fov = (2 * Math.atan(height / 2 / focal)) / DEG
      // Shift the lens, not the camera, so an off-centre Moon stays perfectly round.
      cam.setViewOffset(width, height, width / 2 - x, height / 2 - y, width, height)
    }
    cam.updateMatrixWorld()
    this.spin.rotation.set(0.1, ((moon?.turn ?? 0) * Math.PI) / 180, 0)

    const e = cam.matrixWorld.elements
    const right = new THREE.Vector3(e[0], e[1], e[2]), up = new THREE.Vector3(e[4], e[5], e[6]), view = new THREE.Vector3(-e[8], -e[9], -e[10])
    if (globe) {
      const far = 40
      this.earth.position.copy(cam.position).addScaledVector(view, far).addScaledVector(right, ((globe.x - width / 2) / focal) * far).addScaledVector(up, ((height / 2 - globe.y) / focal) * far)
      this.earth.scale.setScalar(((globe.r / focal) * far) / 4.2)
      this.globe.rotation.set(0.35, globe.turn ?? 0, 0)
      this.clouds.rotation.set(0.35, (globe.turn ?? 0) * 1.1, 0)
    }
    const px = ((sky.x - width / 2) / SKY_FOCAL) * SKY_WIDE, py = ((height / 2 - sky.y) / SKY_FOCAL) * SKY_WIDE, q = (px * px + py * py) / 4
    const core = view.clone().multiplyScalar(1 - q).addScaledVector(right, px).addScaledVector(up, py).normalize()
    const a = sky.angle * DEG
    const band = right.clone().multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a))
    band.addScaledVector(core, -band.dot(core)).normalize()
    const north = band.clone().cross(core).normalize()
    const u = this.skyMaterial.uniforms
    u.uSkyRot.value.set(band.x, band.y, band.z, north.x, north.y, north.z, -core.x, -core.y, -core.z)
    u.uView.value.setFromMatrix4(cam.matrixWorldInverse)
    u.uRadPx.value = 1 / (SKY_FOCAL * dpr)
    u.uPx.value = dpr
    u.uRes.value.set(width * dpr, height * dpr)
    this.skyMesh.position.copy(cam.position)
    for (const m of this.starMaterials) { m.uniforms.uPixelRatio.value = dpr; m.uniforms.uTime.value = 3 }
  }

  /** Places the Sun `delta` degrees from the Moon (see lunar) and takes the picture. */
  shoot(delta, { turn, tilt, corona, dark } = {}) {
    const cam = this.camera, s = lunar(delta)
    if (tilt != null) s.tilt = tilt
    if (corona != null) s.corona = corona
    if (turn != null) this.spin.rotation.y = turn * DEG
    const center = this.moon.position, R = MOON_R * this.moon.scale.x
    const v = cam.position.clone().sub(center), dist = v.length()
    v.divideScalar(dist)
    // The angles are written for a Moon 18° in radius; fit them to this shot, so the Sun meets the real limb on cue.
    const seen = Math.asin(Math.min(R / dist, 0.999)) / DEG, d = 180 - s.phase
    const phase = 180 - d * lerp(seen / 18, 1, smoothstep(d, 25, 45))
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion)
    right.addScaledVector(v, -right.dot(v)).normalize()
    const up = new THREE.Vector3().crossVectors(v, right).normalize()
    const th = phase * DEG, ph = s.tilt * DEG
    const sun = v.clone().multiplyScalar(Math.cos(th)).addScaledVector(right, Math.sin(th) * Math.cos(ph)).addScaledVector(up, Math.sin(th) * Math.sin(ph)).normalize()

    this.target.position.copy(center)
    this.target.updateMatrixWorld()
    this.key.position.copy(center).addScaledVector(sun, 30)
    this.key.intensity = dark ? 0 : SUNLIGHT
    this.shine.position.copy(center).addScaledVector(v, 30)
    this.shine.intensity = s.earthshine * 0.7
    this.sunMesh.visible = this.moon.visible
    this.sunMesh.position.copy(center).addScaledVector(sun, SUN_DISTANCE)
    this.sunMesh.quaternion.copy(cam.quaternion)

    this.coronaMesh.visible = s.corona > 0.002 && this.moon.visible && !this.earthrise
    const k = Math.min(R / dist, 0.95), c = this.coronaMaterial.uniforms
    this.coronaMesh.position.copy(center)
    this.coronaMesh.quaternion.copy(cam.quaternion)
    this.coronaMesh.scale.setScalar((R / Math.sqrt(1 - k * k)) * CORONA_REACH * 2)
    c.uInner.value = 1 / CORONA_REACH
    c.uIntensity.value = s.corona
    c.uTime.value = 0
    c.uSunOffset.value.set(sun.dot(right), sun.dot(up)).multiplyScalar(3)

    // The flare appears exactly when the Sun's disc clears the limb.
    const sunAt = this.sunMesh.position.clone(), toSun = sunAt.clone().sub(cam.position).normalize()
    const sep = Math.acos(clamp(toSun.dot(v.clone().negate()), -1, 1)), edge = Math.asin(Math.min(R / dist, 0.999)), disc = 0.022
    const clear = clamp((sep - edge + disc) / (2 * disc), 0, 1)
    const ahead = toSun.dot(new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)) > 0.05
    const ndc = sunAt.project(cam), far = Math.max(Math.abs(ndc.x), Math.abs(ndc.y))
    flareState.uv.set(ndc.x * 0.5 + 0.5, ndc.y * 0.5 + 0.5)
    flareState.visible = ahead && this.moon.visible ? clear * (1 - smoothstep(far, 0.95, 1.2)) : 0
    this.bloom.intensity = 0.9 + 0.55 * Math.max(s.corona, flareState.visible)

    const toCam = cam.position.clone().sub(this.earth.position).normalize()
    this.earthSun.copy(sun).addScaledVector(toCam, 0.65).normalize()
    this.skyMaterial.uniforms.uGain.value = clamp(s.stars, 0.7, 1.25) * this.gain
    this.skyMaterial.uniforms.uStars.value = s.stars
    for (const m of this.starMaterials) m.uniforms.uBrightness.value = s.stars * Math.min(this.gain, 1)
    this.composer.render(0)
    return s
  }
}
