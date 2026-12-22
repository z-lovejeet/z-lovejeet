// Photographs every section of scene/ in headless Chrome and writes the images to dist/.
//   node scripts/film.mjs [--desktop | --phone] [--only hero,year] [--skip days] [--part 1/6] [--out dir] [--at 0,0.5] [--software] [--workers 3]
// --at saves single moments of the films as PNG instead of encoding them. --software renders without a GPU, as CI does.
// --part films one stretch of the ring of days; scripts/avif.mjs joins the parts afterwards.
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { FPS, Part, joinParts } from './avif.mjs'
import { Film } from './webp.mjs'

const root = new URL('..', import.meta.url).pathname
const { values: opt } = parseArgs({ options: {
  only: { type: 'string' }, phone: { type: 'boolean' }, desktop: { type: 'boolean' }, out: { type: 'string' },
  skip: { type: 'string' }, part: { type: 'string' }, at: { type: 'string' }, software: { type: 'boolean' }, workers: { type: 'string', default: '3' },
} })
const out = opt.out ?? join(root, 'dist')
mkdirSync(out, { recursive: true })
const [part, parts] = (opt.part ?? '1/1').split('/').map(Number)
const named = (list, name) => list?.split(',').includes(name)

const LAYOUTS = [
  { prefix: '', width: 846, still: 2, film: 2, on: !opt.phone },
  { prefix: 'm-', width: 360, still: 3, film: 2, on: !opt.desktop },
].filter((l) => l.on)

/** When to press the shutter: [time in the loop 0..1, milliseconds on screen]. */
const TIMING = {
  // The Sun crossing the limb happens fast, so it gets twice the frames.
  hero: (t) => ({ fps: (t > 0.7 && t < 0.78) || (t > 0.875 && t < 0.945) ? 24 : 12 }),
  // Nearly everything moves all the time, so it is filmed as video: see avif.mjs.
  days: () => ({ fps: FPS }),
  // Nothing moves until the moons start to clear.
  year: (t) => (t < 0.455 ? { until: 0.455 } : { fps: 16 }),
}
/** Compression for each film, and how far a block may drift before it is redrawn. */
const QUALITY = { hero: { quality: 50, drift: 1.5 }, year: { quality: 64, drift: 1 } }
function shutter(name, seconds) {
  const frames = []
  for (let t = 0; t < 1 - 1e-6;) {
    const { fps, until } = TIMING[name](t), step = Math.min(until ? until - t : 1 / (fps * seconds), 1 - t)
    frames.push([t, Math.max(20, Math.round(step * seconds * 1000))])
    t += step
  }
  return frames
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' }
const server = createServer((req, res) => {
  const path = join(root, normalize(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(root) || !existsSync(path)) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))

const software = opt.software || process.platform === 'linux'
const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--ignore-gpu-blocklist', ...(software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
})

async function openPage(width, dpr) {
  const page = await browser.newPage({ viewport: { width, height: 1800 }, deviceScaleFactor: dpr })
  page.setDefaultTimeout(180_000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`http://127.0.0.1:${server.address().port}/scene/index.html`)
  await page.waitForFunction(() => window.film, null, { timeout: 180_000 }).catch((e) => { throw new Error(`scene did not load: ${errors.join('; ') || e.message}`) })
  return page
}

async function section(page, name, { prefix, width }) {
  const { height, cuts } = await page.evaluate(([n, w, p]) => window.film.open(n, w, p), [name, width, !!prefix])
  const shoot = async (t, options) => {
    await page.evaluate((x) => window.film.draw(x), t)
    return page.screenshot({ clip: { x: 0, y: 0, width, height }, ...options })
  }
  return { height, cuts, shoot }
}

try {
  for (const layout of LAYOUTS) {
    const { prefix, width } = layout, file = (name) => join(out, `${prefix}${name}`)
    const page = await openPage(width, layout.still)
    const wanted = Object.entries(await page.evaluate(() => window.film.sections)).filter(([n]) => (!opt.only || named(opt.only, n)) && !named(opt.skip, n))

    if (part === 1) for (const [name, seconds] of wanted) {
      const { height, cuts, shoot } = await section(page, name, layout)
      if (seconds && opt.at) for (const t of opt.at.split(',')) writeFileSync(file(`${name}@${t}.png`), await shoot(+t))
      else if (seconds) await sharp(await shoot(0)).webp({ quality: 84 }).toFile(file(`${name}-still.webp`))
      else {
        // One image per row, so each row can carry its own link.
        const shot = await shoot(0), dpr = layout.still
        await Promise.all(cuts.map(({ name: cut, y }, i) => sharp(shot)
          .extract({ left: 0, top: y * dpr, width: width * dpr, height: ((cuts[i + 1]?.y ?? height) - y) * dpr })
          .webp({ quality: 84 }).toFile(file(`${name}${cut === '' ? '' : `-${cut}`}.webp`))))
      }
      console.log(`${prefix}${name} ${width}x${height}`)
    }
    await page.close()

    if (opt.at) continue
    const films = wanted.filter(([, seconds]) => seconds)
    if (!films.length) continue
    for (const [name, seconds] of films) {
      const dpr = layout.film, video = !QUALITY[name]
      const pages = await Promise.all(Array.from({ length: +opt.workers }, () => openPage(width, dpr)))
      const began = Date.now(), all = shutter(name, seconds)
      const frames = all.slice(Math.floor((part - 1) * all.length / parts), Math.floor(part * all.length / parts))
      const cameras = []
      for (const p of pages) cameras.push(await section(p, name, layout))
      const film = video ? new Part(file(`${name}.${part}of${parts}.mkv`)) : new Film(width * dpr, cameras[0].height * dpr, QUALITY[name])
      // Each page takes every nth frame; the encoder needs them in order, so no page runs far ahead.
      for (let i = 0; i < frames.length; i += cameras.length) {
        const batch = frames.slice(i, i + cameras.length)
        const shots = await Promise.all(batch.map(([t], k) => cameras[k].shoot(t, video && { type: 'jpeg', quality: 100 })))
        for (const [k, shot] of shots.entries()) await film.add(shot, batch[k][1])
      }
      const bytes = await film.finish()
      if (bytes) writeFileSync(file(`${name}.webp`), bytes)
      console.log(`${prefix}${name} film: ${frames.length} frames, ${bytes ? `${(bytes.length / 1e6).toFixed(1)} MB` : `part ${part} of ${parts}`}, ${((Date.now() - began) / 1000).toFixed(0)}s`)
      await Promise.all(pages.map((p) => p.close()))
    }
  }
  if (parts === 1 && !opt.at) await joinParts(out)
} finally {
  await browser.close()
  server.close()
}
