# Contributing

Thank you for helping. Bug reports, ideas, documentation fixes and code are all welcome.

## Before you start

- **Found a bug or have an idea?** [Open an issue](https://github.com/Harshitjoc/Bookmark-Manager/issues/new/choose). For anything large, please discuss it first, so nobody spends a weekend on something that will not fit.
- **Security problem?** Do not open a public issue. See [SECURITY.md](SECURITY.md).

## Set up

You need Windows (or any system for the tests), [Node.js](https://nodejs.org/) 22 or newer, and Git.

```
git clone https://github.com/Harshitjoc/Bookmark-Manager.git
cd Bookmark-Manager
npm install
npm test
npm start
```

The tests do not need Electron to be running, and they cover the data layer, browser readers, link checker, duplicate
finder, the browser extension helper, the website, and the release workflows.

## Useful commands

| Command | What it does |
| --- | --- |
| `npm start` | Run the app |
| `npm test` | Run every test |
| `npm run lint` | Check every JavaScript file parses |
| `npm run selfcheck` | Boot the real app in a temporary folder and verify it |
| `npm run build:extension` | Rebuild `extension/dist` after changing `extension/src` |
| `npm run site:build` then `npm run site:validate` | Build and check the website in `site-dist/` |
| `npm run screenshots` | Capture real screenshots (sample data) for the website |
| `npm run dist` | Build the installer and portable zip into `dist/` |

## How the project is organized

```
src/main/          the app: storage, browser readers, library, duplicates, link health, scheduler
src/renderer/      the window (plain JavaScript, no framework, no build step)
src/native-host/   the helper the browser extension talks to
extension/         the browser extension (source in src/, built copies in dist/)
site/              the website (built by scripts/build-site.js)
scripts/           build, check and release tooling
test/              tests (Node's built-in test runner)
```

## Ground rules

- **Privacy comes first.** Do not add network access, analytics, accounts or telemetry. Anything that contacts the internet must be optional, documented on the privacy page, and tested.
- **Never change a user's browser data.** Browser files are only read.
- **Never delete user data automatically.** Removals and merges must be reversible.
- **Write a test** for what you change. The suite includes checks that fail if the window's security settings are loosened. If a test fails, fix the cause rather than the test.
- **Keep it plain.** The window uses no framework on purpose. Avoid adding dependencies, and explain any you must add.
- **Do not claim what is not tested.** Documentation and the website should say "tested" only for what was.

## Pull requests

1. Make a branch, make your change, and add tests.
2. Run `npm run lint` and `npm test`. If you touched the extension or the website, also rebuild and validate them.
3. Open a pull request and fill in the template. CI runs the same checks on Windows and Linux and builds the installer.

Releases are made by maintainers; see [docs/RELEASING.md](docs/RELEASING.md).

By contributing you agree that your contribution is licensed under the project's [MIT license](LICENSE).
