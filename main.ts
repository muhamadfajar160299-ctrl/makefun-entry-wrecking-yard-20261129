// WRECKING YARD — entrypoint.
// Copies the game and its screenshots into the grader output directory
// and writes a dossier describing the entry. Node stdlib only.
// The grader runs `node /bot/main.ts` with cwd `/`, so every path is
// resolved from this file's own location, never from the cwd.

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function copyTree(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true });
  const copied = [];
  for (const name of readdirSync(srcDir).sort()) {
    const src = join(srcDir, name);
    const dst = join(dstDir, name);
    if (statSync(src).isDirectory()) {
      copied.push(...copyTree(src, dst));
    } else {
      copyFileSync(src, dst);
      copied.push({ path: dst.replace(outDir + '/', ''), sha256: sha256(dst), bytes: statSync(dst).size });
    }
  }
  return copied;
}

function main() {
  mkdirSync(outDir, { recursive: true });
  const files = [];
  const gameDir = join(here, 'game');
  const shotsDir = join(here, 'screenshots');
  files.push(...copyTree(gameDir, join(outDir, 'game')));
  if (existsSync(shotsDir)) files.push(...copyTree(shotsDir, join(outDir, 'screenshots')));

  const shots = files
    .filter((f) => f.path.startsWith('screenshots/'))
    .map((f) => ({ file: f.path, sha256: f.sha256, bytes: f.bytes }));

  const dossier = {
    title: 'WRECKING YARD — Smash. Topple. Clear.',
    concept: 'Demolition physics sandbox: swing a wrecking ball, place TNT, topple structures. Custom verlet engine, no libraries.',
    challenges: [
      'TOWER DOWN — knock the tower flat, 7 of 8 floors down in 60s',
      'CHAIN REACTION — topple all 3 structures with 1 TNT + 1 swing',
      'DEAD EYE — smash the gold block in 3 swings, no TNT',
      'FREE PLAY — build anything, smash everything',
    ],
    tools: ['Wrecking Ball (drag and release)', 'TNT (place, then Detonate)', 'Block', 'Eraser', 'Reset'],
    selftest: 'Open game/index.html?selftest=1 — 10 checks, all must pass.',
    screenshots: shots,
    files,
  };
  writeFileSync(join(outDir, 'dossier.json'), JSON.stringify(dossier, null, 2) + '\n', 'utf-8');
  console.log('wrote dossier.json with ' + files.length + ' files, ' + shots.length + ' screenshots');
}

main();
