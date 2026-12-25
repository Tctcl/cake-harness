# Cake brand

How to build the screens is in [`build.md`](./build.md).

Cake is a slice of cake with a candle. The candle burns while an agent works.

The app is quiet. Colour and motion appear only when they tell you something true.

## What we say

**One line:** Cake is one calm place to run your AI agents, from your computer or your phone.

**Then:**

- Agents can work in the terminal, a browser, desktop apps and on an Android phone.
- Use Cake's own agent, or Claude Code, Gemini and OpenCode on your PC. Your own test results show which one suits a task.
- Start something on the PC, then check or approve it from the phone.
- Run one server for yourself and the people you invite. They open a link and start. They have nothing to set up.
- Share a chat or something an agent made, or work in the same chat together.

This describes the v2 plan. Say something works only once it does. Lead with what a person can do; names such as ACP, MCP and CDP belong in the technical docs.

## Mark

| Use | File |
| --- | --- |
| Logo, mark and word | `logo/cake-logo-on-dark.svg`, `logo/cake-logo-on-light.svg` |
| Word only | `logo/cake-word.svg` (takes the text colour) |
| Mark, dark background | `logo/cake-mark-on-dark.svg` |
| Mark, light background | `logo/cake-mark-on-light.svg` (chocolate candle, because vanilla disappears) |
| 24 px and below | `logo/cake-mark-small-on-dark.svg`, `logo/cake-mark-small-on-light.svg` |
| One colour | `logo/cake-mark-one-colour.svg` (takes the text colour) |
| App icon | `icon/cake-icon.svg` and the PNG sizes |
| iOS and Android masks | `icon/apple-touch-icon-180.png`, `icon/maskable-512.png` |

- The name is `cake` in lowercase in the logo and "Cake" in sentences.
- The logo lettering is Bagel Fat One. Use it for the word `cake` and nothing else. The logo files are outlines, so the app does not need to load it.
- In the app, the mark and the word appear once, at about 30 px.
- Do not recolour, tilt, outline or add a face to the mark.

## Status

Each state has its own shape, so it works without colour.

| State | Sign | File |
| --- | --- | --- |
| Running | Lit candle | `status/running.svg` |
| Needs you | Strawberry | `status/needs-you.svg` |
| Paused | Smoking candle | `status/paused.svg` |
| Finished | Unlit candle | `status/finished.svg` |
| Failed | Snapped candle | `status/failed.svg` |

- A flame means something is running right now. Never use it as decoration in the app.
- A strawberry means Cake is waiting for a person's answer. Never use it for errors or promotion.
- Pause All puts out every candle on every device.
- A snapped candle means a run ended without passing. Say what failed next to it, such as "Failed: 2 of 42 checks".

## Colour

Values are in `tokens.css`, for light and dark. Use the names, not the hex values.

| Token | Dark | Light | Means |
| --- | --- | --- | --- |
| `bg` | `#1b1513` | `#fdfbf7` | The page |
| `surface-low` | `#16110f` | `#f6f1e8` | Sidebar and running strip |
| `surface-high` | `#261e1b` | `#ffffff` | Composer, selected row |
| `line` | `#3a2f2a` | `#e6ddd0` | Dividers and borders |
| `ink` | `#f3eae0` | `#2a1d18` | Text |
| `ink-muted` | `#b5a59a` | `#6f5d53` | Secondary text |
| `button` | `#f3eae0` | `#2a1d18` | The one main button on a screen |
| `flame` | `#ffb84d` | `#cc6d00` | Running. Signs only, not text |
| `strawberry` | `#ff8fa8` | `#b92e57` | Needs you |
| `added` / `removed` | `#9fd3a2` / `#f2a093` | `#2b6e35` / `#a83a28` | Diffs. `added` also marks passed checks and online, `removed` also marks failed runs |

Text colours reach at least 4.5:1 on every surface they are used on, and status signs at least 3:1.
The mark has its own fixed colours: sponge `#8d4f36`, vanilla `#fff3d6`, strawberry `#ff7d9c`, flame `#ffb02e`.

## Type

- **Figtree** for the interface: 400 to 600. Body 14 to 16 px, screen titles 16 px, the Start question 28 px.
- **Geist Mono** for code, paths and commands, 13 to 14 px.
- Nothing below 12 px. Sentence case everywhere.
- All three typefaces use the SIL Open Font License. Host them with the app; no font CDN. The files and licences are in `fonts/`; `fonts/fonts.css` loads the two the app uses.

## Shape and layout

- Controls 9 px corners, cards 14 px, composer 16 px.
- Separate things with one line or with space. No shadows, gradients or cards inside cards.
- One filled button per area. Everything else is outlined.
- Touch targets on the phone are at least 44 px.
- The strip with running work and Pause All is on every screen.

## Artifacts, apps and shared chats

- Artifacts and MCP Apps use the same card: a title, where it came from, then a sealed frame. No special card for any one app.
- Cake styles the frame. What is inside keeps its own look.
- On desktop a card opens beside the chat. On the phone it fills the screen.
- A shared chat always shows how many people are in it, in the header. Copy and revoke are one tap away.
- Guests are named and marked as guests on every message.
- Permissions say Allowed, Asks or Off in words. Browser and Desktop start as Off.

## Questions, dialogs and failures

- A question sits where the work is: a tinted card with a strawberry, the exact thing to approve, and one filled button.
- A plan shows its steps, the files, how it will be checked, and any open question before "Approve and build".
- When a run stops, one bar above the composer says why. Only one, even if several things are wrong.
- Dialogs open in the middle on desktop and from the bottom on the phone. They stop above the running strip, so Pause All always stays in reach.
- Before something moves or changes, show what comes along and what stays behind.

## Motion

- Flames flicker slowly while a run is active. Nothing else loops.
- Pause All swaps flames for smoke at once, with no delay for effect.
- With reduced motion, flames stand still.

## Voice

Plain, short and calm. Say what happened and what the person can do.

| Write | Not |
| --- | --- |
| What needs doing? | What will you create today? |
| Run this on Home PC? | Permission required |
| Checks not run since the last change | Unverified |
| Offline since yesterday | Oops, something went wrong |

- No hype, emoji or exclamation marks.
- Real data only. Write "Not checked" or "Not tested" when that is the truth.
- Cake jokes belong in the pictures, not the words. Buttons say Pause All, not "Blow out".

## Help

Discord is the first place to send people: <https://discord.gg/8jUj3m6ceK>. The link opens `#cake` on the tctcl server. Use this link for Cake and no other, so you can see who comes from here.

- Write "Ask on Discord". GitHub and mail stay as the other ways to reach us.
- Put it in the README, on the website, in the app under Settings, and on anything we share.
- Security problems never go to Discord. Send people to the private report on GitHub or security@tctcl.de.
- Ask people to remove passwords, keys and tokens from logs before they post them.
- Do not promise a reply time.

## Family

- Credit line: "by Luke Hohlin (tctcl)". No joint logo.
- Leave to Ghosthands: mint, ghosts, hands.
- Leave to tctcl: blood red, the tag, the ruined city.
