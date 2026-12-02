/* CodeDependency — the people your code depends on.
 *
 * No server, no token, no login, no .env. Everything below calls public,
 * unauthenticated registries straight from the visitor's browser:
 *   - raw.githubusercontent.com  (dependency manifests, no auth)
 *   - registry.npmjs.org         (npm maintainers + publish history, CORS *)
 *   - pypi.org                   (Python author + release dates, CORS *)
 * The endpoint URLs are plain constants — there is nothing secret to hide.
 */

const RAW_BASE = 'https://raw.githubusercontent.com';
const NPM_REGISTRY = 'https://registry.npmjs.org';
const PYPI_API = 'https://pypi.org/pypi';

const TWO_YEARS_MS = 2 * 365.25 * 24 * 60 * 60 * 1000;
const CONCURRENCY = 4;

const $ = (sel) => document.querySelector(sel);
const form = $('#lookup');
const input = $('#repo');
const goBtn = $('#go');
const statusEl = $('#status');
const errorEl = $('#error');
const resultsEl = $('#results');
const summaryEl = $('#summary');
const depsEl = $('#deps');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function setStatus(msg) { statusEl.textContent = msg; }
function showError(msg) {
  errorEl.hidden = false;
  errorEl.textContent = msg;
  resultsEl.hidden = true;
}
function clearError() { errorEl.hidden = true; errorEl.textContent = ''; }

function timeAgo(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const diff = Date.now() - d.getTime();
  const days = Math.floor(diff / 86400000);
  if (days < 1) return 'today';
  if (days < 30) return days + (days === 1 ? ' day ago' : ' days ago');
  const months = Math.floor(days / 30.44);
  if (months < 12) return months + (months === 1 ? ' month ago' : ' months ago');
  const years = Math.floor(months / 12);
  return years + (years === 1 ? ' year ago' : ' years ago');
}

function fmtDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/* ---------- repo input ---------- */

function parseRepo(value) {
  let v = value.trim().replace(/\/+$/, '');
  v = v.replace(/^https?:\/\/(www\.)?github\.com\//i, '');
  v = v.replace(/\.git$/i, '');
  const parts = v.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  if (!/^[\w.-]+$/.test(parts[0]) || !/^[\w.-]+$/.test(parts[1])) return null;
  return { owner: parts[0], repo: parts[1] };
}

/* ---------- manifest fetching ---------- */

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  return res.text();
}

async function fetchManifest(owner, repo, file) {
  for (const branch of ['main', 'master']) {
    try {
      const text = await fetchText(`${RAW_BASE}/${owner}/${repo}/${branch}/${file}`);
      if (text !== null) return { text, branch };
    } catch {
      /* network error — fall through to the next branch, then give up */
    }
  }
  return null;
}

/* ---------- manifest parsing ---------- */

function parsePackageJson(text) {
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  const deps = [];
  for (const [name, range] of Object.entries(data.dependencies || {})) {
    deps.push({ name, range: String(range), dev: false });
  }
  for (const [name, range] of Object.entries(data.devDependencies || {})) {
    deps.push({ name, range: String(range), dev: true });
  }
  return deps;
}

function parsePyproject(text) {
  const deps = [];
  const lines = text.split('\n');
  let section = '';
  let inDepsArray = false;
  let inPoetryDeps = false;
  for (const raw of lines) {
    const line = raw.trim();
    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      inDepsArray = false;
      inPoetryDeps = section === 'tool.poetry.dependencies';
      continue;
    }
    if (section === 'project' && /^dependencies\s*=/.test(line)) {
      inDepsArray = true;
      // fall through: the array may start on this line
    }
    if (inDepsArray) {
      for (const m of line.matchAll(/"([^"]+)"|'([^']+)'/g)) {
        const spec = m[1] ?? m[2];
        const name = spec.split(/[\s\[<>=!~;]/)[0].trim();
        if (name) deps.push({ name, range: spec, dev: false });
      }
      if (line.includes(']')) inDepsArray = false;
      continue;
    }
    if (inPoetryDeps) {
      const m = line.match(/^["']?([A-Za-z0-9_.-]+)["']?\s*=/);
      if (m && m[1].toLowerCase() !== 'python') {
        deps.push({ name: m[1], range: line, dev: false });
      }
    }
  }
  return deps;
}

function parseRequirements(text) {
  const deps = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('-')) continue; // skip -r includes, options
    const spec = line.split(';')[0].split(/\s+/)[0];
    const name = spec.split(/[\[<>=!~]/)[0].trim();
    if (name && /^[A-Za-z0-9_.-]+$/.test(name)) deps.push({ name, range: spec, dev: false });
  }
  return deps;
}

/* ---------- registry lookups ---------- */

