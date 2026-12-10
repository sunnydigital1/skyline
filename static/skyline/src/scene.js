/**
 * The 3D city, drawn with three.js.
 *
 * Each building is an epic. Each floor is an issue:
 *   - done floors are finished offices with lit windows (teal)
 *   - in-progress floors are blue, and the building gets a construction crane
 *   - floors waiting on review are cyan with a glowing band, like a floor under inspection
 *   - to-do floors are ghosted scaffolding (planned, not built yet)
 *   - risky floors glow amber, blocked floors glow red, and a beacon pulses on the roof
 * Streets, traffic and small parks fill the space between buildings, and the sky follows the
 * viewer's local time of day (see sky.js), with clouds, stars, sun and moon (skyfx.js).
 *
 * Live updates rebuild the city in place: buildings keep their spots, floors that changed flash,
 * new floors rise, and a building whose last floor is done is "topped out" with fireworks, then
 * keeps a gold crown and a flag on its roof.
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { skyAt, localHour, paintSky } from './sky.js'
import { createSkyDecor } from './skyfx.js'

const FLOOR_H = 0.56
const FLOOR_GAP = 0.06
const FOOT = 1.75 // building footprint width
const LOT = FOOT + 1.6 // the concrete lot a building stands on (a plaza around the tower)
const SPACING = 5.4 // distance between block centres (lot + street)
const BASE = 0.12 // lot height

export const COLORS = {
  done: 0x1d9e75,
  progress: 0x3b7ddd,
  review: 0x2bb8d9,
  todo: 0xb7c3d3,
  risk: 0xef9f27,
  blocked: 0xe24b4a,
}

/* ---------- Textures drawn on canvases (no image files needed) ---------- */

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  draw(c.getContext('2d'), w, h)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

let texCache = null
function textures() {
  if (texCache) return texCache
  // Facade: light wall with darker glass panes (multiplies the floor color).
  const facade = canvasTexture(128, 32, (ctx) => {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, 128, 32)
    ctx.fillStyle = '#93a6bd'
    for (let i = 0; i < 5; i++) ctx.fillRect(8 + i * 24, 8, 16, 16)
  })
  // Window glow: only the panes emit light. Not every office has its lights on.
  const glow = canvasTexture(128, 32, (ctx) => {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, 128, 32)
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = (i * 7 + 3) % 5 === 0 ? '#2e2e2e' : '#ffffff'
      ctx.fillRect(9 + i * 24, 9, 14, 14)
    }
  })
  glow.colorSpace = THREE.NoColorSpace
  // One city block: street with lane markings around a sidewalk square.
  const block = canvasTexture(256, 256, (ctx, w) => {
    ctx.fillStyle = '#3c4452'
    ctx.fillRect(0, 0, w, w)
    const walk = Math.round((w * (LOT + 0.5)) / SPACING)
    const off = (w - walk) / 2
    ctx.fillStyle = '#a7afba'
    ctx.fillRect(off, off, walk, walk)
    ctx.strokeStyle = '#e8cf86'
    ctx.lineWidth = 3
    ctx.setLineDash([14, 12])
    for (const p of [1.5, w - 1.5]) {
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, w); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(w, p); ctx.stroke()
    }
  })
  block.wrapS = block.wrapT = THREE.RepeatWrapping
  texCache = { facade, glow, block }
  return texCache
}

/* ---------- Building parts ---------- */

/** Window materials, remembered so their glow can follow the time of day. */
let windowMaterials = []

/**
 * Materials for one floor. Box faces are ordered +x, -x, +y, -y, +z, -z, so the four sides get
 * the window facade and the top and bottom stay plain.
 */
function floorMaterial(floor) {
  const { facade, glow } = textures()
  if (floor.state === 'todo' && floor.level === 'ok') {
    return new THREE.MeshStandardMaterial({ color: COLORS.todo, transparent: true, opacity: 0.18, roughness: 0.9, depthWrite: false })
  }
  const color = floor.level === 'blocked' ? COLORS.blocked : floor.level === 'risk' ? COLORS.risk : floor.state === 'done' ? COLORS.done : floor.review ? COLORS.review : COLORS.progress
  // Done floors glow warm like occupied offices; risky floors glow in their warning color.
  const [light, base, minimum] =
    floor.level === 'blocked' ? [0xff4436, 1.1, 0.6] :
    floor.level === 'risk' ? [0xffa21f, 0.95, 0.5] :
    floor.state === 'done' ? [0xffc978, 0.85, 0] :
    floor.review ? [0x9ff0ff, 0.75, 0.15] : [0x9cc4ff, 0.6, 0]
  const side = new THREE.MeshStandardMaterial({ color, map: facade, emissive: light, emissiveMap: glow, roughness: 0.4, metalness: 0.1 })
  windowMaterials.push({ mat: side, base, minimum })
  side.userData.glow = { base, minimum }
  const cap = new THREE.MeshStandardMaterial({ color, roughness: 0.7 })
  return [side, side, cap, cap, side, side]
}

