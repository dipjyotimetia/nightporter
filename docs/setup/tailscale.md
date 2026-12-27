# Reach the control UI over Tailscale

Keep the runtime on loopback and let [`tailscale serve`](https://tailscale.com/kb/1312/serve) publish it to your tailnet only, with HTTPS and your Tailscale identity. You can then open the control UI from your laptop or phone and be signed in as your tailnet user, without typing the operator secret.

The steps below are for a native install. For Docker, see [With Docker](#with-docker); the same trust rules apply.

## Set up

Once, in the Tailscale admin console, enable MagicDNS and HTTPS certificates. Then add to the env file and restart the service:

```bash
TAILSCALE_USERS=you@example.com                           # tailnet logins allowed in without the secret
TAILSCALE_HOSTNAME=auto                                   # accept <machine>.<tailnet>.ts.net as Host
TAILSCALE_SERVE_SOCKET=/run/nightporter/ui.sock      # private socket for serve (unit's RuntimeDirectory)
```

```bash
sudo tailscale serve --bg unix:/run/nightporter/ui.sock
tailscale serve status                   # `sudo tailscale serve reset` undoes it
bun dist/cli.js doctor                   # prints the URL, the serve command and any warnings
```

Open `https://<machine>.<tailnet>.ts.net/ui`. You are signed in as your tailnet user.

`unix:` targets need Tailscale 1.94 or later. Without `TAILSCALE_HOSTNAME` the server refuses what Serve forwards. For password login use the private Serve socket or an SSH tunnel to localhost. TCP forwarding alone does not establish a trusted HTTPS origin for the dashboard.

Always publish the UI at the root of an address, never under a path (`--set-path`): the page asks for its files and the API at the root, so under a path it stays empty. It also shares its sign-in with everything else on the same origin. If another app has the address already, give the agent a port of its own:

```bash
sudo tailscale serve --bg --https=8443 unix:/run/nightporter/ui.sock   # https://<machine>.<tailnet>.ts.net:8443/ui
```

## With Docker

When Tailscale runs on the same Linux machine as Docker Engine, run this in the install directory:

```bash
./scripts/setup.sh --with-tailscale     # add --tailscale-port 8443 when another app has the address
```

It tells the agent which address it is served at, and points Serve at the published port. By hand:

```bash
echo 'PUBLIC_ORIGIN=https://<machine>.<tailnet>.ts.net' >> .env              # with :8443 when you use that port
echo 'TRUSTED_PROXIES=172.16.0.0/12,192.168.0.0/16,10.0.0.0/8' >> .env       # Docker's own networks
docker compose up -d
sudo tailscale serve --bg --https=443 http://127.0.0.1:8787
```

You sign in with the operator password. The agent does not check who you are on the tailnet here, and `TAILSCALE_USERS` has no effect. For sign-in with your tailnet identity, or on Docker Desktop, use the [Tailscale container](docker.md#tailscale-sidecar).

Two things to avoid:

- **Serve to the port without those settings.** `/ready` answers, also with the name in `ALLOWED_HOSTS`, but the agent takes no sign-in at an address it does not know.
- **Serve to the agent's Unix socket in Docker's volume** (`unix:/var/lib/docker/volumes/...`). The machine's `tailscaled` is root and follows links, and the container owns that folder. Code that takes over the container could put a link there to another socket of the machine, such as Docker's.

## Why a Unix socket

`tailscale serve` strips any `Tailscale-User-*` headers a client sends and adds its own, plus the client's tailnet address in `X-Forwarded-For`. For a `unix:` target it also replaces the `Host` header with `localhost` and puts the name you opened in `X-Forwarded-Host`, which the runtime reads on this socket alone. Those headers are only as trustworthy as the connection they arrive on. Any local process can reach TCP loopback, including the commands the agent runs and MCP servers, so a header on loopback could be forged by the agent itself.

The runtime therefore listens on a second, private socket for `serve`. It creates `TAILSCALE_SERVE_SOCKET` with mode `0000`, so only root (`tailscaled`) can connect: not the agent, the commands it runs or MCP servers. Under systemd the socket lives in the unit's `RuntimeDirectory` (`/run/nightporter`, mode 0700).

## Identity trust rules

The runtime believes a Tailscale identity only when all of these hold:

- the request arrived on `TAILSCALE_SERVE_SOCKET`. Headers on TCP loopback are always ignored;
- `tailscaled` (LocalAPI whois) says the forwarded address belongs to that same login;
- the login is in `TAILSCALE_USERS`;
- when `TAILSCALE_NODES` is set, the device is on it (MagicDNS name, short name or node ID);
- the device is not tagged and is not this machine (checked by node ID and by address), so the agent cannot approve its own actions by calling the API from here;
- the request is not Funnel traffic.

Writes made with a Tailscale identity also need an `x-nightporter-csrf: 1` header, on top of the existing Host, Origin and JSON checks, so another website cannot ride on your sign-in. The control UI sends it. Failed sign-ins are rate-limited.

Actions taken through the UI are recorded with the Tailscale login (for example in the STOP file and in operator messages).

## Binding to the tailnet address instead

To skip `serve`, set `HOST=tailscale`. The runtime asks `tailscaled` for this machine's tailnet IPv4 at startup and binds to it. Each connection is identified with whois on its real source address, and identity headers are ignored.

This mode:

- needs `WEBHOOK_SECRET` and an `APPROVAL_SECRET` of at least 24 characters;
- serves plain HTTP inside WireGuard;
- fails to start if `tailscaled` is not up (systemd retries);
- makes `/health`, `/metrics`, `/api/whoami` and the signed `/events` ingest reachable from every device on the tailnet. Limit the port to your own devices with a [Tailscale access rule](https://tailscale.com/kb/1018/acls).

## Notes

- Reading whois and status needs no Tailscale operator rights.
- If `tailscaled` uses a different socket, set `TAILSCALE_SOCKET` (default `/var/run/tailscale/tailscaled.sock`).
- `TAILSCALE_HOSTNAME=auto` fails startup if MagicDNS is off; set the name explicitly in that case.
- Never publish the UI with `tailscale funnel`. The runtime refuses every request that carries `Tailscale-Funnel-Request` (the UI, the API, `/health`, `/ready`, the operator secret), except signed webhooks when `ALLOW_FUNNEL_EVENTS=true`: timestamped `POST /events` and [`POST /hooks/<name>`](webhooks.md). Give those a port of their own, as described there. `doctor` and the System view warn when Funnel is on.
- The whois cache lasts 30 seconds, so a device you remove from the tailnet can keep access for up to that long.
- For the whole picture, including Discord and other tunnels, see [Remote access](remote-access.md).
