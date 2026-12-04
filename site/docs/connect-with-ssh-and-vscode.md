---
title: Connect with SSH and VS Code
description: Configure SSH access to a Cake environment and open it with VS Code Remote-SSH.
sidebar:
  order: 7
  label: Connect with SSH and VS Code
---

Cake gives each environment container a stable SSH port and a persistent host identity. SSH uses public-key authentication only. Your private key stays on your computer; Cake stores only public keys.

## 1. Add an SSH key

Open **Settings → SSH**. Upload an existing OpenSSH public key, or choose **Generate a key**. Cake displays a generated private key once and offers a download named `cake_ed25519`; save it in `~/.ssh` and keep it private. Cake does not retain generated private keys.

The owner’s public keys are authorized in every environment container. New keys are applied to running containers immediately and to stopped containers the next time they start. Removing a key revokes it from running containers.

## 2. Add the SSH configuration

Open **Settings → Environments**, pick the environment, and copy the SSH config block into `~/.ssh/config`. The block includes that environment’s unique `cake-<slug>` alias, public host, allocated port, user, and identity file. Change the **Identity file path** field if you use a different local filename; Cake remembers the path in this browser.

You can test the connection from a terminal with the displayed `ssh cake-<slug>` command. The first connection may ask you to trust the container’s host key.

## 3. Open in VS Code

Install Microsoft’s **Remote - SSH** extension, then select **Open in VS Code** on the environment’s page. VS Code connects to the folder that environment works from (`/home/dev/workspace` unless it was created with another one). The environment’s home and SSH host keys persist across container recreation. That includes `~/.vscode-server`: restarting or recreating the container reattaches the same home volume. Deleting the environment also deletes that volume, and host-level volume pruning is outside Cake's control.

The container already provides pnpm, GitHub CLI, ripgrep, jq, unzip, and build tools. Additional apt and npm packages can be selected under **Settings → Environments → Tooling** and are applied on the next start. Global npm installs also work directly as `dev`, without sudo, and are stored under the persistent home directory.

The environment’s page lists listening TCP ports. Use the displayed `ssh -N -L <port>:localhost:<port> cake-<slug>` command for a manual forward. VS Code detects and forwards development-server ports automatically.

## Server firewall

The default SSH range is `22000-22999/tcp`. The installer defaults `CAKE_SSH_HOST` to the install’s `DOMAIN`; configure DNS and open the full port range on that host. `CAKE_SSH_PORT_RANGE` can be narrowed or changed, but the entire configured range must be reachable by SSH clients. Development-server ports themselves are never published on the host.
