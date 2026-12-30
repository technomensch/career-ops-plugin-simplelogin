---
name: career-ops-plugin-simplelogin
description: One SimpleLogin email alias per company, proposed for approval before resumes are generated.
license: MIT
---

# simplelogin

Creates or reuses one email alias per company. The alias is the contact email on
everything generated for that company.

## Commands

All run as `node plugins.mjs run simplelogin notify "<command>"`.

| Command | What it does |
|---|---|
| `draft 12 27` / `create 12 27` | Tracker numbers work in place of company names |
| `help` | How to change a name or domain; lists the domains the account offers |
| `setup` | Shows the setup steps, the domains the account offers, tagged, and the mailbox |
| `default <domain> [\| <prefix template> [\| <mailbox>]]` | Saves the default domain |
| `add rule` | Shows the assistant rule and where it would go; writes nothing |
| `add rule confirm` | Writes it to `modes/_custom.md` |
| `pending [page]` | Proposes aliases for tracker companies waiting for one |
| `draft <company> \| <company>` | Proposes (`new:`), finds (`found:`) or shows stored (`have:`) aliases |
| `create <company> [\| <prefix> [\| <domain>]]` | Creates the alias |
| `use <company> \| <alias email>` | Records an alias the account already has |

## Flow

1. Run `pending`, or `draft` with the companies about to be generated.
2. Show the user each company, its proposed or existing alias, and the domains.
3. Run `create` or `use` only for what the user approved. The user may change the
   prefix or the domain of any single alias.
4. Use the printed alias as the contact email for that company, including
   account sign-ups. Replies keep the alias; a new message from the user's mailbox
   does not, so say that before drafting one. Never create a reverse alias: the
   user does that by hand. Never create one for `?`; use the label
   `<agency> client <tracker number>`.

If `create` reports an alias the user already has, show it and ask: reuse it, or
create another by adding `| new`. Never add `| new` without being told to.

Copy the company name exactly as it appears in the pipeline or tracker.

## Quoting

Company names come from job postings. Printed commands may be run as they are.
When composing a command yourself, use double quotes, and only for a name made of
letters, digits, spaces and `. , _ ( ) & + ' { } @ - / : # ’ ‘ – —`. For any other
name do not run a command: read `data/simplelogin-aliases.tsv` and use its alias
if the company has a row; if not, show the name to the user.

## First-time setup

Run `setup`, show the output, let the user choose a domain, then run
`default <domain>` with their choice. The output prints commands for the next
steps; run them only as the user chooses. Nothing is proposed or created before that: `pending`,
`draft` and `create` print step 1 and fail until a domain is saved.

To add the assistant rule, run `add rule`, show the user the whole preview,
and run `add rule confirm` only after they say yes.

## Limits and failures

- At most 8 companies per draft, 2 drafts and 5 creates a minute.
- After creating any alias, run `pending` again. Use `pending 2` only if none
  were created.
- If a command fails, stop and ask the user. Never substitute another email.
- If `create` says SimpleLogin did not answer, wait a minute and run the same
  `create` once more.
- If `create` says nothing was created and prints choices, show them. After any
  other failed `create`, run `draft` for that company. Do not repeat `create`.
- Batch workers run `draft` with `--dry-run` only, and never create aliases.