async function lookupNpm(name) {
  const res = await fetch(`${NPM_REGISTRY}/${encodeURIComponent(name)}`);
  if (res.status === 404) return { status: 'not-found' };
  if (!res.ok) throw new Error('npm registry returned ' + res.status);
  const doc = await res.json();
  const maintainers = (doc.maintainers || []).map((m) => m.name).filter(Boolean);
  const latest = doc['dist-tags'] && doc['dist-tags'].latest;
  const lastVersion = latest && doc.versions && doc.versions[latest];
  const lastPublisher = lastVersion && lastVersion._npmUser
    ? { name: lastVersion._npmUser.name, trusted: !!lastVersion._npmUser.trustedPublisher }
    : null;
  return {
    status: 'ok',
    maintainers,
    modified: doc.time && doc.time.modified,
    latest,
    lastPublisher,
    url: `https://www.npmjs.com/package/${encodeURIComponent(name)}`,
  };
}

function normalizePypiName(name) {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

async function lookupPypi(name) {
  const norm = normalizePypiName(name);
  const res = await fetch(`${PYPI_API}/${encodeURIComponent(norm)}/json`);
  if (res.status === 404) return { status: 'not-found' };
  if (!res.ok) throw new Error('PyPI returned ' + res.status);
  const doc = await res.json();
  const info = doc.info || {};
  // author/maintainer are often null on PyPI; author_email sometimes holds "Name <mail>".
  let author = info.author || info.maintainer || null;
  if (!author && info.author_email) {
    const m = info.author_email.match(/^([^<]+)</);
    if (m && m[1].trim()) author = m[1].trim();
  }
  const version = info.version;
  const files = version && doc.releases && doc.releases[version];
  const lastUpload = files && files.length ? files[files.length - 1].upload_time : null;
  return {
    status: 'ok',
    author: author || null,
    modified: lastUpload || null,
    latest: version || null,
    url: `https://pypi.org/project/${encodeURIComponent(norm)}/`,
  };
}

/* ---------- concurrency-limited runner ---------- */

async function runPool(items, worker) {
  const out = new Array(items.length);
  let next = 0;
  async function runOne() {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await worker(items[i], i); } catch (e) { out[i] = { error: e }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, runOne));
  return out;
}

/* ---------- rendering ---------- */

function personName(p) {
  if (!p) return null;
  if (typeof p === 'string') return p;
  return p.name || null;
}

function renderSummary(groups) {
  const all = groups.flatMap((g) => g.deps);
  const found = all.filter((d) => d.info && d.info.status === 'ok');
  const single = found.filter((d) => d.ecosystem === 'npm' && d.info.maintainers.length === 1);
  const stale = found.filter((d) => d.info.modified && (Date.now() - new Date(d.info.modified).getTime()) > TWO_YEARS_MS);

  // Who is sole maintainer of the most packages? (npm only — PyPI publishes no maintainer list.)
  const soleCounts = new Map();
  for (const d of single) {
    const name = d.info.maintainers[0];
    soleCounts.set(name, (soleCounts.get(name) || 0) + 1);
  }
  const topPeople = [...soleCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);

  let html = '<div class="summary">';
  html += stat(all.length, 'dependencies');
  html += stat(single.length, 'with a single maintainer');
  html += stat(stale.length, 'no release in 2+ years');
  html += '</div>';

  if (topPeople.length) {
    html += '<div class="people"><h3>The people holding it up</h3>'
      + '<p>Each of these is the only person with publish rights for this many packages in the list above:</p><ol>';
    for (const [name, count] of topPeople) {
      html += `<li><strong>${esc(name)}</strong> — sole maintainer of ${count} package${count === 1 ? '' : 's'}</li>`;
    }
    html += '</ol></div>';
  } else {
    html += '<div class="people"><h3>The people holding it up</h3>'
      + '<p>No single-maintainer packages found here — or the Python packages in this repo don\'t publish a maintainer list, so they can\'t be counted.</p></div>';
  }
  summaryEl.innerHTML = html;

  function stat(num, label) {
    return `<div class="stat"><div class="num">${num}</div><div class="lbl">${esc(label)}</div></div>`;
  }
}

function renderDeps(groups) {
  let html = '';
  for (const g of groups) {
    html += `<div class="ecosystem"><h2>${g.ecosystem === 'npm' ? 'JavaScript (npm)' : 'Python (PyPI)'} — ${g.deps.length} ${g.deps.length === 1 ? 'dependency' : 'dependencies'} <span style="color:var(--muted);font-size:16px">from ${esc(g.sourceFile)}</span></h2>`;
    for (const d of g.deps) {
      html += renderDep(d);
    }
    html += '</div>';
  }
  depsEl.innerHTML = html;
}

