---
name: nightporter-setup
description: Install, set up, repair, update or remove Nightporter, the always-on personal agent, on Linux, macOS, Windows (WSL 2) or Docker, and publish its control UI over Tailscale. Use when someone asks to install or fix Nightporter.
license: MIT
compatibility: Any agent that can run shell commands on the machine. Needs internet access.
---

# Set up Nightporter

You are setting this up for a person, on their machine. The end state is: the agent runs, the person can sign in to the control UI where they want to use it, and you have checked both.

## Rules

- **Look before you install.** If an installation exists, repair or update it. Never replace its data, its `.env` or its volumes.
- **Never see secrets.** Do not ask for API keys or passwords in chat, and do not print them, `.env` or `docker compose config`. Never put one on a command line. The person types them at a hidden prompt, on the Models screen, or into a file you read with `<`.
- **Ask before `sudo`,** before you change another app's settings, and before you delete anything. Show the exact command. If you cannot run `sudo`, give it to the person to run.
- **Never** run the native agent as root, mount the Docker socket into the container, bind to a public address, use `tailscale funnel` for the UI, or point Tailscale at a socket inside Docker's volumes.
- **`/ready` is not proof.** It answers 200 even when nobody can sign in. The proof is `"loginAllowed":true` from `/api/whoami` at the address the person will open.

## 1. Look

```bash
uname -sm; id -un; docker compose version 2>/dev/null; tailscale status 2>/dev/null | head -3
ls -d ~/nightporter/.env ~/.nightporter/config/agent.env /etc/nightporter/env 2>/dev/null   # an installation
command -v nightporter ~/.local/bin/nightporter; curl -s http://127.0.0.1:8787/api/whoami
```

