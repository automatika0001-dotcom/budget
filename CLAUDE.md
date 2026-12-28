# Working rules for this repo

- Never wait or sleep for deploys, builds or CI runs to finish (no sleep loops, no polling of GitHub Actions or Pages) unless the user explicitly asks. Push and report.
- Never use the em dash character in any text, code comments or UI.
- ALWAYS ask before using any browser tool (built-in browser, Chrome, computer use), even just to open or read a page, and wait for an explicit yes every time. An earlier yes does not carry over to a later task or session.
- Version (js/version.js) is a.b.c, for example 1.19.22. Bump it with every pushed change:
  - a: massive update with extreme overhauls. Almost never.
  - b: a feature added, a larger change, or a bunch of smaller updates shipped as one package (reset c to 0).
  - c: fixes and tweaks. Example: adding the liquid sim was a b bump, tweaks to it are c bumps.
- There are two apps from this one code: the private one (root) and the public one (public/, worker-public/, android-public/; `PUB` in js/app.js). Every update goes to BOTH unless the user says otherwise or it only makes sense for one (investments, find my phone, own bank keys, owner mode: private only; subscription, legal: public only). js/ and css/ are shared; server changes must be made in worker/ and worker-public/, Android changes in android/ and android-public/, index.html and sw.js in both.
- Never write the public app's access code anywhere (code, commits, tests, docs). Only its hash is in public/config.js and worker-public/worker.js.
- Log every feature, change and fix in CHANGELOG.md with each push, and check it before redoing something.
