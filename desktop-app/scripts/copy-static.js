'use strict';
// Copies static renderer assets (HTML/CSS) next to the compiled renderer script.
const fs = require('fs');
const path = require('path');

const srcDir = path.join(__dirname, '..', 'src', 'renderer');
const outDir = path.join(__dirname, '..', 'dist', 'web', 'renderer');
fs.mkdirSync(outDir, { recursive: true });
for (const name of fs.readdirSync(srcDir)) {
  if (name.endsWith('.html') || name.endsWith('.css')) {
    fs.copyFileSync(path.join(srcDir, name), path.join(outDir, name));
  }
}
