import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, lstatSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import plugin from '../index.mjs';

const HEADER = 'company\talias\talias_id\tcreated';
const API = 'https://app.simplelogin.io';
const CMD = '  node plugins.mjs run simplelogin notify';
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

// Fake SimpleLogin. `aliases` is the account's existing aliases.
function setup({ rows, tracker, dryRun = false, settings = { domain: 'pass.test' }, aliases = [], fail, unverified = false } = {}) {
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'sl-'));
  if (tracker !== undefined) {
    mkdirSync(path.join(dataRoot, 'data'), { recursive: true });
    writeFileSync(path.join(dataRoot, 'data', 'applications.md'), tracker);
  }
  const store = path.join(dataRoot, 'data', 'simplelogin-aliases.tsv');
  if (rows !== undefined) {
    mkdirSync(path.dirname(store), { recursive: true });
    writeFileSync(store, rows);
  }
  const calls = [];
  const lines = [];
  const reply = (body) => ({ status: 200, json: async () => body });
  const ctx = {
    dataRoot,
    dryRun,
    settings,
    env: { SIMPLELOGIN_API_KEY: 'test-key' },
    log: (...a) => lines.push(a.join(' ')),
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      if (url === `${API}/api/v5/alias/options`) {
        return reply({ can_create: true, suffixes: [
          { suffix: '.word123@pass.test', signed_suffix: 'signed-pass', is_premium: true },
          { suffix: '.cat456@other.test', signed_suffix: 'signed-other' },
          { suffix: '.dog789@own.test', signed_suffix: 'signed-own-word', is_custom: true },
          { suffix: '@own.test', signed_suffix: 'signed-own', is_custom: true },
          { suffix: '.fox111@passmail.net', signed_suffix: 'signed-proton', is_premium: true },
        ] });
      }
      if (url === `${API}/api/v2/mailboxes`) {
        return reply({ mailboxes: [
          { id: 1, email: 'main@box.test', default: true, verified: true },
          { id: 2, email: 'jobs@box.test', default: false, verified: !unverified },
        ] });
      }
      if (url.startsWith(`${API}/api/v2/aliases?page_id=`)) {
        const page = Number(new URL(url).searchParams.get('page_id'));
        const q = JSON.parse(opts.body).query.toLowerCase();
        const hits = aliases.filter(a => `${a.email} ${a.name ?? ''} ${a.note ?? ''}`.toLowerCase().includes(q));
        return reply({ aliases: hits.slice(page * 20, page * 20 + 20) });
      }
      if (url === `${API}/api/v3/alias/custom/new`) {
        if (fail) throw typeof fail === 'string' ? new Error(fail) : fail;
        const body = JSON.parse(opts.body);
        const suffix = { 'signed-pass': '.word123@pass.test', 'signed-other': '.cat456@other.test', 'signed-proton': '.fox111@passmail.net', 'signed-own': '@own.test' }[body.signed_suffix];
        return reply({ id: 7, email: `${body.alias_prefix}${suffix}` });
      }
      throw new Error(`unexpected url ${url}`);
    },
  };
  const run = (message) => plugin.notify({ message }, ctx);
  const posted = () => calls.filter(c => c.url.endsWith('/custom/new'));
  return { ctx, store, calls, lines, run, posted };
}

test('rejects unknown or incomplete commands without calling the API', async () => {
  for (const message of ['(career-ops notification)', 'Acme', 'draft', 'create', 'use Acme', 'use Acme | not-an-email', 'pending x']) {
    const { run, calls } = setup();
    await assert.rejects(run(message), /usage:/);
    assert.equal(calls.length, 0);
  }
});

const PICK = '  node plugins.mjs run simplelogin notify "default <default_domain>"';

test('setup shows both steps, the domains and one command, saving nothing', async () => {
  const { run, lines, store, ctx } = setup({ settings: {} });
  await run('setup');
  assert.deepEqual(lines, [
    'SimpleLogin setup has up to 2 steps. You run a command for each one.',
    '',
    '  1. Pick your default domain (required: the plugin will not work without it)',
    '  2. Optional, only if you use an AI assistant: add the assistant rule (preview, then confirm)',
    '',
    'Step 1 of 2: pick your default domain',
    '',
    '  Proton: passmail.net',
    '  SimpleLogin: pass.test, other.test',
    '  Your custom domain: own.test',
    '  Not available to this plugin: passmail.com, passinbox.com, passfwd.com',
    '  Proton users: only your default Proton domain is offered. To change it, set it in Proton Pass (Settings, Aliases), then run setup again.',
    '',
    'Mail forwards to: main@box.test (also verified: jobs@box.test)',
    '',
    'Aliases are named <company>.<word123>@<default_domain>',
    '(The suffix "<word123>" is set in SimpleLogin: Settings, Aliases. Keep "Random word" for word and number.)',
    'To change the mailbox or the name pattern, see "Advanced settings" in the README.',
    '',
    'The following command must be run to set the default for future domain aliases.',
    'If it is not run, this plugin will not work. To run this command, copy it to the',
    'clipboard, paste it on the command line, and replace <default_domain> with the',
    'domain to be used.',
    '',
    PICK,
  ]);
  assert.equal(existsSync(store), false);
  assert.equal(existsSync(path.join(ctx.dataRoot, 'data', 'simplelogin-settings.json')), false);
});

test('setup run again shows the current choice and name pattern', async () => {
  const { run, lines } = setup({ settings: { domain: 'other.test', prefix_template: 'jobs.{company}' } });
  await run('setup');
  assert.ok(lines.includes('Current default: other.test'));
  assert.ok(lines.includes('Aliases are named jobs.<company>.<word123>@<default_domain>'));
});

test('saving shows what was saved and the optional second step', async () => {
  const { run, lines } = setup({ settings: {} });
  await run('default passmail.net');
  assert.match(lines[0], /^Saved\. New aliases look like acme\.<word123>@passmail\.net/);
  assert.deepEqual(lines.slice(1), [
    '',
    'Proton Pass users: Plugin-created aliases only appear in SimpleLogin by default. To view them in Proton Pass, enable sync in Proton Pass settings (optional\u2014the plugin works without it). WARNING: Once enabled, this setting cannot be disabled.',
    '',
    'Step 1 of 2 completed.',
    '',
    'If you use an AI assistant, run the following:',
    '',
    `${CMD} "add rule"`,
    '',
    'Otherwise, setup is complete. Before generating resumes for the companies you have',
    'evaluated, run the following to propose their aliases:',
    '',
    `${CMD} "pending"`,
    '',
    'Or, for particular companies only, use their tracker numbers:',
    '',
    '  node plugins.mjs run simplelogin notify "draft <number> <number>"',
  ]);
});

test('the old setup forms are no longer commands', async () => {
  for (const message of ['setup pass.test', 'setup rule', 'setup rule confirm', 'default', 'add', 'add rule now']) {
    const { run, calls } = setup({ settings: {} });
    await assert.rejects(run(message), /usage:/);
    assert.equal(calls.length, 0, message);
  }
});

test('a rejected API key says where to make a new one', async () => {
  const { ctx } = setup({ settings: {} });
  const fetch = async () => { throw Object.assign(new Error('HTTP 401: {"error":"Wrong api key"}'), { status: 401 }); };
  await assert.rejects(plugin.notify({ message: 'setup' }, { ...ctx, fetch }), (err) => {
    assert.equal(err.message, 'SimpleLogin rejected your API key. Create a new one at https://app.simplelogin.io/dashboard/api_key and put it in the .env file in your career-ops folder.');
    return true;
  });
  const down = async () => { throw Object.assign(new Error('HTTP 500'), { status: 500 }); };
  await assert.rejects(plugin.notify({ message: 'setup' }, { ...ctx, fetch: down }), /HTTP 500/);
});

test('the env template and README explain the account and key', () => {
  for (const file of ['.env.example', 'README.md']) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const need of [/app\.simplelogin\.io\/auth\/register/, /Proton users: Log in with Proton account instead\./, /app\.simplelogin\.io\/dashboard\/api_key/]) assert.match(text, need, file);
  }
});

const HELP = `${CMD} "help"`;

test('proposals come with commands to copy, apostrophes escaped', async () => {
  const { run, lines } = setup({ aliases: [{ id: 1, email: 'globex.x1@pass.test', enabled: true }] });
  await run("draft Globex | O'Reilly");
  assert.deepEqual(lines, [
    'found: Globex -> globex.x1@pass.test',
    "new: O'Reilly -> oreilly.<word123>@pass.test",
    '',
    'To use a line below: copy it, paste it into the same window, and press Enter.',
    '',
    `${CMD} "use Globex | globex.x1@pass.test"`,
    `${CMD} "create O'Reilly"`,
    '',
    'Nothing is created or recorded until you run one of these.',
    '',
    'To change a name or domain first, run:',
    '',
    HELP,
  ]);
});

test('draft proposes names from the company and creates nothing', async () => {
  const { run, lines, posted, store } = setup();
  await run('draft Bell & Moss | Kong');
  assert.deepEqual(lines, [
    'new: Bell & Moss -> bellmoss.<word123>@pass.test',
    'new: Kong -> kong.<word123>@pass.test',
    '',
    'To use a line below: copy it, paste it into the same window, and press Enter.',
    '',
    `${CMD} "create Bell & Moss"`,
    `${CMD} "create Kong"`,
    '',
    'Nothing is created or recorded until you run one of these.',
    '',
    'To change a name or domain first, run:',
    '',
    HELP,
  ]);
  assert.equal(posted().length, 0);
  assert.equal(existsSync(store), false);
});

