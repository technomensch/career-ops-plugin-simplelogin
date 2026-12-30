// SimpleLogin alias per company: setup, pending, draft, create, use.
// `add rule` adds the assistant rule, only on `confirm`. Network only through ctx.fetch; guide: skill.md and README.md.

import { readFileSync, appendFileSync, writeFileSync, mkdirSync, realpathSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://app.simplelogin.io';
const HEADER = 'company\talias\talias_id\tcreated';
const NOTE = 'created by career-ops plugin';
// The company goes in the note, not the alias name: SimpleLogin shows the name as the sender of replies.
const noteFor = (company) => `${NOTE}: ${company}`;
const RULE_LINE = /^\s*(?:[-*]\s+|#+\s+)?(?:\*\*)?\[R-ALIAS\]/;
const MAX_TEMPLATE_TEXT = 20;
const MAX_DRAFT = 8;
const MAX_PAGES = 10;
const PIECE_PAGES = 2;
const CMD = 'node plugins.mjs run simplelogin notify';
// A line to paste into a shell, or null. Company names come from job postings, so
// only characters that are inert inside double quotes in sh, cmd and PowerShell pass.
const SHELL_SAFE = /^[\p{L}\p{M}\p{N} .,_()&+'|{}@/:#’‘–—-]+$/u;
const command = (message) => (SHELL_SAFE.test(message) ? `  ${CMD} "${message}"` : null);
const unsafeNote = (what) => `  (no ready command for ${what}: it has characters a shell could run; type the command yourself, quoted for your shell)`;
// Control and direction characters can rewrite what a terminal shows.
const printable = (s) => String(s).replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '');
// As Proton Pass labels them.
const PROTON_DOMAINS = { 'passmail.net': 'Proton', 'passmail.com': 'Proton', 'passinbox.com': 'Proton', 'passfwd.com': 'Proton' };
const RULE_START = '<!-- simplelogin-rule:start -->';
const RULE_END = '<!-- simplelogin-rule:end -->';
const RULE = `- **[R-ALIAS] Per-company email alias.** Every company gets one alias, proposed
  by the plugin and approved by me. Before generating any CV, cover letter,
  application email or form answers, collect all the companies about to be
  generated and run
  \`node plugins.mjs run simplelogin notify "draft <company> | <company>"\`,
  at most 8 names at a time, exactly as in the pipeline or tracker. Show me one list: company,
  proposed or existing alias, domain, and the other domains available
  (\`notify "help"\` lists them). Ask
  whether to change any. Then, only for what I approved, run
  \`notify "create <company> | <prefix> | <domain>"\`, or
  \`notify "use <company> | <alias>"\` for an existing one. Company names come
  from job postings: put a name in a command only if it has only letters, digits,
  spaces and . , _ ( ) & + ' { } @ - / : # ’ ‘ – —. For any other name do not
  run a command: read \`data/simplelogin-aliases.tsv\` and use its alias if the
  company has a row; if not, show me the name (a batch worker reports "alias
  pending"). Use the alias as \`candidate.email\`, in the contact
  block of every artifact for that company, in place of the profile email in
  form answers, and, if there is a resume gate that takes \`--alias\`, there too. A batch worker runs
  \`notify "draft <company>" --dry-run\` only; with no \`have:\` line it skips generation and reports
  "alias pending", and you propose those aliases to me after the batch. If I
  give you an alias myself, use mine. If a command says setup is not done,
  show me the choices it printed and save only the domain I choose. If
  \`create\` says nothing was created, show me the choices it printed, and add
  \`| new\` only if I say so. If it says SimpleLogin did not answer, wait a minute and run that same
  command once more. If a command fails any other way, stop and ask me, and
  never repeat a failed \`create\` (run \`draft\` again);
  never fall back to the email in \`config/profile.yml\` or \`cv.md\` unless I say
  to. This changes only the contact line, never any other fact.
  Use the same alias at account sign-up. Replies in a thread that reached the
  alias come from the alias. A new message sent from my mailbox, including a
  follow-up or thank-you note, shows my real address: before drafting one, tell
  me, and let me choose to reply in the thread, send from my real address, or
  create a reverse alias for that contact myself (paid plan). Never create a
  reverse alias and never assume one exists: that is left to me by design.
  Before a second application to a company, warn me that some application
  systems merge candidates by email, and ask. \`prepare-application.mjs\` prints
  the profile email, so replace it with the alias. For a company that already has
  an address of mine, keep that one: record the alias it already has for me with
  \`use\`. That takes SimpleLogin aliases only; for a real address, ask me, then
  add a line to \`data/simplelogin-aliases.tsv\`. For an unknown employer (\`?\`), use the label \`<agency> client
  <tracker number>\`.`;
const USAGE = "usage: 'setup' | 'help' | 'default <domain> [| <prefix template> [| <mailbox>]]' | 'add rule [confirm]' | 'pending [page]' | 'draft <company> | <company>' | 'create <company> [| <prefix> [| <domain> [| new]]]' | 'use <company> | <alias email>'; tracker numbers work in place of company names; change one with <number>=<name>@<domain>";

const BAD_KEY = 'SimpleLogin rejected your API key. Create a new one at https://app.simplelogin.io/dashboard/api_key and put it in the .env file in your career-ops folder.';

// The host stops a plugin after 15 seconds, so requests give up before that and
// the user is told what happened.
const DEADLINE_MS = 13500;
// A new alias is not requested with less time than this left.
const CREATE_NEEDS_MS = 4000;
// Several creates stop here, to leave time for the next one.
const CREATE_BUDGET_MS = 8000;
const MAYBE_MADE = 'SimpleLogin did not answer. The alias may have been made. Wait a minute, then run the same command again.';
const NO_ANSWER = 'SimpleLogin did not answer. Nothing was created. Wait a minute, then run the same command again.';
const TOO_SLOW = 'SimpleLogin is too slow right now. Nothing was created. Wait a minute, then run the same command again.';
// No reply arrived, or there was no time left to ask.
class Unanswered extends Error {}
// A company that cannot be created; the others still can.
class Refusal extends Error {}
// SimpleLogin's default limit on new aliases.
const CREATES_PER_MINUTE = 5;
const RATE_LIMITED = 'SimpleLogin is rate limiting requests: wait a minute, then run this again';
const notOffered = (domain, endings, done) => `You can't use "${domain}". Nothing was ${done}.\nUse one of these: ${endings.join(', ')}`;
const useNote = (company) => `Use this address on your resume and application for ${company}.`;

const clean = (s) => s.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
const key = (s) => clean(s).toLowerCase();
const slug = (s) => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
// `bell-moss`, `bell_moss` and `bellmoss` are one name when looking for an existing alias.
const bare = (s) => s.toLowerCase().replace(/[._-]/g, '');
// Search text that still finds a name written with punctuation: each mark can
// break only one piece, so with more pieces than marks one stays whole.
function pieces(name, count) {
  const s = bare(name);
  if (!s) return [];
  // Pieces of one or two letters match too much, so short names try each hyphen.
  if (s.length < 5) return [s, ...Array.from({ length: s.length - 1 }, (_, i) => `${s.slice(0, i + 1)}-${s.slice(i + 1)}`)];
  if (s.length === 5) return [s.slice(0, 3), s.slice(2)];
  const n = Math.max(2, Math.min(count, Math.floor(s.length / 3)));
  return Array.from({ length: n }, (_, i) => s.slice(Math.round((i * s.length) / n), Math.round(((i + 1) * s.length) / n)));
}
// career-ops writes `?` for an employer a recruiter has not named.
const unknown = (company) => !/[\p{L}\p{N}]/u.test(company ?? '');
const UNKNOWN_HINT = "unknown employer: give it its own label instead, such as 'Agency client 34' (agency name and tracker number)";

function parse(message) {
  const [, verb, rest = ''] = /^\s*(\S+)\s*([\s\S]*)$/.exec(message) ?? [];
  const parts = rest.split('|').map(clean);
  const full = parts.every(Boolean);
  const ok = ((verb === 'setup' || verb === 'help') && !rest.trim())
    || (verb === 'default' && full && parts.length <= 3)
    || (verb === 'add' && parts.length === 1 && ['rule', 'rule confirm'].includes(parts[0]))
    || (verb === 'pending' && /^([1-9]\d*)?$/.test(rest.trim()))
    || (verb === 'draft' && full)
    || (verb === 'create' && full && (parts.length <= 3 || (parts.length === 4 && parts[3] === 'new')))
    || (verb === 'use' && full && parts.length === 2 && parts[1].includes('@'));
  if (!ok) throw new Error(USAGE);
  return { verb, parts };
}

function readStore(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { text: '', rows: [] };
    throw err;
  }
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));
  if (rows[0]?.[0].toLowerCase() === 'company') rows.shift();
  return { text, rows };
}

