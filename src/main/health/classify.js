'use strict';
// Turns one raw check result into a status, and combines results over time so that a single
// failure never marks a link permanently broken.

const STATUSES = ['working', 'redirected', 'temporarily-unavailable', 'broken', 'domain-unavailable',
  'authentication-required', 'access-restricted', 'verification-required', 'unknown'];

const LABELS = {
  working: 'Working', redirected: 'Redirected', 'temporarily-unavailable': 'Temporarily unavailable', broken: 'Broken',
  'domain-unavailable': 'Domain unavailable', 'authentication-required': 'Sign-in required', 'access-restricted': 'Access restricted',
  'verification-required': 'Verification required', unknown: 'Unknown', unchecked: 'Not checked yet', verified: 'Checked by you',
};
// Results the site's bot protection or login can cause even for a healthy link. The user can confirm these by hand.
const NEEDS_CHECK = new Set(['verification-required', 'authentication-required', 'access-restricted']);

const CHALLENGE = /cf-chl|just a moment|checking your browser|captcha|are you a robot|attention required|challenge-platform|ddos protection|verify you are human|unusual traffic/i;
const CERT = /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO|UNABLE_TO_|SELF_SIGNED|HOSTNAME_MISMATCH)/;
const LOGIN = /(^|[/._-])(login|log-in|signin|sign-in|sso|auth|account\/login)([/._?-]|$)/i;

const looksLikeLogin = (u) => { try { const x = new URL(u); return LOGIN.test(x.pathname) || /^(login|accounts|auth|sso)\./i.test(x.hostname); } catch { return false; } };

function classifyError(err) {
  const c = err.code || '';
  const m = (status, reason, extra) => ({ status, reason, hard: null, ...extra });
  if (c === 'EBLOCKED') return m('unknown', 'Not checked: this is a private or local address. You can allow specific hosts in Settings.');
  if (c === 'EUNSUPPORTED') return m('unknown', 'Not checked: only web links (http and https) can be checked.');
  if (c === 'ENOTFOUND') return { status: 'domain-unavailable', hard: 'dns-failure', reason: 'The website\u2019s address could not be found (DNS lookup failed).' };
  if (c === 'EAI_AGAIN') return m('temporarily-unavailable', 'Could not look up the address. This looks like a network or DNS problem.');
  if (c === 'ECONNREFUSED') return m('temporarily-unavailable', 'The server refused the connection.');
  if (c === 'ETIMEDOUT') return m('temporarily-unavailable', 'The site did not answer in time.');
  if (c === 'ECONNRESET' || c === 'EPIPE' || /socket hang up/i.test(err.message || '')) return m('temporarily-unavailable', 'The connection was interrupted.');
  if (c === 'ENETUNREACH' || c === 'EHOSTUNREACH') return m('temporarily-unavailable', 'The server could not be reached from this computer.');
  if (CERT.test(c)) return m('unknown', `The site\u2019s security certificate could not be verified (${c}).`);
  return m('unknown', `Could not check this link (${c || err.message || 'unknown error'}).`);
}

