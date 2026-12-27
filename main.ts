// Sandbox entrypoint for predicted-predictions-week-01 (Node 22, stdlib only).
// The sandbox runs offline with no secrets; it only copies PREDICTED.json
// from the repository root (/bot) to /output/PREDICTED.json for intake.
// Live trading runs on our own machine via node/bot.mjs.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(OUTPUT_DIR, { recursive: true });
try {
  const dest = join(OUTPUT_DIR, 'PREDICTED.json');
  copyFileSync(join(BOT_DIR, 'PREDICTED.json'), dest);
  console.log(`PREDICTED.json copied to ${dest}`);
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${BOT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}