/** A yellow tower crane: marks a building with work under way. Returns { group, jib }. */
function makeCrane(height) {
  const yellow = new THREE.MeshStandardMaterial({ color: 0xf2b632, roughness: 0.5 })
  const grey = new THREE.MeshStandardMaterial({ color: 0x59606b, roughness: 0.8 })
  const group = new THREE.Group()
  const mast = new THREE.Mesh(new THREE.BoxGeometry(0.14, height, 0.14), yellow)
  mast.position.y = height / 2
  mast.castShadow = true
  group.add(mast)
  const jib = new THREE.Group()
  jib.position.y = height
  const arm = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.1, 0.12), yellow)
  arm.position.x = 0.8
  arm.castShadow = true
  const weight = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.24, 0.26), grey)
  weight.position.set(-0.42, -0.06, 0)
  const cab = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.2, 0.2), yellow)
  cab.position.set(0.05, -0.12, 0)
  const cable = new THREE.Mesh(new THREE.BoxGeometry(0.02, 1.1, 0.02), grey)
  cable.position.set(1.7, -0.55, 0)
  const hook = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.1, 0.12), grey)
  hook.position.set(1.7, -1.12, 0)
  // A small red light on the jib tip, like real cranes at night.
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), new THREE.MeshStandardMaterial({ color: 0xff3b30, emissive: 0xff3b30, emissiveIntensity: 2 }))
  tip.position.set(2.1, 0.08, 0)
  jib.add(arm, weight, cab, cable, hook, tip)
  group.add(jib)
  return { group, jib }
}

/** A cluster of low-poly trees on a little park lot. */
function makePark(seed) {
  const g = new THREE.Group()
  const grass = new THREE.Mesh(new THREE.BoxGeometry(LOT, BASE, LOT), new THREE.MeshStandardMaterial({ color: 0x6c9e5e, roughness: 1 }))
  grass.position.y = BASE / 2
  grass.receiveShadow = true
  g.add(grass)
  const leaf = new THREE.MeshStandardMaterial({ color: 0x3f7d4c, roughness: 0.8 })
  const trunk = new THREE.MeshStandardMaterial({ color: 0x6b4f3a, roughness: 1 })
  let r = seed
  const rand = () => ((r = (r * 9301 + 49297) % 233280) / 233280)
  const n = 3 + Math.floor(rand() * 3)
  for (let i = 0; i < n; i++) {
    const t = new THREE.Group()
    const h = 0.6 + rand() * 0.5
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.25, 6), trunk)
    stem.position.y = 0.125
    const crown = new THREE.Mesh(new THREE.ConeGeometry(0.28 + rand() * 0.1, h, 7), leaf)
    crown.position.y = 0.25 + h / 2
    crown.castShadow = true
    t.add(stem, crown)
    t.position.set((rand() - 0.5) * (LOT - 0.7), BASE, (rand() - 0.5) * (LOT - 0.7))
    g.add(t)
  }
  return g
}

/** A small car with glowing head and tail lights. */
function makeCar(color) {
  const g = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.16, 0.28), new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.3 }))
  body.position.y = 0.14
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 0.24), new THREE.MeshStandardMaterial({ color: 0x23303f, roughness: 0.3 }))
  cabin.position.set(-0.03, 0.27, 0)
  const head = new THREE.MeshStandardMaterial({ color: 0xfff1c9, emissive: 0xfff1c9, emissiveIntensity: 2.5 })
  const tail = new THREE.MeshStandardMaterial({ color: 0xff3b30, emissive: 0xff3b30, emissiveIntensity: 2 })
  for (const z of [-0.08, 0.08]) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.06), head)
    h.position.set(0.29, 0.15, z)
    const t = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.06), tail)
    t.position.set(-0.29, 0.15, z)
    g.add(h, t)
  }
  g.add(body, cabin)
  return g
}

/** Grid positions spiralling out from the centre, so the biggest buildings sit in the middle. */
function spiralSlots(count) {
  const slots = [[0, 0]]
  let x = 0, z = 0, dx = 1, dz = 0, segLen = 1, segPassed = 0, turns = 0
  while (slots.length < count) {
    x += dx; z += dz; segPassed++
    slots.push([x, z])
    if (segPassed === segLen) {
      segPassed = 0
      ;[dx, dz] = [-dz, dx]
      turns++
      if (turns % 2 === 0) segLen++
    }
  }
  return slots
}

const FIREWORK_COLORS = [0xffd166, 0x5eead4, 0xff7aa2, 0x9cc4ff, 0xffffff, 0xff9f43]
/** Code status lights: pull request open, merged but not live, live in production. */
const CODE_COLORS = { open: 0x2f8cff, merged: 0xa25cff, live: 0x1fe07a }

/** A soft round glow, shared by every code light's halo. */
function makeGlowTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.25, 'rgba(255,255,255,0.55)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

const FLASH_COLORS = { done: 0xffd27a, started: 0x7fb2ff, review: 0x5ee7ff, blocked: 0xff5a4a, risk: 0xffb03a, pr: 0x4ea1ff, merged: 0xb48cff, live: 0x5cf0a4 }

/** A small flag on the roof mast of a finished building. Returns the pivot that waves. */
function makeFlag() {
  const pivot = new THREE.Group()
  const cloth = new THREE.Mesh(
    new THREE.PlaneGeometry(0.46, 0.28, 6, 1),
    new THREE.MeshStandardMaterial({ color: COLORS.done, emissive: 0x0e5c44, emissiveIntensity: 0.5, side: THREE.DoubleSide, roughness: 0.6 }),
  )
  cloth.position.x = 0.23
  pivot.add(cloth)
  return pivot
}

