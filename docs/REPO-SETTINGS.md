# Repository settings

These are settings on github.com that files in the repository cannot set. They make the project easier to find and safer to run.

## Description and website

- **Description:** `Free, open source bookmark manager for Windows. One local library for Chrome, Edge and Firefox bookmarks, with duplicate detection and link checking. No account.`
- **Website:** `https://harshitjoc.github.io/Bookmark-Manager/`

## Topics

`bookmark-manager` `bookmarks` `electron` `desktop-app` `windows` `local-first` `privacy` `chrome` `edge` `firefox` `link-checker` `duplicate-finder` `native-messaging` `browser-extension` `open-source`

## Social preview

Settings > General > Social preview > upload `site/assets/social-preview.png` (1280 x 640).

## Apply them from the command line

With the [GitHub CLI](https://cli.github.com/) signed in (`gh auth login`):

```
gh repo edit Harshitjoc/Bookmark-Manager \
  --description "Free, open source bookmark manager for Windows. One local library for Chrome, Edge and Firefox bookmarks, with duplicate detection and link checking. No account." \
  --homepage "https://harshitjoc.github.io/Bookmark-Manager/" \
  --add-topic bookmark-manager --add-topic bookmarks --add-topic electron --add-topic desktop-app \
  --add-topic windows --add-topic local-first --add-topic privacy --add-topic chrome --add-topic edge \
  --add-topic firefox --add-topic link-checker --add-topic duplicate-finder --add-topic native-messaging \
  --add-topic browser-extension --add-topic open-source
```

## GitHub Pages

Settings > Pages > **Source: GitHub Actions**. The site is published by `.github/workflows/pages.yml`.
For a custom domain, set it on the same screen. The workflow reads the site address from Pages automatically, so nothing else needs to change.

## Labels used by release notes

`.github/release.yml` groups generated release notes by these labels. Create the ones you do not have:
`enhancement`, `feature`, `bug`, `documentation`, `site`, `dependencies`, `ci`, `chore`, `skip-changelog`.

## Security features

Settings > Code security: turn on **private vulnerability reporting** (the SECURITY.md link depends on it), **Dependabot alerts**,
and secret scanning. Settings > Actions > General: keep workflow permissions on **Read repository contents** (the workflows request
extra permissions per job where they need them).

## Search engines

GitHub Pages serves `robots.txt` only from the root of a domain. A project page such as `owner.github.io/repo/` is not the root,
so crawlers ignore its `robots.txt`. The site is crawlable by default and lists its pages in `sitemap.xml`; submit the sitemap
address in Google Search Console and Bing Webmaster Tools to speed up discovery. A custom domain or a repository named `owner.github.io`
serves the file from the root.
