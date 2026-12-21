import * as T from 'three'
import { gradeAt, trackAt } from '../routes'
import { landscape, track } from './landscape'

const renderer = new T.WebGLRenderer({ canvas: document.querySelector('canvas')!, antialias: true })
const scene = new T.Scene()
const camera = new T.PerspectiveCamera(57, 1, .6, 8000)
const sun = new T.DirectionalLight(0xffedce, 2.2)
sun.position.set(1, .9, .3)
const ambient = new T.HemisphereLight(0xc8eeff, 0xdebdaa, 1.65)
scene.add(sun, ambient)
landscape(scene)

const sky = document.createElement('canvas')
sky.width = 2
sky.height = 512
const ctx = sky.getContext('2d')!
const texture = new T.CanvasTexture(sky)
texture.colorSpace = T.SRGBColorSpace
scene.background = texture
function lighting(dusk: boolean) {
  const gradient = ctx.createLinearGradient(0, 0, 0, 240)
  gradient.addColorStop(0, dusk ? '#655383' : '#459bc9')
  gradient.addColorStop(.55, dusk ? '#ff9672' : '#b4e5ef')
  gradient.addColorStop(1, dusk ? '#ffe4a8' : '#ffeccf')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 2, 512)
  texture.needsUpdate = true
  scene.fog = new T.FogExp2(dusk ? 0xffbf94 : 0xb9ddef, .00029)
  sun.color.setHex(dusk ? 0xff9053 : 0xffedce)
  sun.position.y = dusk ? .38 : .9
  ambient.color.setHex(dusk ? 0xb9a2df : 0xc8eeff)
}
lighting(false)

const el = (id: string) => document.getElementById(id)!
const slider = document.querySelector('input')!
let distance = track.total * slider.valueAsNumber / 1000
let overlook = false
let playing = false
const km = (m: number) => (m / 1000).toFixed(2) + ' km'
el('end').textContent = km(track.total)
const profile = Array.from({ length: 151 }, (_, i) => trackAt(track, track.total * i / 150).y)
const low = Math.min(...profile)
const span = Math.max(...profile) - low
el('line').setAttribute('d', 'M0 52 ' + profile.map((y, i) => `L${4 * i} ${47 - 43 * (y - low) / span}`).join(' ') + ' V52')

function render() {
  const p = trackAt(track, distance)
  const target = trackAt(track, distance + 70)
  camera.position.set(p.x + (overlook ? 65 : 0), p.y + (overlook ? 90 : 7), p.z + (overlook ? 65 : 0))
  camera.lookAt(overlook ? target.x : p.x + (target.x - p.x) * .54, p.y - (overlook ? 12 : 1), p.z - 70)
  renderer.render(scene, camera)
  el('distance').textContent = km(distance)
  el('height').textContent = Math.round(track.baseAlt + p.y) + ' m'
  el('grade').textContent = (gradeAt(track, distance) * 100).toFixed(1) + '%'
  slider.valueAsNumber = distance / track.total * 1000
  slider.setAttribute('aria-valuetext', km(distance))
}

function toggle(id: string, change: (active: boolean) => void) {
  const button = el(id)
  button.onclick = () => {
    const active = button.getAttribute('aria-pressed') !== 'true'
    button.setAttribute('aria-pressed', String(active))
    change(active)
    render()
  }
}
toggle('light', lighting)
toggle('view', active => { overlook = active })

let last = 0
let frame = 0
function animate(now: number) {
  distance = Math.min(track.total, distance + Math.min(now - last, 100) * .018)
  last = now
  render()
  if (distance >= track.total) setPlaying(false)
  else frame = requestAnimationFrame(animate)
}
function setPlaying(active: boolean) {
  cancelAnimationFrame(frame)
  playing = active
  el('play').setAttribute('aria-label', playing ? 'Pause' : 'Play')
  document.querySelector('#play path')!.setAttribute('d', playing ? 'M5 4h4v16H5ZM15 4h4v16h-4Z' : 'M6 3v18l15-9Z')
  if (playing) {
    if (distance >= track.total) distance = 0
    last = performance.now()
    frame = requestAnimationFrame(animate)
  }
}
el('play').onclick = () => setPlaying(!playing)
slider.oninput = () => {
  setPlaying(false)
  distance = track.total * slider.valueAsNumber / 1000
  render()
}
function resize() {
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
  renderer.setSize(innerWidth, innerHeight, false)
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  render()
}
window.addEventListener('resize', resize)
resize()
