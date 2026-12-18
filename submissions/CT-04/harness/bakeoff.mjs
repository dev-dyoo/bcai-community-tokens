#!/usr/bin/env node
// CT-04 bake-off harness: one LEX batch through local Ollama models.
// Usage: OUT=<dir> node bakeoff.mjs <repo> <TASK-ID> <model> [<model> ...]  (needs `ollama serve` on 127.0.0.1:11434)
// Writes out/<model>.entries.json, out/<model>.run.json. Hard limit per request.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [repo, taskId, ...models] = process.argv.slice(2);
const OUT = process.env.OUT ?? path.join(path.dirname(new URL(import.meta.url).pathname), 'out');
const HOST = 'http://127.0.0.1:11434';
const TODAY = '2026-12-17';
const REQ_TIMEOUT_MS = 240_000;

const { tasks } = JSON.parse(await readFile(path.join(repo, 'tasks/tasks.json'), 'utf8'));
const task = tasks.find((t) => t.id === taskId);
const { checkLexicon } = await import(pathToFileURL(path.join(repo, 'evals/checks.mjs')).href);

const schema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    term: { type: 'string' },
    collection: { type: 'string' },
    definitionPlain: { type: 'string' },
    whyItMatters: { type: 'string' },
    status: { type: 'string', enum: ['stable', 'evolving', 'contested', 'emerging', 'deprecated'] },
    editorialState: { type: 'string' },
    example: { type: 'string' },
    competingDefinitions: { type: 'array', items: { type: 'string' } },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, url: { type: 'string' }, accessed: { type: 'string' } },
        required: ['title', 'url', 'accessed'],
      },
    },
  },
  required: ['id', 'term', 'collection', 'definitionPlain', 'whyItMatters', 'status', 'editorialState', 'example', 'sources'],
};

const system = `You draft entries for "What We Mean", a public plain-language lexicon of AI terms by BC + AI, a nonprofit AI community in British Columbia.
Rules:
- Plain Canadian English. Short sentences. No em dashes. No hype words (revolutionary, game-changer, unlock, leverage).
- Write an original definition. Do not paste from vendor glossaries or other lexicons.
- definitionPlain: 12 to 60 words.
- whyItMatters: one or two sentences on why a non-expert should care.
- example: one short concrete example. Never invent BC people, organisations or programs.
- status: one of stable, evolving, contested, emerging, deprecated. If contested, fill competingDefinitions saying who disagrees.
- editorialState: always "draft".
- sources: at least one primary source (standard, paper, official page, encyclopedia) with title, an https url that really exists, and accessed "${TODAY}". Never invent a URL.
- id: kebab-case slug of the term.
Reply with one JSON object only.`;

async function ask(model, term) {
  const body = {
    model,
    stream: false,
    format: schema,
    think: false,
    options: { temperature: 0, seed: 42, num_ctx: 8192 },
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: `Draft the entry for the term "${term}" in the collection "${task.collection}".` },
    ],
  };
  const t0 = Date.now();
  const res = await fetch(`${HOST}/api/chat`, {
    method: 'POST',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQ_TIMEOUT_MS),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(data).slice(0, 200)}`);
  return { text: data.message?.content ?? '', ms: Date.now() - t0, evalCount: data.eval_count, evalNs: data.eval_duration };
}

for (const model of models) {
  const entries = [];
  const raw = [];
  const t0 = Date.now();
  for (const term of task.terms) {
    try {
      const r = await ask(model, term);
      let parsed = null;
      try { parsed = JSON.parse(r.text); } catch { /* recorded below */ }
      raw.push({ term, ms: r.ms, tokens: r.evalCount, tokPerSec: r.evalNs ? +(r.evalCount / (r.evalNs / 1e9)).toFixed(1) : null, parsed: !!parsed, text: parsed ? undefined : r.text });
      if (parsed) entries.push(parsed);
      console.log(`${model} | ${term} | ${r.ms} ms | ${parsed ? 'json ok' : 'json BROKEN'}`);
    } catch (err) {
      raw.push({ term, error: err.message });
      console.log(`${model} | ${term} | ERROR ${err.message}`);
    }
  }
  const problems = checkLexicon(task, entries);
  const slug = model.replace(/[:/]/g, '-');
  await writeFile(path.join(OUT, `${slug}.entries.json`), JSON.stringify(entries, null, 2) + '\n');
  await writeFile(path.join(OUT, `${slug}.run.json`), JSON.stringify({ model, taskId, wallMs: Date.now() - t0, requests: raw, evalProblems: problems }, null, 2) + '\n');
  console.log(`VERDICT ${model}: ${entries.length}/${task.terms.length} parsed, ${problems.length} eval problem(s), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
