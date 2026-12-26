# Building the Cake design

For whoever builds the interface. [`brand.md`](./brand.md) says what the design means, this file says how it is put together, and [`../v2-spec.md`](../v2-spec.md) says what each screen has to do. If this file and the spec disagree about behaviour, the spec wins.

## Start here

1. Load `tokens.css` and `fonts/fonts.css`. Use the token names in components, never the hex values.
2. Build the frame first: sidebar, running strip, phone navigation. Every screen sits in it.
3. Build the status sign as one component with five states. It appears almost everywhere.
4. Then build the screens in the order of the spec's slices.

Each screen in `screens/` is a picture (`.png`) and a static page (`.html`) you can open to measure things. The pages are mock-ups: inline styles, sample data, buttons that do nothing. Copy the look, not the code.

Dark and light are mixed on purpose across the pictures. Every screen needs both, and the tokens cover that.

## Frame

| Part | Desktop | Phone |
| --- | --- | --- |
| Navigation | Sidebar, 264 px | Bottom bar, 76 px, five items with labels |
| Screen header | 60 px | 60 to 64 px |
| Running strip | 48 px, across the full width at the bottom | 52 px, above the bottom bar |
| Side padding | 28 px | 16 px |
| Buttons | 36 px, small ones 34 px | 44 to 46 px |

- The pictures are 1440 x 960 and 390 x 844. Nothing in between is drawn. Suggested: phone layout below 768 px, and let the side panels in Chat and Changes become drawers below about 1100 px.
- Inside a chat, the phone hides the bottom bar and shows a back button. The running strip stays.
- The strip lists real running work with its step and time. On the phone it shows only the count.
- Pause All becomes Resume all. When everything is paused, flames turn to smoke and times turn to "Paused" everywhere at once.
- Dialogs and sheets end above the strip. Nothing may ever cover Pause All.
- With nothing running, the strip needs a quiet state. It is not drawn.

## Shared parts

| Part | How it looks |
| --- | --- |
| Status sign | `status/*.svg`, 20 to 26 px high in lists. Always give it a text name: Running, Needs you, Paused, Finished, Failed |
| Filled button | `button` with `button-ink`, 10 px corners, weight 600. One per area |
| Other buttons | Transparent, `line` border, `ink` text |
| Mode switch | Ask, Plan, Build in one bordered group. The active one has a `line` background and weight 600 |
| Composer | `surface-high`, 16 px corners. Tools on the left, round-cornered send or stop button on the right |
| Question card | `strawberry` border on `strawberry-tint`, 14 px corners, strawberry sign, one filled button |
| Artifact or app card | 14 px corners, title and source on top, sealed frame below |
| Dialog | 560 to 620 px wide, 16 px corners, Settings 840 px. On the phone a sheet from the bottom with 20 px top corners |
| Table | One line between rows, 13 px muted headings, no boxes |
| Online | Filled `added` dot. Offline is an empty `wax` ring, and the text says so too |

The status SVGs read the `--cake-*` tokens only when they are inline in the page. Loaded through `<img>` they fall back to the dark theme's colours, so inline them. The running flame needs the `cake-flame` class to flicker.

## Screens

