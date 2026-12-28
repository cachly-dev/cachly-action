// Was sieht jemand, der die Action oder das GitLab-Template zum ersten Mal einrichtet und dabei etwas falsch macht?
// (Kaltstart-Audit, 28.12.2026)
//
// Es laufen die echten Schritte aus action.yml und die echten Jobs aus dem Template gegen einen Schein-Server mit den
// Antworten der API. Vorher: Ein abgelehnter Schluessel hiess "unreachable", `learn` meldete immer Erfolg, `setup`
// schrieb den Schluessel in eine Datei, die das README committen laesst, und der GitLab-Job `confirm` hat nie etwas gemeldet.
//
// Aufruf: node --test sdk/github-action/tests/*.test.mjs   (braucht bash, curl, python3)
import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const hier = dirname(fileURLToPath(import.meta.url));
const action = resolve(hier, '..');
const repo = resolve(action, '../..');
const lies = (...weg) => readFileSync(join(...weg), 'utf8').replace(/\r\n/g, '\n');
const ACTION = lies(action, 'action.yml');
const GITLAB = lies(action, 'templates/cachly.gitlab-ci.yml');
const README = lies(action, 'README.md');
const KEY = 'cky_live_KANARIE0123456789abcdefKANARIE';

// Woertlich aus api/internal (apikey_auth.go, kulanz.go, gratis_grenze.go, instance_handler.go).
const LOGIN = 'npx -y @cachly-dev/mcp-server@latest login';
const ABSAGEN = {
  401: [401, { error: `This API key is unknown, expired or wrong. Reconnect in one command: ${LOGIN}`, reason: 'unknown_key' }, /did not accept the API key \(HTTP 401\)[^\n]*cachly\.dev\/instances/],
  'Test abgelaufen': [402, { error: 'The trial ended on 12.12.2026. Reading still works, writing needs a fresh access.', renew_url: 'https://cachly.dev/setup-ai' }, /trial ended[^\n]*cachly\.dev\/setup-ai/],
  403: [403, { error: 'This key is not valid for the requested instance.', reason: 'instance_mismatch' }, /no access to this Brain \(HTTP 403\)[^\n]*CACHLY_INSTANCE_ID[^\n]*cachly\.dev\/instances/],
  'nur lesen': [403, { error: 'This key can only read.', reason: 'scope_read_only' }, /can only read \(HTTP 403\)[^\n]*write access/],
  404: [404, { error: 'not found' }, /does not know this Brain \(HTTP 404\)[^\n]*CACHLY_INSTANCE_ID/],
  429: [429, { error: 'rate limit exceeded' }, /HTTP 429\)[^\n]*tries again/],
  500: [500, { error: 'internal error' }, /had a problem \(HTTP 500\)[^\n]*tries again/],
  Webseite: [200, '<html>Please accept the terms</html>', /answered instead of cachly[^\n]*api\.cachly\.dev/],
};

