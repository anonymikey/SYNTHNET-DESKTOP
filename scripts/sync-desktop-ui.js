'use strict';

// Copies the desktop dashboard and guest portal UI files into the website source
// (website/src/desktop-ui) and writes the SHA-256 manifest the desktop app checks.
// Run this after changing admin-ui/* or the portal UI files in public/*.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ALLOWED } = require('../src/remote-ui');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'website', 'src', 'desktop-ui');
const SOURCES = { admin: path.join(ROOT, 'admin-ui'), portal: path.join(ROOT, 'public') };

function buildManifest(overrides = {}) {
  const files = {};
  const contents = {};
  for (const [kind, names] of Object.entries(ALLOWED)) {
    for (const name of [...names].sort()) {
      const key = `${kind}/${name}`;
      const file = overrides[key] || path.join(SOURCES[kind], name);
      const data = fs.readFileSync(file);
      contents[key] = data;
      files[key] = { sha256: crypto.createHash('sha256').update(data).digest('hex'), bytes: data.length };
    }
  }
  return { manifest: { format: 1, files }, contents };
}

function sync({ outDir = OUT } = {}) {
  const { manifest, contents } = buildManifest();
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const [key, data] of Object.entries(contents)) {
    const dest = path.join(outDir, ...key.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { files: Object.keys(contents).length, outDir };
}

if (require.main === module) {
  const result = sync();
  console.log(`Synced ${result.files} desktop UI files to ${path.relative(ROOT, result.outDir)}`);
}

module.exports = { sync, buildManifest, OUT };
