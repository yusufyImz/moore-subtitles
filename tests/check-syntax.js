'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FILES = [];

function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p);
    else if (ent.isFile() && ent.name.endsWith('.js')) FILES.push(p);
  }
}

walk(path.join(ROOT, 'src'));
walk(path.join(ROOT, 'tests'));

for (const f of FILES) {
  if (f.endsWith(path.join('src', 'offline', 'offline.js'))) {
    execFileSync(process.execPath, ['--input-type=module', '--check'], {
      input: fs.readFileSync(f),
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } else {
    execFileSync(process.execPath, ['--check', f], { stdio: ['pipe', 'pipe', 'pipe'] });
  }
}

if (require.main === module) {
  console.log('Syntax OK for ' + FILES.length + ' JS files.');
}

module.exports = { FILES };