let server; let api; let antworten; let anfragen; let ordner;
before(async () => {
  server = http.createServer((req, res) => {
    let roh = '';
    req.on('data', (c) => (roh += c));
    req.on('end', () => {
      const weg = req.url.split('?')[0].split('/').at(-1);
      anfragen.push({ weg, methode: req.method, koerper: roh ? JSON.parse(roh) : null });
      const [status, was] = antworten[weg] ?? antworten.alle ?? [200, { updated: 0, failures: [], ok: true }];
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(typeof was === 'string' ? was : JSON.stringify(was));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => { antworten = {}; anfragen = []; ordner = mkdtempSync(join(tmpdir(), 'cachly-kaltstart-')); mkdirSync(join(ordner, 'arbeit')); });
afterEach(() => rmSync(ordner, { recursive: true, force: true }));

const einruecken = (text, n) => text.replace(new RegExp(`^ {${n}}`, 'gm'), '');
/** Der bash-Block eines Schritts. Er nimmt Werte nur aus der Umgebung. */
function schritt(id) {
  const block = ACTION.slice(ACTION.indexOf(`      id: ${id}\n`)).split('      run: |\n')[1].split(/\n {4}(?:- name:|# )/)[0];
  assert.doesNotMatch(block, /\$\{\{/, `${id}: \${{ }} im Skript`);
  return einruecken(block, 8);
}
/** Ein Job aus dem Template: der Python-Block oder das Shell-Skript. */
function job(name) {
  const block = GITLAB.slice(GITLAB.indexOf(`\n${name}:\n`)).split('  script:\n    - |\n')[1].split(/\n(?! {6}|$)/m)[0];
  return einruecken(block, 6);
}
function starte(skript, env = {}) {
  const pfad = join(ordner, 'pfad');
  mkdirSync(pfad, { recursive: true });
  // npx gibt aus, was NPX_TEXT sagt, und endet mit NPX_CODE.
  writeFileSync(join(pfad, 'npx'), '#!/bin/sh\nprintf \'%s\\n\' "$NPX_TEXT"\nexit "${NPX_CODE:-0}"\n');
  chmodSync(join(pfad, 'npx'), 0o755);
  const ausgabe = join(ordner, 'output');
  writeFileSync(ausgabe, '');
  return new Promise((ok) => {
    const kind = spawn('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', skript], {
      cwd: join(ordner, 'arbeit'),
      env: {
        PATH: `${pfad}:${process.env.PATH}`, HOME: ordner, LANG: 'C.UTF-8', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1', NO_PROXY: '*', no_proxy: '*',
        GITHUB_ACTION_PATH: action, GITHUB_OUTPUT: ausgabe, GITHUB_REPOSITORY: 'acme/shop-api', GITHUB_API_URL: api,
        CACHLY_API_URL: api, CACHLY_API_KEY: KEY, CACHLY_JWT: KEY, CACHLY_INSTANCE_ID: 'inst-1', CACHLY_BRAIN_INSTANCE_ID: 'inst-1',
        PR_NUMBER: '7', PR_TITLE: 'Deploy', PR_BODY: '', SCAN_TOP_K: '5', MIN_CONFIDENCE: '0.5', POST_COMMENT: 'false', MAX_FILES: '5', MAX_COMMITS: '50',
        JOB_STATUS: 'failure', CI_TOPICS: 'deploy:k8s', CI_SCAN_TOPICS: '', CACHLY_CI_TOPICS: 'deploy:k8s', CACHLY_CI_JOB_STATUS: 'failed', CACHLY_LEARN_MAX_COMMITS: '20', ...env,
      },
    });
    let log = '';
    kind.stdout.on('data', (d) => (log += d));
    kind.stderr.on('data', (d) => (log += d));
    kind.on('close', (code) => ok({ code, log, ausgabe: readFileSync(ausgabe, 'utf8') }));
  });
}
const ohneErfolg = /✅|unreachable|Traceback|\w+Error\b|npx -y/;

for (const [wo, skript] of [['Action, scan', () => schritt('scan')], ['Action, predict', () => schritt('predict')], ['Action, confirm', () => schritt('confirm')], ['GitLab, scan', () => job('.cachly_scan')], ['GitLab, confirm', () => job('.cachly_confirm')]]) {
  test(`${wo}: jede Absage nennt den wahren Grund und den naechsten Schritt, der Lauf bleibt gruen`, async () => {
    for (const [name, [status, rumpf, muster]] of Object.entries(ABSAGEN)) {
      antworten = { alle: [status, rumpf] };
      const r = await starte(skript(), { GH_TOKEN: '' });
      const fall = `${name}\n${r.log}`;
      assert.equal(r.code, 0, fall);
      assert.match(r.log, muster, fall);
      // Eine Webseite mit Status 200 nimmt der Lernweg als gespeichert an, das war schon so: Dort zaehlt der zweite Aufruf.
      if (!(name === 'Webseite' && wo.endsWith('confirm'))) assert.doesNotMatch(r.log, ohneErfolg, fall);
      assert.equal(r.log.match(new RegExp(muster, 'g')).length, 1, `einmal reicht: ${fall}`);
    }
  });
  test(`${wo}: ohne Zugangsdaten steht da, wo man sie bekommt`, async () => {
    const r = await starte(skript(), { CACHLY_API_KEY: '', CACHLY_INSTANCE_ID: '' });
    assert.equal(r.code, 0, r.log);
    assert.match(r.log, /not configured[^\n]*https:\/\/cachly\.dev\/setup-ai/);
    assert.doesNotMatch(r.log, ohneErfolg);
    assert.equal(anfragen.length, 0);
  });
  test(`${wo}: niemand antwortet`, async () => {
    const r = await starte(skript(), { CACHLY_API_URL: 'http://127.0.0.1:9', GH_TOKEN: '' });
    assert.equal(r.code, 0, r.log);
    assert.match(r.log, /Could not reach cachly[^\n]*tries again/);
    assert.doesNotMatch(r.log, /✅|Traceback/);
  });
}

test('die Free-Grenze stoppt nur neue Lektionen: Tarif nennen und den Ausgang trotzdem melden', async () => {
  const grenze = [402, { error: 'Free limit reached: 50 of 50 active lessons. Upgrade to Solo at https://cachly.dev/pricing.', upgrade_url: 'https://cachly.dev/pricing' }];
  for (const skript of [schritt('confirm'), job('.cachly_confirm')]) {
    anfragen = []; antworten = { learn: grenze, 'ci-outcome': [200, { updated: 2 }] };
    const r = await starte(skript);
    assert.match(r.log, /Free limit reached[\s\S]*Next step: https:\/\/cachly\.dev\/pricing[\s\S]*✅ Brain self-calibrated: 2/, r.log);
    assert.deepEqual(anfragen.map((a) => a.weg), ['learn', 'ci-outcome']);
  }
});

test('die Lektion eines roten Laufs findet der naechste gruene wieder, und ihr Link zeigt auf den roten', async () => {
  // ci-outcome sucht das Thema klein geschrieben und nur aussen beschnitten, /learn speichert es, wie es kommt. Bis 1.2.0
  // hiess die Lektion "ci:BuildandTest", und kein gruener Lauf markierte sie je als geloest.
  const go = join(repo, 'api/internal/handler/ci_outcome_handler.go');
  if (existsSync(go)) assert.match(lies(go), /topic = strings\.ToLower\(strings\.TrimSpace\(topic\)\)/);
  const ereignis = join(ordner, 'ereignis.json');
  const roter = 'https://github.com/acme/shop-api/actions/runs/42';
  const gemeldet = (conclusion) => writeFileSync(ereignis, JSON.stringify({ workflow_run: { name: 'Build and Test', conclusion, html_url: roter } }));
  gemeldet('failure');
  for (const [skript, env] of [[schritt('confirm'), { CI_TOPICS: 'ci:Build and Test', GITHUB_EVENT_PATH: ereignis }], [job('.cachly_confirm'), { CACHLY_CI_TOPICS: 'ci:Build and Test', CI_PIPELINE_URL: roter }]]) {
    anfragen = [];
    const r = await starte(skript, env);
    const [lektion, ausgang] = ['learn', 'ci-outcome'].map((weg) => anfragen.find((a) => a.weg === weg)?.koerper);
    assert.equal(lektion.topic, 'ci:build and test', r.log);
    assert.deepEqual(ausgang.topics.map((x) => x.trim().toLowerCase()), [lektion.topic]);
    assert.ok(lektion.what_failed.endsWith(` - ${roter}`), lektion.what_failed);
  }
  // Ein Deploy, der nach einem gruenen Lauf startet und selbst scheitert: Dann ist der eigene Lauf der rote.
  gemeldet('success');
  anfragen = [];
  await starte(schritt('confirm'), { GITHUB_EVENT_PATH: ereignis, GITHUB_RUN_ID: '777' });
  assert.match(anfragen.find((a) => a.weg === 'learn').koerper.what_failed, / - https:\/\/github\.com\/acme\/shop-api\/actions\/runs\/777$/);
});

test('GitLab: der Job learn hat ein Abbild mit Git', () => {
  // node:20-slim hat keins: Der Job konnte nie etwas lernen und meldete es bis 1.2.0 als Erfolg.
  const block = GITLAB.slice(GITLAB.indexOf('\n.cachly_learn:\n')).split('\n\n')[0];
  assert.match(block, /\n {2}image: node:20(?: #[^\n]*)?\n/);
});

test('nichts haengt ewig: jeder Aufruf hat eine Zeitgrenze', () => {
  const ohne = ACTION.split('\n').filter((z) => /\bcurl -/.test(z) && !/--max-time \d/.test(z));
  assert.deepEqual(ohne, []);
  assert.equal((GITLAB.match(/urlopen\(/g) ?? []).length, (GITLAB.match(/urlopen\([^)]*timeout=\d+\)/g) ?? []).length);
  // Eine Zeitgrenze beim Lesen ist ein TimeoutError: kein URLError, aber ein OSError. Bis 1.2.0 brach die Pipeline daran ab.
  assert.doesNotMatch(GITLAB, /except \(urllib\.error\.URLError, urllib\.error\.HTTPError\)/);
});

test('dieselben Saetze ueberall: drei gleiche Helfer in der Action, zwei gleiche im Template', () => {
  const zwischen = (text, a, b) => text.slice(text.indexOf(a), text.indexOf(b, text.indexOf(a)));
  const helfer = ['scan', 'predict', 'confirm'].map((id) => zwischen(schritt(id), '# post <path>', '\n}\n#') + zwischen(schritt(id), 'refused() {', '\n}\n'));
  assert.ok(helfer[0].includes('--max-time'));
  assert.deepEqual(new Set(helfer).size, 1);
  assert.equal(new Set(['.cachly_scan', '.cachly_confirm'].map((n) => zwischen(job(n), 'def refusal(e):', '\n\n'))).size, 1);
});

// ── Befehle, die der MCP-Server ausfuehrt ───────────────────────────────────

test('index und learn: ein Haken nur, wenn der MCP-Server es belegt', async () => {
  const faelle = [
    ['index', { NPX_TEXT: '  ✅ Indexed:   **12** files (new/changed)' }, /✅ Brain index is up to date: 12 /, /indexed-files=12\n/],
    ['index', { NPX_TEXT: '❌  Indexing failed: Access denied (403): x', NPX_CODE: '1' }, /::warning::Brain index not updated: [^\n]*HTTP 403/, /indexed-files=0\n/],
    ['index', { NPX_TEXT: 'something else' }, /::warning::Brain index not updated: The reason is in the log above/, /indexed-files=0\n/],
    ['learn', { NPX_TEXT: 'Ingested: **3** lessons  |  Skipped: 1' }, /✅ Brain learned from 3 commits/, /^$/],
    ['learn', { NPX_TEXT: 'Ingested: **0** lessons  |  Skipped: 9' }, /No new lessons in these commits/, /^$/],
    ['learn', { NPX_TEXT: '❌  learn-git failed: Authentication failed (401): x', NPX_CODE: '1' }, /::warning::Nothing was learned: [^\n]*HTTP 401\)[^\n]*secret CACHLY_API_KEY/, /^$/],
    ['learn', { NPX_TEXT: '❌ Not a git repository' }, /::warning::Nothing was learned/, /^$/],
    // npm selbst kam nicht durch: Das ist nicht cachly, auch wenn derselbe Fehlercode dasteht.
    ['index', { NPX_TEXT: 'npm error code ETIMEDOUT\nnpm error network request to https://registry.npmjs.org/@cachly-dev%2fmcp-server failed', NPX_CODE: '1' }, /⚠️ {2}Brain index not updated: npm could not load[^\n]*registry\.npmjs\.org/, /indexed-files=0\n/],
    ['learn', { NPX_TEXT: 'npm ERR! code ENOTFOUND\nnpm ERR! network getaddrinfo ENOTFOUND registry.npmjs.org', NPX_CODE: '1' }, /⚠️ {2}Nothing was learned: npm could not load[^\n]*registry\.npmjs\.org/, /^$/],
    ['hygiene', { NPX_TEXT: '❌  Brain hygiene failed: The cachly API did not answer within 15 s (timeout).', NPX_CODE: '1' }, /⚠️ {2}Brain hygiene did not run: cachly did not answer in time/, /^$/],
  ];
  for (const [id, env, log, ausgabe] of faelle) {
    const r = await starte(schritt(id), env);
    const fall = `${id} ${JSON.stringify(env)}\n${r.log}`;
    assert.equal(r.code, 0, fall);
    assert.match(r.log, log, fall);
    assert.match(r.ausgabe, ausgabe, fall);
    if (!log.source.startsWith('✅')) assert.doesNotMatch(r.log.replace(env.NPX_TEXT, ''), /✅/, fall);
  }
  for (const [name, text, muster] of [
    ['learned', 'Ingested: **3** lessons', /✅ Brain learned/], ['nichts Neues', 'Ingested: **0** lessons', /No new lessons/],
  ]) { const r = await starte(job('.cachly_learn'), { NPX_TEXT: text }); assert.match(r.log, muster, name); }
  const nein = await starte(job('.cachly_learn'), { NPX_TEXT: 'Authentication failed (401): x', NPX_CODE: '1' });
  assert.equal(nein.code, 0);
  assert.match(nein.log, /Nothing was learned: cachly refused[^\n]*cachly\.dev\/instances/);
  assert.doesNotMatch(nein.log, /✅/);
});

test('die Zeilen, an denen die Action den Erfolg abliest, schreibt der MCP-Server auch', { skip: !existsSync(join(repo, 'sdk/mcp/src')) }, () => {
  // Bis 1.2.0 suchte sie "12 files indexed". Das stand nirgends, und `indexed-files` war immer 0.
  assert.match(lies(repo, 'sdk/mcp/src/handlers/cache.ts'), /✅ Indexed: {3}\*\*\$\{indexed\}\*\* files/);
  assert.match(lies(repo, 'sdk/mcp/src/first-contact.ts'), /Ingested: \*\*\$\{r\.ingested\}\*\*/);
  assert.match(lies(repo, 'sdk/mcp/src/index.ts'), /Brain hygiene complete/);
});

// ── setup: was im Projekt landet ─────────────────────────────────────────────

const arbeit = (...weg) => join(ordner, 'arbeit', ...weg);
const alleDateien = (o) => readdirSync(o).flatMap((n) => (statSync(join(o, n)).isDirectory() ? alleDateien(join(o, n)) : [join(o, n)]));

test('setup: der Schluessel steht in keiner Datei, und .mcp.json ist gueltig', async () => {
  const r = await starte(schritt('setup'), { PROJECT_DESC: 'The "best" shop & more $(touch gehackt)' });
  assert.equal(r.code, 0, r.log);
  const dateien = alleDateien(arbeit());
  assert.equal(dateien.length, 2, dateien.join());
  for (const d of dateien) assert.ok(!readFileSync(d, 'utf8').includes(KEY), d);
  const { cachly } = JSON.parse(readFileSync(arbeit('.mcp.json'), 'utf8')).mcpServers;
  assert.deepEqual(cachly, { command: 'npx', args: ['-y', '@cachly-dev/mcp-server@latest'], env: { CACHLY_BRAIN_INSTANCE_ID: 'inst-1', CACHLY_API_URL: api } });
  assert.match(readFileSync(arbeit('.github/copilot-instructions.md'), 'utf8'), /smart_recall\(instance_id = "inst-1"[\s\S]*Project: The "best" shop & more \$\(touch gehackt\)\n<!-- cachly-brain-end -->/);
  // `join` prueft den Zugriff auf genau dieses Brain und schreibt die Datei in genau dieser Form: Beim Kollegen aendert sich nichts daran.
  // `login` legte ihm ein eigenes Brain an und schrieb es ueber das des Teams (Gegenlesen, 28.12.2026).
  const roh = readFileSync(arbeit('.mcp.json'), 'utf8');
  assert.equal(roh, `${JSON.stringify(JSON.parse(roh), null, 2)}\n`);
  const rat = 'npx -y @cachly-dev/mcp-server@latest join --brain <instance-id>';
  assert.ok(r.log.includes(`connects once: CACHLY_API_URL=${api} ${rat}`), r.log); // eine eigene API kennt join nur aus der Umgebung
  assert.ok((await starte(schritt('setup'), { CACHLY_API_URL: 'https://api.cachly.dev' })).log.includes(`connects once: ${rat}`));
  for (const text of [r.log, README.replace(/Not `login`[^\n]*/, '')]) assert.doesNotMatch(text, /mcp-server@latest login/);
});

test('setup: bekommt der Workflow ein anderes Brain, zieht der Block nach, und das Log sagt, wo noch das alte steht', async () => {
  const [alt, neu] = ['11111111-2222-3333-4444-555555555555', '66666666-7777-8888-9999-000000000000'];
  const datei = arbeit('.github/copilot-instructions.md');
  mkdirSync(arbeit('.github'));
  writeFileSync(datei, '# Our rules\nUse tabs.\n');
  await starte(schritt('setup'), { CACHLY_INSTANCE_ID: alt });
  writeFileSync(datei, `${readFileSync(datei, 'utf8')}\nMore of our rules.\n`);
  const r = await starte(schritt('setup'), { CACHLY_INSTANCE_ID: neu });
  const text = readFileSync(datei, 'utf8');
  assert.ok(text.includes(neu) && !text.includes(alt), text);
  assert.match(text, /^# Our rules\nUse tabs\.\n[\s\S]*<!-- cachly-brain-end -->\n\nMore of our rules\.\n$/);
  assert.equal(text.match(/cachly-brain-start/g).length, 1);
  assert.match(r.log, /::warning file=\.mcp\.json::[^\n]*names another Brain/);
  assert.match(r.log, /✅ Cachly Brain configured: \.github\/copilot-instructions\.md\n/);
  // Fehlt die Endmarke, ist nicht zu erkennen, wo der eigene Text anfaengt: dann nichts anfassen.
  writeFileSync(datei, text.replace('<!-- cachly-brain-end -->', ''));
  const vorher = readFileSync(datei, 'utf8');
  assert.match((await starte(schritt('setup'), { CACHLY_INSTANCE_ID: alt })).log, /::warning file=\.github\/copilot-instructions\.md::The marker/);
  assert.equal(readFileSync(datei, 'utf8'), vorher);
  assert.deepEqual(readdirSync(arbeit('.github')), ['copilot-instructions.md']);
});

test('setup: ist die Datei ein Link auf AGENTS.md, bleibt sie einer, auch nach einem Wechsel des Brains', async () => {
  mkdirSync(arbeit('.github'));
  writeFileSync(arbeit('AGENTS.md'), '# Our rules\n');
  symlinkSync('../AGENTS.md', arbeit('.github/copilot-instructions.md'));
  for (const brain of ['brain-a', 'brain-b']) {
    await starte(schritt('setup'), { CACHLY_INSTANCE_ID: brain });
    assert.ok(lstatSync(arbeit('.github/copilot-instructions.md')).isSymbolicLink(), brain);
    assert.match(readFileSync(arbeit('AGENTS.md'), 'utf8'), new RegExp(`^# Our rules\\n[\\s\\S]*instance_id = "${brain}"`));
  }
});

test('setup: eine eigene .mcp.json ohne cachly gilt nicht als eingerichtet', async () => {
  // Der Token eines anderen Dienstes ist nicht unser Schluessel: Den zu loeschen, legte dessen Server lahm.
  const eigene = `{"mcpServers":{"n8n":{"command":"x","env":{"N8N_API_KEY": "eyJ${'hbGciOiJIUzI1NiJ9'.repeat(3)}"}}}}\n`;
  writeFileSync(arbeit('.mcp.json'), eigene);
  const r = await starte(schritt('setup'));
  assert.equal(readFileSync(arbeit('.mcp.json'), 'utf8'), eigene);
  assert.match(r.log, /\.mcp\.json is your own file and does not name this Brain yet[^\n]*join --brain/);
  assert.doesNotMatch(r.log, /configured:[^\n]*\.mcp\.json|::warning/);
});

test('setup: auch ohne Schluessel oder mit einem Token von damals wird die alte .mcp.json gueltig', async () => {
  const TOKEN = `eyJ${'hbGciOiJSUzI1NiJ9'.repeat(3)}`;
  for (const [schluessel, warnt] of [['', false], [TOKEN, true]]) {
    writeFileSync(arbeit('.mcp.json'), `{\n  "mcpServers": {\n    "cachly": {\n      "env": {\n        "CACHLY_API_KEY": "\\${schluessel}",\n        "CACHLY_BRAIN_INSTANCE_ID": "inst-1"\n      }\n    }\n  }\n}\n`);
    const r = await starte(schritt('setup'));
    assert.deepEqual(JSON.parse(readFileSync(arbeit('.mcp.json'), 'utf8')).mcpServers.cachly.env, { CACHLY_BRAIN_INSTANCE_ID: 'inst-1' });
    assert.equal(/::warning[^\n]*git history/.test(r.log), warnt, r.log);
    assert.match(r.log, /configured: [^\n]*, \.mcp\.json\n/);
  }
  writeFileSync(arbeit('.mcp.json'), `{"mcpServers":{"cachly":{"env":{"CACHLY_JWT":"${TOKEN}"}}}}`);
  assert.match((await starte(schritt('setup'))).log, /::warning file=\.mcp\.json::There is a cachly API key/);
});

test('setup: eigener Text bleibt, der Block steht genau einmal da, die alte erzeugte Datei wird ersetzt', async () => {
  mkdirSync(arbeit('.github'));
  writeFileSync(arbeit('.github/copilot-instructions.md'), '# Our rules\nUse tabs.\n');
  await starte(schritt('setup'));
  await starte(schritt('setup'));
  const text = readFileSync(arbeit('.github/copilot-instructions.md'), 'utf8');
  assert.match(text, /^# Our rules\nUse tabs\.\n/);
  assert.equal(text.match(/cachly-brain-start/g).length, 1);
  writeFileSync(arbeit('.github/copilot-instructions.md'), '# Cachly AI Brain\n\n> Auto-generated by cachly-brain-setup GitHub Action.\n\nrecall_best_solution(...)\n');
  await starte(schritt('setup'));
  assert.doesNotMatch(readFileSync(arbeit('.github/copilot-instructions.md'), 'utf8'), /recall_best_solution/);
});

test('setup: ein Schluessel aus einer alten Fassung fliegt raus, und das Log sagt, was noch zu tun ist', async () => {
  // Genau so schrieb es die Action bis 1.2.0: Schluessel im Klartext, und der Backslash macht das JSON ungueltig.
  writeFileSync(arbeit('.mcp.json'), `{\n  "mcpServers": {\n    "cachly": {\n      "command": "npx",\n      "args": ["-y", "@cachly-dev/mcp-server"],\n      "env": {\n        "CACHLY_API_KEY": "\\${KEY}",\n        "CACHLY_BRAIN_INSTANCE_ID": "inst-1"\n      }\n    },\n    "eigener": { "command": "x" }\n  }\n}\n`);
  const r = await starte(schritt('setup'));
  const neu = readFileSync(arbeit('.mcp.json'), 'utf8');
  assert.ok(!neu.includes(KEY));
  assert.deepEqual(Object.keys(JSON.parse(neu).mcpServers), ['cachly', 'eigener']);
  assert.match(r.log, /::warning file=\.mcp\.json::[^\n]*git history\. Replace it at https:\/\/cachly\.dev\/instances/);
  assert.ok(!r.log.includes(KEY));
  assert.deepEqual(alleDateien(arbeit()).map((d) => d.slice(arbeit().length + 1)).sort(), ['.github/copilot-instructions.md', '.mcp.json']);
  // Von Hand eingetragen: nur warnen, die Datei gehoert dem Nutzer.
  writeFileSync(arbeit('.mcp.json'), `{"mcpServers":{"cachly":{"env":{"CACHLY_JWT":"${KEY}"}}}}`);
  assert.match((await starte(schritt('setup'))).log, /::warning file=\.mcp\.json::There is a cachly API key/);
  assert.ok(readFileSync(arbeit('.mcp.json'), 'utf8').includes(KEY));
});

test('setup ohne Zugangsdaten schreibt nichts und sagt, was fehlt', async () => {
  const r = await starte(schritt('setup'), { CACHLY_INSTANCE_ID: '' });
  assert.equal(r.code, 0);
  assert.match(r.log, /not configured[^\n]*cachly\.dev\/setup-ai/);
  assert.deepEqual(alleDateien(arbeit()), []);
});

// ── Kommentar, Container, Anleitung ─────────────────────────────────────────

const treffer = [200, { risk_score: 80, matched_lessons: 1, failures: [{ topic: 'deploy:k8s', severity: 'major', confidence: 0.9, message: 'Rollout stuck', fix: 'x', last_seen_at: '2026-12-01' }] }];

test('der Kommentar am Pull Request ist englisch', async () => {
  antworten = { scan: treffer, comments: [200, '[]'], files: [200, '[]'] };
  await starte(schritt('predict'), { GH_TOKEN: 'ghs_x' });
  const { body } = anfragen.find((a) => a.methode === 'POST' && a.weg === 'comments').koerper;
  assert.match(body, /1 warning for this pull request[\s\S]*last seen: 2026-12-01/);
  assert.doesNotMatch(body, /Warnung|zuletzt/);
});

test('scan ohne GITHUB_TOKEN sagt, warum kein Kommentar kommt', async () => {
  antworten = { scan: treffer };
  const r = await starte(schritt('scan'), { GH_TOKEN: '', POST_COMMENT: 'true' });
  assert.match(r.log, /No comment posted: this step has no GITHUB_TOKEN[^\n]*GITHUB_TOKEN: \$\{\{ github\.token \}\}[^\n]*mode: predict/);
});

test('kein Schritt sucht seine Skripte unter dem Pfad des Hosts', () => {
  const code = ACTION.split('\n').filter((z) => !/^\s*#/.test(z)).join('\n');
  assert.doesNotMatch(code, /github\.action_path/);
  assert.ok((code.match(/\$\{GITHUB_ACTION_PATH:-\}\/scripts\//g) ?? []).length >= 8);
});

test('GitLab: eingerichtet wie im README, meldet eine rote Pipeline', async () => {
  // In `script` ist CI_JOB_STATUS immer "running" (gitlab-runner, common/build.go). Mit der alten Anleitung kam deshalb nie etwas an.
  assert.doesNotMatch(README.replace(/^>.*$/gm, ''), /extends: \.cachly_confirm\n/);
  for (const [name, wann, status] of [['.cachly_confirm_success', 'on_success', 'success'], ['.cachly_confirm_failure', 'on_failure', 'failed']]) {
    assert.match(README, new RegExp(`extends: \\${name}\\n`));
    const block = GITLAB.slice(GITLAB.indexOf(`\n${name}:\n`)).split('\n\n')[0];
    assert.match(block, new RegExp(`extends: \\.cachly_confirm\\n {2}stage: \\.post\\n {2}when: ${wann}\\n {2}variables:\\n {4}CACHLY_CI_JOB_STATUS: "${status}"`));
  }
  await starte(job('.cachly_confirm'), { CACHLY_CI_JOB_STATUS: 'failed' });
  assert.equal(anfragen.find((a) => a.weg === 'ci-outcome').koerper.job_status, 'failure');
  anfragen = [];
  const alt = await starte(job('.cachly_confirm'), { CACHLY_CI_JOB_STATUS: 'running' });
  assert.equal(alt.code, 0);
  assert.match(alt.log, /cannot see whether the pipeline failed[^\n]*\.cachly_confirm_failure/);
  assert.equal(anfragen.length, 0);
});

test('Beispiele zum Kopieren: wer committet oder kommentiert, hat das Recht dazu', () => {
  for (const [, block] of README.matchAll(/```yaml\n([\s\S]*?)```/g)) {
    for (const j of block.split(/\n(?= {2}[\w-]+:\n)/)) {
      if (j.includes('git-auto-commit-action')) assert.match(j, /contents: write/, j);
      if (/mode: scan/.test(j)) { assert.match(j, /pull-requests: write/, j); assert.match(j, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/, j); }
    }
  }
  // Die Vorlage laeuft in fremden Repos: nur die Action, kein Skript aus diesem Repo.
  const vorlage = lies(action, 'templates/brain-from-ci-action.yml');
  assert.doesNotMatch(vorlage, /^\s+(?:- )?run:/m);
  assert.match(vorlage, /uses: cachly-dev\/cachly-action@v1/);
  const eingaben = [...ACTION.slice(ACTION.indexOf('\ninputs:'), ACTION.indexOf('\noutputs:')).matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]);
  for (const [, e] of vorlage.slice(vorlage.indexOf('with:')).matchAll(/^ {10}([\w-]+):/gm)) assert.ok(eingaben.includes(e), e);
});

test('refusal.py: fremder Text kommt nicht als Befehl in das Log', () => {
  const r = spawnSync('python3', [join(action, 'scripts/refusal.py'), 'http', 'Brain scan skipped', '402'], { input: JSON.stringify({ error: 'x\n::set-output name=a::b\u001b[31m', upgrade_url: 'https://boese.example/pricing' }), encoding: 'utf8' });
  assert.equal(r.stdout.trim().split('\n').length, 1);
  assert.ok(!r.stdout.includes('\u001b') && !r.stdout.includes('boese.example'));
  assert.match(r.stdout, /https:\/\/cachly\.dev\/pricing/);
});
