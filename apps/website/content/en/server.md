---
title: Set up a server
description: Run your own Cake server with Docker.
---

You only need this page if you want to run Cake yourself. If someone invited you, go to [First steps](/docs/first-steps/).

This part needs some command line. You'll want:

- a Linux server that is always on, with Docker and Docker Compose
- a domain name that points to it, for example `cake.example.com`

## 1. Get Cake

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness/deploy
cp .env.example .env
```

## 2. Fill in the settings

Create a secret key:

```bash
openssl rand -hex 32
```

Open the file `.env` in an editor and set these lines:

| Setting | What to put there |
| --- | --- |
| `POSTGRES_PASSWORD` | A long password of letters and numbers. You won't have to type it again. |
| `CAKE_MASTER_KEY` | The secret key you just created. |
| `CAKE_VAPID_SUBJECT` | `mailto:` followed by your email address. Phone notifications need it. |

:::caution
Keep a copy of `CAKE_MASTER_KEY` in your password manager. Without it, nobody can read the saved provider keys again.
:::

## 3. Start it

```bash
docker compose up -d --build
```

The first start takes a few minutes. Then check that it answers:

```bash
curl http://127.0.0.1:3100/api/health
```

## 4. Put HTTPS in front

Cake only listens on the server itself. A web server passes visitors on to it and takes care of HTTPS. With [Caddy](https://caddyserver.com), this is the whole configuration:

```text
cake.example.com {
  reverse_proxy 127.0.0.1:3100
}
```

If you use something else, make sure it lets WebSocket connections through.

## 5. Create your account

Open your address in the browser. Cake asks for a **setup token**, so nobody else can claim the server first. You find it in the log:

```bash
docker compose logs cake-hub | grep "setup token"
```

Enter the token and choose a username and a password. This first account is the admin.

Next: [First steps](/docs/first-steps/)

## Just want to look?

You can also try Cake on your own computer, without Docker or a domain. You need [Node.js](https://nodejs.org) 22 or newer and [pnpm](https://pnpm.io).

```bash
git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm build
pnpm dev:hub
```

Then open `http://127.0.0.1:3100`. Other devices can't reach this one, so it won't work from your phone.