test('one new company shows one command and points to help', async () => {
  const { run, lines } = setup();
  await run('draft Kong');
  assert.deepEqual(lines, [
    'new: Kong -> kong.<word123>@pass.test',
    '',
    'To use a line below: copy it, paste it into the same window, and press Enter.',
    '',
    `${CMD} "create Kong"`,
    '',
    'Nothing is created or recorded until you run one of these.',
    '',
    'To change a name or domain first, run:',
    '',
    HELP,
  ]);
});

test('several numbers name each company beside the create-all command', async () => {
  const { run, lines } = setup({ tracker: NUMBERED });
  await run('draft 12 300');
  const i = lines.indexOf('Or create all the new ones at once (12 Globex, 300 Low Co):');
  assert.equal(lines[i + 2], `${CMD} "create 12 300"`, lines.join('\n'));
});

test('help explains changes and lists only the endings the account offers', async () => {
  const { run, lines, posted, store } = setup();
  await run('help');
  assert.deepEqual(lines, [
    'Change the name or domain before creating',
    '',
    'All at once, using tracker numbers. Type = right after a number, with no spaces:',
    `  ${'create 12=acme-jobs'.padEnd(38)}a different first part of the email address (before the dot)`,
    `  ${'create 12=@other.test'.padEnd(38)}a different ending (after the @)`,
    `  ${'create 12=acme-jobs@other.test'.padEnd(38)}both`,
    '',
    'The endings you can use are these. No others will work:',
    '  pass.test (your default)',
    '  other.test, own.test, passmail.net',
    '',
    'One company, by name:',
    '  create Acme | acme-jobs | other.test',
    '  In order: the company (as in your tracker), the first part of the email address, the ending.',
    '  To type the | mark, hold Shift and press the \\ key.',
    '  Add | new at the end to create one even if your account already has that name.',
    '',
    'Use an address you already have:',
    '  use Acme | the-address-you-have',
    '',
    'Put each line inside the quotes of:',
    '  node plugins.mjs run simplelogin notify "..."',
  ]);
  assert.equal(posted().length, 0);
  assert.equal(existsSync(store), false);
});

test('help works before setup and offline', async () => {
  const first = setup({ settings: {} });
  await first.run('help');
  assert.ok(first.lines.includes('  pass.test, other.test, own.test, passmail.net'), first.lines.join('\n'));
  const dry = setup({ dryRun: true });
  await dry.run('help');
  assert.equal(dry.calls.length, 0);
  assert.ok(dry.lines.includes('Change the name or domain before creating'));
});

test('an ending the account does not offer is refused with the list', async () => {
  const ENDINGS = 'Use one of these: pass.test, other.test, own.test, passmail.net';
  for (const [message, done] of [['create Acme | acme | gmail.com', 'created'], ['create 12=@gmail.com', 'created'], ['create 12 34=@gmail.com', 'created'], ['default gmail.com', 'saved']]) {
    const { run, posted } = setup({ tracker: NUMBERED });
    await assert.rejects(run(message), (err) => {
      assert.equal(err.message, `You can't use "gmail.com". Nothing was ${done}.\n${ENDINGS}`, message);
      return true;
    });
    assert.equal(posted().length, 0, message);
  }
});

test('pending offers the same one command with tracker numbers', async () => {
  const { run, lines } = setup({ tracker: NUMBERED });
  await run('pending');
  assert.ok(lines.includes(`${CMD} "create 12 34 301 #1010 302"`), lines.join('\n'));
});

test('create changes names and domains per number in one command', async () => {
  const { run, posted, lines } = setup({ tracker: NUMBERED });
  await run('create 12=gl-jobs 34 = @other.test, 300=low@other.test 269');
  assert.deepEqual(posted().map((c) => { const b = JSON.parse(c.opts.body); return [b.alias_prefix, b.signed_suffix]; }), [
    ['gl-jobs', 'signed-pass'], ['bellmoss', 'signed-other'], ['low', 'signed-other'], ['ottoclient269', 'signed-pass'],
  ], lines.join('\n'));
  const one = setup({ tracker: NUMBERED });
  await one.run('create 12=gl-jobs');
  assert.equal(JSON.parse(one.posted()[0].opts.body).alias_prefix, 'gl-jobs');
});

test('a bad change stops before anything is created', async () => {
  for (const [message, pattern] of [
    ['create 12=GL 34', /invalid name "GL"/], ['create 12 34=@nope.test', /You can't use "nope\.test"/],
    ['create 12= 34', /nothing after =/], ['create 12=a b', /could not read/], ['create 12=a | b', /either = or \|/],
    ['draft 12=a', /= goes with create/], ['use 12=a | x@pass.test', /= goes with create/],
  ]) {
    const { run, posted, store } = setup({ tracker: NUMBERED });
    await assert.rejects(run(message), pattern, message);
    assert.equal(posted().length, 0, message);
    assert.equal(existsSync(store), false, message);
  }
});

test('the rest command keeps the changes', async () => {
  const names = Array.from({ length: 7 }, (_, i) => `Co${i}`);
  const tracker = `| # | Company | Score | Status |\n|---|---|---|---|\n${names.map((n, i) => `| ${i + 1} | ${n} | 4/5 | Evaluated |`).join('\n')}\n`;
  const { run, lines } = setup({ tracker });
  await run('create 1 2 3 4 5 6=six 7=@other.test');
  assert.ok(lines.includes(`${CMD} "create 6=six 7=@other.test"`), lines.join('\n'));
});

test('no user-facing text names account tiers; limits are left to the SimpleLogin docs', () => {
  // Built from parts: the plugin audit scans this file for some of these words.
  const banned = new RegExp(['prem' + 'ium', 'pric' + 'ing'].join('|'), 'i');
  for (const file of ['README.md', 'index.mjs', 'manifest.json', 'skill.md', '.env.example']) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/is_premium/g, '');
    assert.doesNotMatch(text, banned, file);
  }
  assert.match(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /https:\/\/simplelogin\.io\/docs\//);
  assert.match(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'), /your own SimpleLogin or Proton account/);
});

test('the README says what goes after each pipe', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const need of [/What goes after each \|/, /hold Shift/, /press Enter/, /create 27=hexai-jobs 34=@aleeas\.com/]) assert.match(readme, need);
});

test('draft applies the prefix template and shows a bare custom domain', async () => {
  const { run, lines } = setup({ settings: { domain: 'own.test', prefix_template: 'jobs.{company}' } });
  await run('draft Acme');
  assert.equal(lines[0], 'new: Acme -> jobs.acme@own.test');
});

test('draft without a usable default domain says so', async () => {
  const { run, lines } = setup({ settings: { domain: 'gone.test' } });
  await run('draft Acme');
  assert.equal(lines[0], 'new: Acme -> acme (default domain not offered, run setup)');
});

test('before setup, pending, draft and create show step 1 and then fail', async () => {
  for (const message of ['draft Acme', 'pending', 'create Acme', 'create Acme | acme | other.test']) {
    const { run, lines, posted, store } = setup({ settings: {} });
    await assert.rejects(run(message), /setup is not done/);
    assert.equal(lines[0], 'SimpleLogin setup has up to 2 steps. You run a command for each one.');
    assert.ok(lines.includes(PICK), message);
    assert.equal(posted().length, 0);
    assert.equal(existsSync(store), false);
  }
});

test('setup saves the choice once and create uses it, with a per-alias override', async () => {
  const a = setup({ settings: {} });
  await a.run('default passmail.net | jobs.{company} | jobs@box.test');
  await a.run('create Acme');
  const body = JSON.parse(a.posted()[0].opts.body);
  assert.deepEqual([body.alias_prefix, body.signed_suffix, body.mailbox_ids], ['jobs.acme', 'signed-proton', [2]]);
  await a.run('create Kong | kong | other.test');
  assert.equal(JSON.parse(a.posted()[1].opts.body).signed_suffix, 'signed-other');
});

