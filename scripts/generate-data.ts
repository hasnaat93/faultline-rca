/**
 * `npm run data`          write src/data/generated/{dataset,keys}.json (gitignored)
 * `... -- --check`        also fail if the SHA-256 differs from src/data/DATASET_HASH
 * `... -- --update-hash`  write the current SHA-256 to src/data/DATASET_HASH
 *
 * Plain `npm run data` never fails on a hash mismatch, so the generator can change while it is
 * being built. The test `data.test.ts` and CI use the pinned value.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDataset } from '../src/data/generate';
import { datasetHash, serializeDataset } from '../src/data/serialize';
import { stableStringify } from '../src/util/stable';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'src', 'data', 'generated');
const hashFile = join(root, 'src', 'data', 'DATASET_HASH');

const { dataset, keys } = generateDataset();
const hash = datasetHash(dataset);
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'dataset.json'), serializeDataset(dataset));
writeFileSync(join(outDir, 'keys.json'), stableStringify(keys) + '\n');

const args = process.argv.slice(2);
if (args.includes('--update-hash')) {
  writeFileSync(hashFile, hash + '\n');
  console.log(`DATASET_HASH updated: ${hash}`);
} else {
  const pinned = readFileSync(hashFile, 'utf8').trim();
  const same = pinned === hash;
  console.log(`dataset sha256 ${hash} (${same ? 'matches' : 'DIFFERS FROM'} pinned ${pinned.slice(0, 12)}...)`);
  if (args.includes('--check') && !same) process.exit(1);
}
