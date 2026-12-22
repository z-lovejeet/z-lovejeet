// Animated WebP, one frame at a time. Off-the-shelf encoders skip blocks that look "similar" to the
// frame before, and on slow light that error piles up into visible squares. Here each 16 px block remembers
// the picture it was last drawn from and is redrawn as soon as it drifts from that, so error never adds up.
import sharp from 'sharp'

const B = 16

export class Film {
  constructor(width, height, { quality = 60, drift = 1 } = {}) {
    Object.assign(this, { width, height, quality, drift, cols: Math.ceil(width / B), rows: Math.ceil(height / B), frames: [], bytes: 0, pending: [] })
  }

  /** `png` is a whole frame; it stays on screen for `ms`. */
  async add(png, ms) {
    const { width: W, height: H, cols, rows } = this
    const { data } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const dirty = new Uint8Array(cols * rows)
    let x0 = cols, x1 = -1, y0 = rows, y1 = -1
    if (!this.source) {
      this.source = Buffer.from(data)
      dirty.fill(1)
      x0 = y0 = 0; x1 = cols - 1; y1 = rows - 1
    } else {
      for (let by = 0; by < rows; by++) for (let bx = 0; bx < cols; bx++) {
        if (!this.#drifted(data, bx, by)) continue
        dirty[by * cols + bx] = 1
        x0 = Math.min(x0, bx); x1 = Math.max(x1, bx); y0 = Math.min(y0, by); y1 = Math.max(y1, by)
        const left = bx * B * 3, len = Math.min(B, W - bx * B) * 3
        for (let y = by * B; y < Math.min(H, (by + 1) * B); y++) data.copy(this.source, y * W * 3 + left, y * W * 3 + left, y * W * 3 + left + len)
      }
      if (x1 < 0) { this.frames.at(-1).ms += ms; return }
    }
    const left = x0 * B, top = y0 * B, w = Math.min(W, (x1 + 1) * B) - left, h = Math.min(H, (y1 + 1) * B) - top
    // Unchanged blocks are transparent. Those touching a changed one keep their colour, or the codec's edge smoothing would bleed.
    const near = (bx, by) => { for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (bx + i >= 0 && bx + i < cols && by + j >= 0 && by + j < rows && dirty[(by + j) * cols + bx + i]) return true; return false }
    const px = Buffer.alloc(w * h * 4)
    for (let by = y0; by <= y1; by++) for (let bx = x0; bx <= x1; bx++) {
      const on = dirty[by * cols + bx]
      if (!on && !near(bx, by)) continue
      for (let y = by * B; y < Math.min(H, (by + 1) * B); y++) for (let x = bx * B; x < Math.min(W, (bx + 1) * B); x++) {
        const s = (y * W + x) * 3, d = ((y - top) * w + x - left) * 4
        px[d] = data[s]; px[d + 1] = data[s + 1]; px[d + 2] = data[s + 2]; px[d + 3] = on ? 255 : 0
      }
    }
    const frame = { x: left, y: top, w, h, ms }
    this.frames.push(frame)
    this.pending.push(this.#encode(px, w, h).then((chunks) => { frame.chunks = chunks }))
    if (this.pending.length >= 8) await this.pending.shift()
  }

  /** Colour and transparency are coded apart, because the codec would otherwise blank the colour under transparent pixels. */
  async #encode(px, w, h) {
    const raw = { raw: { width: w, height: h, channels: 4 } }, mask = Buffer.alloc(w * h * 4)
    for (let i = 3; i < px.length; i += 4) mask[i] = px[i]
    const [colour, alpha] = await Promise.all([
      sharp(px, raw).removeAlpha().webp({ quality: this.quality, effort: 4 }).toBuffer(),
      mask.some((v, i) => i % 4 === 3 && !v) ? sharp(mask, raw).webp({ quality: 1, alphaQuality: 100 }).toBuffer() : null,
    ])
    return Buffer.concat([...(alpha ? [part(alpha, 'ALPH')] : []), part(colour, 'VP8 ')])
  }

  #drifted(data, bx, by) {
    const { width: W, height: H, source, drift } = this
    const xe = Math.min(W, (bx + 1) * B), ye = Math.min(H, (by + 1) * B)
    let sum = 0, n = 0
    for (let y = by * B; y < ye; y += 1) for (let i = (y * W + bx * B) * 3, e = (y * W + xe) * 3; i < e; i++) {
      const d = Math.abs(data[i] - source[i])
      if (d > 24) return true
      sum += d; n++
    }
    return sum > n * drift
  }

  async finish() {
    await Promise.all(this.pending)
    const { width: W, height: H } = this
    const head = Buffer.alloc(10)
    head[0] = 0b00010010 // animated, has alpha
    head.writeUIntLE(W - 1, 4, 3)
    head.writeUIntLE(H - 1, 7, 3)
    const anim = Buffer.from([0, 0, 0, 255, 0, 0]) // black behind, loop for ever
    const parts = [chunk('VP8X', head), chunk('ANIM', anim)]
    for (const f of this.frames) {
      const b = Buffer.alloc(16)
      b.writeUIntLE(f.x / 2, 0, 3); b.writeUIntLE(f.y / 2, 3, 3); b.writeUIntLE(f.w - 1, 6, 3); b.writeUIntLE(f.h - 1, 9, 3); b.writeUIntLE(f.ms, 12, 3)
      parts.push(chunk('ANMF', Buffer.concat([b, f.chunks]))) // flags 0: blend over the last frame, leave it in place
    }
    const body = Buffer.concat([Buffer.from('WEBP'), ...parts]), riff = Buffer.alloc(8)
    riff.write('RIFF'); riff.writeUInt32LE(body.length, 4)
    return Buffer.concat([riff, body])
  }
}

function chunk(name, data) {
  const h = Buffer.alloc(8)
  h.write(name); h.writeUInt32LE(data.length, 4)
  return Buffer.concat(data.length % 2 ? [h, data, Buffer.alloc(1)] : [h, data])
}

/** One chunk out of a still WebP, header included. */
function part(webp, wanted) {
  for (let p = 12; p < webp.length;) {
    const size = webp.readUInt32LE(p + 4), end = p + 8 + size + (size % 2)
    if (webp.toString('latin1', p, p + 4) === wanted) return webp.subarray(p, end)
    p = end
  }
  throw new Error(`no ${wanted} chunk`)
}