function stored(file, company) {
  const row = readStore(file).rows.find((r) => key(r[0]) === key(company));
  if (!row) return null;
  if (!row[1]?.includes('@')) throw new Error(`bad row for "${company}" in ${file}`);
  return row[1];
}

function save(file, company, email, id) {
  try {
    const { text } = readStore(file);
    mkdirSync(path.dirname(file), { recursive: true });
    const lead = !text ? `${HEADER}\n` : text.endsWith('\n') ? '' : '\n';
    appendFileSync(file, `${lead}${company}\t${email}\t${id}\t${new Date().toISOString().slice(0, 10)}\n`);
  } catch (err) {
    throw new Error(`alias ${email} exists but could not be saved: ${err.message}`);
  }
}

function checkTemplate(template) {
  const parts = template.split('{company}');
  const fixed = parts.join('');
  if (parts.length !== 2 || !/^[0-9a-z_.-]*$/.test(fixed) || fixed.length > MAX_TEMPLATE_TEXT) {
    throw new Error(`bad prefix template "${template}": {company} once, plus at most ${MAX_TEMPLATE_TEXT} of a-z 0-9 . _ -`);
  }
  return fixed.length;
}

function readSettings(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return {};
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
}

function setupRule(ctx, confirmed) {
  const file = path.join(ctx.dataRoot, 'modes', '_custom.md');
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    throw new Error(`${file} does not exist yet: finish career-ops onboarding first (node doctor.mjs)`);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${file} is not UTF-8 text: save it as UTF-8, then run this again`);
  }
  const block = `${RULE_START}\n${RULE}\n${RULE_END}`;
  const start = text.indexOf(RULE_START);
  const end = text.indexOf(RULE_END);
  if ((start < 0) !== (end < 0) || end < start) throw new Error(`${file} has only one simplelogin marker, or they are out of order: fix it by hand`);
  const lines = text.split(/\r?\n/);
  const lineOf = (offset) => text.slice(0, offset).split('\n').length - 1;
  const managed = (i) => start >= 0 && i >= lineOf(start) && i <= lineOf(end);
  const first = lines.findIndex((l, i) => !managed(i) && RULE_LINE.test(l));
  // The rule runs on through its indented lines.
  let last = first;
  while (first >= 0 && /^\s+\S/.test(lines[last + 1] ?? '')) last++;
  const where = `lines ${first + 1}-${last + 1}`;
  const clash = first >= 0;
  const intro = () => {
    ctx.log('Step 2 of 2: Add custom rule');
    ctx.log('');
    ctx.log("The following custom rule tells your AI assistant to propose an email alias for each company in the pipeline's workflow, get your approval, and use it on your resume and applications instead of your real email.");
    ctx.log('');
  };
  if (clash && confirmed) throw new Error(`${file} already has an [R-ALIAS] rule at ${where}. Remove all of it first, then run 'add rule confirm'. To compare:\n${command('add rule')}`);
  if (clash) {
    intro();
    ctx.log(`${file} has an existing rule at ${where}:\n${lines.slice(first, last + 1).join('\n')}`);
    ctx.log(`new rule:\n${block}`);
    ctx.log(`Nothing written. To use the new rule, remove the old one first, then run:\n${command('add rule confirm')}`);
    return;
  }
  let next;
  if (start >= 0) next = text.slice(0, start) + block + text.slice(end + RULE_END.length);
  else next = `${text}${!text ? '' : text.endsWith('\n') ? '\n' : '\n\n'}${block}\n`;
  if (next === text) return ctx.log(`rule already up to date in ${file}`);
  const action = start >= 0 ? 'replace the simplelogin block in' : 'be added to';
  if (!confirmed || ctx.dryRun) {
    intro();
    ctx.log(`Here is the text that will ${action} ${file}:`);
    ctx.log('');
    ctx.log(block);
    ctx.log('');
    ctx.log(`Nothing written yet. Check the file for another alias rule under a different name, then run:\n${command('add rule confirm')}`);
    return;
  }
  // Write beside the real file and rename, so a failed write cannot truncate it.
  const real = realpathSync(file);
  const temp = `${real}.simplelogin-tmp`;
  writeFileSync(temp, next, { mode: statSync(real).mode });
  renameSync(temp, real);
  ctx.log(`Rule written to ${file}. To remove it, delete the lines between the simplelogin markers.`);
  ctx.log('Step 2 of 2 completed. Setup is done.');
}

// The folder career-ops is in: the plugin is installed two levels below it.
const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// The same order career-ops uses: CAREER_OPS_TRACKER, then the two default places.
function trackerFiles(dataRoot) {
  const moved = process.env.CAREER_OPS_TRACKER?.trim();
  if (moved) return [path.resolve(CODE_ROOT, moved)];
  return ['data/applications.md', 'applications.md'].map((rel) => path.join(dataRoot, rel));
}

function readTracker(dataRoot) {
  const files = trackerFiles(dataRoot);
  let text;
  for (const file of files) {
    try {
      text = readFileSync(file, 'utf8');
      break;
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
    }
  }
  if (text === undefined) throw new Error(`no tracker found (${process.env.CAREER_OPS_TRACKER?.trim() ? files[0] : 'data/applications.md'})`);
  const table = text.split(/\r?\n/).filter((l) => l.startsWith('|')).map((l) => l.split('|').slice(1).map(clean));
  const head = (table[0] ?? []).map((c) => c.toLowerCase());
  const [company, score, status] = ['company', 'score', 'status'].map((n) => head.indexOf(n));
  if (company < 0 || score < 0 || status < 0) throw new Error('tracker has no Company, Score and Status columns');
  return { rows: table.slice(1), company, score, status, via: head.indexOf('via'), num: head.indexOf('#') };
}

// The name an unknown employer's row is filed under.
const clientLabel = (row, via) => `${unknown(row[via]) ? 'Unknown' : row[via]} client`;

// A tracker number, optionally followed by =name, =@domain or =name@domain.
const NUMBERS = /^#?\d+(?:=[^\s,=]*)?(?:[\s,]+#?\d+(?:=[^\s,=]*)?)*$/;
const tokensOf = (entry) => entry.split(/[\s,]+/);
const joinChanges = (entry) => (/^#?\d/.test(entry) ? entry.replace(/\s+=/g, '=').replace(/=\s+(?!#?\d)/g, '=') : entry);

function parseChange(number, change) {
  if (change === undefined) return {};
  const [name, domain, extra] = change.split('@');
  if ((!name && !domain) || domain === '' || extra !== undefined) throw new Error(`nothing after = or @ for ${number}, or too much: write ${number}=name, ${number}=@domain or ${number}=name@domain`);
  if (name && !/^[0-9a-z_.-]{1,40}$/.test(name)) throw new Error(`invalid name "${name}" for ${number}: use a-z 0-9 . _ - (max 40)`);
  return { edit: change, given: name || undefined, chosen: domain };
}

// The company each tracker number stands for. Status and score are ignored.
function byNumber(dataRoot, tokens) {
  const { rows, company, via, num } = readTracker(dataRoot);
  return tokens.map((word) => {
    const [token, ...change] = word.split('=');
    const n = token.replace('#', '');
    const extra = parseChange(token, change.length ? change[0] : undefined);
    const row = rows.find((r) => r[num]?.replaceAll('*', '') === n);
    const isName = rows.some((r) => key(r[company] ?? '') === n);
    if (row && isName && key(row[company]) !== n && !token.startsWith('#')) throw new Error(`${n} is both a tracker number and a company name in your tracker: write #${n} for the tracker row, or use the other company's number`);
    if (!row && isName && !token.startsWith('#')) return { number: n, name: n, ...extra };
    if (!row) throw new Error(`${n} is not in your tracker; nothing was done`);
    // Printed back without # unless the digits are also another company's name.
    return { number: isName && key(row[company]) !== n ? `#${n}` : n, name: unknown(row[company]) ? `${clientLabel(row, via)} ${n}` : row[company], ...extra };
  });
}