test('setup refuses a domain, template or mailbox it cannot use', async () => {
  for (const [message, pattern] of [['default nope.test', /You can't use "nope.test"/], ['default pass.test | jobs', /\{company\}/], ['default pass.test | {company} | x@box.test', /mailbox/]]) {
    const { run, ctx } = setup({ settings: {} });
    await assert.rejects(run(message), pattern);
    assert.equal(existsSync(path.join(ctx.dataRoot, 'data', 'simplelogin-settings.json')), false);
  }
});

test('draft reports a stored alias ignoring case, spacing and CRLF', async () => {
  const { run, lines, calls } = setup({ rows: `${HEADER}\r\nAcme Inc\told@example.com\t1\t2026-01-01\r\n` });
  await run('draft   ACME   inc ');
  assert.deepEqual(lines, ['have: ACME inc -> old@example.com']);
  assert.equal(calls.length, 0);
});

test('draft finds existing account aliases by name or prefix only', async () => {
  const filler = Array.from({ length: 20 }, (_, i) => ({ id: 100 + i, email: `x${i}@pass.test`, note: 'globex newsletter', enabled: true }));
  const { run, lines } = setup({ aliases: [
    ...filler,
    { id: 1, email: 'globex.quiet111@pass.test', enabled: true },
    { id: 2, email: 'zzz@pass.test', name: 'Globex', enabled: false },
    { id: 3, email: 'globexfan@pass.test', enabled: true },
  ] });
  await run('draft Globex');
  assert.deepEqual(lines, [
    'found: Globex -> globex.quiet111@pass.test',
    'found: Globex -> zzz@pass.test (disabled)',
    '',
    'To use a line below: copy it, paste it into the same window, and press Enter.',
    '',
    `${CMD} "use Globex | globex.quiet111@pass.test"`,
    '',
    'Nothing is created or recorded until you run one of these.',
  ]);
});

test('create sends the approved prefix, no name, and the company in the note, then stores it', async () => {
  const { run, lines, store, posted } = setup();
  await run('create Acme | acme-jobs | other.test');
  assert.equal(posted()[0].opts.method, 'POST');
  assert.equal(posted()[0].opts.headers.Authentication, 'test-key');
  assert.equal(posted()[0].opts.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(posted()[0].opts.body), {
    alias_prefix: 'acme-jobs', signed_suffix: 'signed-other', mailbox_ids: [1],
    note: 'created by career-ops plugin: Acme',
  });
  assert.deepEqual(lines, ['simplelogin alias: acme-jobs.cat456@other.test', 'Use this address on your resume and application for Acme.']);
  const [header, row] = readFileSync(store, 'utf8').split('\n');
  assert.equal(header, HEADER);
  assert.match(row, /^Acme\tacme-jobs\.cat456@other\.test\t7\t\d{4}-\d{2}-\d{2}$/);
});

test('create uses the default domain, the set mailbox and the bare custom suffix', async () => {
  const a = setup({ settings: { domain: 'pass.test', mailbox: 'jobs@box.test' } });
  await a.run('create Acme | acme');
  assert.deepEqual(JSON.parse(a.posted()[0].opts.body).mailbox_ids, [2]);
  assert.equal(JSON.parse(a.posted()[0].opts.body).signed_suffix, 'signed-pass');
  const b = setup();
  await b.run('create Acme | acme | own.test');
  assert.equal(JSON.parse(b.posted()[0].opts.body).signed_suffix, 'signed-own');
});

test('create refuses a bad prefix, domain or mailbox before posting', async () => {
  const bad = [
    ['create Acme | Acme Jobs!', { domain: 'pass.test' }, /prefix/],
    ['create Acme | acme | nope.test', { domain: 'pass.test' }, /You can.t use/],
    ['create Acme | acme', { domain: 'pass.test', mailbox: 'x@box.test' }, /mailbox/],
    ['create Acme | acme', {}, /setup is not done/],
  ];
  for (const [message, settings, pattern] of bad) {
    const { run, posted } = setup({ settings });
    await assert.rejects(run(message), pattern);
    assert.equal(posted().length, 0);
  }
});

test('one alias per company: create reprints the stored one', async () => {
  const { run, lines, calls } = setup({ rows: `${HEADER}\nAcme\told@example.com\t1\t2026-01-01\n` });
  await run('create acme | other');
  assert.deepEqual(lines, ['simplelogin alias: old@example.com']);
  assert.equal(calls.length, 0);
});

test('use records an existing account alias on its own line', async () => {
  const { run, store, lines } = setup({
    rows: `${HEADER}\nOld\to@example.com\t1\t2026-01-01`,
    aliases: [{ id: 9, email: 'globex.quiet111@pass.test', enabled: true }],
  });
  await run('use Globex | globex.quiet111@pass.test');
  assert.deepEqual(lines, ['simplelogin alias: globex.quiet111@pass.test', 'Use this address on your resume and application for Globex.']);
  const rows = readFileSync(store, 'utf8').trim().split('\n');
  assert.equal(rows.length, 3);
  assert.match(rows[2], /^Globex\tglobex\.quiet111@pass\.test\t9\t/);
});

test('use rejects an alias the account does not have', async () => {
  const { run, store } = setup();
  await assert.rejects(run('use Globex | nobody@pass.test'), /not in your account/);
  assert.equal(existsSync(store), false);
});

test('dry run makes no network call and writes nothing', async () => {
  for (const message of ['setup', 'draft Acme', 'create Acme | acme', 'use Acme | a@pass.test']) {
    const { run, calls, store, lines } = setup({ dryRun: true });
    await run(message);
    assert.equal(calls.length, 0);
    assert.equal(existsSync(store), false);
    assert.match(lines[0], /dry run/);
  }
});

test('API error propagates and nothing is stored', async () => {
  const { run, store, lines } = setup({ fail: 'HTTP 409: already exists' });
  await assert.rejects(run('create Acme | acme'), /HTTP 409/);
  assert.equal(existsSync(store), false);
  assert.deepEqual(lines, []);
});

test('write failure names the created alias', async () => {
  const { ctx, run } = setup();
  writeFileSync(path.join(ctx.dataRoot, 'data'), 'a file where the folder should be');
  await assert.rejects(run('create Acme | acme'), /acme\.word123@pass\.test/);
});

test('tabs and newlines in a company cannot shift columns', async () => {
  const { run, store } = setup();
  await run('create Acme\t\nInc | acme');
  assert.match(readFileSync(store, 'utf8').split('\n')[1], /^Acme Inc\tacme\.word123@pass\.test\t7\t/);
});

const TRACKER = `# Applications

| # | Date | Company | Via | Role | Score | Status |
|---|------|---------|-----|------|-------|--------|
| 1 | 2026-12-01 | Low Co | - | PM | 2.9/5 | Evaluated |
| 2 | 2026-12-01 | Acme | - | PM | 3.5/5 | Evaluated |
| 3 | 2026-12-01 | Skipped Co | - | PM | 4.9/5 | SKIP |
| 4 | 2026-12-01 | Kong | - | PM | **4.5/5** | Evaluated |
| 5 | 2026-12-01 | acme | - | BA | 3.1/5 | Evaluated |
| 6 | 2026-12-01 | Done Co | - | PM | 4.0/5 | Evaluated |
`;

test('pending drafts evaluated companies from the tracker, best score first', async () => {
  const { run, lines, posted } = setup({ tracker: TRACKER, rows: `${HEADER}\nDone Co\td@pass.test\t1\t2026-01-01\n` });
  await run('pending');
  assert.deepEqual(lines.slice(0, 2), ['new: Kong -> kong.<word123>@pass.test', 'new: Acme -> acme.<word123>@pass.test']);
  assert.equal(lines.filter((l) => l.startsWith('new:')).length, 2);
  assert.equal(posted().length, 0);
});

test('pending honors min_score and dry run lists names offline', async () => {
  const { run, lines, calls } = setup({ tracker: TRACKER, dryRun: true, settings: { min_score: 4 } });
  await run('pending');
  assert.deepEqual(lines, ['pending: Kong | Done Co']);
  assert.equal(calls.length, 0);
});

test('pending takes eight at a time and draft refuses more', async () => {
  const names = Array.from({ length: 10 }, (_, i) => `Co${i}`);
  const tracker = `| Company | Score | Status |\n|---|---|---|\n${names.map(n => `| ${n} | 4/5 | Evaluated |`).join('\n')}\n`;
  const { run, lines } = setup({ tracker });
  await run('pending');
  assert.equal(lines.filter(l => l.startsWith('new:')).length, 8);
  assert.equal(lines.at(-1), "2 more pending: run 'pending' again after creating any of these; use 'pending 2' only if you created none");
  lines.length = 0;
  await run('pending 2');
  assert.deepEqual(lines.slice(0, 2), ['new: Co8 -> co8.<word123>@pass.test', 'new: Co9 -> co9.<word123>@pass.test']);
  lines.length = 0;
  await run('pending 3');
  assert.deepEqual(lines, ['no page 3: 10 pending']);
  await assert.rejects(run(`draft ${names.join(' | ')}`), /at most 8/);
});

test('create with only a company uses the template prefix', async () => {
  const { run, posted } = setup();
  await run('create Bell & Moss');
  assert.equal(JSON.parse(posted()[0].opts.body).alias_prefix, 'bellmoss');
});

test('create records the alias it made earlier but never heard back about', async () => {
  const lost = { id: 5, email: 'acme.lost1@pass.test', note: 'created by career-ops plugin: Acme', enabled: true };
  const { run, lines, posted, store } = setup({ aliases: [lost] });
  await run('create Acme');
  assert.equal(posted().length, 0);
  assert.match(readFileSync(store, 'utf8'), /^Acme\tacme\.lost1@pass\.test\t5\t/m);
  assert.deepEqual(lines, [
    'This alias was made for Acme earlier but not saved. It is saved now; nothing new was created.',
    'simplelogin alias: acme.lost1@pass.test',
    'Use this address on your resume and application for Acme.',
  ]);
});

test('create does not swap in an earlier alias with a different name', async () => {
  const { run, posted, store } = setup({ aliases: [
    { id: 5, email: 'acme.lost1@pass.test', note: 'created by career-ops plugin: Acme', enabled: true },
  ] });
  await assert.rejects(run('create Acme | jobs'), /already exists[\s\S]*To reuse it/);
  assert.equal(posted().length, 0);
  assert.equal(existsSync(store), false);
});

test('create does not swap in an earlier alias on a different domain', async () => {
  const { run, posted, store } = setup({ aliases: [
    { id: 5, email: 'acme.lost1@pass.test', note: 'created by career-ops plugin: Acme', enabled: true },
  ] });
  await assert.rejects(run('create Acme | acme | other.test'), /already exists[\s\S]*To reuse it/);
  assert.equal(posted().length, 0);
  assert.equal(existsSync(store), false);
});

const aborted = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
// Runs with a clock that jumps `ms` forward once the request matching `after` answers.
const slow = async (ctx, after, ms, work) => {
  const { now } = Date;
  const inner = ctx.fetch;
  let extra = 0;
  Date.now = () => now() + extra;
  ctx.fetch = async (url, opts) => { const res = await inner(url, opts); if (url.includes(after)) extra += ms; return res; };
  try { await work(); } finally { Date.now = now; }
};

test('a create that gets no answer says the alias may have been made', async () => {
  const { run } = setup({ fail: aborted });
  await assert.rejects(run('create Acme'), /did not answer\. The alias may have been made\. Wait a minute, then run the same command again\./);
});

test('a list cut off by no answer prints the command for the rest', async () => {
  const tracker = '| # | Company | Score | Status |\n|---|---|---|---|\n| 1 | Acme | 4/5 | Evaluated |\n| 2 | Globex | 4/5 | Evaluated |\n';
  const { run, lines } = setup({ tracker, fail: aborted });
  await run('create 1 2');
  const at = lines.findIndex((l) => /may have been made\. Wait a minute, then run this:/.test(l));
  assert.notEqual(at, -1);
  assert.match(lines[at + 1], /notify "create 1 2"/);
});

test('no create is started when there is too little time left', async () => {
  const { ctx, run, posted } = setup();
  await slow(ctx, '/api/v2/mailboxes', 11000, () => assert.rejects(run('create Acme'), /too slow right now\. Nothing was created/));
  assert.equal(posted().length, 0);
});

test('each request is limited to the time left', async () => {
  const { ctx, run, posted } = setup();
  await slow(ctx, '/api/v2/mailboxes', 6000, () => run('create Acme'));
  assert.ok(posted()[0].opts.timeoutMs <= 7500);
});

test('the rule allows one rerun after no answer', async () => {
  assert.match(ruleText(), /did not answer[\s\S]*once more/);
});

test('create saves only an earlier alias with exactly the prefix asked for', async () => {
  for (const email of ['acme.jobs.w1@pass.test', 'ac.me.w1@pass.test', 'acme@pass.test']) {
    const { run, posted, store } = setup({ aliases: [{ id: 5, email, note: 'created by career-ops plugin: Acme', enabled: true }] });
    await assert.rejects(run('create Acme'), /already exists[\s\S]*To reuse it/, email);
    assert.equal(posted().length, 0);
    assert.equal(existsSync(store), false, email);
  }
});

test('create does not shorten an alias with no dot to fit the prefix', async () => {
  const { run, store } = setup({ aliases: [{ id: 5, email: 'acme@pass.test', note: 'created by career-ops plugin: Acme', enabled: true }] });
  await assert.rejects(run('create Acme | acm'), /already exists/);
  assert.equal(existsSync(store), false);
});

test('create saves an earlier alias whose prefix has a dot', async () => {
  const { run, posted, store } = setup({ aliases: [{ id: 5, email: 'acme.jobs.w1@pass.test', note: 'created by career-ops plugin: Acme', enabled: true }] });
  await run('create Acme | acme.jobs');
  assert.equal(posted().length, 0);
  assert.match(readFileSync(store, 'utf8'), /acme\.jobs\.w1@pass\.test/);
});

test('create saves an earlier alias that has no random word', async () => {
  const { run, posted, store } = setup({ aliases: [{ id: 5, email: 'acme@own.test', note: 'created by career-ops plugin: Acme', enabled: true }] });
  await run('create Acme | acme | own.test');
  assert.equal(posted().length, 0);
  assert.match(readFileSync(store, 'utf8'), /acme@own\.test/);
});

test('running a create with new again saves the alias it already made', async () => {
  const { run, posted, store } = setup({ aliases: [{ id: 5, email: 'acme.w1@pass.test', note: 'created by career-ops plugin: Acme', enabled: true }] });
  await run('create Acme | acme | pass.test | new');
  assert.equal(posted().length, 0);
  assert.match(readFileSync(store, 'utf8'), /acme\.w1@pass\.test/);
});

const withTracker = async (value, work) => {
  const before = process.env.CAREER_OPS_TRACKER;
  process.env.CAREER_OPS_TRACKER = value;
  try { await work(); } finally {
    if (before === undefined) delete process.env.CAREER_OPS_TRACKER; else process.env.CAREER_OPS_TRACKER = before;
  }
};
const sheet = (company) => `| # | Company | Score | Status |\n|---|---|---|---|\n| 7 | ${company} | 4/5 | Evaluated |\n`;

test('a tracker number is read from the tracker CAREER_OPS_TRACKER names', async () => {
  const moved = path.join(mkdtempSync(path.join(tmpdir(), 'sl-')), 'moved.md');
  writeFileSync(moved, sheet('Globex'));
  // A relative value is anchored to the career-ops code folder, where plugins.mjs
  // runs from. That is not where the plugin or the user's data is installed.
  const code = mkdtempSync(path.join(tmpdir(), 'sl-code-'));
  const script = process.argv[1];
  process.argv[1] = path.join(code, 'plugins.mjs');
  try {
    for (const value of [moved, path.relative(code, moved)]) {
      const { run, posted } = setup({ tracker: sheet('Acme') });
      await withTracker(value, () => run('create 7'));
      assert.equal(JSON.parse(posted()[0].opts.body).alias_prefix, 'globex', value);
    }
  } finally { process.argv[1] = script; }
});

test('a CAREER_OPS_TRACKER that is missing does not fall back to another tracker', async () => {
  const { run, posted } = setup({ tracker: sheet('Acme') });
  await withTracker('/nowhere/tracker.md', () => assert.rejects(run('create 7'), /no tracker found \(\/nowhere\/tracker\.md\)/));
  assert.equal(posted().length, 0);
});

test('use refuses a disabled alias', async () => {
  const { run, store } = setup({ aliases: [{ id: 9, email: 'old@pass.test', enabled: false }] });
  await assert.rejects(run('use Acme | old@pass.test'), /disabled/);
  assert.equal(existsSync(store), false);
});

test('a setting that is not text is reported, not crashed on', async () => {
  const { run } = setup({ settings: { prefix_template: { company: null } } });
  await assert.rejects(run('draft Acme'), /quote it/);
});

test('a search that hits the page limit does not claim the alias is new', async () => {
  const aliases = Array.from({ length: 200 }, (_, i) => ({ id: i, email: `x${i}@pass.test`, note: 'ai', enabled: true }));
  const { run, lines } = setup({ aliases });
  await run('draft AI');
  assert.match(lines[0], /^search incomplete: AI/);
});

test('prefixes drop accents, stay within 40 and are never empty', async () => {
  const { run, lines } = setup();
  await run(`draft Nestl\u00e9 | ${'a'.repeat(47)} | \u682a\u5f0f\u4f1a\u793e`);
  assert.equal(lines[0], 'new: Nestl\u00e9 -> nestle.<word123>@pass.test');
  assert.ok(lines[1].endsWith(`-> ${'a'.repeat(40)}.<word123>@pass.test`));
  assert.match(lines[2], /\(choose a prefix\)$/);
});

test('the reuse command is quoted safely and a disabled one says to enable it', async () => {
  const made = (enabled) => ({ id: 5, email: 'oreilly.w1@pass.test', note: "created by career-ops plugin: O'Reilly", enabled });
  await assert.rejects(setup({ aliases: [made(true)] }).run("create O'Reilly | jobs"), (err) => err.message.includes(`notify "use O'Reilly | oreilly.w1@pass.test"`));
  await assert.rejects(setup({ aliases: [made(false)] }).run("create O'Reilly"), /disabled: enable it/);
});

test('pending keeps non-Latin company names and drops placeholders', async () => {
  const tracker = '| Company | Score | Status |\n|---|---|---|\n| \u682a\u5f0f\u4f1a\u793e | 4/5 | Evaluated |\n| ? | 4/5 | Evaluated |\n';
  const { run, lines } = setup({ tracker, dryRun: true });
  await run('pending');
  assert.deepEqual(lines, ['pending: \u682a\u5f0f\u4f1a\u793e']);
});

test('an empty plugins.yml value does not hide the saved setting', async () => {
  const { run, lines } = setup({ settings: { domain: null, mailbox: '' } });
  await run('default other.test');
  lines.length = 0;
  await run('draft Acme');
  assert.equal(lines[0], 'new: Acme -> acme.<word123>@other.test');
});

test('create dry run before setup does not print undefined', async () => {
  const { run, lines } = setup({ dryRun: true, settings: {} });
  await run('create Acme');
  assert.match(lines[0], /\(no domain, run setup\)/);
});

const rulePath = (ctx) => path.join(ctx.dataRoot, 'modes', '_custom.md');
const writeRules = (ctx, text) => {
  mkdirSync(path.dirname(rulePath(ctx)), { recursive: true });
  writeFileSync(rulePath(ctx), text);
};

test('add rule explains itself, then confirm reports setup done', async () => {
  const { run, ctx, lines } = setup({ settings: {} });
  writeRules(ctx, 'mine\n');
  await run('add rule');
  assert.deepEqual(lines.slice(0, 4), [
    'Step 2 of 2: Add custom rule',
    '',
    "The following custom rule tells your AI assistant to propose an email alias for each company in the pipeline's workflow, get your approval, and use it on your resume and applications instead of your real email.",
    '',
  ]);
  assert.match(lines[4], /^Here is the text that will be added to .*_custom\.md:$/);
  assert.match(lines.at(-1), /^Nothing written yet\. Check the file for another alias rule under a different name, then run:\n.*"add rule confirm"$/);
  lines.length = 0;
  await run('add rule confirm');
  assert.match(lines[0], /^Rule written to .*_custom\.md\. To remove it/);
  assert.equal(lines[1], 'Step 2 of 2 completed. Setup is done.');
});

test('add rule previews the change and writes nothing', async () => {
  const { run, ctx, lines, calls } = setup({ settings: {} });
  writeRules(ctx, '# Mine\n');
  await run('add rule');
  const out = lines.join('\n');
  assert.ok(out.includes(rulePath(ctx)));
  assert.match(out, /\[R-ALIAS\]/);
  assert.match(out, /nothing written/i);
  assert.match(out, /notify "add rule confirm"/);
  assert.equal(readFileSync(rulePath(ctx), 'utf8'), '# Mine\n');
  assert.equal(calls.length, 0);
});

test('add rule confirm appends once and keeps what was there', async () => {
  const { run, ctx, lines } = setup({ settings: {} });
  writeRules(ctx, '# My rules\n\n- **[R-OTHER]** keep me');
  await run('add rule confirm');
  const first = readFileSync(rulePath(ctx), 'utf8');
  assert.ok(first.startsWith('# My rules\n\n- **[R-OTHER]** keep me\n\n<!-- simplelogin-rule:start -->\n'));
  assert.ok(first.endsWith('<!-- simplelogin-rule:end -->\n'));
  assert.match(first, /For any other name do not\s+run a command/);
  lines.length = 0;
  await run('add rule confirm');
  assert.equal(readFileSync(rulePath(ctx), 'utf8'), first);
  assert.match(lines[0], /already up to date/);
});

test('add rule leaves a missing rules file to career-ops onboarding', async () => {
  const { run, ctx } = setup({ settings: {} });
  await assert.rejects(run('add rule confirm'), /node doctor\.mjs/);
  assert.equal(existsSync(rulePath(ctx)), false);
});

test('add rule updates only its own block', async () => {
  const { run, ctx } = setup({ settings: {} });
  writeRules(ctx, 'before\n<!-- simplelogin-rule:start -->\n- **[R-ALIAS]** old text\n<!-- simplelogin-rule:end -->\nafter\n');
  await run('add rule confirm');
  const text = readFileSync(rulePath(ctx), 'utf8');
  assert.ok(text.startsWith('before\n<!-- simplelogin-rule:start -->\n'));
  assert.ok(text.endsWith('<!-- simplelogin-rule:end -->\nafter\n'));
  assert.ok(!text.includes('old text'));
});

test('add rule will not add a second alias rule or touch broken markers', async () => {
  for (const [text, pattern] of [
    ['- **[R-ALIAS] mine.** ask me\n', /already has an \[R-ALIAS\]/],
    ['<!-- simplelogin-rule:start -->\nhalf\n', /only one simplelogin marker/],
  ]) {
    const { run, ctx, lines } = setup({ settings: {} });
    writeRules(ctx, text);
    await assert.rejects(run('add rule confirm'), pattern);
    assert.equal(readFileSync(rulePath(ctx), 'utf8'), text);
    assert.deepEqual(lines, []);
  }
});

test('add rule confirm writes nothing on a dry run', async () => {
  const { run, ctx } = setup({ settings: {}, dryRun: true });
  writeRules(ctx, '# Mine\n');
  await run('add rule confirm');
  assert.equal(readFileSync(rulePath(ctx), 'utf8'), '# Mine\n');
});

test('saving a domain points assistant users to add rule', async () => {
  const { run, lines } = setup({ settings: {} });
  await run('default passmail.net');
  assert.ok(lines.includes(`${CMD} "add rule"`));
});

test('add rule preview shows an existing alias rule next to the new one', async () => {
  const { run, ctx, lines } = setup({ settings: {} });
  writeRules(ctx, '- **[R-ALIAS] mine.** ask me\n');
  await run('add rule');
  const out = lines.join('\n');
  assert.match(out, /existing rule at lines 1-1/);
  assert.match(out, /- \*\*\[R-ALIAS\] mine/);
  assert.match(out, /Per-company email alias/);
  assert.match(out, /remove the old one first/);
});

test('draft finds the plugin\'s own alias by its note', async () => {
  const { run, lines } = setup({ aliases: [{ id: 4, email: 'x1@pass.test', note: 'created by career-ops plugin: Acme', enabled: true }] });
  await run('draft Acme');
  assert.equal(lines[0], 'found: Acme -> x1@pass.test');
});

test('add rule confirm refuses a file that is not UTF-8', async () => {
  const { run, ctx } = setup({ settings: {} });
  const bytes = Buffer.from('caf\xe9\n', 'latin1');
  writeRules(ctx, bytes);
  await assert.rejects(run('add rule confirm'), /not UTF-8/);
  assert.deepEqual(readFileSync(rulePath(ctx)), bytes);
});

test('add rule confirm writes through a symlink and leaves no temp file', async () => {
  const { run, ctx } = setup({ settings: {} });
  const real = path.join(ctx.dataRoot, 'real.md');
  writeFileSync(real, 'mine\n');
  mkdirSync(path.dirname(rulePath(ctx)), { recursive: true });
  symlinkSync(real, rulePath(ctx));
  await run('add rule confirm');
  assert.ok(lstatSync(rulePath(ctx)).isSymbolicLink());
  assert.match(readFileSync(real, 'utf8'), /^mine\n\n<!-- simplelogin-rule:start -->/);
  assert.deepEqual(readdirSync(path.dirname(rulePath(ctx))), ['_custom.md']);
});

test('a store without a header keeps its first row', async () => {
  for (const rows of ['Acme\tmine@pass.test\t1\t2026-01-01\n', '\ufeffcompany\talias\talias_id\tcreated\nAcme\tmine@pass.test\t1\t2026-01-01\n']) {
    const { run, lines, calls } = setup({ rows });
    await run('create Acme');
    assert.deepEqual(lines, ['simplelogin alias: mine@pass.test']);
    assert.equal(calls.length, 0);
  }
});

test('create finds its earlier alias in an account with many similar ones', async () => {
  const aliases = Array.from({ length: 230 }, (_, i) => ({ id: i, email: `x${i}@pass.test`, enabled: true }));
  aliases.push({ id: 999, email: 'x.old@pass.test', note: 'created by career-ops plugin: X', enabled: true });
  const { run, posted } = setup({ aliases });
  await run('create X');
  assert.equal(posted().length, 0);
});

test('create stops when the duplicate check cannot finish', async () => {
  const aliases = Array.from({ length: 230 }, (_, i) => ({ id: i, email: `x${i}@pass.test`, note: 'created by career-ops plugin: X2', enabled: true }));
  const { run, posted } = setup({ aliases });
  await assert.rejects(run('create X'), /could not check/);
  assert.equal(posted().length, 0);
});

test('add rule shows a whole multi-line rule and ignores a mere mention', async () => {
  const a = setup({ settings: {} });
  writeRules(a.ctx, 'top\n- **[R-ALIAS] mine.** first\n  second line\n  third line\n\n- other\n');
  await a.run('add rule');
  assert.match(a.lines.join('\n'), /lines 2-4[\s\S]*second line\n {2}third line/);
  const b = setup({ settings: {} });
  writeRules(b.ctx, 'see [R-ALIAS] elsewhere\n');
  await b.run('add rule confirm');
  assert.match(readFileSync(rulePath(b.ctx), 'utf8'), /simplelogin-rule:start/);
});

test('an alias rule after the managed block still blocks the write', async () => {
  const { run, ctx } = setup({ settings: {} });
  const text = '<!-- simplelogin-rule:start -->\nx\n<!-- simplelogin-rule:end -->\n- **[R-ALIAS] later.**\n';
  writeRules(ctx, text);
  await assert.rejects(run('add rule confirm'), /already has an \[R-ALIAS\]/);
  assert.equal(readFileSync(rulePath(ctx), 'utf8'), text);
});

test('markers out of order are left alone', async () => {
  const { run, ctx } = setup({ settings: {} });
  const text = '<!-- simplelogin-rule:end -->\n<!-- simplelogin-rule:start -->\n';
  writeRules(ctx, text);
  await assert.rejects(run('add rule confirm'), /out of order/);
  assert.equal(readFileSync(rulePath(ctx), 'utf8'), text);
});

test('the rule does not assume a resume gate', async () => {
  const { run, ctx, lines } = setup({ settings: {} });
  writeRules(ctx, 'x\n');
  await run('add rule');
  assert.match(lines.join(' '), /if there is a resume gate/);
});

test('a template that cannot work is refused and the company survives truncation', async () => {
  for (const prefix_template of ['Jobs.{company}', `${'long-'.repeat(8)}{company}`, 'jobs', '{company}{company}']) {
    const { run, posted } = setup({ settings: { domain: 'pass.test', prefix_template } });
    await assert.rejects(run('draft Acme'), /prefix template/);
    await assert.rejects(run('create Acme'), /prefix template/);
    assert.equal(posted().length, 0);
  }
  await assert.rejects(setup().run('default pass.test | Jobs.{company}'), /prefix template/);
  const { run, posted } = setup({ settings: { domain: 'pass.test', prefix_template: '{company}-jobs' } });
  await run(`create ${'a'.repeat(47)}`);
  assert.equal(JSON.parse(posted()[0].opts.body).alias_prefix, `${'a'.repeat(35)}-jobs`);
});

test('an unverified mailbox is not used', async () => {
  const { run, posted } = setup({ unverified: true, settings: { domain: 'pass.test', mailbox: 'jobs@box.test' } });
  await assert.rejects(run('create Acme'), /not found or not verified/);
  assert.equal(posted().length, 0);
});

test('setup keeps previously saved settings', async () => {
  const { run, ctx } = setup({ settings: {} });
  await run('default pass.test | jobs.{company}');
  await run('default other.test');
  const saved = JSON.parse(readFileSync(path.join(ctx.dataRoot, 'data', 'simplelogin-settings.json'), 'utf8'));
  assert.deepEqual(saved, { domain: 'other.test', prefix_template: 'jobs.{company}' });
});

test('no command is printed for a name a shell could run', async () => {
  for (const name of ['Acme $(id)', 'Acme `id`', 'Acme" & calc', 'Acme %PATH%', 'Acme\u201d; calc', 'Acme ^ x', 'Acme!', 'A\\B']) {
    const { run, lines } = setup();
    await run(`draft ${name}`);
    assert.ok(!lines.some((l) => l.startsWith(CMD) && l.includes('Acme')), name);
    assert.ok(lines.some((l) => l.includes('type the command yourself')), name);
  }
});

test('ordinary punctuation still gets a command', async () => {
  const { run, lines } = setup();
  await run('draft Bell & Moss (US), Inc. + Co');
  assert.ok(lines.includes(`${CMD} "create Bell & Moss (US), Inc. + Co"`));
});

test('control and direction characters never reach the terminal', async () => {
  const { run, lines } = setup({ aliases: [{ id: 1, email: 'acme.\u001b[2Jx@pass.test', enabled: true }] });
  await run('draft Acme\u001b[31m\u202eevil | Acme');
  assert.doesNotMatch(lines.join(''), /[\u001b\u202e]/);
});

test('an edited name is checked against the account before creating', async () => {
  const aliases = [{ id: 8, email: 'bellmoss.lantern222@other.test', enabled: true }];
  const a = setup({ aliases });
  await assert.rejects(a.run('create Bell & Moss Studio | bellmoss'), /already have bellmoss\.lantern222@other\.test/);
  assert.equal(a.posted().length, 0);
  assert.ok(a.lines.includes(`${CMD} "use Bell & Moss Studio | bellmoss.lantern222@other.test"`));
  assert.ok(a.lines.includes(`${CMD} "create Bell & Moss Studio | bellmoss | pass.test | new"`));
  await a.run('create Bell & Moss Studio | bellmoss | pass.test | new');
  assert.equal(a.posted().length, 1);
});

test('a disabled match is named but not offered for reuse', async () => {
  const { run, lines, posted } = setup({ aliases: [{ id: 8, email: 'acme.old@pass.test', enabled: false }] });
  await assert.rejects(run('create Acme'), /acme\.old@pass\.test \(disabled\)/);
  assert.ok(!lines.some((l) => l.includes('"use ')));
  assert.equal(posted().length, 0);
});

test('a name nobody has is created without extra steps', async () => {
  const { run, posted } = setup({ aliases: [{ id: 8, email: 'bellmossfan.x@pass.test', enabled: true }] });
  await run('create Bell & Moss Studio | bellmoss');
  assert.equal(posted().length, 1);
});

test('an unknown employer never gets or shares an alias', async () => {
  for (const message of ['create ? | agencya', 'use ? | a@pass.test']) {
    const { run, posted, store } = setup();
    await assert.rejects(run(message), /unknown employer[\s\S]*Agency client 34/);
    assert.equal(posted().length, 0);
    assert.equal(existsSync(store), false);
  }
  const { run, lines, calls } = setup();
  await run('draft ?');
  assert.match(lines[0], /^skipped: \? -> unknown employer/);
  assert.ok(!calls.some((c) => c.url.includes('/v2/aliases')));
});

const NUMBERED = [
  '| # | Company | Via | Score | Status |', '|---|---|---|---|---|',
  '| 12 | Globex | — | 4.3/5 | Evaluated |',
  '| 34 | Bell & Moss | — | 4.2/5 | Evaluated |',
  '| 269 | ? | Otto | 4.0/5 | Evaluated |',
  '| 300 | Low Co | — | 1.0/5 | SKIP |',
  '| 301 | 1010 | — | 4.0/5 | Evaluated |',
  '| 1010 | Other Co | — | 4.0/5 | Evaluated |',
  '| 302 | 777 | — | 4.0/5 | Evaluated |',
].join('\n') + '\n';

test('draft takes tracker numbers, with or without #, whatever the score or status', async () => {
  for (const message of ['draft 12 300', 'draft #12, #300', 'draft 12 | 300']) {
    const { run, lines, posted } = setup({ tracker: NUMBERED });
    await run(message);
    assert.deepEqual(lines.slice(0, 2), ['new: Globex -> globex.<word123>@pass.test', 'new: Low Co -> lowco.<word123>@pass.test'], message);
    assert.ok(lines.includes(`${CMD} "create 12 300"`), lines.join('\n'));
    assert.equal(posted().length, 0);
  }
});

test('a tracker number with an unknown employer gets the agency label', async () => {
  const { run, lines } = setup({ tracker: NUMBERED });
  await run('draft 269');
  assert.equal(lines[0], 'new: Otto client 269 -> ottoclient269.<word123>@pass.test');
});

test('create and use take a tracker number', async () => {
  const a = setup({ tracker: NUMBERED });
  await a.run('create 34 | bellmoss');
  assert.equal(JSON.parse(a.posted()[0].opts.body).alias_prefix, 'bellmoss');
  assert.match(readFileSync(a.store, 'utf8'), /^Bell & Moss\t/m);
  const b = setup({ tracker: NUMBERED, aliases: [{ id: 5, email: 'gl@pass.test', enabled: true }] });
  await b.run('use 12 | gl@pass.test');
  assert.match(readFileSync(b.store, 'utf8'), /^Globex\tgl@pass\.test/m);
});

test('create takes several tracker numbers and skips the ones it cannot make', async () => {
  const { run, lines, posted, store } = setup({ tracker: NUMBERED, rows: `${HEADER}\nGlobex\told@pass.test\t1\t2026-01-01\n`, aliases: [{ id: 2, email: 'bellmoss.x@pass.test', enabled: true }] });
  await run('create 12 34 269');
  assert.deepEqual(posted().map((c) => JSON.parse(c.opts.body).alias_prefix), ['ottoclient269']);
  assert.ok(lines.includes('have: Globex -> old@pass.test'), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('skipped: Bell & Moss: you already have bellmoss.x@pass.test')), lines.join('\n'));
  assert.ok(lines.includes('created: Otto client 269 -> ottoclient269.word123@pass.test'), lines.join('\n'));
  assert.equal(lines.at(-2), '1 created, 2 not created');
  assert.match(readFileSync(store, 'utf8'), /^Otto client 269\t/m);
});

test('a number that is not in the tracker stops everything', async () => {
  for (const message of ['create 12 999', 'draft 12 999']) {
    const { run, calls } = setup({ tracker: NUMBERED });
    await assert.rejects(run(message), /999 is not in your tracker/);
    assert.equal(calls.length, 0);
  }
});

test('several numbers cannot share a custom name, and there is a limit', async () => {
  for (const [message, pattern] of [['create 12 34 | jobs', /one tracker number/], ['use 12 34 | a@pass.test', /one tracker number/], ['create 1 2 3 4 5 6 7 8 9', /at most 8/]]) {
    const { run, calls } = setup({ tracker: NUMBERED });
    await assert.rejects(run(message), pattern);
    assert.equal(calls.length, 0);
  }
});

test('digits that are also a company name stop only when both exist', async () => {
  await assert.rejects(setup({ tracker: NUMBERED }).run('draft 1010'), /both a tracker number and a company name/);
  const { run, lines } = setup({ tracker: NUMBERED });
  await run('draft 777');
  assert.equal(lines[0], 'new: 777 -> 777.<word123>@pass.test');
});

test('create stops starting new aliases before the time limit and says what is left', async () => {
  const { run, ctx, lines, posted } = setup({ tracker: NUMBERED });
  const real = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const fetch = ctx.fetch;
    ctx.fetch = async (url, opts) => { if (url.endsWith('/custom/new')) now += 10000; return fetch(url, opts); };
    await run('create 12 34 269');
  } finally {
    Date.now = real;
  }
  assert.equal(posted().length, 1);
  assert.ok(lines.includes(`${CMD} "create 34 269"`), lines.join('\n'));
});

