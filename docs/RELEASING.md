# Releasing

Releases are built and published by GitHub Actions from a Git tag. Nobody builds or uploads installers by hand.

## One-time setup (do this before the first release)

1. **Point the project at your repository.** The files ship with a placeholder repository name.
   ```
   npm run set-repo -- <owner>/<repo>
   ```
   (or just `npm run set-repo` if `git remote origin` is already set). Commit the result. CI builds and the website
   do not depend on this, but the README badges and links do.
2. **Enable GitHub Pages.** Settings > Pages > Source: **GitHub Actions**. The website workflow cannot deploy until this is set.
3. **Commit a lock file.** Run `npm install` once and commit `package-lock.json`. Workflows then use `npm ci` and cache dependencies.
4. **Choose the app id before the first public release.** `build.appId` in `package.json` is `com.example.bookmarkmanager`.
   Changing it after users have installed the app would make Windows treat later versions as a different app. Pick a final value now.
5. **Check the license.** The project ships under the MIT license with "Bookmark Manager contributors" as the holder.
   Change `LICENSE` and `package.json` if you want something else.
6. **Optional: capture screenshots** with `npm run screenshots` on a Windows machine and commit `site/assets/screenshots/`.
   The website shows them automatically, and shows none if the files are missing.
7. **Optional: apply the repository settings** in [REPO-SETTINGS.md](REPO-SETTINGS.md).

## Making a release

1. Decide the version using semantic versioning: `1.4.0` for a normal release, `1.5.0-beta.1` for a pre-release.
2. Set `"version"` in `package.json` to it, and commit that to the default branch (through a pull request if you use them).
3. Wait for CI on that commit to go green.
4. Tag the commit and push the tag. The tag must be `v` plus exactly the `package.json` version:
   ```
   git tag v1.4.0
   git push origin v1.4.0
   ```

That starts the **Release** workflow. It:

| Job | What it does |
| --- | --- |
| verify | Refuses the release unless the tag equals `v<package.json version>`, the tagged commit is on the default branch, and no release for that tag exists. |
| checks | Runs the full CI test suite on Windows and Linux, plus lint, the extension build check, and the website build. |
| build | Builds the Windows installer and portable zip on a Windows runner, then checks every expected file exists and that `latest.yml` names the installer. |
| publish | Creates a **draft** release, uploads every file plus `SHA256SUMS.txt`, confirms the draft holds exactly the expected files, and only then makes it public. Then it refreshes the website. |

If any job fails, **nothing is published**. If publishing fails after the draft was created, the unfinished draft is deleted.
Pre-releases (a hyphen in the version) are marked as pre-releases and are never offered as the stable download.

### What a release contains

| File | Purpose |
| --- | --- |
| `BookmarkManager-Setup-<version>-x64.exe` | The installer (recommended) |
| `BookmarkManager-<version>-win-x64-portable.zip` | Portable version, no installer |
| `SHA256SUMS.txt` | Checksums for every file, so users can verify downloads |
| `latest.yml`, `*.blockmap` | Used by the app's automatic updates |

The names come from `build` in `package.json`, and `scripts/lib/artifacts.js` is the single definition that the build check,
the website, and the tests all use.

### Dry run

Actions > Release > **Run workflow** builds and checks everything on any branch but publishes nothing. Use it before tagging.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| verify fails: "tag ... does not match package.json" | The tag and `version` differ. Fix `package.json`, merge it, and tag again. If the bad tag is already pushed: `git push --delete origin vX.Y.Z` and `git tag -d vX.Y.Z`. |
| verify fails: "not on the main branch" | You tagged a commit that is not merged. Merge it first, then tag the merged commit. |
| verify fails: "release already exists" | Releases are never overwritten. Use a new version number. |
| checks fail on Windows only | A test depends on something that differs on Windows. The log shows which. Fix the test or the code; do not skip it. |
| build fails: "Missing: BookmarkManager-Setup-..." | electron-builder named a file differently from `build.nsis.artifactName` / `build.win.artifactName` in `package.json`. The step prints the files that exist. |
| build fails downloading Electron | A network hiccup. Re-run the failed jobs. |
| publish fails on `gh release create` | Check the workflow has `contents: write` on the publish job (it does by default) and that the tag exists. Re-run; the unfinished draft was removed. |
| Release is public but the website still shows the old version | The website workflow starts automatically. If it did not, run Actions > Website > Run workflow. Check Pages is set to GitHub Actions. |
| Automatic updates do nothing | The installed app needs `latest.yml` and the installer in a published (not draft) release, and `electron-updater` in `dependencies`. Updates are offered only by the installed app, not the portable zip or a source checkout. |
| Windows SmartScreen warns about the installer | The installer is not code-signed. See below. |

## Pulling back a bad release

Do not edit or replace files in a published release; people may have downloaded them. Instead:

1. Mark the release as a pre-release or delete it (Releases > Edit), and say why in the next release's notes.
2. Fix the problem and publish a **new** version.

## Code signing (not set up)

Unsigned installers trigger SmartScreen warnings. Signing needs a certificate or a signing service, which are credentials
this repository does not have. When you have one, add it as a repository secret, pass it to the **build** job only, follow
electron-builder's code-signing documentation for the exact settings, and update `scripts/lint-workflows.py` (which
currently forbids any `secrets.` reference) so the change is reviewed deliberately.

## Recommended repository protections

- Protect the default branch: require pull requests and require the **CI** checks to pass.
- Protect tags matching `v*` (Settings > Rules > Rulesets) so only maintainers can create release tags.
- Leave Actions' default workflow permissions on read-only. Each workflow asks for what it needs.
- Dependabot is configured to keep GitHub Actions and npm packages current. For stronger supply-chain protection,
  pin the actions in `.github/workflows` to full commit SHAs (for example with `npx pin-github-action`); they are pinned to
  major version tags today because commit SHAs could not be looked up when they were written.