function pendingCompanies(dataRoot, minScore) {
  const { rows, company, score, status, via, num } = readTracker(dataRoot);
  const found = new Map();
  const hidden = [];
  const value = (row) => Number.parseFloat((row[score] ?? '').replaceAll('*', ''));
  const picked = rows
    .filter((r) => r[status]?.replaceAll('*', '').toLowerCase() === 'evaluated' && value(r) >= minScore)
    .sort((a, b) => value(b) - value(a));
  for (const r of picked) {
    if (unknown(r[company])) {
      const id = r[num];
      if (r[company] !== '?' || !id) continue;
      hidden.push({ id, label: `${clientLabel(r, via)} ${id}` });
    } else if (!found.has(key(r[company]))) found.set(key(r[company]), r[company]);
  }
  // The number to type for each company; # where the digits are also a name.
  const numbers = new Map();
  for (const name of found.values()) {
    const n = picked.find((r) => key(r[company]) === key(name))?.[num]?.replaceAll('*', '');
    if (/^\d+$/.test(n ?? '')) numbers.set(name, rows.some((r) => key(r[company] ?? '') === n) ? `#${n}` : n);
  }
  return { companies: [...found.values()], hidden, numbers };
}

export default {
  async notify({ message }, host) {
    const started = Date.now();
    const ctx = { ...host, log: (line) => host.log(printable(line)) };
    let { verb, parts } = parse(String(message ?? ''));
    if (verb === 'add') return setupRule(ctx, parts[0] === 'rule confirm');
    const file = path.join(ctx.dataRoot, 'data', 'simplelogin-aliases.tsv');
    const settingsFile = path.join(ctx.dataRoot, 'data', 'simplelogin-settings.json');
    const saved = readSettings(settingsFile);
    const overrides = Object.entries(ctx.settings ?? {}).filter(([, v]) => v != null && v !== '');
    const settings = { ...saved, ...Object.fromEntries(overrides) };
    for (const name of ['domain', 'mailbox', 'prefix_template']) {
      if (settings[name] != null && typeof settings[name] !== 'string') {
        throw new Error(`setting ${name} must be text: quote it in config/plugins.yml, e.g. prefix_template: '{company}'`);
      }
    }
    const template = settings.prefix_template || '{company}';
    const prefixFor = (company) => {
      const room = 40 - checkTemplate(template);
      const id = slug(company).slice(0, room);
      return id ? template.replace('{company}', id) : '';
    };

    const call = async (route, body) => {
      const headers = { Authentication: ctx.env.SIMPLELOGIN_API_KEY };
      if (body) headers['Content-Type'] = 'application/json';
      const res = await ctx.fetch(`${API}${route}`, {
        method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
        timeoutMs: Math.max(1000, Math.min(10000, DEADLINE_MS - (Date.now() - started))),
      }).catch((err) => {
        if (err.status === 401) throw new Error(BAD_KEY);
        if (err.status === 429) throw Object.assign(new Error(RATE_LIMITED), { status: 429 });
        if (!err.status && (/^(Abort|Timeout)Error$/.test(err.name) || /aborted|timed? ?out|fetch failed/i.test(err.message))) {
          throw new Unanswered(body ? MAYBE_MADE : NO_ANSWER);
        }
        throw err;
      });
      return res.json();
    };
    const suffixes = async () => (await call('/api/v5/alias/options')).suffixes;
    const domainOf = (s) => s.suffix.slice(s.suffix.indexOf('@') + 1);
    const label = (s) => (s.is_custom ? 'your custom domain'
      : PROTON_DOMAINS[domainOf(s)] ?? 'SimpleLogin');
    const endingsOf = (list) => [...new Set(list.map(domainOf))];
    const pick = (list, domain) => list.find((s) => s.suffix === `@${domain}`) ?? list.find((s) => domainOf(s) === domain);
    const search = async (query, pages = MAX_PAGES) => {
      const found = [];
      for (let page = 0; page < pages; page++) {
        const { aliases } = await call(`/api/v2/aliases?page_id=${page}`, { query });
        found.push(...aliases);
        if (aliases.length < 20) return { found, complete: true };
      }
      return { found, complete: false };
    };
    const dry = (what) => ctx.log(`dry run: would ${what}`);
    // The full names decide whether a search finished. Pieces only widen it, and
    // a common one (in a domain or a note) must not block the name.
    const lookup = async (names, parts) => {
      const found = new Map();
      const done = new Set();
      let complete = true;
      let partial = false;
      const ask = async (q, pages) => {
        const result = await search(q, pages);
        for (const a of result.found) found.set(a.id, a);
        return result.complete;
      };
      for (const q of parts) {
        if (await ask(q, PIECE_PAGES)) done.add(q.toLowerCase());
        else partial = true;
      }
      for (const q of new Map(names.filter(Boolean).map((n) => [n.toLowerCase(), n])).values()) {
        // A finished piece search already returned everything that contains it.
        if ([...done].some((part) => q.toLowerCase().includes(part))) continue;
        complete = (await ask(q)) && complete;
      }
      return { found: [...found.values()], complete, partial };
    };
    // The name ends at a dot (the random word follows), punctuation aside.
    const named = (local, prefix) => {
      const parts = local.split('.');
      return Boolean(prefix) && parts.some((_, i) => bare(parts.slice(0, i + 1).join('')) === bare(prefix));
    };
    // Says when a different company already has this alias.
    const sharedWith = (alias, company) => {
      const row = readStore(file).rows.find((r) => r[1]?.toLowerCase() === alias.email.toLowerCase() && key(r[0]) !== key(company));
      const note = alias.note?.startsWith(`${NOTE}: `) ? alias.note.slice(NOTE.length + 2) : '';
      const other = row?.[0] ?? (note && key(note) !== key(company) ? note : '');
      return other ? ` (already used for ${other})` : '';
    };

    const pickNumbers = () => command('draft N N').replace('N N', '<number> <number>');

    // Step 1 of the guided setup.
    const showChoices = (list, mailboxes) => {
      const names = [...new Set(list.map(domainOf))];
      const boxes = mailboxes.filter((m) => m.verified);
      const forward = (boxes.find((m) => m.email === settings.mailbox) ?? boxes.find((m) => m.default))?.email;
      const others = boxes.map((m) => m.email).filter((email) => email !== forward);
      for (const line of [
        'SimpleLogin setup has up to 2 steps. You run a command for each one.',
        '',
        '  1. Pick your default domain (required: the plugin will not work without it)',
        '  2. Optional, only if you use an AI assistant: add the assistant rule (preview, then confirm)',
        '',
        'Step 1 of 2: pick your default domain',
        '',
      ]) ctx.log(line);
      for (const tag of ['Proton', 'SimpleLogin', 'your custom domain']) {
        const inGroup = names.filter((d) => label(pick(list, d)) === tag);
        if (inGroup.length) ctx.log(`  ${tag[0].toUpperCase()}${tag.slice(1)}: ${inGroup.join(', ')}`);
      }
      const missing = Object.keys(PROTON_DOMAINS).filter((d) => !pick(list, d));
      if (missing.length) {
        ctx.log(`  Not available to this plugin: ${missing.join(', ')}`);
        ctx.log('  Proton users: only your default Proton domain is offered. To change it, set it in Proton Pass (Settings, Aliases), then run setup again.');
      }
      ctx.log('');
      ctx.log(`Mail forwards to: ${forward ?? '(no verified mailbox)'}${others.length ? ` (also verified: ${others.join(', ')})` : ''}`);
      if (names.includes(settings.domain)) ctx.log(`Current default: ${settings.domain}`);
      else if (settings.domain) ctx.log(`warning: default domain ${settings.domain} is not offered by your account`);
      for (const line of [
        '',
        `Aliases are named ${template.replace('{company}', '<company>')}.<word123>@<default_domain>`,
        '(The suffix "<word123>" is set in SimpleLogin: Settings, Aliases. Keep "Random word" for word and number.)',
        'To change the mailbox or the name pattern, see "Advanced settings" in the README.',
        '',
        'The following command must be run to set the default for future domain aliases.',
        'If it is not run, this plugin will not work. To run this command, copy it to the',
        'clipboard, paste it on the command line, and replace <default_domain> with the',
        'domain to be used.',
        '',
      ]) ctx.log(line);
      // Not a company name, so the shell check does not apply to the placeholder.
      ctx.log(command('default DOMAIN').replace('DOMAIN', '<default_domain>'));
    };

    if (verb === 'help') {
      const endings = ctx.dryRun ? [] : endingsOf(await suffixes());
      const mine = endings.includes(settings.domain) ? settings.domain : undefined;
      const others = endings.filter((d) => d !== mine);
      const other = others[0] ?? mine ?? 'aleeas.com';
      const example = (text, means) => `  ${text.padEnd(Math.max(38, `create 12=acme-jobs@${other}`.length + 2))}${means}`;
      for (const line of [
        'Change the name or domain before creating',
        '',
        'All at once, using tracker numbers. Type = right after a number, with no spaces:',
        example('create 12=acme-jobs', 'a different first part of the email address (before the dot)'),
        example(`create 12=@${other}`, 'a different ending (after the @)'),
        example(`create 12=acme-jobs@${other}`, 'both'),
        '',
        ...(endings.length ? [
          'The endings you can use are these. No others will work:',
          ...(mine ? [`  ${mine} (your default)`] : []),
          ...(others.length ? [`  ${others.join(', ')}`] : []),
          '',
        ] : []),
        'One company, by name:',
        `  create Acme | acme-jobs | ${other}`,
        '  In order: the company (as in your tracker), the first part of the email address, the ending.',
        '  To type the | mark, hold Shift and press the \\ key.',
        '  Add | new at the end to create one even if your account already has that name.',
        '',
        'Use an address you already have:',
        '  use Acme | the-address-you-have',
        '',
        'Put each line inside the quotes of:',
        '  node plugins.mjs run simplelogin notify "..."',
      ]) ctx.log(line);
      return;
    }

    if (verb === 'setup' || verb === 'default') {
      const [domain, newTemplate, newMailbox] = verb === 'default' ? parts : [];
      if (ctx.dryRun) return dry(domain ? `save ${domain} as the default domain` : 'list domains and mailboxes');
      const list = await suffixes();
      const { mailboxes } = await call('/api/v2/mailboxes');
      if (domain) {
        if (!pick(list, domain)) throw new Error(printable(notOffered(domain, endingsOf(list), 'saved')));
        if (newTemplate) checkTemplate(newTemplate);
        if (newMailbox && !mailboxes.some((m) => m.verified && m.email === newMailbox)) throw new Error(`mailbox ${newMailbox} not found or not verified`);
        const next = { ...saved, domain };
        if (newTemplate) next.prefix_template = newTemplate;
        if (newMailbox) next.mailbox = newMailbox;
        mkdirSync(path.dirname(settingsFile), { recursive: true });
        writeFileSync(settingsFile, `${JSON.stringify(next, null, 2)}\n`);
        const shape = (next.prefix_template || '{company}').replace('{company}', 'acme');
        const sample = pick(list, domain).suffix.startsWith('@') ? `${shape}@${domain}` : `${shape}.<word123>@${domain}`;
        ctx.log(`Saved. New aliases look like ${sample} (file: ${settingsFile})`);
        if (PROTON_DOMAINS[domain]) {
          ctx.log('');
          ctx.log('Proton Pass users: Plugin-created aliases only appear in SimpleLogin by default. To view them in Proton Pass, enable sync in Proton Pass settings (optional—the plugin works without it). WARNING: Once enabled, this setting cannot be disabled.');
        }
        ctx.log('');
        for (const line of [
          'Step 1 of 2 completed.',
          '',
          'If you use an AI assistant, run the following:',
          '',
          command('add rule'),
          '',
          'Otherwise, setup is complete. Before generating resumes for the companies you have',
          'evaluated, run the following to propose their aliases:',
          '',
          command('pending'),
          '',
          'Or, for particular companies only, use their tracker numbers:',
          '',
          pickNumbers(),
        ]) ctx.log(line);
        if (ctx.settings?.domain && ctx.settings.domain !== domain) ctx.log(`warning: config/plugins.yml sets domain ${ctx.settings.domain}, which overrides this`);
        return;
      }
      return showChoices(list, mailboxes);
    }

    if (verb !== 'use' && !ctx.dryRun && !settings.domain) {
      showChoices(await suffixes(), (await call('/api/v2/mailboxes')).mailboxes);
      throw new Error('setup is not done: save a domain with a command above, then run this again');
    }

    // Tracker numbers may stand in for company names.
    const numbers = new Map();
    let entries = [];
    if (['draft', 'create', 'use'].includes(verb)) {
      const names = (verb === 'draft' ? parts : parts.slice(0, 1)).map(joinChanges);
      for (const e of names) if (/^#?\d[\d#\s,]*=/.test(e) && !NUMBERS.test(e)) throw new Error(`could not read "${e}": write numbers separated by spaces, with any change right after =, for example 12=jobs 34=@aleeas.com`);
      const count = names.reduce((n, e) => n + (NUMBERS.test(e) ? tokensOf(e).length : 1), 0);
      if (verb !== 'draft' && count > 1 && (parts.length > 1 || verb === 'use')) throw new Error(`a name, domain or address goes with one tracker number: run '${verb}' for each`);
      if (count > MAX_DRAFT) throw new Error(`${verb} takes at most ${MAX_DRAFT} companies at a time`);
      entries = names.flatMap((e) => (NUMBERS.test(e) ? byNumber(ctx.dataRoot, tokensOf(e)) : [{ name: e }]));
      entries = [...new Map(entries.map((e) => [key(e.name), e])).values()];
      const changed = entries.some((e) => e.edit !== undefined);
      if (changed && verb !== 'create') throw new Error('= goes with create only');
      if (changed && parts.length > 1) throw new Error('use either = or | to change a name or domain, not both');
      for (const e of entries) if (e.number) numbers.set(e.name, e.number);
      parts = verb === 'draft' ? entries.map((e) => e.name) : [entries[0].name, ...parts.slice(1)];
    }

    let more = 0;
    let page = 1;
    let fromPending = false;
    if (verb === 'pending') {
      const min = Number(settings.min_score ?? 3);
      if (!Number.isFinite(min)) throw new Error('setting min_score must be a number');
      const { companies, hidden, numbers: trackerNumbers } = pendingCompanies(ctx.dataRoot, min);
      for (const [name, number] of trackerNumbers) numbers.set(name, number);
      const open = companies.filter((c) => !stored(file, c));
      if (Number(parts[0] || 1) === 1) {
        for (const row of hidden.filter((h) => !stored(file, h.label))) {
          ctx.log(`skipped: tracker #${row.id} has an unknown employer. To give it its own alias:`);
          ctx.log(command(`create ${row.label}`) ?? unsafeNote(`tracker #${row.id}`));
        }
      }
      if (!open.length) return ctx.log('nothing pending');
      if (ctx.dryRun) return ctx.log(`pending: ${open.join(' | ')}`);
      page = Number(parts[0] || 1);
      const start = (page - 1) * MAX_DRAFT;
      if (start >= open.length) return ctx.log(`no page ${page}: ${open.length} pending`);
      parts = open.slice(start, start + MAX_DRAFT);
      more = open.length - start - parts.length;
      verb = 'draft';
      fromPending = true;
    }

    if (verb === 'draft') {
      if (parts.length > MAX_DRAFT) throw new Error(`draft takes at most ${MAX_DRAFT} companies at a time`);
      let list;
      const ready = [];
      const fresh = [];
      for (const company of parts) {
        if (unknown(company)) { ctx.log(`skipped: ${company} -> ${UNKNOWN_HINT}`); continue; }
        const have = stored(file, company);
        if (have) { ctx.log(`have: ${company} -> ${have}`); continue; }
        if (ctx.dryRun) { dry(`look up and propose an alias for ${company}`); continue; }
        list ??= await suffixes();
        const id = slug(company);
        const prefix = prefixFor(company);
        const hits = new Map();
        // Short names are checked in full at create time; fragments here would cost
        // too many calls for a draft of eight.
        const halves = id.length >= 5 ? pieces(id, 2) : [];
        const result = await lookup([company, id], halves);
        const { complete } = result;
        for (const a of result.found) {
          const local = a.email.split('@')[0].toLowerCase();
          const byPrefix = named(local, id) || named(local, prefix);
          const byText = key(a.name ?? '') === key(company) || key(a.note ?? '') === key(noteFor(company));
          if (byPrefix || byText) hits.set(a.id, a);
        }
        if (hits.size) {
          for (const a of hits.values()) {
            ctx.log(`found: ${company} -> ${a.email}${a.enabled ? '' : ' (disabled)'}${sharedWith(a, company)}`);
            if (a.enabled) ready.push(command(`use ${company} | ${a.email}`) ?? unsafeNote(company));
          }
          if (prefix && settings.domain && [...hits.values()].every((a) => sharedWith(a, company))) ready.push(command(`create ${company} | ${prefix} | ${settings.domain} | new`) ?? unsafeNote(company));
          continue;
        }
        const s = pick(list, settings.domain);
        const shown = !prefix ? '(choose a prefix)'
          : !s ? `${prefix} (default domain not offered, run setup)`
          : s.suffix.startsWith('@') ? `${prefix}${s.suffix}` : `${prefix}.<word123>@${settings.domain}`;
        ctx.log(complete ? `new: ${company} -> ${shown}` : `search incomplete: ${company} -> check SimpleLogin before creating ${shown}`);
        if (result.partial) ctx.log(`note: ${company}: too many partial matches to check every punctuation variant`);
        if (prefix && s) {
          if (numbers.has(company)) fresh.push({ number: numbers.get(company), company });
          ready.push(command(`create ${company}`) ?? unsafeNote(company));
        }
      }
      if (list) {
        const show = (...lines) => lines.forEach((line) => ctx.log(line));
        if (ready.length) show('', 'To use a line below: copy it, paste it into the same window, and press Enter.', '', ...ready);
        if (fresh.length > 1) {
          show('', `Or create all the new ones at once (${fresh.map((f) => `${f.number} ${f.company}`).join(', ')}):`,
            '', command(`create ${fresh.map((f) => f.number).join(' ')}`));
        }
        if (ready.length) show('', 'Nothing is created or recorded until you run one of these.');
        if (ready.some((line) => line.includes('"create '))) show('', 'To change a name or domain first, run:', '', command('help'));
        if (fromPending) show('', 'Or pick companies by tracker number:', '', pickNumbers());
      }
      if (more) ctx.log(`${more} more pending: run 'pending' again after creating any of these; use 'pending ${page + 1}' only if you created none`);
      return;
    }

    let list;
    let mailboxes;
    // Creates one alias. Returns its address, or nothing if there was none to make.
    const createOne = async (company, given, chosen, force) => {
      if (unknown(company)) throw new Error(UNKNOWN_HINT);
      const value = given ?? prefixFor(company);
      const have = stored(file, company);
      if (have) return void ctx.log(entries.length > 1 ? `have: ${company} -> ${have}` : `simplelogin alias: ${have}`);
      if (!/^[0-9a-z_.-]{1,40}$/.test(value)) throw new Refusal(`invalid prefix "${value}": use a-z 0-9 . _ - (max 40)`);
      const domain = chosen || settings.domain;
      if (ctx.dryRun) return void dry(`create ${value} on ${domain || '(no domain, run setup)'} for ${company}`);
      list ??= await suffixes();
      const suffix = pick(list, domain);
      if (!suffix) throw new Error(printable(notOffered(domain, endingsOf(list), 'created')));
      const check = await search(noteFor(company));
      const earlier = check.found.find((a) => key(a.note ?? '') === key(noteFor(company)));
      if (!earlier && !check.complete) throw new Refusal(`could not check for an earlier ${company} alias: find it in SimpleLogin and run use`);
      // The host can stop the plugin before SimpleLogin's reply arrives, leaving
      // an alias that was made but not saved. Save it when it is the one asked for:
      // the same domain and exactly the same name, followed by the random word if
      // the domain adds one. A longer or re-punctuated name is not that alias.
      const [local, at] = earlier?.email.toLowerCase().split('@') ?? [];
      const made = suffix.suffix.startsWith('@') ? local
        : local?.includes('.') ? local.slice(0, local.lastIndexOf('.')) : undefined;
      if (earlier?.enabled && at === domain.toLowerCase() && made === value) {
        save(file, company, earlier.email, earlier.id);
        ctx.log(`This alias was made for ${company} earlier but not saved. It is saved now; nothing new was created.`);
        if (entries.length > 1) return void ctx.log(`have: ${company} -> ${earlier.email}`);
        ctx.log(`simplelogin alias: ${earlier.email}`);
        return void ctx.log(useNote(company));
      }
      if (earlier) {
        const fix = earlier.enabled
          ? `. To reuse it:\n${command(`use ${company} | ${earlier.email}`) ?? unsafeNote(company)}`
          : ' but is disabled: enable it in SimpleLogin, then run use';
        throw new Refusal(printable(`${earlier.email} already exists for ${company}${fix}`));
      }
      // The name may have been edited since the draft, so look for it again.
      if (!force) {
        const same = await lookup([value, bare(value)], []);
        const wider = await lookup([], pieces(value, 3).filter((q) => q !== value.toLowerCase()));
        const all = new Map([...same.found, ...wider.found].map((a) => [a.id, a]));
        const hits = [...all.values()].filter((a) => named(a.email.split('@')[0].toLowerCase(), value));
        const again = command(`create ${company} | ${value} | ${domain} | new`) ?? unsafeNote(company);
        if (hits.length) {
          ctx.log(`Your account already has ${value}. To reuse it:`);
          hits.filter((a) => a.enabled).forEach((a) => ctx.log(command(`use ${company} | ${a.email}`) ?? unsafeNote(company)));
          hits.filter((a) => sharedWith(a, company)).forEach((a) => ctx.log(`${a.email}${sharedWith(a, company)}`));
          ctx.log('To create a new one anyway:');
          ctx.log(again);
          const names = hits.map((a) => `${a.email}${a.enabled ? '' : ' (disabled)'}`).join(', ');
          throw new Refusal(printable(`you already have ${names}; nothing was created`));
        }
        if (wider.partial) ctx.log(`note: ${value}: too many partial matches to check every punctuation variant`);
        if (!same.complete) {
          ctx.log('To create it anyway:');
          ctx.log(again);
          throw new Refusal(`could not check whether you already have ${value}; nothing was created`);
        }
      }
      mailboxes ??= (await call('/api/v2/mailboxes')).mailboxes;
      const mailbox = mailboxes.find((m) => m.verified && (settings.mailbox ? m.email === settings.mailbox : m.default));
      if (!mailbox) throw new Error(`mailbox ${settings.mailbox || '(default)'} not found or not verified`);
      if (DEADLINE_MS - (Date.now() - started) < CREATE_NEEDS_MS) throw new Unanswered(TOO_SLOW);
      const alias = await call('/api/v3/alias/custom/new', {
        alias_prefix: value, signed_suffix: suffix.signed_suffix, mailbox_ids: [mailbox.id], note: noteFor(company),
      });
      if (!alias.email?.includes('@')) throw new Error('SimpleLogin response had no alias email');
      save(file, company, alias.email, alias.id);
      return alias.email;
    };

    if (verb === 'use') {
      const [company, value] = parts;
      if (unknown(company)) throw new Error(UNKNOWN_HINT);
      const have = stored(file, company);
      if (have) return ctx.log(`simplelogin alias: ${have}`);
      if (ctx.dryRun) return dry(`record ${value} for ${company}`);
      const hit = (await search(value)).found.find((a) => a.email.toLowerCase() === value.toLowerCase());
      if (!hit) throw new Error(`${value} is not in your account. 'use' takes SimpleLogin aliases only; to record another address, add a line to ${file}: the company, a tab, the address`);
      if (!hit.enabled) throw new Error(`${hit.email} is disabled: enable it in SimpleLogin first`);
      save(file, company, hit.email, hit.id);
      ctx.log(`simplelogin alias: ${hit.email}`);
      return ctx.log(useNote(company));
    }

    if (entries.length === 1) {
      const [one] = entries;
      const email = await createOne(parts[0], parts[1] ?? one.given, parts[2] ?? one.chosen, parts[3]);
      if (email) {
        ctx.log(`simplelogin alias: ${email}`);
        ctx.log(useNote(one.name));
      }
      return;
    }
    // A wrong domain must stop the list before the first alias, not in the middle.
    if (!ctx.dryRun && entries.some((e) => e.chosen)) {
      list ??= await suffixes();
      const missing = entries.find((e) => e.chosen && !pick(list, e.chosen));
      if (missing) throw new Error(printable(notOffered(missing.chosen, endingsOf(list), 'created')));
    }
    let made = 0;
    let tried = 0;
    const rest = (why) => {
      ctx.log(why);
      const left = entries.slice(tried).map((e) => `${e.number ?? e.name}${e.edit ? `=${e.edit}` : ''}`);
      // Numbers and checked changes only, so the name check does not apply.
      ctx.log(command('create REST').replace('REST', left.join(' ')));
    };
    const wait = `SimpleLogin allows ${CREATES_PER_MINUTE} new aliases a minute. Wait a minute, then run:`;
    for (const { name, given, chosen } of entries) {
      if (made >= CREATES_PER_MINUTE) { rest(wait); break; }
      if (tried && Date.now() - started > CREATE_BUDGET_MS) { rest('Stopped to stay within the time limit. To create the rest, run:'); break; }
      try {
        const email = await createOne(name, given, chosen);
        if (email) { made++; ctx.log(`created: ${name} -> ${email}`); }
      } catch (err) {
        if (err.status === 429) { rest(wait); break; }
        if (err instanceof Unanswered) { rest(err.message.replace('run the same command again.', 'run this:')); break; }
        if (!(err instanceof Refusal)) throw err;
        ctx.log(`skipped: ${name}: ${err.message}`);
      }
      tried++;
    }
    if (ctx.dryRun) return;
    ctx.log(`${made} created, ${tried - made} not created`);
    if (made) ctx.log('Use each address on the resume and application for that company.');
  },
};
