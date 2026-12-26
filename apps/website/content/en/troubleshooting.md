---
title: Troubleshooting
description: What to do when something doesn't work.
---

## The desktop app can't reach the server

Open the same address in a browser. If that doesn't work either, the server is off or the address is wrong. If it does work, choose **Switch Hub URL...** in the tray menu and enter the address again, including `https://`.

## "Something went wrong" right after signing in

This is a bug in alpha 1 and alpha 2 of the server. [Update the server](/docs/updating/), then reload the page.

## Cake asks for a setup token

The server is new and has no account yet. The token is in its log. See [Set up a server](/docs/server/#5-create-your-account).

## I forgot my password

The admin of your server can create a link for you in the admin settings. Open it and choose a new password.

## The agent doesn't answer

1. Check that **Pause All** isn't on.
2. Open **Settings**, then **API keys**, and test your key.
3. Check on your provider's website that you have credit left.

## My computer shows as offline

- Is it on and awake?
- Is Cake running in the tray?
- Did you pair it with this server? Look under **Environments**.

If nothing helps, revoke it and [connect it again](/docs/connect-computer/).

## My coding tool isn't in the list

Start the tool once in a terminal on that computer and sign in there. Then restart Cake on the computer.

## My phone gets no notifications

- Open **Settings**, then **Alerts & look**, and check that this device is turned on.
- On an iPhone, open Cake from the home screen, not in Safari.
- Check the notification settings of your phone.

## Still stuck?

Ask on [Discord](https://discord.gg/8jUj3m6ceK) or open an [issue on GitHub](https://github.com/Tctcl/cake-harness/issues). Write what you did, what happened, and which version you have. Leave out keys and passwords.
