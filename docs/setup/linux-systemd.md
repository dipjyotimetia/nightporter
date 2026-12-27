# Run it on Linux with systemd

> For a personal machine there is a shorter way: the [standalone executable](../operations.md#standalone-executable) with `nightporter service install` runs the agent as you, needs no root or checkout, and updates itself. Use this page when the agent should have its own system account.

Run the agent natively when you want it to work with your machine: read your projects, inspect system state, and run commands in a sandbox. For an isolated setup that sees only what you mount, use [Docker](docker.md) instead.

Host access is safe only with the agent separated from its own runtime data. Run the service as a dedicated user, give it a workspace it may write to, and install [bubblewrap](https://github.com/containers/bubblewrap) so commands run in a sandbox.

## Requirements

- Linux with systemd.
- [Bun](https://bun.sh) 1.5 or later. Its installer needs `curl` and `unzip`.
- bubblewrap, git (for checkpoints) and ripgrep.
- socat, if you use `ENGINE=claude-agent-sdk` or `SANDBOX_ALLOWED_HOSTS`: both need it next to bubblewrap.
- An API key for Anthropic, OpenAI, Gemini or OpenRouter, or a [subscription](../configuration.md#api-key-or-subscription).

## Install

```bash
sudo apt install bubblewrap socat git ripgrep  # or dnf / pacman
sudo install -m 755 "$(command -v bun)" /usr/local/bin/bun    # its installer puts it in your home, where sudo and the service cannot find it
sudo useradd --system --create-home --home-dir /var/lib/nightporter nightporter
sudo install -d -o nightporter -g nightporter -m 700 /var/lib/nightporter/{data,workspace}
sudo git clone https://github.com/dipjyotimetia/nightporter /opt/nightporter
cd /opt/nightporter && sudo bun install --frozen-lockfile && sudo bun run build
sudo install -d -m 750 -g nightporter /etc/nightporter
sudo install -m 600 deploy/env.example /etc/nightporter/env
sudo sed -i "s/^WEBHOOK_SECRET=$/&$(openssl rand -hex 32)/; s/^APPROVAL_SECRET=$/&$(openssl rand -hex 32)/" /etc/nightporter/env
sudoedit /etc/nightporter/env                  # the key of your model provider (without one it is an offline demo), and TZ
```

On Ubuntu, do [the next step](#ubuntu-let-bubblewrap-work) before you start it. Then:

```bash
sudo install -m 644 deploy/nightporter.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now nightporter
curl -fsS --retry 10 --retry-delay 2 --retry-all-errors http://127.0.0.1:8787/ready
```

Other commands run as the agent's user with its settings. This helper does that, in `/opt/nightporter`:

```bash
as_agent() { sudo sh -c 'set -a; . /etc/nightporter/env; exec sudo -E -u nightporter /usr/local/bin/bun dist/cli.js "$@"' sh "$@"; }
as_agent auth setup     # choose the dashboard password
as_agent doctor
```

Open <http://localhost:8787/ui> on this machine and sign in. If the service does not start, `journalctl -u nightporter -n 20` says why.

### Ubuntu: let bubblewrap work

Ubuntu 23.10 and later stop ordinary programs from creating the namespaces that bubblewrap needs, and the service then refuses to start. Check it with:

```bash
bwrap --ro-bind / / --unshare-user --unshare-net true && echo works
```

If that prints an error, allow it for bubblewrap alone:

```bash
sudo tee /etc/apparmor.d/bwrap >/dev/null <<'EOF'
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
EOF
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

Any program on the machine can then get such a namespace by starting `bwrap`. The [standalone executable](../operations.md#standalone-executable) needs the same step for its sandbox; without it, it runs and asks you before every command.

## The env file

[`deploy/env.example`](../../deploy/env.example) is a starting point for `/etc/nightporter/env`. At minimum, set:

- `DATA_DIR=/var/lib/nightporter/data` and `WORKSPACE_DIR=/var/lib/nightporter/workspace`;
- the API key of your model provider, or none yet: with `BRAIN=auto` the agent then runs as an offline demo until you enter one on the Models screen;
- `WEBHOOK_SECRET` and `APPROVAL_SECRET` (use at least 24 random characters for the approval secret);
- `SANDBOX=bwrap`, so the service refuses to start if the sandbox cannot run;
- `TZ`, so cron routines fire in your time zone.

To let the agent read your projects, add them to `FS_READ_ROOTS` (colon- or comma-separated, never including `DATA_DIR`). To let it change one, clone it into the workspace. Every variable is described in [Configuration](../configuration.md).

This file is plain text, because systemd reads it. Provider keys entered on the [Models screen](../control-ui.md#models) are [stored encrypted](../configuration.md#stored-secrets) instead.

### Encrypt the vault key

The key that opens the stored secrets is in `DATA_DIR/secrets/vault.key`. systemd (250 or later) can keep it encrypted to this machine, so a copy of the disk's files opens nothing. The commands reuse the key you have:

```bash
sudo systemctl stop nightporter
sudo mkdir -p /etc/credstore.encrypted
sudo systemd-creds encrypt --name=vault_key /var/lib/nightporter/data/secrets/vault.key /etc/credstore.encrypted/nightporter.vault_key
sudo systemctl edit nightporter
```

```ini
[Service]
LoadCredentialEncrypted=vault_key:/etc/credstore.encrypted/nightporter.vault_key
Environment=VAULT_KEY_FILE=%d/vault_key
```

Start the service, check in `journalctl -u nightporter` that it runs, keep a copy of `vault.key` somewhere safe off this machine, then delete it from `secrets/`. `doctor` and other commands you run by hand then need `VAULT_KEY_FILE` pointing at a copy.

## What the unit does

[`deploy/nightporter.service`](../../deploy/nightporter.service) runs `bun dist/cli.js serve` as `nightporter` from `/opt/nightporter`, reading `/etc/nightporter/env`. It restarts on failure and applies:

- `ProtectSystem=strict` with `ReadWritePaths=/var/lib/nightporter`, so the service can write only its data and workspace;
- `ProtectHome=read-only`, `PrivateTmp`, `PrivateDevices`, `NoNewPrivileges` and an empty capability set; the agent user never needs `sudo`;
- kernel module, clock and control group protections, a native-only system call architecture, and limits of 4 GB memory and 512 tasks;
- `RestrictNamespaces=no`, because bubblewrap needs to create namespaces, and no `ProtectKernelTunables`, `ProtectKernelLogs` or `ProtectHostname`, because with any of them bubblewrap cannot mount `/proc` and the service refuses to start;
- `RuntimeDirectory=nightporter` (`/run/nightporter`, mode 0700), which holds the private socket for `tailscale serve`.

The unit orders itself after `tailscaled.service` but does not require it.

## The command sandbox

With bubblewrap, every `run_command` runs in a fresh sandbox where only system folders (read-only), your `FS_READ_ROOTS` (read-only) and the workspace (writable) exist. Home, `/run`, `/var`, `DATA_DIR` and credential folders are absent, the network is unshared unless `SANDBOX_NETWORK=true`, and the environment is scrubbed of everything but a short allowlist (no API keys).

`doctor` reports the sandbox mode and runs a probe command to check that the runtime database is hidden inside it. Look for `✓ Sandbox  bwrap, and it hides your data` in its output.

Sockets under `/run` (systemd, D-Bus, Docker) are never mounted, so `systemctl` and `docker` do not work inside the sandbox. To let a sysadmin agent read logs, add them to `FS_READ_ROOTS`, for example `FS_READ_ROOTS=/var/log`; for systemd or Docker control, use an MCP server or a proxied request.

Without bubblewrap, commands are not isolated, so every `run_command` (and SDK `Bash`) requires approval. Install bubblewrap before relying on allow rules.

## Optional pieces

- **Browser:** install Chromium for the service user as described in [Browser control](../tools-and-agents.md#browser-control).
- **Control UI from your other devices:** [Tailscale](tailscale.md).
- **Secrets:** [1Password](1password.md), using the unit's `LoadCredential=` line.
- **Chat and email:** [Discord](discord.md), [AgentMail](email.md).

## Upgrading

```bash
cd /opt/nightporter
sudo git pull && sudo bun install --frozen-lockfile && sudo bun run build
sudo systemctl restart nightporter
```

The agent keeps a [backup from the last day](../backup-and-restore.md#daily-backups); make a fresh one first if you want the newest state. `nightporter update` does not apply to a checkout. To go back, check out the previous commit and build again.

The SQLite database in `DATA_DIR` opens in place unless the new build changed the schema; then it refuses to start. See [Backup, restore and schema versions](../backup-and-restore.md#schema-versions).
