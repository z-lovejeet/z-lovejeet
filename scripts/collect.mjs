// Reads everything the profile shows from GitHub and the portfolio repo, and writes data/profile.json.
// No dependencies. Needs Node 24+ and GITHUB_TOKEN (or a signed-in `gh` when run locally).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const cfg = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
const token = process.env.GITHUB_TOKEN || execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim()
const DAY = 864e5
const now = new Date()

async function request(url, init = {}, tries = 4) {
  for (let i = 1; ; i++) {
    const res = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'profile-readme', ...init.headers },
      signal: AbortSignal.timeout(30_000),
    }).catch((error) => ({ ok: false, status: 0, error }))
    if (res.ok || res.status === 404) return res
    if (i === tries) throw new Error(`${url} failed: ${res.status || res.error}`)
    await new Promise((r) => setTimeout(r, 1500 * i))
  }
}
async function gql(query, variables = {}) {
  const res = await request('https://api.github.com/graphql', { method: 'POST', body: JSON.stringify({ query, variables }) })
  const body = await res.json()
  if (body.errors) throw new Error(JSON.stringify(body.errors))
  return body.data
}
async function raw(repo, path) {
  const res = await request(`https://api.github.com/repos/${cfg.login}/${repo}/contents/${path}`, {
    headers: { Accept: 'application/vnd.github.raw' },
  })
  return res.ok ? res.text() : null
}
async function mapLimit(items, limit, fn) {
  const out = Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]) }
  }))
  return out
}

// ── profile and repositories ────────────────────────────────────────────────
const { user } = await gql(`query($login:String!){ user(login:$login){
  id name bio location createdAt
  contributionsCollection{ contributionCalendar{ totalContributions weeks{ contributionDays{ date contributionCount } } } }
  repositories(first:100, privacy:PUBLIC, isFork:false, ownerAffiliations:OWNER, orderBy:{field:PUSHED_AT,direction:DESC}){ nodes{
    name description homepageUrl url createdAt pushedAt isArchived stargazerCount
    primaryLanguage{ name } languages(first:10, orderBy:{field:SIZE,direction:DESC}){ edges{ size node{ name } } }
    repositoryTopics(first:20){ nodes{ topic{ name } } } } } } }`, { login: cfg.login })

