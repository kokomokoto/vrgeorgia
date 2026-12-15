/**
 * Backfill WebP variants for URLs currently referenced on the homepage HTML.
 *   node --import ./src/env-bootstrap.js scripts/backfill-home-variants.js
 */
import { createHash } from 'node:crypto';
import { ensureDerivedVariantsForUpload } from '../src/services/imageVariants.js';
import { isR2Configured } from '../src/services/r2Media.js';

async function main() {
  if (!isR2Configured()) throw new Error('R2 not configured');
  const html = await (await fetch('https://vhome.ge/en')).text();
  const masters = [...new Set([...html.matchAll(/https:\/\/media\.vhome\.ge\/vrgeorgia\/properties\/[a-f0-9-]+\.jpg/g)].map((m) => m[0]))];
  const derHashes = new Set([...html.matchAll(/vrgeorgia\/derived\/v1\/w400\/([a-f0-9]+)\.webp/g)].map((m) => m[1]));
  const prioritized = [];
  const rest = [];
  for (const u of masters) {
    const h = createHash('sha1').update(u).digest('hex');
    if (derHashes.has(h)) prioritized.push(u);
    else rest.push(u);
  }
  console.log(`prioritized=${prioritized.length} rest=${rest.length} total=${masters.length}`);
  let done = 0;
  for (const url of prioritized) {
    console.log(`prio ${url}`);
    await ensureDerivedVariantsForUpload(url);
    done += 1;
  }
  console.log(`prioritized_done=${done}`);
  for (const url of rest) {
    console.log(`rest ${url}`);
    await ensureDerivedVariantsForUpload(url);
    done += 1;
    if (done % 25 === 0) console.log(`progress ${done}/${masters.length}`);
  }
  console.log(`done=${done}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});