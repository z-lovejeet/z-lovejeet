// Lays out each section of the profile over its shot. film.mjs drives this page and photographs it.
import { World, lunar } from './world.js'

const data = await (await fetch('/data/profile.json')).json()
const cfg = await (await fetch('/config.json')).json()
const $ = (s, root = document) => root.querySelector(s)
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
const page = $('#page'), canvas = $('#sky'), DEG = Math.PI / 180
const world = await World.load(canvas)
await Promise.all(['300 40px Jost', '400 40px Jost', '400 15px Plex'].map((f) => document.fonts.load(f)))

const byRepo = Object.fromEntries(data.repos.map((r) => [r.repo, r]))
const offset = cfg.utcOffsetMinutes * 6e4
const day = (t, year) => new Date(Date.parse(t) + offset).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(year && { year: 'numeric' }), timeZone: 'UTC' })
const plain = (award) => award.replace(/\s*\([^)]*\)/g, '').replace(/\s*—\s*/g, ', ')
const isFirst = (h) => /winner|1st place|grand prize/i.test(h.award) && !/runner/i.test(h.award)

/** The lit part of a disc, lit toward +x. */
function litPath(r, phase) {
  const c = Math.cos(phase * DEG)
  let d = `M 0 ${-r}`
  for (let i = 1; i <= 48; i++) { const y = -r + (2 * r * i) / 48; d += ` L ${(-c * Math.sqrt(Math.max(0, r * r - y * y))).toFixed(2)} ${y.toFixed(2)}` }
  return `${d} A ${r} ${r} 0 0 0 0 ${-r} Z`
}
const phaseName = (delta) => {
  const d = Math.abs(delta), way = delta >= 0 ? 'Waxing' : 'Waning'
  return d < 8 ? 'New moon' : d < 80 ? `${way} crescent` : d < 100 ? (delta >= 0 ? 'First quarter' : 'Last quarter') : d < 170 ? `${way} gibbous` : 'Full moon'
}
function readout(delta, { eclipse = false, before = '' } = {}) {
  const s = lunar(delta), total = eclipse && Math.abs(delta) < 17
  const name = total ? 'Total eclipse' : phaseName(delta)
  return `<svg width="18" height="18" viewBox="-12 -12 24 24"><circle r="10" fill="#14130f"/><g transform="rotate(${-s.tilt})"><path d="${litPath(10, s.phase)}" fill="#ECE9E3"/></g><circle r="10" fill="none" stroke="rgba(236,233,227,.3)" stroke-width=".8"/></svg>
    <span>${before}<b>${before ? name.toLowerCase() : name}</b>, ${total ? 'corona visible' : `${Math.round(s.lit * 100)}% lit`}</span>`
}

// ── the hero's orbit ──────────────────────────────────────────────────────────
// Sun–Moon angle through the film: it opens on a crescent, fills, wanes, and closes on a total eclipse.
const ORBIT = [[0, 50], [0.1, 62], [0.24, 118], [0.36, 172], [0.44, 196], [0.56, 262], [0.66, 318], [0.715, 338.5], [0.745, 343.5], [0.79, 352], [0.85, 366], [0.895, 376.5], [0.925, 381.5], [1, 410]]
function orbit(t) {
  // Monotone cubic, so the light never hesitates or backs up; the ends share a slope, so the loop is seamless.
  const n = ORBIT.length, m = [], s = ORBIT.slice(1).map(([x, y], i) => (y - ORBIT[i][1]) / (x - ORBIT[i][0]))
  for (let i = 0; i < n; i++) { const a = s[(i - 1 + n - 1) % (n - 1)], b = s[i % (n - 1)]; m.push((2 * a * b) / (a + b)) }
  const i = Math.max(0, ORBIT.findIndex(([x]) => x > t) - 1), [x0, y0] = ORBIT[i], [x1, y1] = ORBIT[i + 1], h = x1 - x0, u = (t - x0) / h
  const y = y0 * (2 * u ** 3 - 3 * u ** 2 + 1) + h * m[i] * (u ** 3 - 2 * u ** 2 + u) + y1 * (3 * u ** 2 - 2 * u ** 3) + h * m[i + 1] * (u ** 3 - u ** 2)
  return ((y + 180) % 360) - 180
}

