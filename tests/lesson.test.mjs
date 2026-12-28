// Die Lektion aus einem roten CI-Lauf: traegt sie ihr Projekt, und was sieht der Mensch?
//
// Es laufen die echten Schritte: der bash-Block aus action.yml und die python-Bloecke aus dem
// GitLab-Template, gegen einen Schein-Server. projekt-faelle.json teilt sich die Action mit der
// cachly-CLI, die sie gegen den Quelltext des MCP-Servers prueft.
//
// Aufruf: node --test sdk/github-action/tests/*.test.mjs
// Voraussetzung: bash, curl, python3 (mit PYTHON=... ueberschreibbar).
// Gegenprobe: in action.yml `.lower()` bei der Kennung entfernen -> "Kennung wie im MCP-Server" wird rot.
import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const hier = dirname(fileURLToPath(import.meta.url));
const action = resolve(hier, '..');
const python = process.env.PYTHON || 'python3';
const faelle = JSON.parse(readFileSync(join(hier, 'projekt-faelle.json'), 'utf8'));
const SHOP = { id: 'p_bc822b7aa6cb5312', name: 'shop-api' };

/** Ein Aufruf von python mit lesson.py als Modul: Ausdruck ueber `x`, Eingabe und Ergebnis als JSON. */
function mitLesson(ausdruck, x) {
  const r = spawnSync(python, ['-c', `import sys, json; sys.path.insert(0, sys.argv[1]); import lesson; x = json.load(sys.stdin); print(json.dumps(${ausdruck}))`, join(action, 'scripts')], {
    input: JSON.stringify(x), encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' }, maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('Wortlaut wie bei jedem cachly-Werkzeug', () => {
  const abruf = faelle.abruf.filter((f) => !Object.keys(f.woanders).length); // die Antwort der API nennt kein Projekt
  assert.deepEqual(mitLesson('[lesson.geholt(t) for t in x]', abruf.map((f) => f.themen)), abruf.map((f) => f.zeile));
  assert.equal(mitLesson('lesson.geholt(x)', []), '');
  assert.deepEqual(mitLesson('[lesson.gespeichert(t, p) for t, p in x]', faelle.speichern.map((f) => [f.thema, f.projekt])), faelle.speichern.map((f) => f.zeile));
});

test('fremder Text: eine Zeile, nichts Unsichtbares, gekuerzt', () => {
  assert.deepEqual(mitLesson('[lesson.thema(t) for t in x]', faelle.themen.map((f) => f.roh)), faelle.themen.map((f) => f.rein));
  // Jedes Zeichen einzeln: was Unicode als unsichtbar fuehrt, ist weg.
  const uebrig = mitLesson(
    '[z for z in range(x) if not 0xD800 <= z <= 0xDFFF and chr(z) in lesson.thema("a" + chr(z) + "b")]', 0x110000,
  );
  const unsichtbar = uebrig.filter((z) => /[\p{Cc}\p{DI}\uFFF9-\uFFFB]/u.test(String.fromCodePoint(z)));
  assert.deepEqual(unsichtbar.map((z) => z.toString(16)), []);
  assert.ok(uebrig.length > 1_000_000, 'sichtbare Zeichen bleiben');
});

// ── Die echten Schritte ──────────────────────────────────────────────────────

let server;
let api;
let anfragen;
let antworten;
let ordner;

before(async () => {
  server = http.createServer((req, res) => {
    let roh = '';
    req.on('data', (c) => (roh += c));
    req.on('end', () => {
      const weg = req.url.split('/').at(-1);
      anfragen.push({ weg, kopf: Object.keys(req.headers), koerper: JSON.parse(roh || 'null') });
      const { status = 200, text } = antworten[weg] ?? {};
      res.statusCode = status;
      res.end(text ?? JSON.stringify(antworten[weg]?.json ?? { ok: true, updated: 0 }));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
  anfragen = [];
  antworten = {};
  ordner = mkdtempSync(join(tmpdir(), 'cachly-action-'));
});
afterEach(() => rmSync(ordner, { recursive: true, force: true }));

/** Der bash-Block eines Schritts aus action.yml. */
function schritt(id) {
  const text = readFileSync(join(action, 'action.yml'), 'utf8').replace(/\r\n/g, '\n');
  const block = text.slice(text.indexOf(`      id: ${id}\n`)).split('      run: |\n')[1].split(/\n {4}(?:- name|#) /)[0];
  const skript = block.replace(/^ {8}/gm, '');
  assert.doesNotMatch(skript, /\$\{\{/, 'der Block nimmt Werte nur aus der Umgebung');
  return skript;
}
/** Der python-Block eines Jobs aus dem GitLab-Template. */
function gitlabJob(name) {
  const text = readFileSync(join(action, 'templates/cachly.gitlab-ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const block = text.slice(text.indexOf(`\n${name}:\n`)).split("python3 - <<'PY'\n")[1].split(/\n {6}PY\n/)[0];
  return block.replace(/^ {6}/gm, '');
}

function starte(befehl, args, env) {
  const ausgabe = join(ordner, 'output');
  const zusammenfassung = join(ordner, 'summary');
  writeFileSync(ausgabe, '');
  writeFileSync(zusammenfassung, '');
  return new Promise((ok) => {
    const kind = spawn(befehl, args, {
      cwd: ordner,
      env: {
        PATH: process.env.PATH, HOME: ordner, LANG: 'C.UTF-8', PYTHONDONTWRITEBYTECODE: '1', no_proxy: '127.0.0.1', NO_PROXY: '127.0.0.1',
        CACHLY_API_KEY: 'cky_test', CACHLY_API_URL: api, CACHLY_INSTANCE_ID: 'inst',
        ...(befehl === 'bash' ? { GITHUB_ACTION_PATH: action, GITHUB_OUTPUT: ausgabe, GITHUB_STEP_SUMMARY: zusammenfassung } : {}),
        ...env,
      },
    });
    let log = '';
    kind.stdout.on('data', (c) => (log += c));
    kind.stderr.on('data', (c) => (log += c));
    kind.on('close', (code) => ok({
      code, log, zeilen: log.split('\n').filter((z) => z.startsWith('cachly:')),
      zusammenfassung: readFileSync(zusammenfassung, 'utf8'),
      gelernt: anfragen.find((a) => a.weg === 'learn'),
    }));
  });
}
const github = (id, env) => starte('bash', ['-c', schritt(id)], {
  GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'Acme/shop-api', GITHUB_RUN_ID: '7', JOB_STATUS: 'failure', CI_TOPICS: 'deploy:k8s, auth:jwt', CI_SCAN_TOPICS: '', ...env,
});
const gitlab = (job, env) => starte(python, ['-c', gitlabJob(job)], {
  CI_PROJECT_URL: 'https://gitlab.com/org/sub/repo', CI_PIPELINE_URL: 'https://gitlab.com/x/7', CACHLY_CI_JOB_STATUS: 'failed', CACHLY_CI_TOPICS: 'deploy:k8s, auth:jwt', ...env,
});

test('GitHub, roter Lauf: die Lektion traegt das Repo als Projekt, die Zeile steht im Log und auf der Uebersicht', async () => {
  const r = await github('confirm');
  assert.equal(r.code, 0, r.log);
  assert.deepEqual(r.gelernt.koerper, {
    topic: 'deploy:k8s', outcome: 'failure', what_worked: '', what_failed: 'CI failed for topics: deploy:k8s, auth:jwt - https://github.com/Acme/shop-api/actions/runs/7',
    severity: 'major', tags: ['ci', 'auto-learn'], source: 'github_actions', projekt: SHOP,
  });
  assert.deepEqual(r.gelernt.kopf.filter((k) => k.includes('project')), [], 'keine Kopfzeile, die das Brain bindet');
  assert.deepEqual(r.zeilen, ['cachly: saved 1 lesson (deploy:k8s) · project shop-api']);
  assert.equal(r.zusammenfassung, '`cachly: saved 1 lesson (deploy:k8s) · project shop-api`\n\n');
  assert.ok(anfragen.some((a) => a.weg === 'ci-outcome'));
});

test('GitHub: Kennung wie im MCP-Server, auch auf einem eigenen Server mit Port', async () => {
  for (const [server, repo, url] of [
    ['https://github.com', 'Acme/Shop-Api', 'https://github.com/Acme/Shop-Api.git'],
    ['https://git.example.com:8443', 'team/tool', 'https://user:pass@git.example.com:8443/team/tool/'],
  ]) {
    anfragen = [];
    const r = await github('confirm', { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo });
    assert.deepEqual(r.gelernt.koerper.projekt, faelle.adressen.find((f) => f.url === url).projekt, url);
  }
});

// @v1 wandert mit jedem Merge: Was hier umfaellt, faellt in fremden Pipelines um.
test('GitHub: ohne das Skript, ohne Zwischendatei oder ohne Uebersicht geht keine Lektion verloren', async () => {
  const alt = '🧠 CI failure recorded as Brain lesson: deploy:k8s';
  for (const [env, zeile] of [
    [{ GITHUB_ACTION_PATH: '/home/runner/work/_actions/gibt/es/hier/nicht' }, alt], // Pfad des Hosts in einem Container
    [{ GITHUB_ACTION_PATH: undefined }, alt],
    [{ TMPDIR: '/gibt/es/nicht' }, 'cachly: saved 1 lesson (deploy:k8s) · project shop-api'], // mktemp scheitert
    [{ GITHUB_STEP_SUMMARY: '/gibt/es/nicht/summary' }, 'cachly: saved 1 lesson (deploy:k8s) · project shop-api'],
  ]) {
    anfragen = [];
    const r = await github('confirm', env);
    const fall = `${JSON.stringify(env)}\n${r.log}`;
    assert.equal(r.code, 0, fall);
    assert.deepEqual([r.gelernt?.koerper.topic, r.gelernt?.koerper.projekt], ['deploy:k8s', SHOP], fall);
    assert.deepEqual(r.log.split('\n').filter((z) => /recorded|saved 1|No such file|Traceback|unbound/.test(z)), [zeile], fall);
    assert.ok(anfragen.some((a) => a.weg === 'ci-outcome'), fall);
  }
  assert.ok(statSync('/dev/null').isCharacterDevice(), '/dev/null bleibt stehen');
});

test('GitHub: ein Runner mit Python 3.6 kennt stdout.reconfigure noch nicht', () => {
  writeFileSync(join(ordner, 'antwort'), '{"topic":"deploy:k8s"}');
  const r = spawnSync(python, ['-c', 'import sys, io; sys.path.insert(0, sys.argv[1]); import lesson; echt = sys.stdout; sys.stdout = io.StringIO(); lesson.main(["saved", sys.argv[2]]); echt.write(sys.stdout.getvalue())', join(action, 'scripts'), join(ordner, 'antwort')], {
    encoding: 'utf8', env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', LESSON_TOPIC: 'x', GITHUB_REPOSITORY: 'Acme/shop-api' },
  });
  assert.deepEqual([r.status, r.stdout], [0, 'cachly: saved 1 lesson (deploy:k8s) · project shop-api\n'], r.stderr);
});

test('GitHub, gruener Lauf: keine Lektion, keine Zeile', async () => {
  const r = await github('confirm', { JOB_STATUS: 'success' });
  assert.equal(r.code, 0, r.log);
  assert.equal(r.gelernt, undefined);
  assert.deepEqual([r.zeilen, r.zusammenfassung], [[], '']);
});

test('GitHub: abgelehnt oder nicht erreichbar heisst nicht gespeichert, und der Lauf bleibt gruen', async () => {
  for (const status of [409, 500]) {
    antworten = { learn: { status } };
    const r = await github('confirm');
    assert.equal(r.code, 0, r.log);
    assert.deepEqual(r.zeilen, [], String(status));
  }
});

test('GitHub: nennt das Thema des Servers, eine Lektion auf Freigabe und eine unlesbare Antwort', async () => {
  for (const [learn, zeile] of [
    [{ json: { ok: true, topic: 'ci:pool-auf-20' } }, 'cachly: saved 1 lesson (ci:pool-auf-20) · project shop-api'],
    [{ json: { ok: true, topic: 'deploy:k8s', proposed: true } }, 'cachly: 1 lesson (deploy:k8s) waiting for approval'],
    [{ text: '<html>' }, 'cachly: saved 1 lesson (deploy:k8s) · project shop-api'],
    [{ json: ['x'] }, 'cachly: saved 1 lesson (deploy:k8s) · project shop-api'],
  ]) {
    antworten = { learn };
    assert.deepEqual((await github('confirm')).zeilen, [zeile]);
  }
});

test('GitHub: ein Thema mit Markdown, HTML und Zeilenende bleibt auf der Uebersicht eine Zeile Code', async () => {
  antworten = { learn: { json: { topic: 'x`<img src=y>`[a](http://b)\n::error::z @team' } } };
  const r = await github('confirm');
  assert.equal(r.zeilen.length, 1);
  assert.match(r.zusammenfassung, /^`[^`\n]*`\n\n$/);
  assert.doesNotMatch(r.log, /^::error::/m);
});

test('GitHub, scan: sagt, wie viele Lektionen zurueckkamen; ohne Treffer nichts', async () => {
  const env = { PR_NUMBER: '7', PR_TITLE: 'x', PR_BODY: 'y', SCAN_TOP_K: '7', POST_COMMENT: 'false', GH_TOKEN: '' };
  antworten = { scan: { json: { risk_score: 80, matched_lessons: 9, failures: [{ topic: 'deploy:k8s', confidence: 0.9 }, { topic: 'b', confidence: 0.2 }] } } };
  const r = await github('scan', { ...env, PREDICT_COMMENT: 'false' });
  assert.equal(r.code, 0, r.log);
  assert.deepEqual(r.zeilen, ['cachly: brought back 2 lessons (deploy:k8s +1)']);
  assert.equal(r.zusammenfassung, '`cachly: brought back 2 lessons (deploy:k8s +1)`\n\n');
  // Mit predict-comment schreibt der Schritt danach die Zeile, nicht beide.
  assert.deepEqual((await github('scan', { ...env, PREDICT_COMMENT: 'true' })).zeilen, []);
  // Fehlt das Skript, fehlt nur die Zeile.
  const ohne = await github('scan', { ...env, PREDICT_COMMENT: 'false', GITHUB_ACTION_PATH: '/gibt/es/nicht' });
  assert.deepEqual([ohne.code, ohne.zeilen], [0, []], ohne.log);
  assert.doesNotMatch(ohne.log, /No such file/);
  antworten = { scan: { json: { risk_score: 0, failures: null } } };
  assert.deepEqual((await github('scan', { ...env, PREDICT_COMMENT: 'false' })).zeilen, []);
});

test('GitHub, scan: ein PR-Text mit Zeilen, Backslash und Anfuehrungszeichen kommt heil an', async () => {
  const text = 'Eins "zwei"\nC:\\neu\\x\t$(touch gehackt)';
  const env = { PR_NUMBER: '7', PR_TITLE: 'T\\', PR_BODY: text, POST_COMMENT: 'false', PREDICT_COMMENT: 'false', GH_TOKEN: '' };
  antworten = { scan: { json: { risk_score: 0, failures: [] } } };
  const r = await github('scan', { ...env, SCAN_TOP_K: '5' });
  assert.equal(r.code, 0, r.log);
  assert.deepEqual(anfragen.find((a) => a.weg === 'scan').koerper, { pr_title: 'T\\', pr_body: text, top_k: 5 });
  // Eine unbrauchbare Zahl haelt den Lauf des Nutzers nicht an.
  anfragen = [];
  assert.equal((await github('scan', { ...env, SCAN_TOP_K: 'viele' })).code, 0);
  assert.equal(anfragen.length, 0);
});

test('GitHub, predict: zaehlt nur, was ueber der Schwelle liegt', async () => {
  antworten = { scan: { json: { failures: [{ topic: 'deploy:k8s', confidence: 0.9 }, { topic: 'b', confidence: 0.2 }] } } };
  const r = await github('predict', { PR_NUMBER: '7', PR_TITLE: 'x', PR_BODY: '', SCAN_TOP_K: '7', MIN_CONFIDENCE: '0.5', GH_TOKEN: '' });
  assert.equal(r.code, 0, r.log);
  assert.match(r.log, /1 warning\(s\)/);
  assert.deepEqual(r.zeilen, ['cachly: brought back 1 lesson (deploy:k8s)']);
});

test('GitLab, rote Pipeline: dasselbe wie bei GitHub', async () => {
  const r = await gitlab('.cachly_confirm');
  assert.equal(r.code, 0, r.log);
  assert.deepEqual(r.gelernt.koerper.projekt, { id: 'p_59ab2b3a0acf38b6', name: 'repo' });
  assert.deepEqual(r.gelernt.kopf.filter((k) => k.includes('project')), []);
  assert.deepEqual(r.zeilen, ['cachly: saved 1 lesson (deploy:k8s) · project repo']);
  for (const [learn, zeilen] of [
    [{ json: { proposed: true, topic: faelle.themen[0].roh } }, [`cachly: 1 lesson (${faelle.themen[0].rein}) waiting for approval`]],
    [{ text: '<html>' }, ['cachly: saved 1 lesson (deploy:k8s) · project repo']],
    [{ json: ['x'] }, ['cachly: saved 1 lesson (deploy:k8s) · project repo']],
    [{ status: 409 }, []],
  ]) {
    antworten = { learn };
    const a = await gitlab('.cachly_confirm');
    assert.equal(a.code, 0, a.log);
    assert.deepEqual(a.zeilen, zeilen);
  }
});

test('GitLab: die Adresse des Projekts wie im MCP-Server, ohne Adresse kein Projekt', async () => {
  for (const { url, projekt } of faelle.adressen.filter((f) => /^\s*https?:|^$|^\//.test(f.url))) {
    anfragen = [];
    const r = await gitlab('.cachly_confirm', { CI_PROJECT_URL: url });
    assert.equal(r.code, 0, r.log);
    assert.deepEqual(r.gelernt.koerper.projekt ?? null, projekt, url);
  }
});

test('GitLab, scan: die Themen fremder Lektionen bleiben eine Zeile', async () => {
  for (const { roh, rein } of faelle.themen) {
    antworten = { scan: { json: { failures: [{ topic: roh, confidence: 1 }] } } };
    const r = await gitlab('.cachly_scan');
    assert.equal(r.code, 0, r.log);
    assert.equal(r.zeilen.at(-1), `cachly: brought back 1 lesson${rein && ` (${rein})`}`);
  }
  antworten = { scan: { json: { failures: [] } } };
  assert.deepEqual((await gitlab('.cachly_scan')).zeilen, []);
});