test('create and use end by saying where the address goes', async () => {
  const a = setup();
  await a.run('create Acme');
  assert.deepEqual(a.lines, ['simplelogin alias: acme.word123@pass.test', 'Use this address on your resume and application for Acme.']);
});

test('create stops at five and says to wait, keeping what was made', async () => {
  const names = Array.from({ length: 8 }, (_, i) => `Co${i}`);
  const tracker = `| # | Company | Score | Status |\n|---|---|---|---|\n${names.map((n, i) => `| ${i + 1} | ${n} | 4/5 | Evaluated |`).join('\n')}\n`;
  const { run, lines, posted } = setup({ tracker });
  await run('create 1 2 3 4 5 6 7 8');
  assert.equal(posted().length, 5);
  const i = lines.indexOf('SimpleLogin allows 5 new aliases a minute. Wait a minute, then run:');
  assert.equal(lines[i + 1], `${CMD} "create 6 7 8"`, lines.join('\n'));
  assert.equal(lines.at(-2), '5 created, 0 not created');
});

test('a rate limit from SimpleLogin says to wait', async () => {
  const limited = Object.assign(new Error('HTTP 429'), { status: 429 });
  const one = setup({ fail: limited });
  await assert.rejects(one.run('create Acme'), /rate limiting.*wait a minute/i);
  const many = setup({ tracker: NUMBERED, fail: limited });
  await many.run('create 12 34');
  assert.ok(many.lines.includes(`${CMD} "create 12 34"`), many.lines.join('\n'));
});

