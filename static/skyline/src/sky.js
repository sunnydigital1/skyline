/**
 * Time of day for the city, based on the viewer's own clock.
 *
 * The browser reports local time, so two people opening the same Jira project at the same
 * moment from New York and California see different skies. Keyframes below describe the look
 * at certain hours; anything in between is blended smoothly.
 */
import * as THREE from 'three'

/**
 * Each keyframe: hour (0 to 24), sky gradient (top, middle, horizon, bottom), sun color,
 * sun intensity, sun elevation in degrees, sky light, fog color, how strongly windows glow,
 * how strong the glow effect is, how many stars show (0 to 1) and the color clouds take on.
 */
const KEYS = [
  { h: 0, sky: ['#060a18', '#111a34', '#222d4b', '#2a3554'], sun: '#9fb4ff', sunI: 0.55, elev: 38, hemi: 0.5, fog: '#18213b', glow: 1.0, bloom: 0.5, stars: 1, cloud: '#3c4766', name: 'Night' },
  { h: 5, sky: ['#0a1022', '#1b2445', '#3b3d63', '#4a4768'], sun: '#9fb4ff', sunI: 0.55, elev: 30, hemi: 0.5, fog: '#252b48', glow: 1.0, bloom: 0.5, stars: 0.9, cloud: '#4a4c70', name: 'Night' },
  { h: 6.5, sky: ['#2a3a6b', '#8a7fb0', '#f2a07b', '#f9c99b'], sun: '#ffb27a', sunI: 1.5, elev: 9, hemi: 0.6, fog: '#c9978a', glow: 0.65, bloom: 0.45, stars: 0.08, cloud: '#ffc2a6', name: 'Sunrise' },
  { h: 9, sky: ['#3d7fd6', '#74a9e8', '#cfe3f5', '#e9f2fa'], sun: '#fff4e0', sunI: 2.6, elev: 52, hemi: 1.1, fog: '#cddcea', glow: 0.3, bloom: 0.28, stars: 0, cloud: '#ffffff', name: 'Day' },
  { h: 16, sky: ['#3d7fd6', '#74a9e8', '#cfe3f5', '#e9f2fa'], sun: '#fff1da', sunI: 2.5, elev: 40, hemi: 1.05, fog: '#cddcea', glow: 0.35, bloom: 0.3, stars: 0, cloud: '#fffaf2', name: 'Day' },
  { h: 18, sky: ['#24365f', '#5f78ae', '#e7a98d', '#f7d2a2'], sun: '#ffc58a', sunI: 2.4, elev: 13, hemi: 0.85, fog: '#d7a58f', glow: 0.7, bloom: 0.42, stars: 0, cloud: '#ffcfae', name: 'Golden hour' },
  { h: 19.5, sky: ['#141c3a', '#3b3f74', '#c5707a', '#e49a7f'], sun: '#ff9a6a', sunI: 1.0, elev: 4, hemi: 0.55, fog: '#6b5470', glow: 0.95, bloom: 0.5, stars: 0.4, cloud: '#c88a9c', name: 'Dusk' },
  { h: 21, sky: ['#070b1a', '#121b36', '#24304f', '#2c3757'], sun: '#9fb4ff', sunI: 0.55, elev: 38, hemi: 0.5, fog: '#1b2440', glow: 1.0, bloom: 0.5, stars: 1, cloud: '#3e4968', name: 'Night' },
  { h: 24, sky: ['#060a18', '#111a34', '#222d4b', '#2a3554'], sun: '#9fb4ff', sunI: 0.55, elev: 38, hemi: 0.5, fog: '#18213b', glow: 1.0, bloom: 0.5, stars: 1, cloud: '#3c4766', name: 'Night' },
]

/** Presets for the time picker. */
export const SKY_PRESETS = [
  { id: 'live', label: 'Live' },
  { id: 'morning', label: 'Morning', hour: 7 },
  { id: 'day', label: 'Day', hour: 12.5 },
  { id: 'sunset', label: 'Sunset', hour: 18.4 },
  { id: 'night', label: 'Night', hour: 23 },
]

const mixHex = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t)
const mixNum = (a, b, t) => a + (b - a) * t

/** The blended look for a given local hour (fractional hours, 0 to 24). */
export function skyAt(hour) {
  const h = ((hour % 24) + 24) % 24
  let i = 0
  while (i < KEYS.length - 2 && KEYS[i + 1].h <= h) i++
  const a = KEYS[i]
  const b = KEYS[i + 1]
  const raw = (h - a.h) / (b.h - a.h)
  const t = raw * raw * (3 - 2 * raw) // ease so transitions feel natural
  return {
    hour: h,
    name: t < 0.5 ? a.name : b.name,
    sky: a.sky.map((c, k) => mixHex(c, b.sky[k], t)),
    sun: mixHex(a.sun, b.sun, t),
    sunI: mixNum(a.sunI, b.sunI, t),
    elev: mixNum(a.elev, b.elev, t),
    hemi: mixNum(a.hemi, b.hemi, t),
    fog: mixHex(a.fog, b.fog, t),
    glow: mixNum(a.glow, b.glow, t),
    bloom: mixNum(a.bloom, b.bloom, t),
    stars: mixNum(a.stars, b.stars, t),
    cloud: mixHex(a.cloud, b.cloud, t),
    // The sun travels east to west across the day; at night the "sun" is a soft moon overhead.
    azimuth: ((h - 6) / 12) * Math.PI,
  }
}

/** The viewer's local time as fractional hours. */
export function localHour(date = new Date()) {
  return date.getHours() + date.getMinutes() / 60
}

/** Paints a vertical sky gradient onto a canvas. */
export function paintSky(canvas, stops) {
  const ctx = canvas.getContext('2d')
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height)
  g.addColorStop(0, `#${stops[0].getHexString()}`)
  g.addColorStop(0.45, `#${stops[1].getHexString()}`)
  g.addColorStop(0.78, `#${stops[2].getHexString()}`)
  g.addColorStop(1, `#${stops[3].getHexString()}`)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, canvas.width, canvas.height)
}