/** One raw result to one observation: { status, reason, httpStatus, finalUrl, redirectKind, hard, retryAfterSec }. */
function classify(r, url) {
  if (r.error) return { httpStatus: null, finalUrl: null, redirectKind: null, retryAfterSec: null, ...classifyError(r.error) };
  const s = r.status;
  const finalUrl = r.finalUrl && r.finalUrl !== url ? r.finalUrl : null;
  const base = { httpStatus: s, finalUrl, redirectKind: null, hard: null, retryAfterSec: null };
  const out = (status, reason, extra) => ({ ...base, status, reason, ...extra });
  const challenged = (r.headers && r.headers['cf-mitigated'] === 'challenge') || CHALLENGE.test(r.snippet || '');

  if (r.tooManyRedirects) return out('unknown', 'The link redirects too many times.');
  if (r.badRedirect) return out('unknown', 'The link redirects to an invalid address.');
  if (s >= 200 && s < 300) {
    const chain = r.redirects || [];
    if (!chain.length) return out('working', `Opened normally (HTTP ${s}).`);
    if (looksLikeLogin(r.finalUrl) && !looksLikeLogin(url)) return out('authentication-required', 'The link redirects to a sign-in page.');
    const permanent = chain.every((h) => h.status === 301 || h.status === 308);
    // A deep link that now lands on the site's home page is a common sign the page was removed ("soft 404").
    try {
      const a = new URL(url); const b = new URL(r.finalUrl);
      const same = a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, '');
      if (same && a.pathname.replace(/\/+$/, '') !== '' && b.pathname.replace(/\/+$/, '') === '' && !b.search) {
        return out('redirected', 'Redirects to the site\u2019s home page. The original page may have been removed, so it is worth a look.', { redirectKind: permanent ? 'permanent' : 'temporary' });
      }
    } catch { /* fall through to the normal message */ }
    return out('redirected', `Now redirects to ${r.finalUrl}.`, { redirectKind: permanent ? 'permanent' : 'temporary' });
  }
  if (s >= 300 && s < 400) return out('unknown', `Redirect without a destination (HTTP ${s}).`);
  if (s === 401 || s === 407) return out('authentication-required', `The page needs you to sign in (HTTP ${s}).`);
  if (s === 403) return challenged
    ? out('verification-required', 'The site is asking for a human check (it looks like bot protection). Open it in your browser to confirm.')
    : out('access-restricted', 'The site refused the request (HTTP 403). It may only work when you are signed in or using a browser.');
  if (s === 404) return out('broken', 'Page not found (HTTP 404).', { hard: 'not-found' });
  if (s === 410) return out('broken', 'The page has been removed permanently (HTTP 410).', { hard: 'gone' });
  if (s === 451) return out('access-restricted', 'Unavailable for legal reasons (HTTP 451).');
  if (s === 999) return out('verification-required', 'The site blocks automated checks (HTTP 999). Open it in your browser to confirm.');
  if (s === 429) {
    const ra = parseInt(r.headers && r.headers['retry-after'], 10);
    return out('temporarily-unavailable', 'The site asked us to slow down (HTTP 429). It will be rechecked later.', { retryAfterSec: Number.isFinite(ra) ? ra : null });
  }
  if (s === 408) return out('temporarily-unavailable', 'The site timed out (HTTP 408).');
  if (s === 503 && challenged) return out('verification-required', 'The site is asking for a human check. Open it in your browser to confirm.');
  if (s >= 500) return out('temporarily-unavailable', `The site had a server error (HTTP ${s}). This is often temporary.`);
  return out('unknown', `Unexpected response (HTTP ${s}).`);
}

const MAX_HISTORY = 10;

/**
 * Combine the newest observation with what we knew. Not-found and DNS failures must be seen twice,
 * at least confirmGapHours apart, before a link is called broken. HTTP 410 is explicit and counts at once.
 */
function applyObservation(prev, url, obs, nowIso, cfg = {}) {
  const gapNeeded = cfg.confirmGapHours == null ? 12 : cfg.confirmGapHours;
  const p = prev && prev.url === url ? prev : null;
  let { status, reason } = obs;
  let strikes = 0; let firstHardAt = null; let hardKind = null; let softStreak = 0; let firstSoftAt = null;

  if (obs.hard === 'gone') {
    strikes = 1; firstHardAt = nowIso; hardKind = 'gone';
  } else if (obs.hard) {
    hardKind = obs.hard;
    if (p && p.hardKind === obs.hard && p.strikes >= 1) {
      firstHardAt = p.firstHardAt;
      const gapH = (Date.parse(nowIso) - Date.parse(p.firstHardAt)) / 3600000;
      if (gapH >= gapNeeded) {
        strikes = p.strikes + 1;
      } else {
        strikes = p.strikes;
        status = 'temporarily-unavailable';
        reason = `${obs.reason} Seen again, but too soon to be sure. It will be rechecked.`;
      }
    } else {
      strikes = 1; firstHardAt = nowIso;
      status = 'temporarily-unavailable';
      reason = `${obs.reason} This is the first time, so it is not marked broken yet. It will be rechecked.`;
    }
  } else if (status === 'temporarily-unavailable') {
    softStreak = ((p && p.softStreak) || 0) + 1;
    firstSoftAt = (p && p.firstSoftAt) || nowIso;
    if (softStreak >= 3) reason += ` Failing for ${softStreak} checks in a row, since ${firstSoftAt.slice(0, 10)}.`;
  }

  const history = [...((p && p.history) || []), { t: nowIso, s: status, h: obs.httpStatus }].slice(-MAX_HISTORY);
  return {
    url, status, reason, httpStatus: obs.httpStatus, finalUrl: obs.finalUrl, redirectKind: obs.redirectKind,
    checkedAt: nowIso, strikes, firstHardAt, hardKind, softStreak, firstSoftAt, history,
    ack: p && p.ack ? p.ack : null, // a manual confirmation stays until the status changes
  };
}

/** Hours until a link should be rechecked. Uncertain results come back sooner. */
function recheckAfterHours(rec, intervalHours, confirmGapHours = 12) {
  if (rec.status === 'temporarily-unavailable') return Math.min(intervalHours, rec.hardKind ? confirmGapHours : 6);
  return intervalHours;
}

module.exports = { NEEDS_CHECK, STATUSES, LABELS, classify, applyObservation, recheckAfterHours };