/* ---------- The scene ---------- */

export function createCityScene(container, { onSelect } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  container.appendChild(renderer.domElement)

  const labels = new CSS2DRenderer()
  labels.domElement.className = 'labels-layer'
  container.appendChild(labels.domElement)

  const tex = textures()
  const scene = new THREE.Scene()
  const skyCanvas = document.createElement('canvas')
  skyCanvas.width = 16
  skyCanvas.height = 512
  const skyTexture = new THREE.CanvasTexture(skyCanvas)
  skyTexture.colorSpace = THREE.SRGBColorSpace
  scene.background = skyTexture
  scene.fog = new THREE.Fog(0xd7a58f, 40, 115)

  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 400)
  camera.position.set(30, 26, 30)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.maxPolarAngle = Math.PI * 0.43
  controls.minDistance = 6
  controls.maxDistance = 80
  controls.autoRotate = true
  controls.autoRotateSpeed = 0.35
  controls.addEventListener('start', () => { controls.autoRotate = false; flight = null })

  // Sky light, a sun (or moon) that casts shadows, and a soft cool fill from the other side.
  const hemi = new THREE.HemisphereLight(0xbcd2ff, 0x30343f, 0.85)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight(0xffc58a, 2.6)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.bias = -0.0004
  scene.add(sun)
  scene.add(sun.target)
  const fill = new THREE.DirectionalLight(0x7d98d8, 0.45)
  fill.position.set(-20, 12, -14)
  scene.add(fill)

  // Streets: one huge plane with the block texture repeated so every cell is a city block
  // centred on a grid position. An odd number of cells keeps block centres on whole multiples.
  const CELLS = 41
  const groundSize = CELLS * SPACING
  tex.block.repeat.set(CELLS, CELLS)
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(groundSize, groundSize),
    new THREE.MeshStandardMaterial({ map: tex.block, roughness: 0.95 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  scene.add(ground)

  // Bloom makes windows, beacons and headlights glow softly.
  const composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, camera))
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.45, 0.88)
  composer.addPass(bloom)
  composer.addPass(new OutputPass())

  // Sky decorations and short-lived effects (fireworks, flashes) live outside the city group,
  // so a live rebuild doesn't cut them off mid-animation.
  const skyDecor = createSkyDecor(scene)
  const fx = new THREE.Group()
  scene.add(fx)
  let fireworks = []
  let flashes = []
  let ripples = []
  let flags = []
  const slotOf = new Map() // building id -> [x, z], so buildings stay put across live updates

  let city = new THREE.Group()
  scene.add(city)
  let pickables = []
  let beacons = []
  let lamps = [] // done floors whose windows blink (Done in Jira, but the code isn't live)
  let cranes = []
  let cars = []
  let growing = []
  const buildingGroups = new Map()
  let selectedId = null
  let hoverId = null
  let flight = null
  let home = null // the overview camera pose, so "back to all buildings" can return to it
  let look = skyAt(localHour())
  const start = performance.now()

  /** Applies a time of day (fractional local hour) to the sky, lights and window glow. */
  function setTime(hour) {
    look = skyAt(hour)
    paintSky(skyCanvas, look.sky)
    skyTexture.needsUpdate = true
    scene.fog.color.copy(look.fog)
    hemi.intensity = look.hemi
    sun.color.copy(look.sun)
    sun.intensity = look.sunI
    const el = THREE.MathUtils.degToRad(look.elev)
    // At night the light comes from a moon hanging high in the south-east.
    const night = look.sunI < 0.7
    const az = night ? Math.PI * 0.3 : look.azimuth
    const r = 40
    sun.position.set(Math.cos(az) * Math.cos(el) * r, Math.sin(el) * r, (night ? -0.4 : 0.45) * r)
    bloom.strength = look.bloom
    skyDecor.setLook(look)
    applyGlow()
    return look
  }

  function applyGlow() {
    for (const { mat, base, minimum } of windowMaterials) {
      mat.emissiveIntensity = Math.max(minimum, base * look.glow)
    }
  }

  // Floors all share one box shape; it lives as long as the scene.
  const floorGeo = new THREE.BoxGeometry(FOOT, FLOOR_H, FOOT)
  const edgeGeo = new THREE.EdgesGeometry(floorGeo)
  // The glowing "under inspection" band on floors waiting for review.
  const bandGeo = new THREE.BoxGeometry(FOOT + 0.09, 0.07, FOOT + 0.09)
  // The small code-status light on a floor's front corner (from the Teamwork Graph).
  const lampGeo = new THREE.BoxGeometry(0.28, 0.28, 0.28)
  const glowTex = makeGlowTexture()
  floorGeo.userData.shared = edgeGeo.userData.shared = bandGeo.userData.shared = lampGeo.userData.shared = true

  function disposeTree(root) {
    root.traverse((o) => {
      if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose()
      if (o.material) [].concat(o.material).forEach((m) => m.dispose?.())
      if (o.isCSS2DObject) o.element.remove()
    })
  }

  function clearCity() {
    scene.remove(city)
    disposeTree(city)
    city = new THREE.Group()
    scene.add(city)
    pickables = []
    beacons = []
    lamps = []
    cranes = []
    cars = []
    growing = []
    flashes = []
    flags = []
    windowMaterials = []
    buildingGroups.clear()
  }

  /** Takes one building off the map, along with everything that animates it. */
  function removeBuilding(id) {
    const entry = buildingGroups.get(id)
    if (!entry) return
    city.remove(entry.group)
    disposeTree(entry.group)
    buildingGroups.delete(id)
    pickables = pickables.filter((m) => m.userData.id !== id)
    beacons = beacons.filter((b) => b.userData.owner !== id)
    lamps = lamps.filter((l) => l.owner !== id)
    cranes = cranes.filter((c) => c.owner !== id)
    flags = flags.filter((f) => f.owner !== id)
    windowMaterials = windowMaterials.filter((w) => w.owner !== id)
    growing = growing.filter((g) => g.mesh.userData.id !== id)
    flashes = flashes.filter((f) => f.mesh.userData.id !== id)
  }

  /** Everything that affects how a building looks; if it's unchanged, the building is left alone. */
  function signature(b) {
    return `${b.name}|${b.health}|${b.floors.map((f) => `${f.key}:${f.state}:${f.review ? 'r' : ''}:${f.level}:${f.code || ''}`).join(',')}`
  }

  /**
   * Adds one building to the map at its grid spot.
   * intro: floors rise in a staggered wave (first load). Otherwise only new floors rise and
   * changed floors flash; `carry` keeps animations that were already running on rebuilt floors.
   */
  function addBuilding(b, order, { intro = false, now, added, changed, carry } = {}) {
    const [gx, gz] = slotOf.get(b.id)
    const phase = Math.abs(gx * 3.1 + gz * 1.7)
    const g = new THREE.Group()
    g.position.set(gx * SPACING, 0, gz * SPACING)
    const firstGlow = windowMaterials.length

    // The lot the building stands on; it changes color on hover and selection.
    const plate = new THREE.Mesh(new THREE.BoxGeometry(LOT, BASE, LOT), new THREE.MeshStandardMaterial({ color: 0xc3cad4, roughness: 1 }))
    plate.position.y = BASE / 2
    plate.receiveShadow = true
    plate.userData = { id: b.id }
    g.add(plate)
    pickables.push(plate)

    b.floors.forEach((floor, f) => {
      const mesh = new THREE.Mesh(floorGeo, floorMaterial(floor))
      mesh.position.y = BASE + FLOOR_H / 2 + f * (FLOOR_H + FLOOR_GAP)
      mesh.castShadow = !(floor.state === 'todo' && floor.level === 'ok')
      mesh.receiveShadow = true
      mesh.userData = { id: b.id, floor }
      if (intro) {
        mesh.scale.set(1, 0.001, 1)
        growing.push({ mesh, at: now + 350 + order * 110 + f * 40 })
      } else if (added?.has(floor.key)) {
        mesh.scale.set(1, 0.001, 1)
        growing.push({ mesh, at: now + 60 })
        flashes.push({ mesh, at: now, kind: 'started' })
      } else {
        const grow = carry?.grow.get(floor.key)
        if (grow !== undefined) {
          mesh.scale.set(1, 0.001, 1)
          growing.push({ mesh, at: grow })
        }
        if (changed?.has(floor.key)) flashes.push({ mesh, at: now, kind: changed.get(floor.key) })
        else if (carry?.flash.has(floor.key)) {
          const old = carry.flash.get(floor.key)
          flashes.push({ mesh, at: old.at, kind: old.kind, started: true })
        }
      }
      g.add(mesh)
      pickables.push(mesh)
      if (floor.state === 'todo' && floor.level === 'ok') {
        mesh.add(new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: 0xe6edf7, transparent: true, opacity: 0.6 })))
      }
      // Unfinished floors with linked code get a small corner light: blue for an open pull request,
      // violet for merged code that isn't in production. Done floors say it with their windows:
      // steady when the code is live, blinking when it's Done in Jira but not live yet.
      if (floor.state !== 'done' && (floor.code === 'open' || floor.code === 'merged')) {
        const color = new THREE.Color(CODE_COLORS[floor.code])
        const lamp = new THREE.Mesh(lampGeo, new THREE.MeshBasicMaterial({ color, toneMapped: false }))
        lamp.position.set(FOOT / 2 + 0.06, 0, FOOT / 2 + 0.06)
        const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }))
        halo.geometry.userData.shared = true // three.js shares one geometry across all sprites
        halo.scale.setScalar(0.95)
        halo.position.copy(lamp.position)
        mesh.add(lamp, halo)
      }
      if (floor.doneNotLive) lamps.push({ windows: mesh.material[0], owner: b.id })
      if (floor.review) {
        const bandMat = new THREE.MeshStandardMaterial({ color: 0x7ff0ff, emissive: 0x3fe0ff, roughness: 0.3 })
        windowMaterials.push({ mat: bandMat, base: 1.4, minimum: 0.7 })
        const band = new THREE.Mesh(bandGeo, bandMat)
        band.position.y = FLOOR_H / 2 - 0.05
        mesh.add(band)
      }
    })

    const height = BASE + b.floors.length * (FLOOR_H + FLOOR_GAP)
    const builtFloors = b.floors.filter((x) => !(x.state === 'todo' && x.level === 'ok')).length
    const complete = b.total > 0 && b.done === b.total
    if (complete) {
      // Topped out: a gold crown around the top floor, a roof, and a flag on the mast.
      const crownMat = new THREE.MeshStandardMaterial({ color: 0xffd27a, emissive: 0xffc24a, roughness: 0.35, metalness: 0.5 })
      windowMaterials.push({ mat: crownMat, base: 1.3, minimum: 0.5 })
      const crown = new THREE.Mesh(new THREE.BoxGeometry(FOOT + 0.1, 0.1, FOOT + 0.1), crownMat)
      crown.position.y = height - FLOOR_GAP - 0.03
      const roof = new THREE.Mesh(new THREE.BoxGeometry(FOOT * 0.55, 0.22, FOOT * 0.55), new THREE.MeshStandardMaterial({ color: 0x8d97a5 }))
      roof.position.y = height + 0.08
      roof.castShadow = true
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.2, 6), new THREE.MeshStandardMaterial({ color: 0x9aa3ae }))
      mast.position.y = height + 0.75
      const flag = makeFlag()
      flag.position.y = height + 1.2
      g.add(crown, roof, mast, flag)
      flags.push({ flag, phase, owner: b.id })
    }
    if (b.floors.some((x) => x.state === 'progress')) {
      const craneHeight = BASE + Math.max(builtFloors, 2) * (FLOOR_H + FLOOR_GAP) + 1.3
      const crane = makeCrane(craneHeight)
      crane.group.position.set(FOOT / 2 + 0.28, 0, -FOOT / 2 - 0.28)
      g.add(crane.group)
      cranes.push({ jib: crane.jib, speed: 0.12 + (Math.round(phase) % 3) * 0.05, phase, owner: b.id })
    }
    if (b.health !== 'ok') {
      const color = b.health === 'blocked' ? COLORS.blocked : COLORS.risk
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.22, 20, 14), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.5 }))
      beacon.position.y = height + 0.45
      beacon.userData.owner = b.id
      g.add(beacon)
      beacons.push(beacon)
    }

    const label = document.createElement('div')
    label.className = `label label-${b.health}${complete ? ' label-complete' : ''}`
    const name = document.createElement('span')
    name.className = 'label-name'
    name.textContent = b.name
    const countEl = document.createElement('span')
    countEl.className = 'label-count'
    countEl.textContent = complete ? `✓ ${b.total}/${b.total}` : `${b.done}/${b.total}`
    label.append(name, countEl)
    label.addEventListener('click', () => select(b.id, true))
    const labelObj = new CSS2DObject(label)
    labelObj.position.set(0, height + (b.health !== 'ok' ? 1.15 : complete ? 1.6 : 0.75), 0)
    g.add(labelObj)

    for (let k = firstGlow; k < windowMaterials.length; k++) windowMaterials[k].owner = b.id
    buildingGroups.set(b.id, { group: g, plate, building: b, height, sig: signature(b) })
    city.add(g)
    return height
  }

  /** Gives each building a grid spot. Existing buildings keep theirs; new ones spiral outward. */
  function assignSlots(model, { reset, holdSlots }) {
    if (reset) slotOf.clear()
    const ids = new Set(model.buildings.map((b) => b.id))
    if (!holdSlots) for (const id of [...slotOf.keys()]) if (!ids.has(id)) slotOf.delete(id)
    const used = new Set([...slotOf.values()].map((s) => s.join(',')))
    const spiral = spiralSlots(model.buildings.length + slotOf.size + 1)
    for (const b of model.buildings) {
      if (slotOf.has(b.id)) continue
      const free = spiral.find((s) => !used.has(s.join(',')))
      slotOf.set(b.id, free)
      used.add(free.join(','))
    }
  }

  function diffSets(diff) {
    return {
      added: new Set((diff?.changes || []).filter((c) => c.kind === 'added').map((c) => c.key)),
      changed: new Map((diff?.changes || []).filter((c) => c.kind !== 'added').map((c) => [c.key, c.kind])),
    }
  }

  /**
   * Live update in place: only buildings whose floors changed are rebuilt; everything else (and
   * every animation on it) is untouched. Returns false when a brand-new building needs a spot
   * that isn't on the map yet, in which case the caller does a full rebuild.
   */
  function updateCity(model, diff, holdSlots) {
    if (model.buildings.some((b) => !slotOf.has(b.id))) return false
    const now = performance.now()
    const { added, changed } = diffSets(diff)
    const ids = new Set(model.buildings.map((b) => b.id))
    for (const id of [...buildingGroups.keys()]) if (!ids.has(id)) removeBuilding(id)
    if (!holdSlots) for (const id of [...slotOf.keys()]) if (!ids.has(id)) slotOf.delete(id)
    model.buildings.forEach((b, i) => {
      const entry = buildingGroups.get(b.id)
      if (entry && entry.sig === signature(b)) {
        entry.building = b
        return
      }
      const carry = { flash: new Map(), grow: new Map() }
      for (const f of flashes) if (f.mesh.userData.id === b.id) carry.flash.set(f.mesh.userData.floor.key, f)
      for (const g of growing) if (g.mesh.userData.id === b.id) carry.grow.set(g.mesh.userData.floor.key, g.at)
      removeBuilding(b.id)
      addBuilding(b, i, { now, added, changed, carry })
    })
    applyGlow()
    for (const { id } of diff?.completed || []) celebrate(id)
    if (selectedId && !buildingGroups.has(selectedId)) selectedId = null
    paintSelection()
    return true
  }

  /**
   * Shows a city model (from model.js).
   * live: an update to a city already on screen. No fly-in, buildings keep their spots, and only
   * what `diff` (from diffCities) says changed is animated. holdSlots also keeps spots for
   * buildings that aren't on screen right now, so in a timelapse every building rises where it
   * stands today.
   */
  function setCity(model, { live = false, diff = null, holdSlots = false } = {}) {
    if (live && buildingGroups.size + slotOf.size > 0 && updateCity(model, diff, holdSlots)) return

    const carPositions = cars.map((c) => c.pos)
    clearCity()
    assignSlots(model, { reset: !live, holdSlots })
    const now = performance.now()
    const { added, changed } = diffSets(diff)
    let maxHeight = 0
    model.buildings.forEach((b, i) => {
      maxHeight = Math.max(maxHeight, addBuilding(b, i, { intro: !live, now, added, changed }))
    })
    const reach = Math.max(1, ...[...slotOf.values()].map(([x, z]) => Math.max(Math.abs(x), Math.abs(z))))

    // Parks fill some of the empty blocks around the buildings (never a reserved spot).
    const taken = new Set([...slotOf.values()].map(([x, z]) => `${x},${z}`))
    for (let x = -reach - 1; x <= reach + 1; x++) {
      for (let z = -reach - 1; z <= reach + 1; z++) {
        if (taken.has(`${x},${z}`)) continue
        if (Math.abs(x * 7 + z * 13) % 3 === 0) continue // leave some plazas empty
        const park = makePark(Math.abs(x * 31 + z * 17) + 11)
        park.position.set(x * SPACING, 0, z * SPACING)
        city.add(park)
      }
    }

    // Traffic: cars loop along the streets, which run along the half-grid lines between blocks.
    const palette = [0xf4f1ea, 0xd94841, 0x2f6fde, 0x30343b, 0xf2b632, 0x9aa3ae]
    const lanes = []
    for (let k = -reach - 1; k <= reach; k++) lanes.push(k + 0.5)
    const span = (reach + 1.5) * SPACING
    for (let n = 0; n < Math.min(18, 6 + taken.size * 2); n++) {
      const car = makeCar(palette[n % palette.length])
      const alongX = n % 2 === 0
      const dir = n % 4 < 2 ? 1 : -1
      const lane = lanes[(n * 5) % lanes.length] * SPACING + dir * 0.3
      car.rotation.y = alongX ? (dir > 0 ? 0 : Math.PI) : (dir > 0 ? -Math.PI / 2 : Math.PI / 2)
      city.add(car)
      cars.push({ car, alongX, dir, lane, span, speed: 1.4 + (n % 4) * 0.35, pos: carPositions[n] ?? ((n * 37) % 100) / 100 })
    }

    // Shadows only need to cover the city.
    const extent = (reach + 1.5) * SPACING
    Object.assign(sun.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 1, far: 140 })
    sun.shadow.camera.updateProjectionMatrix()
    applyGlow()
    for (const { id } of diff?.completed || []) celebrate(id)
    if (selectedId && !buildingGroups.has(selectedId)) selectedId = null
    paintSelection()
    if (live) return

    // Frame the city, then fly in from higher up for a short intro.
    const dist = Math.max(16, (reach + 0.8) * SPACING * 2.35, maxHeight * 2.6)
    // A fairly low angle, so a good band of sky (clouds, sun, moon, stars) sits above the city.
    const target = new THREE.Vector3(0, Math.min(maxHeight * 0.45, 4.5), 0)
    const endPos = new THREE.Vector3(dist * 0.8, dist * 0.34, dist * 0.8)
    const startPos = endPos.clone().multiplyScalar(1.7).add(new THREE.Vector3(-dist * 0.6, dist * 0.4, 0))
    camera.position.copy(startPos)
    controls.target.copy(target)
    controls.autoRotate = true
    flight = { from: startPos, to: endPos, tFrom: target.clone(), tTo: target, t0: performance.now(), ms: 2200 }
    home = { target: target.clone(), reach: Math.hypot(endPos.x, endPos.z), height: endPos.y }
  }

  /** Fireworks over a building: a few rockets rise from the roof and burst. */
  function celebrate(id) {
    const entry = buildingGroups.get(id)
    if (!entry) return
    const p = entry.group.position
    const t0 = performance.now() + 250
    for (let k = 0; k < 7; k++) {
      fireworks.push({
        phase: 'wait',
        at: t0 + k * 340 + Math.random() * 140,
        from: new THREE.Vector3(p.x + (Math.random() - 0.5) * 1.2, entry.height + 0.3, p.z + (Math.random() - 0.5) * 1.2),
        to: new THREE.Vector3(p.x + (Math.random() - 0.5) * 3.2, entry.height + 2 + Math.random() * 1.8, p.z + (Math.random() - 0.5) * 3.2),
        color: FIREWORK_COLORS[(k + Math.floor(Math.random() * 6)) % FIREWORK_COLORS.length],
      })
    }
  }

  function burst(fw, now) {
    const n = 110
    const pos = new Float32Array(n * 3)
    const vel = []
    for (let i = 0; i < n; i++) {
      pos.set([fw.to.x, fw.to.y, fw.to.z], i * 3)
      const v = new THREE.Vector3().randomDirection().multiplyScalar(2.2 + Math.random() * 1.4)
      vel.push(v)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    const mat = new THREE.PointsMaterial({ color: fw.color, size: 0.26, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })
    const pts = new THREE.Points(geo, mat)
    fx.add(pts)
    Object.assign(fw, { phase: 'burst', pts, vel, born: now })
  }

  function updateFireworks(now, dt) {
    fireworks = fireworks.filter((fw) => {
      if (fw.phase === 'wait') {
        if (now < fw.at) return true
        const rocket = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), new THREE.MeshBasicMaterial({ color: 0xfff2c4 }))
        rocket.position.copy(fw.from)
        fx.add(rocket)
        Object.assign(fw, { phase: 'rise', rocket, born: now })
        return true
      }
      if (fw.phase === 'rise') {
        const t = Math.min(1, (now - fw.born) / 520)
        fw.rocket.position.lerpVectors(fw.from, fw.to, 1 - Math.pow(1 - t, 2))
        if (t >= 1) {
          fx.remove(fw.rocket)
          fw.rocket.geometry.dispose()
          fw.rocket.material.dispose()
          burst(fw, now)
        }
        return true
      }
      const age = (now - fw.born) / 1000
      const arr = fw.pts.geometry.attributes.position.array
      const drag = Math.max(0, 1 - 1.6 * dt)
      fw.vel.forEach((v, i) => {
        v.y -= 2.4 * dt
        v.multiplyScalar(drag)
        arr[i * 3] += v.x * dt
        arr[i * 3 + 1] += v.y * dt
        arr[i * 3 + 2] += v.z * dt
      })
      fw.pts.geometry.attributes.position.needsUpdate = true
      fw.pts.material.opacity = Math.max(0, 1 - age / 1.8) * (0.8 + 0.2 * Math.sin(age * 40))
      if (age < 1.9) return true
      fx.remove(fw.pts)
      fw.pts.geometry.dispose()
      fw.pts.material.dispose()
      return false
    })
  }

  /** Changed floors pop and glow for a moment, and a ring of light spreads out from them. */
  function startRipple(mesh, kind) {
    const color = FLASH_COLORS[kind] ?? 0xffffff
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(FOOT * 0.72, FOOT * 0.8, 40),
      new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
    )
    ring.rotation.x = -Math.PI / 2
    mesh.getWorldPosition(ring.position)
    fx.add(ring)
    ripples.push({ ring, born: performance.now() })
  }

  function updateFlashes(now) {
    flashes = flashes.filter((f) => {
      if (!f.started) {
        f.started = true
        startRipple(f.mesh, f.kind)
      }
      const t = Math.min(1, (now - f.at) / 1600)
      const pop = Math.sin(Math.min(1, t * 2.4) * Math.PI) * 0.16
      f.mesh.scale.x = f.mesh.scale.z = 1 + pop
      const side = Array.isArray(f.mesh.material) ? f.mesh.material[0] : null
      const glow = side?.userData.glow
      if (glow) side.emissiveIntensity = Math.max(glow.minimum, glow.base * look.glow) + 2.6 * Math.pow(1 - t, 2)
      return t < 1
    })
    ripples = ripples.filter((r) => {
      const t = Math.min(1, (now - r.born) / 1300)
      r.ring.scale.setScalar(1 + t * 2.4)
      r.ring.material.opacity = 1 - t
      if (t < 1) return true
      fx.remove(r.ring)
      r.ring.geometry.dispose()
      r.ring.material.dispose()
      return false
    })
  }

  function paintSelection() {
    for (const [id, { plate }] of buildingGroups) {
      const on = id === selectedId
      const hover = id === hoverId
      plate.material.color.set(on ? 0x2f6fde : hover ? 0xe3e8ef : 0xc3cad4)
      plate.material.emissive.set(on ? 0x1d4fb8 : 0x000000)
    }
  }

  function select(id, notify = false) {
    selectedId = id
    paintSelection()
    if (notify) onSelect?.(id)
  }

  /** Glides back to the whole-city view from wherever the camera is now, and resumes orbiting. */
  function overview() {
    if (!home) return
    const dir = camera.position.clone().sub(controls.target)
    dir.y = 0
    if (dir.lengthSq() < 1e-6) dir.set(1, 0, 1)
    dir.normalize()
    const to = home.target.clone().add(new THREE.Vector3(dir.x * home.reach, home.height, dir.z * home.reach))
    flight = { from: camera.position.clone(), to, tFrom: controls.target.clone(), tTo: home.target.clone(), t0: performance.now(), ms: 1000 }
    controls.autoRotate = true
  }

  /** Glides the camera to look at one building. */
  function focus(id) {
    const entry = buildingGroups.get(id)
    if (!entry) return
    controls.autoRotate = false
    const p = entry.group.position
    // Aim a little above the middle so the roof (crown, flag, fireworks) stays in view.
    const target = new THREE.Vector3(p.x, entry.height * 0.65, p.z)
    // Look from the building's outer side of the city, so no other tower stands in front of it
    // (leaning toward the current angle to keep the swing short). A centre building keeps the
    // current angle.
    const dir = camera.position.clone().sub(controls.target)
    dir.y = 0
    dir.normalize()
    const outward = new THREE.Vector3(p.x, 0, p.z)
    if (outward.length() > 0.5) dir.multiplyScalar(0.3).add(outward.normalize()).normalize()
    const d = Math.max(15, entry.height * 3.2)
    const offset = new THREE.Vector3(dir.x * d, d * 0.5, dir.z * d)
    flight = { from: camera.position.clone(), to: target.clone().add(offset), tFrom: controls.target.clone(), tTo: target, t0: performance.now(), ms: 900 }
  }

  // Pointer picking: hover highlights a building, click selects it.
  const raycaster = new THREE.Raycaster()
  const pointer = new THREE.Vector2()
  let downAt = null
  function pick(ev) {
    const r = renderer.domElement.getBoundingClientRect()
    pointer.x = ((ev.clientX - r.left) / r.width) * 2 - 1
    pointer.y = -((ev.clientY - r.top) / r.height) * 2 + 1
    raycaster.setFromCamera(pointer, camera)
    const hit = raycaster.intersectObjects(pickables, false)[0]
    return hit ? hit.object.userData.id : null
  }
  renderer.domElement.addEventListener('pointermove', (ev) => {
    const id = pick(ev)
    if (id !== hoverId) {
      hoverId = id
      renderer.domElement.style.cursor = id ? 'pointer' : 'grab'
      paintSelection()
    }
  })
  renderer.domElement.addEventListener('pointerdown', (ev) => { downAt = [ev.clientX, ev.clientY] })
  renderer.domElement.addEventListener('pointerup', (ev) => {
    // Ignore drags (orbiting); only treat a near-still press as a click.
    if (!downAt || Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) > 5) return
    select(pick(ev), true)
  })

  function resize() {
    const w = container.clientWidth || 1
    const h = container.clientHeight || 1
    renderer.setSize(w, h, false)
    renderer.domElement.style.width = `${w}px`
    renderer.domElement.style.height = `${h}px`
    composer.setSize(w, h)
    bloom.setSize(w, h)
    labels.setSize(w, h)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  const ro = new ResizeObserver(resize)
  ro.observe(container)
  resize()
  setTime(localHour())

  let raf = 0
  let last = performance.now()
  function frame(now) {
    raf = requestAnimationFrame(frame)
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    if (growing.length) {
      growing = growing.filter(({ mesh, at }) => {
        const t = Math.min(1, Math.max(0, (now - at) / 280))
        mesh.scale.y = Math.max(0.001, 1 - Math.pow(1 - t, 3))
        return t < 1
      })
    }
    const pulse = 0.5 + 0.5 * Math.sin((now - start) / 260)
    for (const b of beacons) {
      b.material.emissiveIntensity = 0.8 + pulse * 1.4
      b.scale.setScalar(0.85 + pulse * 0.3)
    }
    // Blink: on for most of a second, then a short dip, so it reads as "attention" without strobing.
    // Done-but-not-live floors: the windows flick on and off (bright enough to see by day too).
    const on = Math.sin((now - start) / 230) > -0.2
    for (const l of lamps) l.windows.emissiveIntensity = on ? Math.max(1.1, 1.2 * look.glow) : 0.02
    skyDecor.update(camera, dt, now)
    if (fireworks.length) updateFireworks(now, dt)
    if (flashes.length || ripples.length) updateFlashes(now)
    for (const f of flags) {
      f.flag.rotation.y = Math.sin((now - start) / 600 + f.phase) * 0.35
      f.flag.children[0].scale.y = 1 + Math.sin((now - start) / 260 + f.phase) * 0.06
    }
    for (const c of cranes) c.jib.rotation.y = c.phase + Math.sin(((now - start) / 1000) * c.speed + c.phase) * 1.1
    for (const c of cars) {
      c.pos = (c.pos + (dt * c.speed) / (2 * c.span)) % 1
      const d = (c.pos * 2 - 1) * c.span * c.dir
      if (c.alongX) c.car.position.set(d, 0, c.lane)
      else c.car.position.set(c.lane, 0, d)
    }
    if (flight) {
      const t = Math.min(1, (now - flight.t0) / flight.ms)
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
      camera.position.lerpVectors(flight.from, flight.to, e)
      controls.target.lerpVectors(flight.tFrom, flight.tTo, e)
      if (t >= 1) flight = null
    }
    controls.update()
    composer.render()
    labels.render(scene, camera)
  }
  raf = requestAnimationFrame(frame)

  return {
    setCity,
    setTime,
    celebrate,
    overview,
    /** Slow cinematic orbit on or off (the timelapse turns it on). */
    setOrbit(on, speed = 0.35) {
      controls.autoRotate = on
      controls.autoRotateSpeed = speed
    },
    select,
    focus,
    dispose() {
      cancelAnimationFrame(raf)
      ro.disconnect()
      clearCity()
      composer.dispose?.()
      renderer.dispose()
    },
  }
}
