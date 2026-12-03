/**
 * Things that live in the sky: stars, the sun, the moon and drifting clouds.
 *
 * Stars, sun and moon sit on a far-away dome that follows the camera, so they behave like a real
 * sky when you orbit. Clouds ring the horizon on the same dome and drift slowly. Everything is tinted by the
 * current time of day (see sky.js): clouds glow peach at sunrise, white at noon and slate at
 * night, while stars fade in after dusk.
 */
import * as THREE from 'three'

const DOME = 300

/** A tiny seeded random generator so the sky looks the same on every load. */
function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

function canvasTexture(size, draw) {
  const c = document.createElement('canvas')
  c.width = c.height = size
  draw(c.getContext('2d'), size)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/** A soft round glow, used for the sun. */
function glowTexture() {
  return canvasTexture(128, (ctx, n) => {
    const g = ctx.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2)
    g.addColorStop(0, 'rgba(255,255,255,1)')
    g.addColorStop(0.12, 'rgba(255,255,255,0.95)')
    g.addColorStop(0.22, 'rgba(255,255,255,0.35)')
    g.addColorStop(0.5, 'rgba(255,255,255,0.08)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, n, n)
  })
}

/** A pale moon with a few craters and a faint halo. */
function moonTexture() {
  return canvasTexture(256, (ctx, n) => {
    const c = n / 2
    const halo = ctx.createRadialGradient(c, c, n * 0.12, c, c, c)
    halo.addColorStop(0, 'rgba(210,222,255,0.35)')
    halo.addColorStop(1, 'rgba(210,222,255,0)')
    ctx.fillStyle = halo
    ctx.fillRect(0, 0, n, n)
    const r = n * 0.16
    const disc = ctx.createRadialGradient(c - r * 0.3, c - r * 0.3, r * 0.2, c, c, r)
    disc.addColorStop(0, '#fbfaf3')
    disc.addColorStop(1, '#d9dce6')
    ctx.fillStyle = disc
    ctx.beginPath()
    ctx.arc(c, c, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = 'rgba(150,158,178,0.35)'
    for (const [dx, dy, s] of [[-0.35, -0.2, 0.22], [0.3, 0.1, 0.16], [-0.05, 0.42, 0.13], [0.25, -0.4, 0.1]]) {
      ctx.beginPath()
      ctx.arc(c + dx * r, c + dy * r, s * r, 0, Math.PI * 2)
      ctx.fill()
    }
  })
}

/** Two layers of stars that twinkle out of step with each other. */
function makeStars() {
  const rand = rng(7)
  const layers = []
  for (const [count, size] of [[900, 1.6], [420, 2.6]]) {
    const pos = new Float32Array(count * 3)
    const col = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      const az = rand() * Math.PI * 2
      const y = -0.12 + rand() * 1.12 // a little below the horizontal too: the ground ends before the horizon
      const el = Math.asin(Math.min(1, y))
      pos.set([Math.cos(el) * Math.cos(az) * DOME, Math.sin(el) * DOME, Math.cos(el) * Math.sin(az) * DOME], i * 3)
      // Stars near the horizon are dimmer, like they're seen through haze.
      const haze = THREE.MathUtils.smoothstep(y, -0.12, 0.3)
      const b = (0.45 + rand() * 0.55) * (0.35 + 0.65 * haze)
      const tint = rand()
      const [r, g, bl] = tint < 0.15 ? [1, 0.86, 0.72] : tint < 0.35 ? [0.78, 0.86, 1] : [1, 1, 1]
      col.set([r * b, g * b, bl * b], i * 3)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
    const mat = new THREE.PointsMaterial({ size, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, fog: false, opacity: 0 })
    layers.push(new THREE.Points(geo, mat))
  }
  return layers
}

/** A low-poly cumulus cloud: a long, flat-bottomed row of soft puffs, tallest in the middle. */
function makeCloud(rand, geo, mat) {
  const g = new THREE.Group()
  const puffs = 6 + Math.floor(rand() * 5)
  const length = 3.5 + rand() * 4
  for (let i = 0; i < puffs; i++) {
    const p = new THREE.Mesh(geo, mat)
    const u = i / (puffs - 1) - 0.5
    const middle = 1 - Math.abs(u) * 1.5
    const s = (0.75 + rand() * 0.45) * (0.55 + middle * 0.75)
    p.scale.set(s * 1.4, s * 0.85, s * 1.1)
    p.position.set(u * length * 2 + (rand() - 0.5) * 0.6, s * 0.45 + rand() * 0.25, (rand() - 0.5) * 1.2)
    g.add(p)
  }
  // A flat base, like real fair-weather clouds.
  const base = new THREE.Mesh(geo, mat)
  base.scale.set(length * 1.05, 0.38, 1.1)
  base.position.y = 0.15
  g.add(base)
  return g
}

export function createSkyDecor(scene) {
  const dome = new THREE.Group()
  dome.renderOrder = -1
  scene.add(dome)

  const stars = makeStars()
  dome.add(...stars)

  const sun = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }),
  )
  sun.scale.setScalar(70)
  const moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: moonTexture(), transparent: true, depthWrite: false, fog: false }))
  moon.scale.setScalar(62)
  dome.add(sun, moon)

  // Clouds ring the horizon on the same far-away dome, so they frame the city from every angle
  // without ever drifting in front of a building. The ring turns slowly so they drift.
  const clouds = new THREE.Group()
  dome.add(clouds)
  const cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.55, transparent: true, opacity: 0.95, fog: false })
  const puffGeo = new THREE.IcosahedronGeometry(1, 2)
  const rand = rng(42)
  const COUNT = 34
  for (let i = 0; i < COUNT; i++) {
    const c = makeCloud(rand, puffGeo, cloudMat)
    const az = (i / COUNT) * Math.PI * 2 + rand() * 0.25
    const el = THREE.MathUtils.degToRad(-1 + rand() * 4.5) // just above the hazy horizon
    const r = 190 + rand() * 50
    c.position.set(Math.cos(az) * Math.cos(el) * r, Math.sin(el) * r, Math.sin(az) * Math.cos(el) * r)
    c.lookAt(0, c.position.y, 0) // long side faces the camera
    c.rotateY(Math.PI / 2)
    const size = 2.4 + rand() * 2
    c.scale.set(size, size * 0.8, size)
    clouds.add(c)
  }

  const sunDir = new THREE.Vector3()
  // The moon hangs in the same direction the night light comes from (see scene.setTime).
  const moonDir = new THREE.Vector3(Math.cos(Math.PI * 0.3), 0.3, -0.55).normalize()
  let look = null
  const start = performance.now()

  return {
    /** Applies a new time-of-day look (from skyAt). */
    setLook(next) {
      look = next
      cloudMat.color.copy(look.cloud)
      cloudMat.emissive.copy(look.cloud)
      cloudMat.emissiveIntensity = 0.5 + look.stars * 0.1
      cloudMat.opacity = 0.95 - look.stars * 0.25
      sun.material.color.copy(look.sun)
      const el = THREE.MathUtils.degToRad(look.elev)
      sunDir.set(Math.cos(look.azimuth) * Math.cos(el), Math.sin(el), 0.45).normalize()
      sun.position.copy(sunDir).multiplyScalar(DOME * 0.92)
      // A low sun looks bigger and redder; the glow is hidden once the sun has set.
      const low = 1 - THREE.MathUtils.smoothstep(look.elev, 6, 30)
      sun.scale.setScalar(55 + low * 45)
      sun.material.opacity = Math.max(0, 1 - look.stars * 2.2) * (0.55 + low * 0.45)
      moon.position.copy(moonDir).multiplyScalar(DOME * 0.92)
      moon.material.opacity = THREE.MathUtils.smoothstep(look.stars, 0.25, 0.85)
    },

    /** Called every frame. */
    update(camera, dt, now) {
      dome.position.copy(camera.position)
      if (look) {
        const t = (now - start) / 1000
        stars[0].material.opacity = look.stars * (0.8 + 0.2 * Math.sin(t * 1.7))
        stars[1].material.opacity = look.stars * (0.75 + 0.25 * Math.sin(t * 1.1 + 2))
      }
      clouds.rotation.y += dt * 0.006
    },
  }
}
