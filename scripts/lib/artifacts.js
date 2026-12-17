'use strict';
// The single definition of which files a release must contain. Names come from package.json's electron-builder
// config, so the build, the release checks, the website, and the README cannot drift apart.
const pkg = require('../../package.json');

const expand = (template, vars) => template.replace(/\$\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));

function expectedArtifacts(version = pkg.version, arch = 'x64') {
  const vars = { version, arch, productName: pkg.build.productName };
  const installer = expand(pkg.build.nsis.artifactName, { ...vars, ext: 'exe' });
  const portable = expand(pkg.build.win.artifactName, { ...vars, ext: 'zip' });
  return { installer, portable, blockmap: `${installer}.blockmap`, updater: 'latest.yml', checksums: 'SHA256SUMS.txt' };
}

/** Pre-release versions contain a hyphen (0.2.0-beta.1), per semver. */
const isPrerelease = (version) => /-/.test(version);

module.exports = { expectedArtifacts, isPrerelease, expand };
