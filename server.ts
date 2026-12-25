#!/usr/bin/env ts-node
import { search } from './src/api'
import { Service } from './src/type'
import express from 'express'
import multer from 'multer'

const app = express()
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 16, fieldSize: 64 * 1024 }
})
const port = process.env.PORT || 3333
// Bind to loopback by default: this UI has no authentication and searches
// through the configured proxy, so exposing it to the LAN must be opt-in
// via HOST=0.0.0.0.
const host = process.env.HOST || '127.0.0.1'
const proxy = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY

function redactProxy (value: string | undefined): string {
  if (!value) return '(none)'
  try {
    const u = new URL(value)
    if (u.username) u.username = '***'
    if (u.password) u.password = '***'
    return u.href
  } catch {
    return '(set)'
  }
}
console.log('Proxy:', redactProxy(proxy))

// The iqdb queue makes each search long-lived; cap concurrency and rate so
// one client cannot pin the process (and the upstream queue) indefinitely.
const MAX_IN_FLIGHT = 2
const RATE_LIMIT = 20 // searches per IP per window
const RATE_WINDOW_MS = 10 * 60 * 1000
let inFlight = 0
const searchTimestamps = new Map<string, number[]>()

function rateLimited (ip: string): boolean {
  const now = Date.now()
  const recent = (searchTimestamps.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS)
  if (recent.length >= RATE_LIMIT) {
    searchTimestamps.set(ip, recent)
    return true
  }
  recent.push(now)
  searchTimestamps.set(ip, recent)
  return false
}

