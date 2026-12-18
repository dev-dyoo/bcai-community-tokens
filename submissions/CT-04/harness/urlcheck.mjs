#!/usr/bin/env node
// Checks whether each source URL in out/*.entries.json resolves. One request per second.
// Usage: node urlcheck.mjs <entries.json> [...]  -> writes <name>.urls.json beside each file.
import { readFile, writeFile } from 'node:fs/promises';

const UA = 'bcai-community-tokens CT-04 source check';
const cache = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe(url) {
  if (cache.has(url)) return cache.get(url);
  await sleep(1000);
  let result;
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'follow', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20_000) });
    result = { status: res.status, finalUrl: res.url };
    res.body?.cancel();
  } catch (err) {
    result = { status: 0, error: err.cause?.code ?? err.name };
  }
  cache.set(url, result);
  return result;
}

for (const file of process.argv.slice(2)) {
  const entries = JSON.parse(await readFile(file, 'utf8'));
  const rows = [];
  for (const e of entries) for (const s of e.sources ?? []) rows.push({ term: e.term, url: s.url, ...(await probe(s.url)) });
  const live = rows.filter((r) => r.status >= 200 && r.status < 400).length;
  await writeFile(file.replace(/\.entries\.json$/, '.urls.json'), JSON.stringify(rows, null, 2) + '\n');
  console.log(`VERDICT ${file}: ${live}/${rows.length} source urls resolve`);
}
