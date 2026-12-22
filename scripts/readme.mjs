// Writes README.md from data/profile.json. With --check, first makes sure every image it names was rendered to dist/.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const cfg = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
const d = JSON.parse(readFileSync(join(root, 'data/profile.json'), 'utf8'))
const base = process.env.IMAGE_BASE ?? `https://raw.githubusercontent.com/${cfg.login}/${cfg.login}/render`
const github = `https://github.com/${cfg.login}`, site = cfg.site ?? github
const attr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const text = (s) => attr(s).replace(/([*_[\]`|~\\])/g, '\\$1')
const byRepo = Object.fromEntries(d.repos.map((r) => [r.repo, r]))
const busiest = d.days.reduce((a, b) => (b.count > a.count ? b : a))
const used = []

/**
 * An image that is a link. Phones get their own layout; people who prefer less motion get the still.
 * `video` films are AVIF, and a browser that cannot show those gets the still too.
 */
function shot(name, href, alt, { film = false, video = false } = {}) {
  const url = (file) => { used.push(file); return `${base}/${file}` }
  const phone = '(max-width: 640px)', calm = '(prefers-reduced-motion: reduce)'
  const source = (media, file) => `<source${media ? ` media="${media}"` : ''}${file.endsWith('.avif') ? ' type="image/avif"' : ''} srcset="${url(file)}">`
  const image = (n) => `${n}${video ? '-still' : ''}.webp`
  const sources = [
    (film || video) && [`${phone} and ${calm}`, `m-${name}-still.webp`],
    video && [phone, `m-${name}.avif`],
    [phone, image(`m-${name}`)],
    (film || video) && [calm, `${name}-still.webp`],
    video && ['', `${name}.avif`],
  ].filter(Boolean).map((s) => source(...s)).join('')
  return `<a href="${attr(href)}"><picture>${sources}<img src="${url(image(name))}" width="100%" align="top" alt="${attr(alt)}"></picture></a>`
}

const scenes = [
  shot('hero', site, `${d.name}, ${d.role}. The Moon runs through its phases and ends in a total eclipse, with the Milky Way behind it.`, { film: true }),
  shot('projects-head', `${github}?tab=repositories`, 'Projects'),
  ...d.featured.map((n, i) => { const r = byRepo[n]; return shot(`projects-${i}`, r.demo ?? r.url, `${r.title}: ${r.summary}`) }),
  shot('projects-tail', `${github}?tab=repositories`, ''),
  ...(d.honors.length ? [shot('honors-head', site, 'Honors'), ...d.honors.map((h, i) => {
    const r = d.repos.find((x) => x.title === h.project)
    return shot(`honors-${i}`, h.link || r?.demo || r?.url || site, `${h.date}: ${h.award}, ${h.title}${h.project ? `, for ${h.project}` : ''}`)
  })] : []),
  shot('year', github, `${d.contributions.toLocaleString('en-US')} contributions in the last year, drawn as one moon for each week. The fuller the moon, the busier the week.`, { film: true }),
  shot('days', github, `Every day of the last year as a bar in a ring around the Moon. Busiest day: ${busiest.date}, with ${busiest.count} contributions. Active on ${d.activeDays} of ${d.days.length} days.`, { video: true }),
  shot('stack', `${github}?tab=repositories`, `What I build with, by number of repositories. ${d.stack.map((g) => `${g.name}: ${g.items.map((t) => `${t.name} ${t.count}`).join(', ')}`).join('. ')}.`),
  shot('contact-head', site, `Get in touch. ${[d.status, d.location].filter(Boolean).join('. ')}.`),
  ...d.links.map((l, i) => shot(`contact-${i}`, l.url, `${l.name}: ${l.label}`)),
  shot('contact-tail', site, 'Earth rising over the Moon'),
]

if (process.argv.includes('--check')) {
  const missing = used.filter((n) => !existsSync(join(root, 'dist', n)))
  if (missing.length) throw new Error(`Not rendered: ${missing.join(', ')}`)
}

const built = new Date(Date.parse(d.generatedAt) + cfg.utcOffsetMinutes * 6e4).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const link = (label, url) => `<a href="${attr(url)}">${label}</a>`
writeFileSync(join(root, 'README.md'), `<!-- Written by scripts/readme.mjs every night. Edits here are overwritten: change scene/, scripts/ or config.json instead. -->
<p>${scenes.join('\n')}</p>

<details>
<summary>All ${d.order.length} projects, with demos and source code</summary>
<br>

${d.order.map((n) => byRepo[n]).map((r) => `- **${text(r.title)}**: ${text(r.summary)}. ${[r.demo && link('Demo', r.demo), link('Source', r.url)].filter(Boolean).join(', ')}`).join('\n')}

</details>

<sub>Updated ${built}. This page ${link('rebuilds itself', `${github}/${cfg.login}/tree/main/scripts`)} every night from my repositories, commits and ${link('portfolio', site)}. Sky by ESO/S. Brunier, Moon by RenderX, Earth by Solar System Scope, all CC BY 4.0 (${link('credits', `${github}/${cfg.login}/blob/main/scene/CREDITS.md`)}).</sub>
`)
console.log(`README.md: ${scenes.length} images, ${d.order.length} projects`)