test('pending and the saved screen say how to pick by tracker number', async () => {
  const PICK_NUMBERS = '  node plugins.mjs run simplelogin notify "draft <number> <number>"';
  const a = setup({ tracker: NUMBERED });
  await a.run('pending');
  assert.ok(a.lines.includes(PICK_NUMBERS), a.lines.join('\n'));
  const b = setup({ settings: {} });
  await b.run('default passmail.net');
  assert.ok(b.lines.includes(PICK_NUMBERS), b.lines.join('\n'));
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /notify "create 12 27 34"/);
});

test('pending names the rows with an unknown employer and offers a label', async () => {
  const { run, lines, ctx } = setup();
  mkdirSync(path.join(ctx.dataRoot, 'data'), { recursive: true });
  writeFileSync(path.join(ctx.dataRoot, 'data', 'applications.md'), [
    '| # | Company | Via | Score | Status |', '|---|---|---|---|---|',
    '| 34 | ? | Agency | 4.0/5 | Evaluated |', '| 140 | ? | — | 4.0/5 | Evaluated |',
    '| 141 | ? | Old | 4.0/5 | Applied |',
  ].join('\n'));
  await run('pending');
  assert.deepEqual(lines, [
    'skipped: tracker #34 has an unknown employer. To give it its own alias:', `${CMD} "create Agency client 34"`,
    'skipped: tracker #140 has an unknown employer. To give it its own alias:', `${CMD} "create Unknown client 140"`,
    'nothing pending',
  ]);
});