// ── portfolio: the one place awards, role and contact links are written down ──
async function loadPortfolio() {
  const source = await raw(cfg.portfolio.repo, cfg.portfolio.content)
  if (!source) return {}
  const dir = mkdtempSync(join(tmpdir(), 'portfolio-'))
  try {
    writeFileSync(join(dir, 'content.ts'), source)
    const js = `import * as c from ${JSON.stringify(join(dir, 'content.ts'))}; process.stdout.write(JSON.stringify(c))`
    // Runs without the token in its environment.
    return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', js], { encoding: 'utf8', env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'ignore'] }))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const portfolio = await loadPortfolio()

// ── per repository: commits, readme, dependencies, demo status ────────────────
const since = new Date(now - 371 * DAY).toISOString()
async function commits(name) {
  const out = []
  let after = null
  do {
    const data = await gql(`query($o:String!,$n:String!,$id:ID!,$s:GitTimestamp!,$c:String){ repository(owner:$o,name:$n){
      defaultBranchRef{ target{ ... on Commit{ history(first:100,after:$c,since:$s,author:{id:$id}){
        pageInfo{ hasNextPage endCursor } nodes{ authoredDate } } } } } } }`,
      { o: cfg.login, n: name, id: user.id, s: since, c: after })
    const h = data.repository.defaultBranchRef?.target.history
    if (!h) break
    out.push(...h.nodes.map((c) => Date.parse(c.authoredDate)))
    after = h.pageInfo.hasNextPage ? h.pageInfo.endCursor : null
  } while (after)
  return out.sort((a, b) => a - b)
}

// Which packages count as which tool, and where each tool is listed. Languages come straight from GitHub.
const GROUPS = JSON.parse(readFileSync(join(root, 'scripts/tech.json'), 'utf8'))
const TECH = Object.fromEntries(Object.values(GROUPS).flatMap((g) => Object.entries(g).flatMap(([name, packages]) => packages.map((p) => [p, name]))))
const MARKUP = new Set(['HTML', 'CSS', 'SCSS', 'Sass', 'Less', 'Shell', 'PowerShell', 'Batchfile', 'Dockerfile', 'Makefile', 'CMake', 'Procfile', 'Mako', 'Jinja', 'EJS',
  'Handlebars', 'Mermaid', 'MDX', 'TeX', 'PLpgSQL', 'Jupyter Notebook', 'Roff', 'Nix', 'HCL', 'Just'])
const isLanguage = (name) => !MARKUP.has(name)
async function stack(repo) {
  const found = new Set()
  const total = repo.languages.edges.reduce((n, e) => n + e.size, 0)
  for (const { size, node } of repo.languages.edges) if (isLanguage(node.name) && size / total > 0.05) found.add(node.name)
  const res = await request(`https://api.github.com/repos/${cfg.login}/${repo.name}/git/trees/HEAD?recursive=1`)
  const tree = res.ok ? (await res.json()).tree : []
  const manifests = tree.map((t) => t.path).filter((p) =>
    /(^|\/)(package\.json|requirements[\w-]*\.txt|pyproject\.toml|pom\.xml|build\.gradle(\.kts)?)$/.test(p) &&
    !/node_modules|vendor|\.venv/.test(p) && p.split('/').length <= 4).slice(0, 10)
  for (const text of await Promise.all(manifests.map((p) => raw(repo.name, p)))) {
    if (!text) continue
    const names = text.trimStart().startsWith('{')
      ? (() => { try { const j = JSON.parse(text); return Object.keys({ ...j.dependencies, ...j.devDependencies }) } catch { return [] } })()
      : text.toLowerCase().match(/[@a-z][\w.@/-]*[a-z0-9]/g) || []
    for (const n of names) if (Object.hasOwn(TECH, n)) found.add(TECH[n])
  }
  if (tree.some((t) => /(^|\/)(Dockerfile|(docker-)?compose\.ya?ml)$/.test(t.path))) found.add('Docker')
  return [...found]
}

const clean = (s) => s.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '')
  .replace(/[*_`]+/g, '').replace(/&amp;/g, '&').replace(/\p{Extended_Pictographic}\uFE0F?/gu, '').replace(/\s+/g, ' ').trim()
function fromReadme(text) {
  if (!text) return {}
  const lines = text.replace(/```[\s\S]*?```/g, '').split('\n')
  const h1 = lines.find((l) => /^#\s+\S/.test(l))
  const [title, ...rest] = h1 ? clean(h1.slice(2)).split(/\s+[—–:|-]\s+|:\s+/) : []
  const start = h1 ? lines.indexOf(h1) + 1 : 0
  const near = lines.slice(start).filter((l) => l.trim()).slice(0, 6)
  const tagline = near.filter((l) => /^#{2,4}\s+[*\w]/.test(l) || /^\*\*[^*]+\*\*\s*$/.test(l)).map((l) => clean(l.replace(/^#+/, '')))
    .find((l) => l.length > 24 && !/^(getting|quick|table|overview|core|features)/i.test(l))
  const summary = lines.slice(start).filter((l) => !/^\s*([#>|<\-!]|\d+\.|\[!?\[)/.test(l)).map(clean)
    .find((l) => l.length > 40 && /[a-z] [a-z]/.test(l) && !/built (for|with)|submission|·/i.test(l))
  return { title, subtitle: tagline ?? rest.join(', '), summary }
}
const firstSentence = (s) => (s?.length <= 100 ? s : s?.match(/^.{25,}?[.!?](?=\s|$)/)?.[0] ?? s ?? '').trim()
// One plain clause per project: no award boasts (those have their own section), no "X is a…", no run-ons.
function tidy(text, title) {
  let s = text.replace(/\s+—\s+[^—]*\b(winner|prize|finalist|runner-up)\b.*$/i, '')
    .replace(new RegExp(`^${title.replace(/[^\w ]/g, '.')} is an? `, 'i'), '')
    .replace(/^this project is an? /i, '').replace(/\s+[·|]\s+/g, ', ').replace(/\s*—\s*/g, ': ').replace(/\.$/, '')
  if (s.length > 125) {
    // End at a joining word if there is one, else at the last punctuation.
    const last = (re) => [...s.slice(0, 125).matchAll(re)].map((m) => m.index).filter((i) => i > 45).pop()
    const cut = last(/,? (?=that |with |using |on )/g) ?? last(/[,;:(] ?/g)
    s = cut ? s.slice(0, cut).trim() : `${s.slice(0, 122).replace(/\s+\S*$/, '')}…`
  }
  return s ? s[0].toUpperCase() + s.slice(1) : ''
}
async function isLive(url) {
  if (!/^https?:\/\//.test(url || '')) return false
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'Mozilla/5.0 (profile link check)' } })
      // Some hosts refuse robots; only a definite "not there" hides the link.
      return ![404, 410].includes(r.status) && r.status < 500
    } catch { /* try once more */ }
  }
  return false
}

const honors = (portfolio.honors ?? []).map(({ title, event, award, date, link, description }) => ({ title, event, award, date, link, description }))
const same = (a, b) => (a || '').replace(/\/+$/, '').toLowerCase() === (b || '').replace(/\/+$/, '').toLowerCase()

const repos = await mapLimit(user.repositories.nodes, 8, async (repo) => {
  const [times, readme, tech, live] = await Promise.all([
    commits(repo.name), raw(repo.name, 'readme').then((t) => t ?? raw(repo.name, 'README.md')), stack(repo), isLive(repo.homepageUrl),
  ])
  const entry = (portfolio.projects ?? []).find((p) => same(p.repoUrl, repo.url))
  const doc = fromReadme(readme)
  const usable = doc.title && doc.title.length <= 24 && !/^(getting started|readme|introduction)/i.test(doc.title) ? doc.title : null
  const title = entry?.name ?? usable ?? repo.name.replace(/-/g, ' ')
  const about = repo.description?.replace(new RegExp(`^${title}\\s*[—:–-]\\s*`, 'i'), '')
  const summary = tidy(firstSentence(about) || entry?.tagline || doc.subtitle || firstSentence(doc.summary) || '', title)
  const wins = honors.filter((h) => new RegExp(`\\b${title}\\b`, 'i').test(`${h.title} ${h.award} ${h.description}`)).map((h) => `${h.award}, ${h.title}`)
  return {
    repo: repo.name, title, summary,
    url: repo.url, demo: live ? repo.homepageUrl : null, language: repo.languages.edges.map((e) => e.node.name).find((n) => isLanguage(n)) ?? null,
    createdAt: repo.createdAt, pushedAt: repo.pushedAt, archived: repo.isArchived, stars: repo.stargazerCount,
    topics: repo.repositoryTopics.nodes.map((t) => t.topic.name), wins, tech, commits: times,
  }
})

// ── which projects lead: awards first, then a mix of recency and work put in ──
const score = (r) => {
  const age = (now - Date.parse(r.pushedAt)) / DAY
  return (r.topics.includes(cfg.featureTopic) ? 100 : 0) + r.wins.length * 4 + 3 * Math.exp(-age / 45) +
    Math.log10(1 + r.commits.length) + (r.demo ? 1 : 0) + Math.min(r.stars, 50) / 10
}
const showable = repos.filter((r) => !cfg.neverFeature.includes(r.repo) && !r.archived && r.summary && r.commits.length)
const ranked = [...showable].sort((a, b) => score(b) - score(a))
const featured = ranked.slice(0, cfg.featuredCount).map((r) => r.repo)

const counts = {}
for (const r of repos) for (const t of r.tech) counts[t] = (counts[t] || 0) + 1
const tech = Object.entries(counts).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))

const days = user.contributionsCollection.contributionCalendar.weeks.flatMap((w) => w.contributionDays)
for (const h of honors) h.project = repos.find((r) => r.wins.some((w) => w.endsWith(h.title)))?.title ?? null

// Weekly totals, oldest first. The current week is included as it stands.
const weeks = user.contributionsCollection.contributionCalendar.weeks.map((w) => ({
  start: w.contributionDays[0].date, count: w.contributionDays.reduce((n, d) => n + d.contributionCount, 0) }))

// Tonight's Moon: degrees between Sun and Moon at 9 pm local time (Meeus, main terms). + waxing, - waning.
function moonAt(ms) {
  const d = ms / DAY + 2440587.5 - 2451545, r = Math.PI / 180, sin = (x) => Math.sin(x * r)
  const D = 297.8502 + 12.19074912 * d, M = 357.5291 + 0.98560028 * d, N = 134.9634 + 13.06499295 * d, F = 93.272 + 13.22935024 * d
  const e = D + 6.289 * sin(N) - 1.274 * sin(N - 2 * D) + 0.658 * sin(2 * D) + 0.214 * sin(2 * N) - 0.186 * sin(M) - 0.114 * sin(2 * F) - 1.915 * sin(M)
  return ((((e + 180) % 360) + 360) % 360) - 180
}
const localMidnight = Math.floor((now.getTime() + cfg.utcOffsetMinutes * 6e4) / DAY) * DAY - cfg.utcOffsetMinutes * 6e4

const grouped = new Set(Object.values(GROUPS).flatMap(Object.keys))
const stackGroups = [['Languages', (t) => !grouped.has(t.name)], ...Object.entries(GROUPS).map(([name, g]) => [name, (t) => Object.hasOwn(g, t.name)])]
  .map(([name, belongs]) => ({ name, items: tech.filter(belongs).slice(0, 9) })).filter((g) => g.items.length)

const NAMES = { email: 'Email', instagram: 'Instagram', discord: 'Discord', linkedin: 'LinkedIn', twitter: 'Twitter', x: 'X' }
const links = [
  ...(cfg.site ? [{ name: 'Portfolio', label: cfg.site.replace(/^https?:\/\/|\/$/g, ''), url: cfg.site }] : []),
  ...Object.entries(portfolio.social ?? {}).filter(([k]) => k !== 'github' && !cfg.hideSocial.includes(k)).sort(([a], [b]) => (b === 'email') - (a === 'email')).map(([k, v]) => ({
    name: NAMES[k] ?? k, url: k === 'email' ? `mailto:${v}` : v,
    label: k === 'email' ? v : /^\d+$/.test(v.split('/').pop()) ? 'Message me' : `@${v.replace(/\/+$/, '').split('/').pop()}` })),
]

const out = {
  generatedAt: now.toISOString(),
  name: user.name || portfolio.site?.name || cfg.login,
  role: portfolio.site?.shortRole ?? user.bio?.split(/[\r\n·]/)[0].trim() ?? '',
  status: portfolio.about?.specs?.find((s) => s.label === 'Status')?.value ?? null,
  location: user.location?.replace(/\s*,\s*/g, ', ') ?? null,
  links, weeks, days: days.map((d) => ({ date: d.date, count: d.contributionCount })), stack: stackGroups, moon: moonAt(localMidnight + 21 * 36e5),
  contributions: user.contributionsCollection.contributionCalendar.totalContributions,
  activeDays: days.filter((d) => d.contributionCount).length,
  repoCount: repos.length, honors, tech, featured, order: ranked.map((r) => r.repo), repos,
}
mkdirSync(join(root, 'data'), { recursive: true }) // not in git, so a fresh checkout has no such folder
writeFileSync(join(root, 'data/profile.json'), JSON.stringify(out))
console.log(`${repos.length} repos, ${repos.reduce((n, r) => n + r.commits.length, 0)} commits, ${honors.length} honors, featured: ${featured.join(', ')}`)