const IMAGE_MAGIC: Array<{ type: string, test: (b: Buffer) => boolean }> = [
  { type: 'image/jpeg', test: b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/png', test: b => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { type: 'image/gif', test: b => b.length > 6 && b.subarray(0, 6).toString('ascii').startsWith('GIF8') },
  { type: 'image/webp', test: b => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
  { type: 'image/bmp', test: b => b.length > 2 && b[0] === 0x42 && b[1] === 0x4d }
]

function looksLikeImage (file: Express.Multer.File): boolean {
  return IMAGE_MAGIC.some(m => m.test(file.buffer))
}

const services: { value: Service; label: string; origin: 'www' | '3d' }[] = [
  { value: Service.Danbooru, label: 'Danbooru', origin: 'www' },
  { value: Service.Konachan, label: 'Konachan', origin: 'www' },
  { value: Service.Yandere, label: 'Yande.re', origin: 'www' },
  { value: Service.Gelbooru, label: 'Gelbooru', origin: 'www' },
  { value: Service.SankakuChannel, label: 'Sankaku Channel', origin: 'www' },
  { value: Service.EShuushuu, label: 'e-shuushuu', origin: 'www' },
  { value: Service.Zerochan, label: 'Zerochan', origin: 'www' },
  { value: Service.AnimePictures, label: 'Anime-Pictures', origin: 'www' },
  { value: Service.ThreeDBooru, label: '3dbooru', origin: '3d' },
  { value: Service.IdolComplex, label: 'Idol Complex', origin: '3d' },
]

app.use(express.urlencoded({ extended: true }))

app.get('/', (_req, res) => {
  const svcRows = services.map(s => {
    const id = s.value.replace(/[^a-z0-9]/gi, '_')
    return `<label class="svc" data-origin="${s.origin}"><input type="checkbox" name="services" value="${s.value}" id="${id}" checked> ${s.label}</label>`
  }).join('')

  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IQDB Search</title>
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0d1117; color: #c9d1d9; min-height: 100vh; }
.container { max-width: 1000px; margin: 0 auto; padding: 2rem 1rem; }
h1 { font-size: 1.8rem; margin-bottom: 0.5rem; color: #58a6ff; }
.subtitle { color: #8b949e; font-size: 0.9rem; margin-bottom: 1.5rem; }
.card { background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 1.5rem; margin-bottom: 1.5rem; }
.form-row { margin-bottom: 1rem; }
.form-row:last-child { margin-bottom: 0; }
label.block { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.4rem; color: #8b949e; text-transform: uppercase; letter-spacing: 0.05em; }
input[type="text"], input[type="file"] { width: 100%; padding: 0.6rem 0.8rem; background: #0d1117; border: 1px solid #30363d; border-radius: 6px; color: #c9d1d9; font-size: 0.95rem; }
input[type="text"]:focus { border-color: #58a6ff; outline: none; }
.or-divider { text-align: center; color: #8b949e; font-size: 0.85rem; margin: 0.8rem 0; }
.actions { display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: center; }
button { padding: 0.55rem 1.2rem; background: #238636; border: none; border-radius: 6px; color: #fff; font-size: 0.95rem; cursor: pointer; font-weight: 600; }
button:hover { background: #2ea043; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
label.svc { display: inline-flex; align-items: center; gap: 0.3rem; margin: 0.2rem 0.6rem 0.2rem 0; font-size: 0.9rem; cursor: pointer; white-space: nowrap; }
label.svc input { width: auto; accent-color: #58a6ff; }
label.svc input:disabled { opacity: 0.4; }
.origin-tab { display: inline-block; padding: 0.4rem 1rem; border: 1px solid #30363d; border-radius: 6px 6px 0 0; cursor: pointer; font-size: 0.85rem; font-weight: 600; color: #8b949e; background: #0d1117; margin-bottom: -1px; }
.origin-tab.active { background: #161b22; border-color: #58a6ff; border-bottom-color: #161b22; color: #58a6ff; }
.origin-tab:hover { color: #58a6ff; }
.services-box { border: 1px solid #30363d; border-radius: 0 6px 6px 6px; padding: 0.8rem; background: #0d1117; margin-top: 0.5rem; }
.services-box.www-only .svc[data-origin="3d"] { display: none; }
.services-box.origin-3d .svc[data-origin="www"] { display: none; }
label.opt { display: inline-flex; align-items: center; gap: 0.3rem; text-transform: none; letter-spacing: 0; color: #c9d1d9; font-size: 0.9rem; cursor: pointer; margin-right: 1rem; }
label.opt input { width: auto; }
#loading { display: none; text-align: center; padding: 2rem; color: #8b949e; font-size: 1.1rem; }
.spinner { display: inline-block; width: 24px; height: 24px; border: 3px solid #30363d; border-top-color: #58a6ff; border-radius: 50%; animation: spin 0.8s linear infinite; margin-right: 0.6rem; vertical-align: middle; }
@keyframes spin { to { transform: rotate(360deg); } }
.error-card { background: #3d1f1f; border: 1px solid #f85149; border-radius: 8px; padding: 1rem; margin-bottom: 1.5rem; color: #f85149; }
.meta { font-size: 0.9rem; color: #8b949e; margin-bottom: 1rem; }
.results { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 1rem; }
.result-card { background: #161b22; border: 1px solid #30363d; border-radius: 8px; overflow: hidden; transition: border-color 0.2s; }
.result-card:hover { border-color: #58a6ff; }
.result-card img { width: 100%; height: 180px; object-fit: contain; background: #0d1117; display: block; }
.result-info { padding: 0.6rem; font-size: 0.8rem; }
.result-match { font-weight: 600; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; }
.match-best { color: #3fb950; }
.match-additional { color: #58a6ff; }
.match-possible { color: #d29922; }
.match-other { color: #8b949e; }
.result-sim { font-size: 1rem; font-weight: 700; margin: 0.2rem 0; }
.result-source { color: #8b949e; }
.result-source a { color: #58a6ff; text-decoration: none; }
.result-source a:hover { text-decoration: underline; }
.result-type { display: inline-block; font-size: 0.7rem; padding: 0.1rem 0.4rem; border-radius: 4px; margin-top: 0.2rem; }
.type-safe { background: #1b3a1b; color: #3fb950; }
.type-ero { background: #3d1f1f; color: #d29922; }
.type-explicit { background: #3d1f1f; color: #f85149; }
.type-unrated { background: #1f1f3d; color: #8b949e; }
.result-dims { color: #8b949e; font-size: 0.75rem; margin-top: 0.2rem; }
.other-links { margin-top: 1.5rem; }
.other-links a { color: #8b949e; text-decoration: none; margin-right: 1rem; font-size: 0.85rem; }
.other-links a:hover { color: #58a6ff; }
.thumbnail-preview { margin-top: 1rem; text-align: center; }
.thumbnail-preview img { max-width: 100%; max-height: 200px; border-radius: 6px; border: 1px solid #30363d; }
</style>
</head>
<body>
<div class="container">
  <h1>🔍 IQDB Image Search</h1>
  <div class="subtitle">iqdb.org / 3d.iqdb.org</div>
  <div class="card">
    <div id="searchForm">
      <div class="form-row">
        <label class="block" for="url">Image URL</label>
        <input type="text" id="url" placeholder="https://example.com/image.jpg">
      </div>
      <div class="or-divider">— or —</div>
      <div class="form-row">
        <label class="block" for="file">Upload Image</label>
        <input type="file" id="file">
      </div>
      <div class="form-row">
        <label class="block">Sites to search</label>
        <div><span class="origin-tab active" data-origin="www">iqdb.org</span><span class="origin-tab" data-origin="3d">3d.iqdb.org</span></div>
        <div class="services-box www-only" id="servicesBox">${svcRows}</div>
      </div>
      <div class="form-row">
        <div class="actions">
          <button type="button" id="submitBtn">Search</button>
          <label class="opt"><input type="checkbox" id="ignoreColors"> Ignore colors</label>
          <label class="opt"><input type="checkbox" id="pickOtherResults"> More results</label>
        </div>
      </div>
    </div>
  </div>
  <div id="loading"><span class="spinner"></span> Searching...</div>
  <div id="results"></div>
</div>
<script>
const resultsDiv = document.getElementById('results')
const loadingDiv = document.getElementById('loading')
const submitBtn = document.getElementById('submitBtn')

document.querySelectorAll('.origin-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    const origin = tab.dataset.origin
    document.querySelectorAll('.origin-tab').forEach(t => t.classList.toggle('active', t.dataset.origin === origin))
    const box = document.getElementById('servicesBox')
    box.classList.toggle('www-only', origin === 'www')
    box.classList.toggle('origin-3d', origin === '3d')
  })
})

submitBtn.addEventListener('click', async (e) => {
  e.preventDefault()
  resultsDiv.innerHTML = ''
  loadingDiv.style.display = 'block'
  submitBtn.disabled = true

  const queueTimer = setTimeout(() => {
    loadingDiv.innerHTML = '<span class="spinner"></span> Waiting in queue...'
  }, 4000)

  const fd = new FormData()
  const file = document.getElementById('file').files[0]
  const url = document.getElementById('url').value.trim()
  if (file) fd.append('file', file)
  if (url) fd.append('url', url)
  const origin = document.querySelector('.origin-tab.active')?.dataset.origin || 'www'
  fd.append('origin', origin)
  // Only the visible origin's services: the other origin's checkboxes stay
  // checked while hidden and must not be sent along.
  document.querySelectorAll('#servicesBox .svc[data-origin="' + origin + '"] input:checked')
    .forEach(cb => fd.append('services', cb.value))
  fd.append('ignoreColors', document.getElementById('ignoreColors').checked ? '1' : '0')
  fd.append('pickOtherResults', document.getElementById('pickOtherResults').checked ? '1' : '0')

  try {
    const res = await fetch('/search', { method: 'POST', body: fd })
    clearTimeout(queueTimer)
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}))
      throw new Error(errData.error || 'Search request failed')
    }
    const data = await res.json()
    loadingDiv.style.display = 'none'
    submitBtn.disabled = false
    renderResults(data)
  } catch (err) {
    clearTimeout(queueTimer)
    loadingDiv.style.display = 'none'
    submitBtn.disabled = false
    resultsDiv.innerHTML = '<div class="error-card">' + escapeHtml(err.message || 'Connection failed') + '</div>'
  }
})

// Everything in the response ultimately comes from iqdb's HTML, so treat
// it as untrusted: escape text and only allow http(s) URLs into the DOM.
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]))
}
function safeUrl(value) {
  try {
    const u = new URL(String(value ?? ''))
    return (u.protocol === 'http:' || u.protocol === 'https:') ? escapeHtml(u.href) : '#'
  } catch { return '#' }
}

function renderResults(data) {
  const searched = Number(data.searched) || 0
  const timeSeconds = Number(data.timeSeconds) || 0
  let html = '<div class="meta">Searched ' + searched.toLocaleString() + ' images in ' + timeSeconds + 's</div>'

  if (data.thumbnailSrc) {
    html += '<div class="thumbnail-preview"><img src="' + safeUrl(data.thumbnailSrc) + '" alt="Your image"></div>'
  }

  const results = Array.isArray(data.results) ? data.results : []
  if (results.length === 0) {
    html += '<p style="color:#8b949e">No results found.</p>'
  } else {
    html += '<div class="results">'
    for (const r of results) {
      const match = ['best', 'additional', 'possible', 'other'].includes(r.match) ? r.match : 'other'
      const type = ['safe', 'ero', 'explicit', 'unrated'].includes(r.type) ? r.type : 'unrated'
      const thumbSrc = safeUrl(r.thumbnail?.fixedSrc || '')
      const src = (Array.isArray(r.sources) && r.sources[0]) || {}
      html += '<div class="result-card">'
      html += '<a href="' + safeUrl(src.fixedHref || '#') + '" target="_blank" rel="noopener"><img src="' + thumbSrc + '" alt="" loading="lazy"></a>'
      html += '<div class="result-info">'
      html += '<div class="result-match match-' + match + '">' + escapeHtml(match) + '</div>'
      html += '<div class="result-sim">' + (Number(r.similarity) || 0) + '%</div>'
      html += '<div class="result-source">' + escapeHtml(src.service || '') + '</div>'
      html += '<div><span class="result-type type-' + type + '">' + escapeHtml(type) + '</span></div>'
      if (r.width && r.height) html += '<div class="result-dims">' + (Number(r.width) || 0) + '×' + (Number(r.height) || 0) + '</div>'
      html += '</div></div>'
    }
    html += '</div>'
  }

  html += '<div class="other-links">Also search on: '
  const o = data.otherSearchHrefs || {}
  if (o.saucenao) html += '<a href="' + safeUrl(o.saucenao) + '" target="_blank" rel="noopener">SauceNao</a>'
  if (o.ascii2d) html += '<a href="' + safeUrl(o.ascii2d) + '" target="_blank" rel="noopener">ascii2d</a>'
  if (o.google) html += '<a href="' + safeUrl(o.google) + '" target="_blank" rel="noopener">Google</a>'
  if (o.tineye) html += '<a href="' + safeUrl(o.tineye) + '" target="_blank" rel="noopener">TinEye</a>'
  html += '</div>'

  resultsDiv.innerHTML = html
}
</script>
</body>
</html>`)
})

app.post('/search', upload.single('file'), async (req, res) => {
  const url = typeof req.body.url === 'string' ? req.body.url.trim() : ''
  const file = req.file

  if (!url && !file) {
    return res.status(400).json({ error: 'Provide an image URL or upload a file' })
  }
  if (url && file) {
    return res.status(400).json({ error: 'Provide either an image URL or an uploaded file, not both' })
  }
  if (url) {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return res.status(400).json({ error: 'Invalid image URL' })
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return res.status(400).json({ error: 'Image URL must start with http:// or https://' })
    }
  }
  if (file && !looksLikeImage(file)) {
    return res.status(400).json({ error: 'Uploaded file is not a supported image (JPEG, PNG, GIF, WebP or BMP)' })
  }

  const origin: 'www' | '3d' = req.body.origin === '3d' ? '3d' : 'www'
  const selected = ([] as string[]).concat(req.body.services || []).filter(Boolean)
  const allowed = services.filter(s => s.origin === origin).map(s => s.value as string)
  const invalid = selected.filter(s => !allowed.includes(s))
  if (invalid.length > 0) {
    return res.status(400).json({ error: 'Invalid service(s) for this origin: ' + invalid.join(', ') })
  }
  if (selected.length === 0) {
    return res.status(400).json({ error: 'Select at least one site to search' })
  }

  if (inFlight >= MAX_IN_FLIGHT) {
    return res.status(429).json({ error: 'Too many searches in progress, try again shortly' })
  }
  if (rateLimited(req.ip || 'unknown')) {
    return res.status(429).json({ error: 'Rate limit exceeded, try again later' })
  }

  inFlight++
  try {
    const ignoreColors = req.body.ignoreColors === '1'
    const pickOtherResults = req.body.pickOtherResults === '1'

    const website: any = { origin, services: selected }
    const opts: any = { website, ignoreColors, pickOtherResults }
    if (proxy) opts.proxy = proxy

    const input = url || file!.buffer
    const result = await search(input, opts)
    res.json(result)
  } catch (e: any) {
    // Details stay in the server log; clients get a generic message.
    console.error('Search error:', e)
    res.status(500).json({ error: 'Search failed' })
  } finally {
    inFlight--
  }
})

app.use((err: any, _req: any, res: any, _next: any) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File exceeds the 8 MB limit required by iqdb.org' : err.message })
  }
  console.error('Server error:', err)
  res.status(500).json({ error: 'Server error' })
})

app.listen(Number(port), host, () => {
  console.log('IQDB Search UI: http://' + host + ':' + port)
})
