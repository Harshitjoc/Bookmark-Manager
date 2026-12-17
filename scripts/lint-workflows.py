#!/usr/bin/env python3
"""Lints the GitHub Actions workflows against this project's release and security rules.
Prints a JSON list of problems. Exit code 3 means PyYAML is not installed (the check is skipped, not failed)."""
import glob, json, os, re, sys

try:
    import yaml
except ImportError:
    sys.exit(3)

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
wf_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, '.github', 'workflows')
problems = []


def bad(f, msg):
    problems.append(f'{os.path.basename(f)}: {msg}')


def triggers(d):
    return d.get('on', d.get(True, {})) or {}  # YAML 1.1 reads the key "on" as the boolean True


def steps_of(job):
    return job.get('steps', []) or []


def glob_to_re(pat):
    """GitHub's tag filter syntax: * any characters except /, + one or more of the previous item, [..] a class."""
    out, i = '^', 0
    while i < len(pat):
        c = pat[i]
        if c == '[':
            j = pat.index(']', i)
            out += pat[i:j + 1]; i = j
        elif c == '*': out += '[^/]*'
        elif c == '+': out += '+'
        elif c == '.': out += r'\.'
        else: out += re.escape(c)
        i += 1
    return re.compile(out + '$')


pkg = json.load(open(os.path.join(ROOT, 'package.json')))
scripts = pkg.get('scripts', {})
files = sorted(glob.glob(os.path.join(wf_dir, '*.yml')))
loaded = {f: yaml.safe_load(open(f)) for f in files}

for f, d in loaded.items():
    t = triggers(d)
    jobs = d.get('jobs', {})
    text = open(f).read()

    if 'pull_request_target' in t: bad(f, 'pull_request_target runs untrusted code with write access')
    if 'permissions' not in d: bad(f, 'no top-level permissions (least privilege)')
    elif d['permissions'] != {'contents': 'read'}: bad(f, f'top-level permissions should be only contents: read, got {d["permissions"]}')
    if 'concurrency' not in d: bad(f, 'no concurrency control')
    if re.search(r'secrets\.', text): bad(f, 'references secrets; none are needed, and any new one must be reviewed')

    for name, job in jobs.items():
        if 'uses' not in job and 'timeout-minutes' not in job: bad(f, f'job {name} has no timeout-minutes')
        perms = job.get('permissions', {}) or {}
        for k, v in perms.items():
            if v == 'write' and not (
                (os.path.basename(f) == 'release.yml' and name == 'publish' and k in ('contents', 'actions')) or
                (os.path.basename(f) == 'pages.yml' and name == 'deploy' and k in ('pages', 'id-token'))):
                bad(f, f'job {name} has {k}: write, which is not on this project\'s allow-list')
        for i, s in enumerate(steps_of(job)):
            run = s.get('run')
            if run is not None and '${{' in run:
                bad(f, f'job {name} step {i + 1}: ${{{{ }}}} inside run: (script injection risk). Pass it through env: instead')
            u = s.get('uses')
            if u and not u.startswith('./'):
                if not re.fullmatch(r'[\w.-]+/[\w./-]+@(v\d+(\.\d+){0,2}|[0-9a-f]{40})', u):
                    bad(f, f'action {u} must be pinned to a version tag or a full commit SHA')
            if u and u.startswith('actions/upload-artifact') and (s.get('with', {}) or {}).get('if-no-files-found') != 'error':
                bad(f, f'job {name}: upload-artifact must set if-no-files-found: error so an empty build fails')
        for u in [s.get('uses') for s in steps_of(job)] + [job.get('uses')]:
            if u and re.search(r'@(main|master|latest|HEAD)$', u): bad(f, f'{u} follows a moving branch')

    # every npm script and node script the workflow calls must exist
    for m in re.finditer(r'npm run ([\w:-]+)', text):
        if m.group(1) not in scripts: bad(f, f'runs "npm run {m.group(1)}" which package.json does not define')
    for m in re.finditer(r'node (scripts/[\w./-]+\.js)', text):
        if not os.path.exists(os.path.join(ROOT, m.group(1))): bad(f, f'runs {m.group(1)} which does not exist')
    for m in re.finditer(r'gh workflow run ([\w.-]+\.yml)', text):
        target = os.path.join(wf_dir, m.group(1))
        if m.group(1) not in [os.path.basename(x) for x in files]: bad(f, f'starts {m.group(1)}, which does not exist')
        elif 'workflow_dispatch' not in triggers(loaded[target]): bad(f, f'starts {m.group(1)}, which has no workflow_dispatch trigger')

base = lambda n: os.path.join(wf_dir, n)
ci, rel, pages = loaded.get(base('ci.yml')), loaded.get(base('release.yml')), loaded.get(base('pages.yml'))