test('the assistant rule covers the places the real address slips through', async () => {
  const { run, lines } = setup();
  await run('draft Acme');
  const rule = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8').split('const RULE = `')[1].split('const USAGE')[0].replace(/\s+/g, ' ');
  for (const need of [/follow-up/, /thank-you/, /account sign-up/, /second application/, /prepare-application/, /already has for me/, /unknown employer/]) assert.match(rule, need);
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.ok(readme.includes(rule.split('`;')[0].replaceAll('\\`', '`').replaceAll('\\\\', '\\').trim()), 'README shows the same rule');
});

test('sending is explained and reverse aliases are left to the user', async () => {
  const text = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const rule = text('index.mjs').split('const RULE = `')[1].split('const USAGE')[0];
  for (const need of [/Replies in a thread/, /shows my real address/, /tell me/, /Never create a reverse alias/, /by design/]) assert.match(rule, need);
  assert.doesNotMatch(rule, /same alias in follow-up/);
  assert.match(text('README.md'), /never creates reverse aliases\. This is a design decision/);
  assert.doesNotMatch(text('index.mjs'), /\/contacts/);
});

test('Proton users are warned that turning on sync cannot be undone', async () => {
  const proton = setup({ settings: {} });
  await proton.run('default passmail.net');
  const shown = proton.lines.join('\n');
  assert.match(shown, /enable sync in Proton Pass settings/);
  assert.match(shown, /WARNING: Once enabled, this setting cannot be disabled\./);
  const other = setup({ settings: {} });
  await other.run('default pass.test');
  assert.doesNotMatch(other.lines.join('\n'), /sync/);
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.match(readme, /permanent and cannot be reversed/);
  assert.match(readme, /Aliases out of sync/);
});

