// Films where nearly everything moves, saved as animated AVIF. Needs ffmpeg with SVT-AV1.
// Filming is slow without a GPU, so a film can be shot in parts on several machines. Each part is kept
// almost lossless, and joining them encodes the whole film once, so no seam shows where the parts meet.
//   node scripts/avif.mjs dist     joins every set of parts found in dist/
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Chrome shows an animated image at most every 50 ms or so. Exactly 20 a second plays evenly; faster films stutter. */
export const FPS = 20
const COLOR = 'setparams=range=pc:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709'
const av1 = (crf, preset) => ['-c:v', 'libsvtav1', '-crf', crf, '-preset', preset, '-g', '9999', '-color_range', 'pc', '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-colorspace', 'bt709']

function ffmpeg(args) {
  const run = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args.map(String)], { stdio: ['pipe', 'ignore', 'pipe'] })
  let log = ''
  run.stderr.on('data', (d) => { log += d })
  run.stdin.on('error', () => {}) // the exit code below says what went wrong
  const done = new Promise((resolve, reject) => {
    run.on('error', (e) => reject(new Error(`could not start ffmpeg: ${e.message}`)))
    run.on('close', (code) => (code ? reject(new Error(`ffmpeg failed: ${log}`)) : resolve()))
  })
  done.catch(() => {})
  return { stdin: run.stdin, done }
}

/** One part of a film, fed with JPEG frames in order. */
export class Part {
  constructor(path) {
    this.run = ffmpeg(['-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', FPS, '-i', '-',
      '-vf', `scale=in_range=pc:in_color_matrix=bt601:out_range=pc:out_color_matrix=bt709,${COLOR},format=yuv420p10le`, ...av1(12, 8), path])
  }
  async add(jpeg) { if (!this.run.stdin.write(jpeg)) await Promise.race([once(this.run.stdin, 'drain'), this.run.done]) }
  finish() { this.run.stdin.end(); return this.run.done }
}

/** Joins <film>.1of6.mkv, <film>.2of6.mkv and so on into <film>.avif. */
export async function joinParts(dir) {
  const films = {}
  for (const f of readdirSync(dir)) { const m = f.match(/^(.+)\.(\d+)of(\d+)\.mkv$/); if (m) (films[m[1]] ??= { of: +m[3], parts: [] }).parts[m[2] - 1] = f }
  await Promise.all(Object.entries(films).map(async ([film, { of, parts }]) => {
    for (let i = 0; i < of; i++) if (!parts[i]) throw new Error(`${film}: part ${i + 1} of ${of} is missing`)
    const list = join(dir, `${film}.txt`), out = join(dir, `${film}.avif`)
    writeFileSync(list, parts.map((p) => `file '${p}'\n`).join(''))
    // Made light to play, so frames are not late: 8 bits a channel, and each frame (pred-struct=1) needs only earlier ones.
    await ffmpeg(['-f', 'concat', '-i', list, '-vf', `setpts=N/${FPS}/TB,${COLOR},format=yuv420p`, '-r', FPS, ...av1(42, 6), '-svtav1-params', 'pred-struct=1', '-loop', 0, out]).done
    for (const f of [...parts, `${film}.txt`]) rmSync(join(dir, f))
    console.log(`${film} film: ${(statSync(out).size / 1e6).toFixed(1)} MB`)
  }))
}

if (import.meta.main) await joinParts(process.argv[2])