function renderDep(d) {
  const info = d.info;
  let html = `<article class="dep"><div class="head"><span class="name">${esc(d.name)}</span>`
    + `<span class="tag">${d.ecosystem}</span>`
    + (d.dev ? '<span class="tag dev">dev</span>' : '')
    + '</div>';

  if (!info || info.error) {
    html += '<p class="missing-note">Couldn\'t reach the registry for this one — try again in a moment.</p></article>';
    return html;
  }
  if (info.status === 'not-found') {
    html += `<p class="missing-note">Not found on ${d.ecosystem === 'npm' ? 'npm' : 'PyPI'} — the name may be misspelled in the manifest, or the package was removed.</p></article>`;
    return html;
  }

  if (d.ecosystem === 'npm') {
    const who = info.maintainers.length
      ? info.maintainers.map(esc).join(', ')
      : 'no maintainers listed';
    html += `<p class="who">Maintained by ${who}.</p>`;
    const when = info.modified ? `${fmtDate(info.modified)} (${timeAgo(info.modified)})` : 'date unknown';
    const pub = info.lastPublisher
      ? `Last published ${when} by <strong>${esc(info.lastPublisher.name)}</strong>${info.lastPublisher.trusted ? ' (via trusted publisher — an automated release)' : ''}`
      : `Last published ${when}.`;
    html += `<p class="when">${pub} Latest version: ${esc(info.latest || '?')}.</p>`;
    html += `<p class="when"><a href="${esc(info.url)}" target="_blank" rel="noopener">View on npm</a></p>`;
    html += flags(info, info.maintainers.length === 1);
  } else {
    const who = info.author ? `Listed author: <strong>${esc(info.author)}</strong>.` : 'No author listed on PyPI.';
    html += `<p class="who">${who}</p>`;
    const when = info.modified ? `${fmtDate(info.modified)} (${timeAgo(info.modified)})` : 'date unknown';
    html += `<p class="when">Last release ${when}. Latest version: ${esc(info.latest || '?')}.</p>`;
    html += `<p class="when"><a href="${esc(info.url)}" target="_blank" rel="noopener">View on PyPI</a></p>`;
    html += flags(info, false);
  }
  html += '</article>';
  return html;

  function flags(inf, isSingle) {
    const out = ['<div class="flags">'];
    if (isSingle) out.push('<span class="flag">1 maintainer</span>');
    if (inf.modified && (Date.now() - new Date(inf.modified).getTime()) > TWO_YEARS_MS) {
      out.push('<span class="flag stale">no release in 2+ years</span>');
    }
    if (out.length === 1) out.push('<span class="flag missing">no flags</span>');
    out.push('</div>');
    return out.join('');
  }
}

/* ---------- main flow ---------- */

async function checkRepo(owner, repo) {
  setStatus(`Reading ${owner}/${repo}…`);
  const manifests = [];
  const npmManifest = await fetchManifest(owner, repo, 'package.json');
  if (npmManifest) {
    const deps = parsePackageJson(npmManifest.text);
    if (deps && deps.length) manifests.push({ ecosystem: 'npm', sourceFile: `package.json (${npmManifest.branch})`, deps });
  }
  const pyproject = await fetchManifest(owner, repo, 'pyproject.toml');
  if (pyproject) {
    const deps = parsePyproject(pyproject.text);
    if (deps.length) manifests.push({ ecosystem: 'python', sourceFile: `pyproject.toml (${pyproject.branch})`, deps });
  }
  if (!manifests.some((m) => m.ecosystem === 'python')) {
    const reqs = await fetchManifest(owner, repo, 'requirements.txt');
    if (reqs) {
      const deps = parseRequirements(reqs.text);
      if (deps.length) manifests.push({ ecosystem: 'python', sourceFile: `requirements.txt (${reqs.branch})`, deps });
    }
  }
  if (!manifests.length) {
    throw new Error(`Couldn't find a package.json, pyproject.toml or requirements.txt in ${owner}/${repo}. Check the name — or the repo may be private, and private repos can't be read without a login.`);
  }

  const total = manifests.reduce((n, m) => n + m.deps.length, 0);
  let done = 0;
  for (const group of manifests) {
    setStatus(`Checking ${total} ${total === 1 ? 'dependency' : 'dependencies'} on the public registries… (${done}/${total})`);
    const results = await runPool(group.deps, async (dep) => {
      const info = dep && group.ecosystem === 'npm'
        ? await lookupNpm(dep.name)
        : await lookupPypi(dep.name);
      done++;
      setStatus(`Checking ${total} ${total === 1 ? 'dependency' : 'dependencies'} on the public registries… (${done}/${total})`);
      return { ...dep, ecosystem: group.ecosystem, info };
    });
    group.deps = results;
  }
  setStatus('');
  return manifests;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const parsed = parseRepo(input.value);
  if (!parsed) {
    showError('That doesn\'t look like a GitHub repo. Try owner/repo — for example, d-sanoj/sine-portfolio.');
    return;
  }
  clearError();
  resultsEl.hidden = true;
  goBtn.disabled = true;
  try {
    const groups = await checkRepo(parsed.owner, parsed.repo);
    renderSummary(groups);
    renderDeps(groups);
    resultsEl.hidden = false;
  } catch (err) {
    showError(err && err.message ? err.message : 'Something went wrong while reading that repo. Check the name and try again.');
  } finally {
    goBtn.disabled = false;
  }
});

document.querySelectorAll('.example').forEach((btn) => {
  btn.addEventListener('click', () => {
    input.value = btn.dataset.repo;
    form.requestSubmit();
  });
});

// Deep link: ?repo=owner/name runs the check on load, so a report is shareable.
const params = new URLSearchParams(location.search);
const linkedRepo = params.get('repo');
if (linkedRepo) {
  input.value = linkedRepo;
  form.requestSubmit();
}