test('Proton users are told how to get a different Proton domain', async () => {
  const { run, lines } = setup({ settings: {} });
  await run('setup');
  const i = lines.findIndex((l) => l.includes('Not available to this plugin'));
  assert.match(lines[i + 1], /Proton users: only your default Proton domain is offered/);
  assert.match(lines[i + 1], /Proton Pass \(Settings, Aliases\)/);
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  for (const need of [/only their Proton default domain/, /Custom domains/, /not been tested and is not currently supported/, /open an issue/]) assert.match(readme, need);
});

const source = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const ruleText = () => source('index.mjs').split('const RULE = `')[1].split('`;\nconst USAGE')[0].replace(/\s+/g, ' ');

test('the assistant composes commands only from shell-safe names', async () => {
  const rule = ruleText();
  assert.ok(!rule.includes("'\\\\''"), 'no single-quote escaping recipe');
  assert.match(rule, /only letters, digits, spaces and \. , _ \( \) & \+ ' \{ \} @ - \/ : # ’ ‘ – —/);
  assert.match(rule, /read \\?`data\/simplelogin-aliases\.tsv/);
  assert.match(rule, /do not run a command/);
  assert.match(rule, /notify "draft <company> \| <company>"/);
  assert.doesNotMatch(source('skill.md'), /notify '|'\\''/);
});

test('an alias another company already uses is flagged', async () => {
  const { run, lines } = setup({ aliases: [{ id: 3, email: 'acme.w0@pass.test', enabled: true, note: 'created by career-ops plugin: Acme Management' }] });
  await run('draft Acme');
  assert.ok(lines.some((l) => /^found: Acme -> .*already used for Acme Management/.test(l)), lines.join('\n'));
  lines.length = 0;
  await assert.rejects(run('create Acme | acme'), /already have/);
  assert.ok(lines.some((l) => /already used for Acme Management/.test(l)), lines.join('\n'));
});

test('use explains how to record an address that is not an alias, and the hand line works', async () => {
  const { run, lines, ctx, store } = setup();
  await assert.rejects(run('use Acme | me@real.test'), /SimpleLogin aliases only[\s\S]*simplelogin-aliases\.tsv/);
  mkdirSync(path.dirname(store), { recursive: true });
  writeFileSync(store, 'Acme\tme@real.test\n');
  await run('draft Acme');
  assert.ok(lines.includes('have: Acme -> me@real.test'));
  assert.ok(ctx);
  assert.match(ruleText(), /SimpleLogin aliases only/);
  assert.match(source('README.md'), /SimpleLogin aliases only/);
});

test('no single-quoted command is shown anywhere it would be pasted', async () => {
  assert.doesNotMatch(source('README.md'), /simplelogin notify '(?!\n)[^\n]*'\n/);
  assert.doesNotMatch(source('index.mjs'), /notify '[a-z]/);
});

test('the rule treats a refused create as a choice to show, not a draft to rerun', async () => {
  const rule = ruleText();
  assert.match(rule, /nothing was created/);
  assert.match(rule, /\| new\\?` only if I say so/);
});

test('new still refuses an alias the plugin already made for the company', async () => {
  const { run, posted } = setup({ aliases: [{ id: 4, email: 'other.x@pass.test', enabled: true, note: 'created by career-ops plugin: Acme' }] });
  await assert.rejects(run('create Acme | acme | pass.test | new'), /already exists for Acme/);
  assert.equal(posted().length, 0);
});

test('an alias with no random word still counts as the same name', async () => {
  const { run, posted } = setup({ aliases: [{ id: 5, email: 'bellmoss@own.test', enabled: true }] });
  await assert.rejects(run('create Bell & Moss | bellmoss'), /already have bellmoss@own\.test/);
  assert.equal(posted().length, 0);
});

test('create stops when the check for an edited name cannot finish', async () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ id: i, email: `zz.acme${i}@pass.test`, enabled: true, note: '' }));
  const { run, posted } = setup({ aliases: many });
  await assert.rejects(run('create Umbrella | acme'), /could not check/);
  assert.equal(posted().length, 0);
});

test('skipped rows show on page 1 only and go away once their label is stored', async () => {
  const { run, lines, ctx, store } = setup();
  mkdirSync(path.join(ctx.dataRoot, 'data'), { recursive: true });
  const rows = Array.from({ length: 10 }, (_, i) => `| ${i + 1} | Co${i} | — | 4.0/5 | Evaluated |`);
  writeFileSync(path.join(ctx.dataRoot, 'data', 'applications.md'),
    ['| # | Company | Via | Score | Status |', '|---|---|---|---|---|', ...rows, '| 34 | ? | Agency | 4.0/5 | Evaluated |'].join('\n'));
  await run('pending 2');
  assert.ok(!lines.some((l) => l.startsWith('skipped:')));
  writeFileSync(store, 'Agency client 34\tx@pass.test\n');
  lines.length = 0;
  await run('pending');
  assert.ok(!lines.some((l) => l.startsWith('skipped:')));
});

test('draft searches a name once whatever its case, and matches the template', async () => {
  const one = setup();
  await one.run('draft Globex');
  const queries = one.calls.filter((c) => c.url.includes('/v2/aliases')).map((c) => JSON.parse(c.opts.body).query.toLowerCase());
  assert.equal(new Set(queries).size, queries.length, queries.join());
  const two = setup({ settings: { domain: 'pass.test', prefix_template: 'jobs.{company}' }, aliases: [{ id: 6, email: 'jobs.acme.z@pass.test', enabled: true, note: '' }] });
  await two.run('draft Acme');
  assert.ok(two.lines.includes('found: Acme -> jobs.acme.z@pass.test'), two.lines.join('\n'));
});

