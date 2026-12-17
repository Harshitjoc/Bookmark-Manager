# Browser extension (Phase 8)

Adds a "Save to Bookmark Manager" button to Chrome, Edge, Brave and Firefox, and makes bookmark changes show up in
the app within seconds instead of on the next scheduled scan. It works only with the desktop app on the same computer.

## How it works
```
browser extension  --native messaging-->  helper (host.js)  --small files-->  app inbox folder  -->  library
 (popup + hint)       stdin/stdout only       no network port      atomic writes      re-validated by the app
```
- **Save:** the popup sends the page you chose (address, title, optional tags) to the helper, which queues it as a file.
  If the app is closed it waits there and appears when the app opens.
- **Sync hint:** when you add, move, edit or delete a bookmark, the extension sends a message containing no bookmark
  data. The app waits a few seconds for the browser to write its file, then rescans (at most every 20 seconds).
  The app does the reading itself, exactly as it always has.
- No localhost server, no open port, no network access anywhere in the extension or the helper.

## Setting it up (Settings > Browser extension)
One click on **Set up browser extension**:
1. copies the extension to a permanent folder (it survives app updates),
2. writes the helper and registers it for Chrome, Edge, Brave and Firefox under your user account (no administrator rights),
3. starts the helper the way a browser would and checks that it answers.

Then one step is left for you, because **no browser lets a program install an extension silently** (this is a browser
rule, not a limitation of this app): open the browser's extensions page (the app does this for you), turn on Developer
mode, choose **Load unpacked**, and paste the folder path (already copied to your clipboard).

Firefox keeps unsigned add-ons only until it restarts. For a permanent install the add-on must be signed by Mozilla
(`npx web-ext sign`, which needs a free AMO account).

## Making it a true one-click install
Publish the extension, then record the result in `extension/store.json`:
- Chrome Web Store: upload a zip of `extension/dist/chromium`. Add the listing URL as `chrome`, and the ID the store
  assigns under `ids.chrome` (the helper only trusts IDs listed there plus its own built-in one).
- Edge Add-ons: same, with `edge` and `ids.edge`.
- Firefox Add-ons: `npx web-ext build/sign` on `extension/dist/firefox`; add the listing URL as `firefox`.
After that, setup shows a store button and the Developer-mode steps are no longer needed.
Rebuild after changing anything in `extension/src` with `npm run build:extension` (a test fails if the committed build is stale).

## Security model
- **Permissions:** `nativeMessaging`, `bookmarks` (to notice changes) and `activeTab` (to read the page you click
  the button on). No access to websites, no content scripts, no remote code, nothing exposed to web pages. Tests fail if any of that changes.
- **Who may talk to the helper:** the registration names exactly one extension (Chromium: `allowed_origins`; Firefox:
  `allowed_extensions`), no wildcards. The helper checks the caller again itself and refuses everyone else.
- **What the helper accepts:** only `ping`, `save` (http/https addresses only) and `syncHint`; messages over 64 KB
  are refused; the inbox holds at most 500 files; hints are coalesced.
- **The app trusts nothing in the inbox:** every file is validated again, oversize or malformed files are discarded,
  and files are deleted only after the data is safely stored.
- Registration uses `reg.exe` with an argument list (no shell), under `HKCU` only.

## What is and is not verified
- Registry locations, manifest fields, message framing and limits for Chrome, Edge and Firefox were checked against their
  official documentation. **Brave's registry location is not verified** (Edge also falls back to Chrome's, and Brave may too).
- The helper, inbox, setup logic and extension code are covered by tests that run the real helper process and the real
  extension scripts against a fake browser API (see `test/host.test.js`, `test/e2e-extension.test.js`, `test/extension.test.js`).
- **Not verified here:** loading the extension in a real browser, and starting the helper through the Windows launcher.
  `npm run selfcheck` tests the launcher on your machine ("a browser-style launch of the browser helper works").
- Firefox's `data_collection_permissions` manifest key follows Mozilla's 2025 requirement for new add-ons; run
  `npx web-ext lint` on `extension/dist/firefox` to confirm it for your version.