// ── a year of weeks, as moons ─────────────────────────────────────────────────
const weeks = data.weeks.slice(-52)
const busiest = Math.max(...weeks.map((w) => w.count), 1)
const PHASES = 64
let atlas
function buildAtlas(size) {
  if (atlas?.size === size) return atlas
  const s = size * 2
  world.frame({ width: s, height: s, dpr: 1, moon: { x: s / 2, y: s / 2, r: size * 0.88, turn: TURN }, sky: { x: 0, y: 0, angle: 0, gain: 0 } })
  const show = [world.skyMesh, ...world.scene.children.filter((o) => o.isPoints)]
  show.forEach((o) => (o.visible = false))
  world.vignette.darkness = 0
  const sheets = Array.from({ length: PHASES }, (_, i) => {
    const lit = i / (PHASES - 1), phase = Math.acos(2 * lit - 1) / DEG
    world.shoot(180 - phase, { corona: 0, dark: i === 0 })
    const c = Object.assign(document.createElement('canvas'), { width: s, height: s })
    c.getContext('2d').drawImage(canvas, 0, 0, s, s)
    return c
  })
  show.forEach((o) => (o.visible = true))
  world.vignette.darkness = 0.5
  return (atlas = { size, sheets })
}

// ── a year of days, as a ring ─────────────────────────────────────────────────
const long = (date, year) => new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(year && { year: 'numeric' }), timeZone: 'UTC' })
const plural = (n, one) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`
const calendar = []
for (const d of data.days) {
  const weekday = new Date(d.date).getUTCDay()
  if (!calendar.length || weekday === 0) calendar.push([])
  calendar.at(-1).push({ ...d, weekday })
}
const best = data.days.reduce((a, b) => (b.count > a.count ? b : a))
let run = 0, streak = 0
for (const d of data.days) streak = Math.max(streak, (run = d.count ? run + 1 : 0))
const months = calendar.flatMap((w, week) => {
  const first = w.find((d) => d.date.endsWith('-01'))
  return first && week > 0 ? [{ week, text: new Date(first.date).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }) }] : []
})
function plate(text) {
  const image = Object.assign(document.createElement('canvas'), { width: 512, height: 192 }), c = image.getContext('2d')
  Object.assign(c, { font: '400 132px Jost', fillStyle: '#b4afa6', textAlign: 'center', textBaseline: 'middle' })
  c.fillText(text, 256, 100)
  return { image, width: 2.4, height: 0.9 }
}
let ringBuilt = false

const TURN = -90
const phone = () => document.body.classList.contains('phone')
const slice = (name) => `data-slice="${name}"`

const SECTIONS = {
  hero: {
    seconds: 16,
    html() {
      const [first, ...rest] = data.name.split(' ')
      const win = data.honors.find(isFirst), latest = data.repos.filter((r) => data.order.includes(r.repo)).sort((a, b) => b.pushedAt.localeCompare(a.pushedAt))[0]
      return `<section class="hero first"><h1>${esc(first)}<br>${esc(rest.join(' '))}</h1><p class="lead">${esc(data.role)}</p>
        <p class="sub">${win ? `${esc(plain(win.award))}, ${esc(win.event)}` : esc(data.location)}</p>
        ${latest ? `<p class="meta" style="margin-top:8px">Latest work: ${esc(latest.title)}, ${day(latest.pushedAt)}</p>` : ''}
        <div class="readout"></div></section>`
    },
    shot: (w, h) => (phone()
      ? { moon: { x: w * 0.63, y: 152, r: 116, turn: TURN }, sky: { x: w * 0.16, y: 40, angle: 68 } }
      : { moon: { x: 610, y: h * 0.48, r: 176, turn: TURN }, sky: { x: 700, y: 40, angle: 68 } }),
    draw(t) {
      const delta = orbit(t % 1)
      world.shoot(delta, { turn: TURN + 5 * Math.sin(2 * Math.PI * t) })
      $('.readout').innerHTML = readout(delta, { eclipse: true })
    },
  },
  honors: {
    html: () => `<section class="honors" ${slice('head')}><h2>Honors</h2><div class="list">${data.honors.map((h, i) => `<div class="row" ${slice(i)}><p class="meta">${esc(h.date)}</p>
      <div><h3>${esc(h.title)}</h3><p><b class="${isFirst(h) ? 'accent' : ''}">${esc(plain(h.award))}</b>${h.project ? ` for ${esc(h.project)}` : ''}</p></div></div>`).join('')}</div></section>`,
    shot: (w, h) => (phone()
      ? { moon: { x: w * 0.56, y: 150, r: 92, azimuth: 36, turn: TURN }, sky: { x: w * 0.9, y: 40, angle: 60 } }
      : { moon: { x: 748, y: h * 0.5, r: 178, distance: 17, azimuth: 36, turn: TURN }, sky: { x: 800, y: h * 0.9, angle: 60, gain: 0.9 } }),
    draw: () => world.shoot(-17.6, { tilt: 128 }),
  },
  projects: {
    html: () => `<section class="projects" ${slice('head')}><h2>Projects</h2><div class="list">${data.featured.map((n, i) => {
      const r = byRepo[n], win = data.honors.find((h) => h.project === r.title && isFirst(h))
      return `<div class="row" ${slice(i)}><h3>${esc(r.title)}</h3><p>${esc(r.summary)}</p>
        <p class="meta">${win ? `<span class="accent">${esc(plain(win.award))}</span>, ` : ''}${esc(r.language)}, ${r.commits.length} commits, updated ${day(r.pushedAt)}</p></div>`
    }).join('')}</div><div ${slice('tail')} style="height:26px"></div><div class="readout">${readout(data.moon, { before: 'Tonight, ' })}</div></section>`,
    shot: (w, h) => (phone()
      ? { moon: { x: w * 0.74, y: 92, r: 138, distance: 16, azimuth: -20, elevation: 10, turn: TURN }, sky: { x: 20, y: 60, angle: 70 } }
      : { moon: { x: 850, y: h * 0.47, r: 318, distance: 16, azimuth: -20, elevation: 10, turn: TURN }, sky: { x: 520, y: h * 0.1, angle: 66 } }),
    draw: () => world.shoot(data.moon, { corona: 0 }),
  },
  year: {
    seconds: 9,
    html: () => `<section class="year"><h2>${data.contributions.toLocaleString('en-US')} contributions in the last year</h2>
      <p class="sub" style="max-width:none">Each moon is one week. The fuller the moon, the busier the week.</p><div class="moons"></div></section>`,
    shot: (w, h) => ({ sky: { x: w * 1.02, y: h * 0.1, angle: 128, gain: 0.8 } }),
    begin() {
      const cols = phone() ? 7 : 13, box = $('.moons'), left = phone() ? 0 : 56, pitch = (box.clientWidth - left) / cols, size = Math.min(pitch * 0.74, 46)
      const rows = Math.ceil(weeks.length / cols), step = phone() ? pitch : 64
      box.style.height = `${rows * step}px`
      const dpr = devicePixelRatio, sheets = buildAtlas(Math.round(size * dpr)).sheets
      this.cells = weeks.map((w, i) => {
        const c = Object.assign(document.createElement('canvas'), { width: Math.round(size * dpr), height: Math.round(size * dpr) })
        Object.assign(c.style, { width: `${size}px`, height: `${size}px`, left: `${left + (i % cols) * pitch + (pitch - size) / 2}px`, top: `${Math.floor(i / cols) * step + (step - size) / 2}px` })
        box.append(c)
        return { ctx: c.getContext('2d'), px: c.width, lit: Math.sqrt(w.count / busiest), i, sheets }
      })
      if (!phone()) for (let r = 0; r < rows; r++) {
        const s = document.createElement('span')
        s.textContent = new Date(weeks[r * cols].start).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })
        s.style.top = `${r * step + step / 2 - 10}px`
        box.append(s)
      }
      world.frame(this.current)
      world.shoot(60)
    },
    draw(t) {
      const s = ((t + 0.35) % 1) * 9 // opens on the finished year, then clears and counts it again
      for (const { ctx, px, lit, i, sheets } of this.cells) {
        const ease = (x) => { x = Math.min(Math.max(x, 0), 1); return x * x * (3 - 2 * x) }
        const k = ease((s - 0.2 - i * 0.03) / 1.1) * (1 - ease((s - 7.3 - i * 0.012) / 0.9))
        ctx.clearRect(0, 0, px, px)
        ctx.save()
        ctx.beginPath()
        ctx.arc(px / 2, px / 2, px * 0.44, 0, 7)
        ctx.clip()
        ctx.drawImage(sheets[Math.round(lit * k * (PHASES - 1))], 0, 0, px, px)
        ctx.restore()
        ctx.strokeStyle = 'rgba(236,233,227,.2)'
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(px / 2, px / 2, px * 0.44, 0, 7)
        ctx.stroke()
      }
    },
  },
  days: {
    seconds: 60,
    html: () => `<section class="days"><h2>Day by day</h2><p class="sub" style="max-width:none">Every bar is one day. The taller the bar, the more I contributed.</p>
      <p class="front"></p><dl><div><dt>Busiest day</dt><dd class="accent">${long(best.date)}, ${plural(best.count, 'contribution')}</dd></div>
      <div><dt>Longest streak</dt><dd>${plural(streak, 'day')} in a row</dd></div><div><dt>Active days</dt><dd>${data.activeDays} of the last ${data.days.length}</dd></div></dl></section>`,
    shot: (w, h) => (phone()
      ? { ring: true, moon: { x: w / 2, y: 312, r: 66, distance: 34, elevation: 34 }, sky: { x: w * 0.9, y: 60, angle: 30, gain: 0.7 } }
      : { ring: true, moon: { x: w / 2, y: 366, r: 112, distance: 34, elevation: 29 }, sky: { x: w * 0.9, y: 60, angle: 24, gain: 0.75 } }),
    begin() {
      if (!ringBuilt) world.buildRing(calendar, months, plate)
      ringBuilt = true
      world.frame(this.current)
    },
    draw(t) {
      const week = calendar[Math.round(world.turnRing(t)) % world.ringSlots] ?? calendar.at(-1)
      world.shoot(112, { turn: TURN - 360 * t, tilt: 24, corona: 0 })
      $('.front').innerHTML = `Week of ${long(week[0].date)}<b>${plural(week.reduce((n, d) => n + d.count, 0), 'contribution')}</b>`
    },
  },
  stack: {
    html: () => `<section class="stack"><h2>What I build with</h2><p class="sub" style="max-width:none">Counted from the code of ${data.repoCount} public repositories.</p><dl>${data.stack.map((g) =>
      `<div class="row"><dt>${esc(g.name)}</dt><dd>${g.items.map((t) => `<span>${esc(t.name)}<i>${t.count}</i></span>`).join(', ')}</dd></div>`).join('')}</dl></section>`,
    shot: (w, h) => (phone()
      ? { sky: { x: w * 1.05, y: h * 0.62, angle: 74 } }
      : { globe: { x: 716, y: 152, r: 74, turn: 2.6 }, sky: { x: 800, y: h * 0.86, angle: 62 } }),
    draw: () => world.shoot(60),
  },
  contact: {
    html: () => `<section class="contact last" ${slice('head')}><h2>Get in touch</h2><p class="sub">${esc([data.status, data.location].filter(Boolean).join('. '))}.</p><div class="list">${data.links.map((l, i) =>
      `<div class="row" ${slice(i)}><p class="meta">${esc(l.name)}</p><p>${esc(l.label)}</p></div>`).join('')}</div><div ${slice('tail')}></div></section>`,
    shot: () => ({ earthrise: phone() ? { earth: [1.6, 4.3, -13], fov: 62, look: [0, 8.2], turn: 2.2 } : { earth: [5.2, 4.5, -13], turn: 2.2 }, sky: { x: 120, y: 60, angle: 40, gain: 0.8 } }),
    draw: () => world.shoot(76, { tilt: 16, corona: 0 }),
  },
}

let active
window.film = {
  sections: Object.fromEntries(Object.entries(SECTIONS).map(([k, s]) => [k, s.seconds ?? 0])),
  open(name, width, isPhone) {
    document.body.classList.toggle('phone', isPhone)
    document.documentElement.style.setProperty('--w', `${width}px`)
    active = SECTIONS[name]
    page.innerHTML = active.html()
    // Measure once with everything in place; heights stay even so slices fall on whole pixels.
    const settle = () => { const s = $('section'); s.style.height = ''; const h = Math.ceil(s.getBoundingClientRect().height / 2) * 2; s.style.height = `${h}px`; return h }
    const place = (h) => { active.current = { width, height: h, dpr: devicePixelRatio, ...active.shot(width, h) }; world.frame(active.current) }
    let height = settle()
    place(height)
    if (active.begin) { active.begin(); if (settle() !== height) { height = settle(); place(height); world.shoot(60) } }
    active.draw(0)
    const top = $('section').getBoundingClientRect().top
    const cuts = [...document.querySelectorAll('[data-slice]')].map((e) => ({ name: e.dataset.slice, y: e.tagName === 'SECTION' ? 0 : Math.round((e.getBoundingClientRect().top - top) / 2) * 2 }))
    return { height, cuts: cuts.length ? cuts : [{ name: '', y: 0 }] }
  },
  draw: (t) => { active.draw(t) },
}