test('setup never puts another mailbox in a command', async () => {
  const lines = [];
  const reply = (body) => ({ json: async () => body });
  const fetch = async (url) => reply(url.endsWith('/mailboxes')
    ? { mailboxes: [{ email: 'm@x.test', default: true, verified: true }, { email: 'a=b@x.test', verified: true }] }
    : { suffixes: [{ suffix: '.w@pass.test', signed_suffix: 's' }] });
  const { ctx } = setup({ settings: {} });
  await plugin.notify({ message: 'setup' }, { ...ctx, fetch, log: (l) => lines.push(l) });
  assert.ok(!lines.includes(null) && !lines.includes('null'), lines.join('\n'));
  assert.equal(lines.at(-1), PICK);
  assert.ok(!lines.some((l) => l.includes(CMD) && l.includes('a=b@x.test')));
});

test('ordinary punctuation in names still gets a command; shell characters never do', async () => {
  for (const name of ['L’Oréal', 'Coca-Cola/Pepsi', 'Team: A #1 – B']) {
    const { run, lines } = setup();
    await run(`draft ${name}`);
    assert.ok(lines.includes(`${CMD} "create ${name}"`), `${name}\n${lines.join('\n')}`);
  }
  for (const name of ['Yahoo!', 'A $B', 'A `b`', 'A \\ b', 'A %B%', 'A “b”']) {
    const { run, lines } = setup();
    await run(`draft ${name}`);
    assert.ok(!lines.some((l) => l.includes(`"create ${name}`)), name);
  }
  assert.match(source('README.md'), /single quotes/);
});

test('a shared match also offers a separate alias', async () => {
  const { run, lines } = setup({ aliases: [{ id: 3, email: 'acme.w0@pass.test', enabled: true, note: 'created by career-ops plugin: Acme Management' }] });
  await run('draft Acme');
  assert.ok(lines.includes(`${CMD} "create Acme | acme | pass.test | new"`), lines.join('\n'));
});

test('an alias recorded for another company is flagged even without a note', async () => {
  const { run, lines, store } = setup({ aliases: [{ id: 3, email: 'acme.w0@pass.test', enabled: true, note: '' }] });
  mkdirSync(path.dirname(store), { recursive: true });
  writeFileSync(store, 'Acme Management\tacme.w0@pass.test\n');
  await run('draft Acme');
  assert.ok(lines.includes('found: Acme -> acme.w0@pass.test (already used for Acme Management)'), lines.join('\n'));
});

test('punctuation in either name does not hide an existing alias', async () => {
  for (const [have, typed] of [['bell-moss', 'bellmoss'], ['bellmoss', 'bell-moss'], ['bel_lmoss', 'bellmoss'], ['bellm.oss', 'bell_moss'], ['z-qv', 'zqv'], ['zq-v', 'zqv']]) {
    const { run, posted } = setup({ aliases: [{ id: 7, email: `${have}.z9@pass.test`, enabled: true, note: '' }] });
    await assert.rejects(run(`create Zed | ${typed}`), /already have/, `${have} / ${typed}`);
    assert.equal(posted().length, 0, `${have} / ${typed}`);
  }
  const { run, lines } = setup({ aliases: [{ id: 7, email: 'bell-moss.z9@pass.test', enabled: true, note: '' }] });
  await run('draft BellMoss');
  assert.ok(lines.includes('found: BellMoss -> bell-moss.z9@pass.test'), lines.join('\n'));
});

test('two punctuation marks in an existing alias are still caught at create', async () => {
  const { run, posted } = setup({ aliases: [{ id: 7, email: 'blue-cross-shield.z9@pass.test', enabled: true, note: '' }] });
  await assert.rejects(run('create Zed | bluecrossshield'), /already have/);
  assert.equal(posted().length, 0);
});

test('ignoring punctuation does not match a longer name, and typing is kept as is', async () => {
  const { run, posted } = setup({ aliases: [
    { id: 7, email: 'acme-management.z9@pass.test', enabled: true, note: '' },
    { id: 8, email: 'bellmossfan.z9@pass.test', enabled: true, note: '' },
  ] });
  await run('create Zed | acme');
  await run('create Zed2 | bell-moss');
  assert.deepEqual(posted().map((c) => JSON.parse(c.opts.body).alias_prefix), ['acme', 'bell-moss']);
});

test('short names are searched without fragments that match everything', async () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ id: 100 + i, email: `mail${i}.ai@pass.test`, enabled: true, note: '' }));
  const { run, lines } = setup({ aliases: many });
  await run('draft hexAI');
  assert.ok(lines.includes('new: hexAI -> hexai.<word123>@pass.test'), lines.join('\n'));
  for (const [have, typed] of [['hex-ai', 'hexai'], ['he-xai', 'hexai'], ['ac-me', 'acme'], ['a-cme', 'acme']]) {
    const t = setup({ aliases: [...many, { id: 7, email: `${have}.z9@pass.test`, enabled: true, note: '' }] });
    await assert.rejects(t.run(`create Zed | ${typed}`), /already have/, `${have} / ${typed}`);
  }
});

const notes = (n) => Array.from({ length: n }, (_, i) => ({ id: 100 + i, email: `m${i}.z@passmail.test`, enabled: true, note: 'created by career-ops plugin: X' }));
const searches = (calls) => calls.filter((c) => c.url.includes('/v2/aliases'));

test('retyping a name you already have never creates a duplicate', async () => {
  for (const name of ['at.t', 'h_m', 'a-b-c', 'i-b-m-x']) {
    const { run, posted } = setup({ aliases: [{ id: 7, email: `${name}.z9@pass.test`, enabled: true, note: '' }] });
    await assert.rejects(run(`create Zed | ${name}`), /already have/, name);
    assert.equal(posted().length, 0, name);
  }
});

test('fragments that match the domain or the note do not block a name', async () => {
  for (const name of ['Compass', 'Careem', 'Mailer']) {
    const d = setup({ aliases: notes(230) });
    await d.run(`draft ${name}`);
    assert.ok(d.lines.includes(`${CMD} "create ${name}"`), `${name}\n${d.lines.join('\n')}`);
    assert.ok(!d.lines.some((l) => l.startsWith('search incomplete')), name);
    const c = setup({ aliases: notes(230) });
    await c.run(`create ${name}`);
    assert.equal(c.posted().length, 1, name);
  }
});

test('a search that cannot finish still prints a command', async () => {
  const { run, lines } = setup({ aliases: Array.from({ length: 300 }, (_, i) => ({ id: i, email: `zz.acme${i}@pass.test`, enabled: true, note: '' })) });
  await run('draft Acme');
  assert.ok(lines.some((l) => l.startsWith('search incomplete: Acme')));
  assert.ok(lines.includes(`${CMD} "create Acme"`), lines.join('\n'));
});

test('a draft of eight short names stays well inside the limits', async () => {
  const { run, calls } = setup();
  await run('draft Snyk | Kong | Okta | Zoom | Lyft | Uber | Etsy | Plex');
  assert.equal(searches(calls).length, 8);
});

test('the create-anyway command is printed once', async () => {
  const other = (id, word) => ({ id, email: `acme.${word}@pass.test`, enabled: true, note: 'created by career-ops plugin: Other' });
  const { run, lines } = setup({ aliases: [other(1, 'a'), other(2, 'b')] });
  await run('draft Acme');
  assert.equal(lines.filter((l) => l.includes('| new')).length, 1, lines.join('\n'));
});

test('the README quoting advice covers curly quotes and the random-word dot', () => {
  const readme = source('README.md').replace(/\s+/g, ' ');
  assert.match(readme, /double any curly quote \(`‘ ’ ‚ ‛`\)/);
  assert.match(readme, /dot before the random word/);
  assert.match(source('skill.md'), /2 drafts/);
});

test('a cut-short fragment search never stands in for the full name', async () => {
  const common = Array.from({ length: 60 }, (_, i) => ({ id: 100 + i, email: `comp${i}.z@passmail.test`, enabled: true, note: '' }));
  const { run, lines } = setup({ aliases: [...common, { id: 7, email: 'compass.x@passmail.test', enabled: true, note: '' }] });
  await run('draft Compass');
  assert.ok(lines.includes('found: Compass -> compass.x@passmail.test'), lines.join('\n'));
});

test('create says when the punctuation check was cut short', async () => {
  const { run, lines } = setup({ aliases: notes(60) });
  await run('create Compass');
  assert.ok(lines.some((l) => l.includes('too many partial matches')), lines.join('\n'));
});

test('no create-anyway command while one of the matches is the company own', async () => {
  const { run, lines } = setup({ aliases: [
    { id: 1, email: 'acme.a@pass.test', enabled: true, note: 'created by career-ops plugin: Other' },
    { id: 2, email: 'acme.b@pass.test', enabled: true, note: '' },
  ] });
  await run('draft Acme');
  assert.ok(!lines.some((l) => l.includes('| new')), lines.join('\n'));
});

// Runner: stays at the end of the file, add new tests above it.
for (const [name, fn] of cases) {
  try {
    await fn();
    console.log(`ok ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}
