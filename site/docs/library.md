---
title: The Library
description: Browse the pantry and install agents, sub agents, skills and MCP servers, and keep them up to date.
sidebar:
  order: 18
  label: Library
---

The Library is where Cake reads from the pantry, the published collection of agent
profiles, sub agents, skills, MCP servers and recipes. **Settings → Library** lists
what the pantry holds, shows what each item is, and installs the one you pick as a
Cake object of your own. Installing copies the item; it does not link the two.

## Browsing

Every card carries the item's kind, its version, and a trust badge:

- **First-party** — published by the pantry's maintainers.
- **Verified** — published by someone else, at the versions the maintainers checked.
- **Community** — everything else.

An item that runs code in the environment it is used from says so on its card.
Opening one shows its README, the versions available, the author, the license, the
link to where it is published, and what it needs: binaries, environment variables,
and the auth methods an MCP server supports. Search filters by name; the kinds above
the list narrow it further.

## Installing

What the item becomes depends on its kind.

| item | becomes |
| --- | --- |
| agent | a global agent, with its instructions and tool grants |
| sub agent | a global sub agent |
| skill | a skill, with the files it ships |
| MCP server | an install-wide server with its auth methods, **not** connected |
| recipe | nothing yet — recipes are coming soon |

Cake downloads the item's files at the version you picked and checks each one's
checksum before storing anything; a mismatch stops the install. Model and thinking
hints from the manifest are applied only if a model of that name is in your install,
and otherwise the agent takes the defaults.

An item that runs code, or that is not first-party, asks first: a dialog names the
reason and the install continues only if you confirm. An installed MCP server has no
connection yet — open **Settings → MCP**, pick the server, and press Connect with the
credential you want it to use.

:::note
A skill's files are stored with the skill. Nothing copies them into an environment
yet, so a skill grants an agent its instructions but not its scripts.
:::

## Installed and updates

The **Installed** tab lists what this install took from the pantry and from files,
with the version and the trust it had when it was installed. When the pantry
publishes a newer version, the row says so, shows the changelog entry and a summary
of what changed, and offers **Update** or **Stay**. Updating replaces what the
Library owns — instructions, prompt, files, tools, requirements, auth — and leaves
changes you made yourself in place. **Stay** changes nothing; it only hides the
notice for that item.

## Export, import, and sources

**Export** writes an installed agent, sub agent, skill or MCP server to one JSON file
that holds the manifest and every file inlined. **Import a bundle** installs such a
file. A file makes no trust claim, so an import always shows the confirmation first.

The **Sources** tab holds the index Cake reads. The pantry's own index is there by
default; you can add another in the same format, remove one you added, and switch on
**Only show items the pantry itself publishes** to hide community items from the
list. A source that cannot be read is reported next to the list instead of failing
the page.

## Recipes

A recipe describes a set of agents, skills, MCP servers and checks, and installing one
would set all of that up at once. Cake lists and reads recipes today and cannot
install them; that is coming later.