- `~/nightporter/.env` is a Docker installation, `~/.nightporter` a native one, `/etc/nightporter/env` one under its own system account. Go to [Repair](#repair) or [Update](#update-and-remove).
- If something else answers on port 8787, choose another port with `--port`.

## 2. Ask once

Ask these together, with your recommendation, and skip what you already know:

1. **Where does it run?** *Native* if it should work with the files and programs of this machine; *Docker* if it should see only its own container. Without a preference: Docker on a server that has it, native on a personal computer.
2. **Which model provider?** See [the providers](#providers). Do not assume it is the one that you run on. Without a key yet, use `mock`: it only repeats what you send, and the person adds the key later on the Models screen.
3. **Open it from other devices?** If yes, over Tailscale.

### Providers

| `--provider` and `BRAIN` | Key | Without a key |
| --- | --- | --- |
| `openai` | `OPENAI_API_KEY` | **Sign in with ChatGPT** on the Models screen |
| `anthropic` | `ANTHROPIC_API_KEY` | |
| `gemini` | `GEMINI_API_KEY` | |
| `openrouter`: models of many makers | `OPENROUTER_API_KEY` | **Sign in with OpenRouter** on the Models screen |
| `mock`: offline demo | none | |

Below, PROVIDER and PROVIDER_API_KEY stand for the row the person chose.

## 3a. Docker

Needs Docker with Compose 2.24 or later, and a user who can run `docker`.

```bash
curl -fsSL https://dipjyotimetia.github.io/nightporter/setup.sh -o /tmp/nightporter-setup.sh
bash /tmp/nightporter-setup.sh --yes --provider mock      # add --port N, --no-browser as needed
cd ~/nightporter
```

- With a real provider, use `--provider PROVIDER`, with its key in the environment of that command. If it is not there already, install with `mock` and let the person add it: see [the key](#4-key-and-password).
- Settings are in `.env`. After a change run `docker compose up -d`; `restart` does not read it again. `config set` does not work in the container.
- Commands: `docker compose exec -T agent bun dist/cli.js <command>`.

## 3b. Native: Linux and macOS

Not as root. On Linux it needs glibc (not Alpine: use Docker).

```bash
curl -fsSL https://dipjyotimetia.github.io/nightporter/install.sh -o /tmp/nightporter-install.sh
NIGHTPORTER_NO_INIT=1 bash /tmp/nightporter-install.sh
export PATH="$HOME/.local/bin:$PATH"
nightporter init --non-interactive --provider mock        # add --port N as needed
nightporter service install                               # --auto-update only if the person wants it
```

- Optional programs, with the person's consent: `sudo apt install bubblewrap socat git ripgrep` (macOS: `brew install ripgrep`). Without bubblewrap every shell command waits for approval, as it always does on macOS.
- `nightporter service install` prints a `sudo loginctl enable-linger` line when it needs one. Without it the agent stops when the person logs out.
- A key in your shell is not seen by the background service. Save it as in [the key](#4-key-and-password).
- Commands: `nightporter <command>`. After `config set`, run `nightporter service restart`.

## 3c. Windows

It runs in WSL 2. In PowerShell, not as administrator: `irm https://dipjyotimetia.github.io/nightporter/install.ps1 | iex`. It says what is missing. Its questions need a terminal, so let the person run it, or set `$env:NIGHTPORTER_NO_INIT = '1'`, do step 3b from `init` on inside the distribution, and run the installer again so that Windows keeps the agent running.

## 3d. Under its own system account

Follow <https://dipjyotimetia.github.io/nightporter/docs/setup/linux-systemd.html> in order. Only when the person asks for it.

## 4. Key and password

Ask the person to run these in their own terminal. Both prompts hide what they type. The password needs at least 15 characters.

| | Docker, in `~/nightporter` | Native |
| --- | --- | --- |
| Password | `docker compose exec agent bun dist/cli.js auth setup` | `nightporter auth setup` |
| Key | *Models* in the control UI: **Enter API key** or the sign-in, then **Use this provider** | The same, or `nightporter config set BRAIN=PROVIDER PROVIDER_API_KEY` and `nightporter service restart` |

If they gave you a file with the secret in it, use `auth setup --password-stdin < FILE` (Docker: `exec -T`) or `config set BRAIN=PROVIDER PROVIDER_API_KEY --stdin < FILE`, and tell them to delete the file.

## 5. Other devices: Tailscale

First, once per tailnet, the person turns on MagicDNS and HTTPS certificates at <https://login.tailscale.com/admin/dns>.

**Docker on Linux:** in `~/nightporter`:

```bash
./scripts/setup.sh --yes --with-tailscale                          # its own address
./scripts/setup.sh --yes --with-tailscale --tailscale-port 8443    # when another app has the address
```

If an older copy says `Unknown argument`, download the script again as in step 3a and run that one with `--dir ~/nightporter` added. It sets `PUBLIC_ORIGIN` and `TRUSTED_PROXIES` and publishes the port. When it cannot use `sudo` it prints the command: give that to the person. When Tailscale prints a link to enable Serve, give them the link and wait. Docker Desktop needs the [Tailscale container](https://dipjyotimetia.github.io/nightporter/docs/setup/docker.html#tailscale-sidecar) instead.

**Native:** follow <https://dipjyotimetia.github.io/nightporter/docs/setup/tailscale.html>.

Never publish it under a path (`--set-path=/nightporter`): the page stays blank. A plain `tailscale serve 8787` is not enough either: the page opens and sign-in is off. `ALLOWED_HOSTS` does not fix that.

## 6. Check

Run all of them. Report what they say, not what you expect.

```bash
curl -fsS http://127.0.0.1:8787/api/whoami                       # "loginAllowed":true, "passwordConfigured":true
curl -fsS https://MACHINE.TAILNET.ts.net/api/whoami              # the same, if you published it
nightporter doctor                                               # or the Docker form; exit code 0
nightporter chat "hello"                                         # native: an answer comes back
```

`doctor` warnings that are fine: the offline demo model while there is no key, no bubblewrap inside Docker, no Chromium with `--no-browser` or a native install. Anything marked `✗` is not.

Then tell the person: the address to open, how to sign in, where it is installed, what is left for them (key, password, a `sudo` command), and how to update and remove it. Do not call it finished while sign-in has not been checked.

## Repair

Start with `doctor` and the log (`docker compose logs --tail 50 agent`, `nightporter service logs`, `journalctl -u nightporter -n 50`).

| What you see | What to do |
| --- | --- |
| Blank page over Tailscale | It is published under a path. Do [step 5](#5-other-devices-tailscale); it prints how to remove the old route. |
| Page opens, sign-in form is off | The agent does not know that address. Do [step 5](#5-other-devices-tailscale). |
| `..._API_KEY is required when BRAIN=...` | The key is not saved where the service reads it. See [the key](#4-key-and-password). |
| `Port 8787 is already in use` | `--port 8790`, or stop the older copy after asking. |
| The image cannot be pulled | Check the network, and try again. Use `--image ...:edge` or `--build` only if the person agrees. |
| `bubblewrap ... cannot create a sandbox here` on Ubuntu | <https://dipjyotimetia.github.io/nightporter/docs/setup/linux-systemd.html#ubuntu-let-bubblewrap-work> |
| A setting is refused at startup | The message names it. Correct it; a blank value means the default. |
| `Password already configured` on a new install | Docker kept the data volume of an earlier one. Tell the person; do not delete it. |
| Nobody knows the password | `auth reset-password` in place of `auth setup`. |

Everything else: <https://dipjyotimetia.github.io/nightporter/docs/>.

## Update and remove

| | Docker, in `~/nightporter` | Native |
| --- | --- | --- |
| Update (backup first, undone if it does not start) | `./scripts/setup.sh update --yes` | `nightporter update` |
| Go back | `./scripts/setup.sh --yes --image ghcr.io/dipjyotimetia/nightporter:X.Y.Z` | `nightporter update --rollback` |
| Remove, keep the data | `./scripts/setup.sh uninstall --yes` | `nightporter service uninstall`, then delete `~/.local/bin/nightporter*` |

Delete data (`uninstall --purge`, `~/.nightporter`) only when the person asked for exactly that.