| Screen | Pictures | Worth knowing |
| --- | --- | --- |
| Start | [desktop](./screens/start-desktop.png), [phone](./screens/start-phone.png) | Composer first, then recent chats. The last line shows real numbers from today |
| Kickstart | [desktop](./screens/kickstart-desktop.png), [phone](./screens/kickstart-phone.png) | Two steps, each with its own agent. It waits for the user between them |
| Chat, command to approve | [desktop](./screens/chat-approval-desktop.png), [phone](./screens/chat-approval-phone.png), [paused](./screens/chat-paused-desktop.png) | Allow once, Allow for session, Deny. Then the card shrinks to one line |
| Chat, plan to approve | [desktop](./screens/chat-plan-desktop.png), [phone](./screens/chat-plan-phone.png), [approved](./screens/chat-plan-approved-desktop.png) | Approving switches the mode to Build, and the card becomes a progress list |
| Chat, failed run | [desktop](./screens/chat-failed-desktop.png), [phone](./screens/chat-failed-phone.png) | One bar above the composer. The small line about the agent's limits shows only for outside agents |
| Move a chat | [desktop](./screens/chat-move-desktop.png), [phone](./screens/chat-move-phone.png) | Opens from the environment label in the chat header. Ask for a new agent only if the current one isn't available there |
| Artifact beside the chat | [desktop](./screens/chat-artifact-desktop.png), [phone](./screens/chat-artifact-phone.png) | Panel of 600 px on desktop, with versions. Guests are named on every message |
| Shared session | [desktop](./screens/chat-share-desktop.png), [phone](./screens/chat-share-phone.png) | Opens from "2 in session" |
| Artifacts and apps | [both themes](./screens/artifact-and-app-cards.png) | One card for both. No special card for Ghosthands |
| Changes | [desktop](./screens/changes-desktop.png), [phone](./screens/changes-phone.png) | On the phone, code wraps and there is one column of line numbers |
| Environments | [desktop](./screens/environments-desktop.png), [phone](./screens/environments-phone.png) | A permission cycles Allowed, Asks, Off. A lock means the machine's own policy forbids it, so it is not a button |
| Pair a worker | [desktop](./screens/pair-desktop.png), [phone](./screens/pair-phone.png), [check the key](./screens/pair-check-key-phone.png) | The code counts down. The machine is added only after the keys are confirmed |
| Learning | [lessons](./screens/learning-lessons-desktop.png), [routing and runs](./screens/learning-routing-desktop.png), [files](./screens/learning-files-desktop.png), [phone](./screens/learning-lessons-phone.png) | Missing measurements say "Not tested" or "Not checked", never a dash or a zero |
| Settings | [account](./screens/settings-account-desktop.png), [keys](./screens/settings-keys-desktop.png), [agents](./screens/settings-agents-desktop.png), [MCP](./screens/settings-mcp-desktop.png), [alerts and look](./screens/settings-alerts-desktop.png), [phone](./screens/settings-phone.png) | A dialog on desktop, a page on the phone. Keys show only their last four characters |
| Mark, signs, colours | [both themes](./screens/mark-signs-colours.png) | |

## Choices made in the design, not in the spec

- Kickstart waits for the user between its two steps.
- The pairing dialog asks the user to compare a key with the one on the new machine.
- Settings, Account ends with a row "Help", "Ask on Discord", which opens <https://discord.gg/8jUj3m6ceK> in the browser. It is not in the pictures yet. Cake never sends logs or chats there by itself.
- Moving a chat offers another agent when the current one can't come along.

## Accessibility

- The signs differ by shape, not only colour, and always have a text name.
- Text needs at least 4.5:1 and signs 3:1. Check again if a colour or surface changes.
- Give every control a visible focus ring. It is not drawn: use a 2 px `ink` outline with a 2 px gap.
- Dialogs keep the focus inside, close with Escape and return the focus. Pause All must stay reachable by keyboard while one is open.
- On the phone, touch targets are at least 44 px.
- With reduced motion, flames stand still.

## Not drawn yet

- Sign in, joining through an invite link, and the page a guest sees
- Empty, loading and offline states, and no connection to the server
- The YOLO switch turned on, "Deny" with a reason, and "Show output"
- The commit step, large diffs that are cut off, and added or deleted files
- The key check on desktop, and the sections of Settings on the phone
- Routing and Files in Learning on the phone. The layouts exist only as desktop pictures
- Widths between phone and desktop, and the desktop tray menu

Use the same parts for these. If one needs a new pattern, ask before inventing it.

## Fonts

- The app needs Figtree and Geist Mono. Convert them to WOFF2 for the web and keep the licence files next to them.
- Bagel Fat One is here for the mock-ups only. The logo files are outlines, so don't ship the font.
