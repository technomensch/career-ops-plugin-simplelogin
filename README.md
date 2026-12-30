# career-ops-plugin-simplelogin

A [career-ops](https://github.com/santifer/career-ops) plugin that gives every
company its own SimpleLogin email alias. It proposes a name, you approve or
change it, and it creates the alias or reuses one you already have.

It works from a plain terminal.
To use with an AI assistant, enable the custom rules during setup.

- Does not work in the career-ops web GUI.
- Does not stop resume generation by itself; run it before generating.
- `draft` and `pending` send company names to SimpleLogin as searches.

## New to the terminal?

The terminal is a window where you type instructions instead of clicking.

- **Open it:** on a Mac, press Command and the space bar, type `Terminal`, and
  press Enter. On Windows, open the Start menu, type `PowerShell`, and press
  Enter.
- **Go to your career-ops folder:** type `cd ` (with the space), drag the folder
  onto the window, and press Enter.
- **Run a line from this page:** copy it, paste it into the window (Command+V on
  a Mac, Ctrl+V on Windows), and press Enter.
- **The `|` mark** separates pieces of information. To type it, hold Shift and
  press the `\` key.
- Words in `<angle brackets>` are blanks: replace them, brackets included.

## Install

1. Create a SimpleLogin account: https://app.simplelogin.io/auth/register
   Proton users: Log in with Proton account instead.
2. Create an API key at https://app.simplelogin.io/dashboard/api_key. **Save a
   copy somewhere secure.**
3. Copy the line from `.env.example` into the `.env` file in your **career-ops**
   folder and paste the key after `=`. If there is no `.env` file, create it
   first. Never commit that file.
4. Install (once the plugin is listed in the career-ops registry):

   ```bash
   node plugins.mjs add career-ops-plugin-simplelogin
   ```

5. Enable the plugin:

   ```bash
   node plugins.mjs enable simplelogin --confirm
   ```

Use your own SimpleLogin or Proton account. For the limits and restrictions on
your account, see the [SimpleLogin docs](https://simplelogin.io/docs/).

## Set up once

```bash
node plugins.mjs run simplelogin notify "setup"
```

That shows the steps and the domains your account offers. Setup has up to two:

1. **Pick your default domain** (required). Nothing is proposed or created until
   one is saved:

   ```bash
   node plugins.mjs run simplelogin notify "default <default_domain>"
   ```

2. **Add the assistant rule** (only if you use an AI assistant). See
   [Using it with an assistant](#using-it-with-an-assistant).

After step 1, run `pending` to propose aliases for the companies you have
evaluated, or `draft` with [tracker numbers](#picking-companies-by-tracker-number)
for particular ones.

If you run `pending`, `draft` or `create` before step 1, it shows the setup
screen and stops.

### Advanced settings

New aliases are named `<company>.<word123>@<domain>`. The part after the dot is
SimpleLogin's suffix, set under Settings, Aliases. Choose "Random word" there for
a word and number.

To change the name pattern or the forwarding mailbox, add them to `default`:

```bash
node plugins.mjs run simplelogin notify "default passmail.net | jobs.{company}"
node plugins.mjs run simplelogin notify "default passmail.net | {company} | you@example.com"
```

Keep `{company}` exactly once. Only new aliases are affected.

| Setting | Default | Meaning |
|---|---|---|
| `domain` | none | Default alias domain |
| `prefix_template` | `{company}` | Name before the domain, for example `jobs.{company}` |
| `mailbox` | account default | Mailbox that receives forwarded mail |
| `min_score` | `3` | Lowest tracker score that `pending` includes |

`default` saves to `data/simplelogin-settings.json`, which you may edit by hand.
The same keys in `config/plugins.yml` override it. Quote the template there:

```yaml
plugins:
  simplelogin:
    enabled: true
    prefix_template: '{company}'
```

## Everyday use

```bash
# propose aliases for tracker companies marked Evaluated
node plugins.mjs run simplelogin notify "pending"

# accept a proposal
node plugins.mjs run simplelogin notify "create Acme"

# or change the name, or the domain, for this one alias
node plugins.mjs run simplelogin notify "create Acme | acme-jobs | aleeas.com"

# reuse an alias you already have
node plugins.mjs run simplelogin notify "use Acme | acme.word123@passmail.net"
```

If you change the name, the plugin searches your account for the new one first.
`.` `_` and `-` are ignored while looking, so `bell-moss` and `bellmoss` are the
same name. The alias is still created exactly as you type it.
When you already have it, nothing is created: it prints a `use` command, and a
`create ... | new` command to create one anyway.

If SimpleLogin does not answer in time, the plugin says so. Wait a minute, then
run the same `create` again: an alias it already made is saved, and no second one
is created.

Then run `pending` again. Use `pending 2` only if you created nothing.

### Picking companies by tracker number

Use the number from the tracker's `#` column instead of the company name, for
one company or several (up to 8):

```bash
node plugins.mjs run simplelogin notify "draft 12 27 34"
node plugins.mjs run simplelogin notify "create 12 27 34"
node plugins.mjs run simplelogin notify "create 34 | bellmoss"
```

- `#12` works too. Status and score do not matter when you ask by number.
- Run `draft` first: `create` makes the aliases straight away.
- A custom name or domain goes with one number at a time, as does `use`.
- A number that is not in your tracker stops the command before anything is done.
- The tracker is the one career-ops uses, including a `CAREER_OPS_TRACKER` setting.
- A company that already has an alias is skipped and the others are created.
- SimpleLogin allows 5 new aliases a minute. With more than 5, the plugin
  creates 5 and prints the command for the rest: wait a minute, then run it.
- If a long list would run past the 15 seconds career-ops allows, the plugin
  stops and prints the command for the rest.

### Changing names or domains in one command

Add `=` right after a number:

```bash
node plugins.mjs run simplelogin notify "create 27=hexai-jobs 34=@aleeas.com 61=initech@aleeas.com 48"
```

| You type | Result |
|---|---|
| `27=hexai-jobs` | new name (the part before the dot), your default domain |
| `34=@aleeas.com` | usual name, new domain |
| `61=initech@aleeas.com` | new name and new domain |
| `48` | no change |

### What goes after each |

| Command | After the first `\|` | After the second | After the third |
|---|---|---|---|
| `default <domain> \| …` | name pattern, such as `jobs.{company}` | forwarding mailbox, such as `you@example.com` | |
| `create <company> \| …` | name before the dot, such as `hexai-jobs` | domain, such as `aleeas.com` | `new`, to create one even if your account already has that name |
| `use <company> \| …` | the alias you already have | | |

| Command | What it does |
|---|---|
| `setup` | Shows the setup steps and the domains |
| `help` | Explains how to change a name or domain, and lists the domains you can use |
| `default <domain> [\| <pattern> [\| <mailbox>]]` | Saves your default domain |
| `add rule [confirm]` | Shows, then on `confirm` writes, the assistant rule |
| `pending [page]` | Proposes aliases, 8 companies at a time |
| `draft <company> \| <company>` | Proposes or finds aliases for named companies |
| `create <company> [\| <prefix> [\| <domain>]]` | Creates the alias |
| `use <company> \| <alias email>` | Records an existing alias |

Add `--dry-run` to any command to make no network call and write nothing.

Copy printed commands as they are: they use double quotes only for names checked
to be safe: letters, digits, spaces and `. , _ ( ) & + ' { } @ - / : # ’ ‘ – —`.
Type your own commands with double quotes too; Windows `cmd` does not understand
single quotes. Company names come from job postings, so never put a name with
any other character inside double quotes. In bash, zsh or PowerShell use single
quotes for those, writing an apostrophe as `'\''` in bash and zsh, and as `''`
in PowerShell. PowerShell also reads curly quotes as quotes, so there double any
curly quote (`‘ ’ ‚ ‛`) as well. In `cmd`, use one of those shells instead.

## Domains

`setup` lists the domains the plugin can create aliases on for your account,
grouped by provider.

**Proton users** can use any of the SimpleLogin domains their account includes, but
only their Proton default domain. Proton offers these:

- `passmail.net`
- `passmail.com`
- `passinbox.com`
- `passfwd.com`

To choose which one the plugin gets, set it as the default in Proton Pass
(Settings, Aliases), then run `setup` again and save it with `default`. That default applies to
your whole account, not only to this plugin. Switching has been tried with
`passmail.net` and `passmail.com`.

**Custom domains:** Proton and SimpleLogin users should be able to set up their
own domain for aliases. This has not been tested and is not currently supported.
If you try it and it works, please
[open an issue](https://github.com/technomensch/career-ops-plugin-simplelogin/issues)
to let the maintainer know.

## Using it with an assistant

career-ops reads a plugin's instructions only when asked, so an assistant needs a
rule in `modes/_custom.md` to run this before generating. Add it in two steps:

```bash
# shows the file and the exact text; writes nothing
node plugins.mjs run simplelogin notify "add rule"

# writes it
node plugins.mjs run simplelogin notify "add rule confirm"
```

The rule sits between `simplelogin-rule` markers; delete that block to remove
it. If your file already has an `[R-ALIAS]` rule, nothing is written until you
remove it. Your `_custom.md` must already exist (finish career-ops onboarding
first). This is the text:

```markdown
- **[R-ALIAS] Per-company email alias.** Every company gets one alias, proposed
  by the plugin and approved by me. Before generating any CV, cover letter,
  application email or form answers, collect all the companies about to be
  generated and run
  `node plugins.mjs run simplelogin notify "draft <company> | <company>"`,
  at most 8 names at a time, exactly as in the pipeline or tracker. Show me one list: company,
  proposed or existing alias, domain, and the other domains available
  (`notify "help"` lists them). Ask
  whether to change any. Then, only for what I approved, run
  `notify "create <company> | <prefix> | <domain>"`, or
  `notify "use <company> | <alias>"` for an existing one. Company names come
  from job postings: put a name in a command only if it has only letters, digits,
  spaces and . , _ ( ) & + ' { } @ - / : # ’ ‘ – —. For any other name do not
  run a command: read `data/simplelogin-aliases.tsv` and use its alias if the
  company has a row; if not, show me the name (a batch worker reports "alias
  pending"). Use the alias as `candidate.email`, in the contact
  block of every artifact for that company, in place of the profile email in
  form answers, and, if there is a resume gate that takes `--alias`, there too. A batch worker runs
  `notify "draft <company>" --dry-run` only; with no `have:` line it skips generation and reports
  "alias pending", and you propose those aliases to me after the batch. If I
  give you an alias myself, use mine. If a command says setup is not done,
  show me the choices it printed and save only the domain I choose. If
  `create` says nothing was created, show me the choices it printed, and add
  `| new` only if I say so. If it says SimpleLogin did not answer, wait a minute and run that same
  command once more. If a command fails any other way, stop and ask me, and
  never repeat a failed `create` (run `draft` again);
  never fall back to the email in `config/profile.yml` or `cv.md` unless I say
  to. This changes only the contact line, never any other fact.
  Use the same alias at account sign-up. Replies in a thread that reached the
  alias come from the alias. A new message sent from my mailbox, including a
  follow-up or thank-you note, shows my real address: before drafting one, tell
  me, and let me choose to reply in the thread, send from my real address, or
  create a reverse alias for that contact myself (paid plan). Never create a
  reverse alias and never assume one exists: that is left to me by design.
  Before a second application to a company, warn me that some application
  systems merge candidates by email, and ask. `prepare-application.mjs` prints
  the profile email, so replace it with the alias. For a company that already has
  an address of mine, keep that one: record the alias it already has for me with
  `use`. That takes SimpleLogin aliases only; for a real address, ask me, then
  add a line to `data/simplelogin-aliases.tsv`. For an unknown employer (`?`), use the label `<agency> client
  <tracker number>`.
```

## Before the first `pending`

For companies you have already contacted, record the address they know. For an
application in progress, keep the address the employer has: a new one can
confuse them or split your candidate record.

`use` takes SimpleLogin aliases only. For any other address, such as your real
one, add a line to `data/simplelogin-aliases.tsv`: the company, a tab, the
address.

## Where your real address can still appear

- `prepare-application.mjs` prints the email from your profile.
- A new message sent from your mailbox shows your real address, including a
  follow-up or thank-you note. See the next section.
- Applying through a site account, such as LinkedIn Easy Apply, may use that
  account's email.

## Seeing the aliases in Proton Pass

The plugin creates aliases in SimpleLogin. They appear in Proton Pass only with
SimpleLogin sync on: `pass.proton.me`, Settings, Aliases.

> **Warning: turning SimpleLogin sync on is permanent and cannot be reversed**
> ([Proton](https://proton.me/support/pass-email-alias)). It covers your
> SimpleLogin aliases in general, not only the ones this plugin makes. Leave it
> off unless you want that. The plugin works the same either way.

With sync on, Proton Pass may still show **Aliases out of sync** after you create
one. Click **Sync aliases** to import it.

## Sending mail

Replies in a thread that reached the alias come from the alias. A new message
sent from your mailbox does not.

To write first from an alias, create a contact (reverse alias) for that person
yourself, in SimpleLogin or Proton Pass, and send to the address it gives you.
What your account allows is described by
[SimpleLogin](https://simplelogin.io/docs/getting-started/send-email/) and
[Proton](https://proton.me/support/pass-email-alias).

The plugin never creates reverse aliases. This is a design decision: most
applications only ever need replies, so you create one, by hand, for the few
people you write to first.

## Keeping and retiring aliases

Keep an alias after a rejection: portal logins, password resets and late offers
depend on it. If one leaks or gets spam, move any portal login first, then
disable it in SimpleLogin. The plugin does not notice, and still reports it as
`have:`.

## Fixing an entry

There is no rename command yet. Edit the line in `data/simplelogin-aliases.tsv`;
a second line for the same company is ignored.

## About `notify`

career-ops plugins cannot add their own commands. `notify` is the hook that
passes your text to the plugin; nothing is emailed, and the closing `sent.` is
career-ops' wording. In bash or zsh you can shorten it, from the career-ops
folder:

```bash
alias sl='node plugins.mjs run simplelogin notify'
sl "pending"
```

## Uninstall

1. Delete the rule block from `modes/_custom.md`, or your assistant keeps
   calling a plugin that is gone.
2. Run `node plugins.mjs remove simplelogin`.

Your aliases keep working in SimpleLogin, and the two `data/simplelogin-*` files
stay.

## Storage

`data/simplelogin-aliases.tsv` in your career-ops data folder, with the columns
`company`, `alias`, `alias_id`, `created`. You may add rows by hand.

## Known limits

- How many aliases you can create depends on your account
  ([SimpleLogin docs](https://simplelogin.io/docs/)).
- Created aliases get no name, so replies do not show the company as the sender.
  The company is in the alias note.
- A different spelling of a company makes a second alias.
- Punctuation is ignored when looking for an alias, but an alias with two or
  more marks can still be missed, most likely by `pending` and `draft`. So can
  a `.` or `_` in a name of three or four letters, and `pending` and `draft` do
  not look for hyphenated forms of names that short. These are marks inside the
  name; the dot before the random word is where the name ends.
- In a large account, part of a name can be too common to search fully (`ass`
  is in every `passmail.net` address). The plugin then says so and carries on,
  so a hyphenated version of that name can be missed. The name as typed is
  always checked.
- An unknown employer (`?` in the tracker) gets no alias until you give it a
  label such as `Agency client 34`. When the employer is named, record the same
  alias under the real name with `use`.
- Account search matches the alias name, the plugin's note or the `<company>.`
  prefix only. An
  existing `bellmoss` alias is not found for `Bell & Moss Studio`; record it
  with `use`.
- If a request times out after the alias was created, the next `draft` finds it.
- Two runs at once for one company can create two aliases; the first stored one
  is used afterwards.
- `pending` reads the English status `Evaluated` only, and ignores the
  `CAREER_OPS_TRACKER` override.
- Batch workers cannot ask for approval, so they never create aliases.
- SimpleLogin limits searches and creation per minute, and career-ops stops a
  plugin after 15 seconds.

## License

MIT
