# CodeDependency — the people your code depends on

Every dependency you install is a trust relationship with a person — usually
one person. CodeDependency is a small static page: type a GitHub repo
(`owner/repo`) and it shows the humans behind that repo's dependencies — who
maintains each one, who published it last, and when.

## How it works

There is no server, no token, no login, no signup, and **no `.env` file**.
Everything runs in the visitor's browser, calling public registries that need
no authentication:

- The dependency list is read from `raw.githubusercontent.com`
  (`package.json` for JavaScript repos, `pyproject.toml` / `requirements.txt`
  for Python repos).
- Each npm package is looked up on `registry.npmjs.org` — maintainers list,
  last publish date, and who published the latest version.
- Each Python package is looked up on `pypi.org` — listed author and last
  release date.

The registry endpoint URLs are plain constants at the top of `app.js`. There
is nothing secret to hide: the registries are public, and the page only ever
asks them for public package data — the same requests a package manager makes
when you install. Nothing the visitor types leaves their browser except those
requests.

## Run it

No build step. Serve the folder with any static server and open `index.html`:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

To host it, drop the folder into Cloudflare Pages (or any static host).

## What it shows

Per dependency: maintainers (names), who published/released last and when,
and two flags — **“1 maintainer”** (exactly one account with publish rights)
and **“no release in 2+ years”**. The summary at the top counts the flags and
names the people holding it up: who is the sole maintainer of the most
packages in the list.

## Honest limits

- “One maintainer” means one account with publish rights. An account can
  hide a team behind a shared login, and several accounts can be one person
  plus two people who left years ago. Treat it as a prompt to look closer,
  not a verdict.
- A quiet package may be finished, not abandoned. A tiny utility with no
  release in two years is often done.
- For Python packages, PyPI does not publish a maintainer list, so the page
  shows the listed author (often blank, or a company name) and the last
  release date. The “who” is weaker for Python — that is PyPI's data, not a
  guess.
- Counts come from public registry data only. “Last published” is the last
  release on the registry, not the last commit.
- Private repos can't be read without a login, so the page says so plainly
  instead of failing silently.

## Similar tools

This job is not new. CLI tools do the same thing from a lockfile on your own
machine — [whoholdsup](https://pypi.org/project/whoholdsup/) (npm + PyPI,
single-maintainer and changed-hands flags),
[@genamed/busfactor](https://press-alert.com/news-updates/javascript-bus-factor-npm-maintainers/)
(npm, scanned 433 popular repos), and Socket's
[dependency-maintainers](https://socket.dev/npm/package/dependency-maintainers).
The difference here is the shape: a web page instead of a CLI, a repo name
instead of a lockfile, and a human story instead of a security audit.