if ci:
    t = triggers(ci)
    if 'pull_request' not in t: bad('ci.yml', 'does not run on pull requests')
    if 'workflow_call' not in t: bad('ci.yml', 'is not reusable (release.yml calls it)')
    if 'ubuntu-latest' not in str(ci['jobs']['test']['strategy']['matrix']) or 'windows-latest' not in str(ci['jobs']['test']['strategy']['matrix']):
        bad('ci.yml', 'tests must run on both ubuntu and windows')
    for job in ('test', 'site', 'package'):
        if job not in ci['jobs']: bad('ci.yml', f'missing job {job}')
    steps = ' '.join(str(s) for s in steps_of(ci['jobs'].get('test', {})))
    for need in ('npm run lint', 'npm test', 'build-extension.js --check'):
        if need not in steps: bad('ci.yml', f'test job does not run "{need}"')
    if 'verify-artifacts.js' not in str(ci['jobs'].get('package', {})): bad('ci.yml', 'package job does not verify its artifacts')
    if 'dist' not in str(ci['jobs'].get('package', {}).get('steps')): bad('ci.yml', 'package job does not build')

if rel:
    t = triggers(rel)
    tags = (t.get('push') or {}).get('tags', [])
    if not tags: bad('release.yml', 'is not triggered by tags')
    else:
        rx = glob_to_re(tags[0])
        for ok in ('v1.2.3', 'v0.2.0', 'v10.20.30', 'v0.2.0-beta.1'):
            if not rx.match(ok): bad('release.yml', f'tag filter does not match {ok}')
        for no in ('v1.2', 'release-1', 'latest', '1.2.3', 'v1'):
            if rx.match(no): bad('release.yml', f'tag filter wrongly matches {no}')
    if 'branches' in (t.get('push') or {}): bad('release.yml', 'must not publish from branch pushes')
    jobs = rel['jobs']
    for j in ('verify', 'checks', 'build', 'publish'):
        if j not in jobs: bad('release.yml', f'missing job {j}')
    pub = jobs.get('publish', {})
    if "github.event_name == 'push'" not in str(pub.get('if', '')): bad('release.yml', 'publish must only run for a real tag push (manual runs are dry runs)')
    if set(pub.get('needs', [])) < {'verify', 'build'}: bad('release.yml', 'publish must depend on verify and build, so a failed build never publishes')
    if 'checks' not in jobs.get('build', {}).get('needs', []): bad('release.yml', 'build must wait for the test job')
    ptext = json.dumps(pub)
    create = [st.get('run', '') for st in steps_of(pub) if 'gh release create' in st.get('run', '')]
    if not create or not re.search(r'--draft(?!=)', create[0]): bad('release.yml', 'the release must be created as a draft first (--draft on gh release create)')
    for need, why in (('--verify-tag', 'refuse a tag that does not exist'), ('--draft=false', 'publish only after the draft is complete'),
                      ('isDraft', 'clean up an unfinished draft on failure'), ('SHA256SUMS.txt', 'publish checksums'), ('--generate-notes', 'generate release notes'), ('diff expected.txt uploaded.txt', 'verify the draft holds every file')):
        if need not in ptext: bad('release.yml', f'publish job does not {why} ({need})')
    if '"if": "${{ failure() }}"' not in ptext: bad('release.yml', 'publish has no failure() cleanup step')
    if ptext.find('--draft=false') < ptext.find('diff expected.txt'): bad('release.yml', 'the release is made public before the files are verified')
    if 'gh release create' in json.dumps(jobs.get('verify', {})) or 'gh release create' in json.dumps(jobs.get('build', {})): bad('release.yml', 'only the publish job may create a release')
    vtext = json.dumps(jobs.get('verify', {}))
    for need, why in (('git merge-base --is-ancestor', 'check the tag is on the default branch'), ('gh release view', 'refuse to overwrite an existing release'), ('package.json', 'compare the tag with package.json')):
        if need not in vtext: bad('release.yml', f'verify job does not {why}')
    ups = [s for j in jobs.values() for s in steps_of(j) if str(s.get('uses', '')).startswith('actions/upload-artifact')]
    dls = [s for j in jobs.values() for s in steps_of(j) if str(s.get('uses', '')).startswith('actions/download-artifact')]
    for u in ups:
        paths = u['with']['path']
        for need in ('dist/*.exe', 'dist/*.zip', 'dist/*.blockmap', 'dist/latest.yml'):
            if need not in paths: bad('release.yml', f'artifact upload does not include {need}')
    if {u['with']['name'] for u in ups} != {d['with']['name'] for d in dls}: bad('release.yml', 'artifact upload and download names differ')
    if not os.path.exists(os.path.join(ROOT, '.github', 'release-notes-header.md')): bad('release.yml', 'references a missing release-notes-header.md')

if pages:
    t = triggers(pages)
    for need in ('push', 'release', 'workflow_dispatch'):
        if need not in t: bad('pages.yml', f'missing trigger {need}')
    ptext = json.dumps(pages)
    runs = [st.get('run', '') for st in steps_of(pages['jobs']['build'])]
    for cmd in ('site:build', 'site:validate'):
        if not any(cmd in r and '--strict' in r for r in runs): bad('pages.yml', f'"{cmd}" must run with --strict so a placeholder site is never deployed')
    for need in ('configure-pages', 'upload-pages-artifact', 'deploy-pages', 'releases.json', 'github-pages'):
        if need not in ptext: bad('pages.yml', f'missing {need}')
    if (pages['jobs']['deploy'].get('permissions') or {}) != {'pages': 'write', 'id-token': 'write'}: bad('pages.yml', 'deploy job permissions must be exactly pages: write and id-token: write')
    if (pages['jobs']['build'].get('permissions')): bad('pages.yml', 'build job must not hold extra permissions')

print(json.dumps(problems))
sys.exit(0)
