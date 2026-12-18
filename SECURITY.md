# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately, not in a public issue. Use GitHub's private reporting:
[Report a vulnerability](https://github.com/Harshitjoc/Bookmark-Manager/security/advisories/new).

Include what you found, how to reproduce it, and what you think the impact is. You will get an acknowledgement, and
a fix or an explanation, as soon as a maintainer can manage. This is a volunteer project, so there is no guaranteed
response time and no bug bounty.

## What is in scope

Anything that could harm a user of the app, in particular:

- the app's window gaining access it should not have (the test `test/security.static.test.js` guards this),
- the browser extension's helper accepting messages from something other than the one extension it trusts,
- link checks being made to reach private or local network addresses,
- a malformed bookmark file, backup, import file or release asset causing code to run,
- the release pipeline publishing something that was not built from the tagged source.

## Supported versions

Only the latest release is supported. Fixes are released as a new version.

## What the app does and does not do

It stores everything on the user's computer, reads browsers' bookmark files without changing them, and uses the internet
only to check bookmarked links and to look for updates. The details are on the website's privacy page and in
`docs/EXTENSION.md`. The installer is not code-signed yet, which is why each release publishes a `SHA256SUMS.txt`.
