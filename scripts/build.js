#!/usr/bin/env node
/**
 * Build script for Universal HLS Multi-Stream Player
 * Runs after tests pass and creates a production-ready extension package.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const ZIP_NAME = 'universal-hls-multi-stream-player.zip';

const FILES_TO_COPY = [
  'manifest.json',
  'background.js',
  'content.js',
  'player.html',
  'player.js',
  'options.html',
  'options.js',
  'hls.min.js'
];

function log(msg) {
  console.log(`[build] ${msg}`);
}

function cleanDist() {
  if (fs.existsSync(DIST)) {
    fs.rmSync(DIST, { recursive: true, force: true });
  }
  fs.mkdirSync(DIST, { recursive: true });
  log('Cleaned dist/ directory');
}

function copyFiles() {
  for (const file of FILES_TO_COPY) {
    const src = path.join(ROOT, file);
    const dest = path.join(DIST, file);

    if (!fs.existsSync(src)) {
      console.error(`[build] ERROR: Required file missing: ${file}`);
      process.exit(1);
    }

    fs.copyFileSync(src, dest);
    log(`Copied: ${file}`);
  }
}

function createZip() {
  const zipPath = path.join(ROOT, ZIP_NAME);

  // Remove old zip if exists
  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }

  try {
    // Use system zip command (works on macOS/Linux)
    execSync(`cd "${DIST}" && zip -r "${zipPath}" .`, { stdio: 'inherit' });
    log(`Created: ${ZIP_NAME}`);
  } catch (err) {
    console.error('[build] Failed to create zip. Is `zip` installed?');
    process.exit(1);
  }
}

function main() {
  log('Starting production build...');

  cleanDist();
  copyFiles();
  createZip();

  console.log('\n✅ Build complete!');
  console.log(`   Extension files: ${DIST}/`);
  console.log(`   Upload package:  ${ZIP_NAME}`);
}

main();