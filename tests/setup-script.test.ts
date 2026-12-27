/**
 * scripts/setup.sh image selection with a fake `docker` and `curl` on PATH:
 * pull failures, cached images, explicit versions and digests, both browser
 * variants, source builds, and that a failed update keeps the previous pin.
 */
import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Each run of the script starts about a hundred programs, which takes a busy Mac on CI more than 5 seconds.
setDefaultTimeout(20_000);

const SCRIPT = path.resolve("scripts/setup.sh");
const REPO = "ghcr.io/dipjyotimetia/nightporter";

const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_LOG"
has() { case " $1 " in *" $2 "*) return 0 ;; esac; return 1; }
case "$1" in
  info) exit 0 ;;
  pull)
    if has "$FAKE_PULLABLE" "$2"; then echo "pulled $2"; exit 0; fi
    echo "Error response from daemon: manifest unknown: $2" >&2; exit 1 ;;
  image)
    if [ "$2" = inspect ] && has "$FAKE_CACHED" "$3"; then echo '[{}]'; exit 0; fi
    exit 1 ;;
  inspect) [ -z "$FAKE_RUNNING" ] || echo sha256:old; exit 0 ;;
  compose)
    shift
    while [ $# -gt 0 ]; do
      case "$1" in -f|--file|--profile|-p) shift 2 ;; --*) shift ;; *) break ;; esac
    done
    case "$1" in
      version) echo 2.30.0 ;;
      build) printf 'build-tag %s\n' "$(grep '^NIGHTPORTER_IMAGE=' .env | tail -n 1)" >> "$FAKE_LOG"; [ -z "$FAKE_BUILD_FAIL" ] || exit 1 ;;
      ps) [ -z "$FAKE_RUNNING" ] || echo cid1 ;;
      exec) case "$*" in
          *"cli.js backup"*) [ -z "$FAKE_BACKUP_FAIL" ] || exit 1; printf '{\n  "out": "/data/backups/b.npbak",\n  "bytes": 1\n}\n' ;;
          *) echo '{"passwordConfigured":true}' ;;
        esac ;;
      *) : ;;
    esac
    exit 0 ;;
esac
exit 0
`;

const FAKE_CURL = `#!/usr/bin/env bash
if [ -n "$FAKE_BROKEN" ] && [ "$(grep -c 'up -d' "$FAKE_LOG")" -le "$FAKE_BROKEN" ]; then exit 22; fi
for a in "$@"; do case "$a" in *%\\{http_code\\}*) printf 200 ;; esac; done
exit 0
`;

const NAME = "atlas.tail1234.ts.net";

/** FAKE_ROUTES is what \`tailscale serve status\` prints, in the format of Tailscale 1.104. */
const FAKE_TAILSCALE = `#!/usr/bin/env bash
case "$1 $2" in
  "status "*) printf '{\\n  "BackendState": "%s",\\n  "Self": {\\n    "DNSName": "${NAME}.",\\n  },\\n  "CertDomains": ["${NAME}"]\\n}\\n' "\${FAKE_TS_STATE:-Running}" ;;
  "serve status") printf '%b' "$FAKE_ROUTES" ;;
  *) printf 'tailscale %s\\n' "$*" >> "$FAKE_LOG"; exit "\${FAKE_TS_EXIT:-0}" ;;
esac
`;

const FAKE_SUDO = `#!/usr/bin/env bash
[ "$1" = -n ] && shift
exec "$@"
`;

let root: string;
let bin: string;
let dir: string;
let log: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "nightporter-setup-"));
  bin = path.join(root, "bin");
  dir = path.join(root, "install");
  log = path.join(root, "docker.log");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "docker"), FAKE_DOCKER);
  writeFileSync(path.join(bin, "curl"), FAKE_CURL);
  for (const [name, text] of [
    ["tailscale", FAKE_TAILSCALE],
    ["sudo", FAKE_SUDO],
  ] as const)
    writeFileSync(path.join(bin, name), text, { mode: 0o755 });
  chmodSync(path.join(bin, "docker"), 0o755);
  chmodSync(path.join(bin, "curl"), 0o755);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function setup(
  args: string[],
  fake: {
    pullable?: string[];
    cached?: string[];
    buildFails?: boolean;
    running?: boolean;
    backupFails?: boolean;
    brokenStarts?: number;
    env?: Record<string, string>;
    script?: string;
  } = {},
) {
  writeFileSync(log, "");
  const port = 20000 + Math.floor(Math.random() * 20000);
  const proc = Bun.spawn(["bash", fake.script ?? SCRIPT, "--port", String(port), ...args, "--yes", "--dir", dir], {
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      NO_COLOR: "1",
      NIGHTPORTER_WAIT_SECONDS: "5",
      FAKE_LOG: log,
      FAKE_PULLABLE: (fake.pullable ?? []).join(" "),
      FAKE_CACHED: (fake.cached ?? []).join(" "),
      FAKE_RUNNING: fake.running ? "1" : "",
      FAKE_BACKUP_FAIL: fake.backupFails ? "1" : "",
      FAKE_BROKEN: fake.brokenStarts ? String(fake.brokenStarts) : "",
      FAKE_BUILD_FAIL: fake.buildFails ? "1" : "",
      ...fake.env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([proc.exited, proc.stdout.text(), proc.stderr.text()]);
  const calls = readFileSync(log, "utf8");
  return { code, output: out + err, calls };
}

function saved(key: string): string | undefined {
  const file = path.join(dir, ".env");
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, "utf8")
    .split("\n")
    .findLast((item) => item.startsWith(`${key}=`));
  return line?.slice(key.length + 1);
}

/** An existing installation pinned to IMAGE, written without starting anything. */
async function existing(image: string, extra: string[] = []) {
  const result = await setup(["--provider", "mock", "--no-start", "--image", image, ...extra]);
  expect(result.code).toBe(0);
  expect(saved("NIGHTPORTER_IMAGE")).toBe(image);
}

describe("setup.sh model provider", () => {
  it("keeps a working provider when the one asked for has no key", async () => {
    await existing(`${REPO}:0.1.0`);
    const result = await setup(["--provider", "openai", "--no-start"]);
    expect(result.code).toBe(1);
    expect(result.output).toContain("OPENAI_API_KEY is not set");
    expect(saved("BRAIN")).toBe("mock");
  });
});

describe("setup.sh image selection", () => {
  it("fails clearly when the stable alias is missing, without switching channels or building", async () => {
    const result = await setup(["--provider", "mock"], { pullable: [`${REPO}:edge`] });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("saved image and any running containers are unchanged");
    expect(result.output).toContain(`--image ${REPO}:edge`);
    expect(result.output).toContain("manifest unknown");
    expect(result.calls).not.toContain(`pull ${REPO}:edge`);
    expect(result.calls).not.toMatch(/compose .*build/);
    expect(result.calls).not.toMatch(/compose .*up/);
    expect(saved("NIGHTPORTER_IMAGE")).toBeUndefined();
  });

  it("offers the matching browser-free development channel", async () => {
    const result = await setup(["--provider", "mock", "--no-browser"]);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(`--image ${REPO}:edge-nobrowser`);
    expect(saved("NIGHTPORTER_IMAGE")).toBe(`${REPO}:latest-nobrowser`);
  });

  it("uses a cached stable image when the registry is offline", async () => {
    const result = await setup(["--provider", "mock"], { cached: [`${REPO}:latest`] });
    expect(result.code).toBe(0);
    expect(result.output).toContain("using the copy already on this machine");
    expect(saved("NIGHTPORTER_IMAGE")).toBe(`${REPO}:latest`);
    expect(result.calls).toMatch(/compose .*up -d --no-build/);
  });

  it("pins an explicit release only after it is pulled", async () => {
    const result = await setup(["--provider", "mock", "--image", `${REPO}:0.1.0-nobrowser`], {
      pullable: [`${REPO}:0.1.0-nobrowser`],
    });
    expect(result.code).toBe(0);
    expect(saved("NIGHTPORTER_IMAGE")).toBe(`${REPO}:0.1.0-nobrowser`);
  });

  it("keeps the previous pin when an explicit version cannot be pulled", async () => {
    await existing(`${REPO}:0.1.0`);
    const result = await setup(["update", "--image", `${REPO}:0.2.0`], { cached: [`${REPO}:0.1.0`] });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(`Could not pull ${REPO}:0.2.0`);
    expect(result.output).toContain(`saved image (${REPO}:0.1.0)`);
    expect(saved("NIGHTPORTER_IMAGE")).toBe(`${REPO}:0.1.0`);
    expect(result.calls).not.toMatch(/compose .*(build|up)/);
  });

  it("never replaces an unavailable digest with a cached tag or a source build", async () => {
    const digest = `${REPO}@sha256:${"a".repeat(64)}`;
    const result = await setup(["--provider", "mock", "--image", digest], { cached: [digest, `${REPO}:latest`] });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(`Could not pull ${digest}`);
    expect(saved("NIGHTPORTER_IMAGE")).toBeUndefined();
    expect(result.calls).not.toMatch(/compose .*build/);
  });

  it("keeps an intentional development install and explains how to move to stable", async () => {
    await existing(`${REPO}:edge`);
    const result = await setup(["update"], { pullable: [`${REPO}:edge`] });
    expect(result.code).toBe(0);
    expect(result.output).toContain("follows the development channel");
    expect(result.output).toContain(`--image ${REPO}:latest`);
    expect(saved("NIGHTPORTER_IMAGE")).toBe(`${REPO}:edge`);
  });

  it("records the source revision and browser choice of a local build", async () => {
    const result = await setup(["--provider", "mock", "--build", "--no-browser"]);
    expect(result.code).toBe(0);
    expect(result.calls).toMatch(/compose .*build agent/);
    // Compose tags the build with NIGHTPORTER_IMAGE: it must be the local tag, never a published one.
    expect(result.calls).toContain("build-tag NIGHTPORTER_IMAGE=nightporter:local");
    expect(saved("NIGHTPORTER_IMAGE")).toBe("nightporter:local");
    expect(saved("INSTALL_BROWSER")).toBe("false");
    expect(saved("NIGHTPORTER_BUILD_REVISION")).toMatch(/^([0-9a-f]{40}(-dirty)?|unknown)$/);
  });

  it("restores the previous pin when a source build fails", async () => {
    await existing(`${REPO}:0.1.0`);
    const result = await setup(["update", "--build"], { buildFails: true });
    expect(result.code).not.toBe(0);
    expect(saved("NIGHTPORTER_IMAGE")).toBe(`${REPO}:0.1.0`);
  });
});

describe("setup.sh update", () => {
  const latest = `${REPO}:latest`;

  it("backs up before it pulls", async () => {
    await existing(latest);
    const result = await setup(["update"], { pullable: [latest], running: true });
    expect(result.code).toBe(0);
    expect(result.output).toContain("/data/backups/b.npbak");
    expect(result.calls.indexOf("cli.js backup")).toBeGreaterThan(-1);
    expect(result.calls.indexOf("cli.js backup")).toBeLessThan(result.calls.indexOf(`pull ${latest}`));
  });

  it("changes nothing when the backup fails", async () => {
    await existing(latest);
    const result = await setup(["update"], { pullable: [latest], running: true, backupFails: true });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("nothing was changed");
    expect(result.calls).not.toMatch(/^pull|up -d/m);
    const forced = await setup(["update", "--skip-backup"], { pullable: [latest], running: true, backupFails: true });
    expect(forced.code).toBe(0);
  });

  it("runs the previous image and files again when the new version does not start", async () => {
    await existing(latest);
    const compose = path.join(dir, "compose.yaml");
    writeFileSync(compose, "services: {} # old\n");
    const result = await setup(["update"], { pullable: [latest], running: true, brokenStarts: 1 });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("previous version is running again");
    expect(result.calls).toContain(`tag sha256:old ${latest}`);
    expect(result.calls.match(/up -d/g)?.length).toBe(2);
    expect(saved("NIGHTPORTER_IMAGE")).toBe(latest);
    expect(readFileSync(compose, "utf8")).toBe("services: {} # old\n");
  }, 20_000);

  it("keeps the files of the running version when the new image cannot be pulled", async () => {
    await existing(`${REPO}:0.1.0`);
    const compose = path.join(dir, "compose.yaml");
    writeFileSync(compose, "services: {} # old\n");
    const result = await setup(["update", "--image", `${REPO}:0.2.0`], { running: true });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("Could not pull");
    expect(readFileSync(compose, "utf8")).toBe("services: {} # old\n");
    expect(saved("NIGHTPORTER_IMAGE")).toBe(`${REPO}:0.1.0`);
  }, 20_000);

  it("goes back to the previous pin, and says so when that does not start either", async () => {
    await existing(`${REPO}:0.1.0`);
    const result = await setup(["update", "--image", `${REPO}:0.2.0`], {
      pullable: [`${REPO}:0.2.0`],
      running: true,
      brokenStarts: 9,
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("did not come back either");
    expect(saved("NIGHTPORTER_IMAGE")).toBe(`${REPO}:0.1.0`);
  }, 30_000);
});

describe("setup.sh update in a clone", () => {
  const latest = `${REPO}:latest`;
  let upstream: string;

  const git = (cwd: string, ...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return run.stdout.toString().trim();
  };
  const note = () => readFileSync(path.join(dir, "note.txt"), "utf8");

  /** A clone made at 0.1.0, of a repository that has released 0.2.0 and moved on since. */
  beforeEach(async () => {
    upstream = path.join(root, "upstream");
    mkdirSync(path.join(upstream, "scripts"), { recursive: true });
    mkdirSync(path.join(upstream, "src"));
    for (const file of ["compose.yaml", ".env.example", "Dockerfile", ".gitignore", "scripts/setup.sh"])
      copyFileSync(path.resolve(file), path.join(upstream, file));
    writeFileSync(path.join(upstream, "src", "cli.ts"), "");
    git(upstream, "init", "-q", "-b", "main");
    for (const version of ["0.1.0", "0.2.0", "next"]) {
      writeFileSync(path.join(upstream, "note.txt"), version);
      git(upstream, "add", "-A");
      git(upstream, "commit", "-q", "-m", version);
      if (version !== "next") git(upstream, "tag", "-a", `v${version}`, "-m", version);
      if (version === "0.1.0") git(root, "clone", "-q", upstream, dir);
    }
    writeFileSync(
      path.join(bin, "curl"),
      FAKE_CURL.replace(
        "\nif",
        '\ncase "$*" in */releases/latest*) printf https://github.com/x/y/releases/tag/v0.2.0; exit 0 ;; esac\nif',
      ),
      { mode: 0o755 },
    );
    const made = await run(["--provider", "mock", "--no-start", "--image", latest]);
    if (made.code !== 0) throw new Error(made.output);
  });

  const run = (args: string[], fake: Parameters<typeof setup>[1] = {}) =>
    setup(args, {
      pullable: [latest],
      running: true,
      ...fake,
      script: path.join(dir, "scripts/setup.sh"),
      env: {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.${upstream}.insteadOf`,
        GIT_CONFIG_VALUE_0: "https://github.com/dipjyotimetia/nightporter.git",
        ...fake.env,
      },
    });

  it("moves the files to the release of the image, not to main", async () => {
    const result = await run(["update"]);
    expect(result).toMatchObject({ code: 0 });
    expect(note()).toBe("0.2.0");
    expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  it("puts the files back when the new version does not start", async () => {
    const result = await run(["update"], { brokenStarts: 1 });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("previous version is running again");
    expect(note()).toBe("0.1.0");
  });

  it("leaves a clone alone that has changes, commits or a branch of its own, and says so", async () => {
    writeFileSync(path.join(dir, "note.txt"), "mine");
    const changed = await run(["update"]);
    expect(changed).toMatchObject({ code: 0 });
    expect(changed.output).toContain("changes of your own");
    expect(note()).toBe("mine");

    git(dir, "commit", "-q", "-am", "mine");
    const committed = await run(["update"]);
    expect(committed).toMatchObject({ code: 0 });
    expect(committed.output).toContain("could not move it forward");
    expect(note()).toBe("mine");

    git(dir, "checkout", "-q", "-b", "topic", "v0.1.0");
    const branch = await run(["update"]);
    expect(branch.output).toContain("a branch other than main");
    expect(note()).toBe("0.1.0");
  }, 40_000);

  it("does not take a clone back that is newer than the release", async () => {
    git(dir, "pull", "-q", "--ff-only");
    const result = await run(["update"]);
    expect(result).toMatchObject({ code: 0 });
    expect(result.output).not.toContain("stay as they are");
    expect(note()).toBe("next");
  });

  it("says when the control UI is published under a path", async () => {
    const routes = (port: string) =>
      `https://${NAME} (tailnet only)\\n|-- /nightporter proxy http://127.0.0.1:${port}\\n`;
    const result = await run(["update", "--port", "23456"], { env: { FAKE_ROUTES: routes("23456") } });
    expect(result.output).toContain("--set-path=/nightporter off");
    expect(result.output).toContain("--with-tailscale --tailscale-port 8443");

    writeFileSync(path.join(dir, ".env"), `PUBLIC_ORIGIN=https://${NAME}\n`, { flag: "a" });
    const published = await run(["update", "--port", "23456"], { env: { FAKE_ROUTES: routes("23456") } });
    expect(published.output).toContain("--set-path=/nightporter off");
    expect(published.output).not.toContain("--tailscale-port");
  });
});

describe("setup.sh without a checkout", () => {
  it.each([
    ["latest", "0.4.0", "v0.4.0"],
    ["latest", "", "main"],
    ["edge", "0.4.0", "main"],
    ["0.3.0", "0.4.0", "v0.3.0"],
  ])("takes the files that belong to %s when the newest release is '%s'", async (tag, newest, ref) => {
    writeFileSync(
      path.join(bin, "curl"),
      `#!/usr/bin/env bash
out="" url=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; -w | --retry) shift ;; -*) ;; *) url="$1" ;; esac; shift; done
echo "curl $url" >> "$FAKE_LOG"
case "$url" in
  */releases/latest) [ -n "$NEWEST" ] || exit 22; printf 'https://github.com/x/y/releases/tag/v%s' "$NEWEST" ;;
  *) cp "$REPO_ROOT/\${url#*/nightporter/*/}" "$out" ;;
esac
`,
    );
    writeFileSync(log, "");
    const proc = Bun.spawn(
      ["bash", "-s", "--", "--provider", "mock", "--no-start", "--yes", "--dir", dir, "--image", `${REPO}:${tag}`],
      {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, FAKE_LOG: log, NEWEST: newest, REPO_ROOT: path.resolve(".") },
        cwd: root,
        stdin: Bun.file(SCRIPT),
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    const [code, output] = await Promise.all([proc.exited, proc.stderr.text()]);
    expect({ code, output }).toMatchObject({ code: 0 });
    expect(readFileSync(log, "utf8")).toContain(`/nightporter/${ref}/compose.yaml`);
  });
});

// The script refuses elsewhere: Docker runs in a virtual machine there.
describe.skipIf(process.platform !== "linux")("setup.sh --with-tailscale", () => {
  const PORT = "http://127\\.0\\.0\\.1:\\d+";
  const image = `${REPO}:0.3.0`;
  const publish = (env: Record<string, string> = {}, args: string[] = []) =>
    setup(["--provider", "mock", "--image", image, "--with-tailscale", ...args], { pullable: [image], env });

  it("names the address to the agent and points Serve at its port", async () => {
    const result = await publish();
    expect(result.code).toBe(0);
    expect(saved("PUBLIC_ORIGIN")).toBe(`https://${NAME}`);
    expect(saved("TRUSTED_PROXIES")).toContain("172.16.0.0/12");
    expect(result.calls).toMatch(new RegExp(`tailscale serve --bg --https=443 ${PORT}`));
    // Root would follow a link that the container puts in its volume.
    expect(result.calls).not.toContain("unix:");
    expect(result.output).toContain(`https://${NAME}/ui`);
  });

  it("leaves another app's address alone, and takes a port of its own", async () => {
    const taken = `https://${NAME} (tailnet only)\\n|-- / proxy http://127.0.0.1:3000\\n`;
    const refused = await publish({ FAKE_ROUTES: taken });
    expect(refused.code).toBe(0);
    expect(refused.calls).not.toContain("tailscale serve --bg");
    expect(refused.output).toContain("--tailscale-port 8443");
    const moved = await publish({ FAKE_ROUTES: taken }, ["--tailscale-port", "8443"]);
    expect(moved.calls).toMatch(new RegExp(`tailscale serve --bg --https=8443 ${PORT}`));
    expect(saved("PUBLIC_ORIGIN")).toBe(`https://${NAME}:8443`);
    expect(moved.output).toContain(`https://${NAME}:8443/ui`);
    await publish({ FAKE_ROUTES: taken });
    expect(saved("PUBLIC_ORIGIN")).toBe(`https://${NAME}:8443`);
  });

  it("says how to remove a route under a path", async () => {
    const own = "http://127.0.0.1:23456";
    const routes = [
      `https://${NAME} (tailnet only)`,
      "|-- /            proxy http://127.0.0.1:3000",
      `|-- /nightporter proxy ${own}`,
      "|-- /other       proxy http://127.0.0.1:3000",
      "",
      `https://${NAME}:8443 (tailnet only)`,
      `|-- /      proxy ${own}`,
      `|-- /agent proxy ${own}`,
      "",
    ].join("\\n");
    const result = await publish({ FAKE_ROUTES: routes }, ["--port", "23456"]);
    expect(result.output).toContain("--https=443 --set-path=/nightporter off");
    expect(result.output).toContain("--https=8443 --set-path=/agent off");
    expect(result.output).not.toContain("--set-path=/other");
  });

  it("keeps the agent running and prints the command when Serve is not enabled", async () => {
    const result = await publish({ FAKE_TS_EXIT: "124" });
    expect(result.code).toBe(0);
    expect(result.output).toMatch(new RegExp(`sudo tailscale serve --bg --https=443 ${PORT}`));
    expect(result.output).not.toContain("On the tailnet");
  });

  it("changes nothing when Tailscale cannot publish", async () => {
    const result = await publish({ FAKE_TS_STATE: "NeedsLogin" });
    expect(result.code).toBe(1);
    expect(existsSync(path.join(dir, ".env"))).toBe(false);
  });

  it("takes its settings out again, and leaves those of others", async () => {
    await publish();
    writeFileSync(path.join(dir, ".env"), "ALLOWED_HOSTS=agent.example.com\n", { flag: "a" });
    const result = await setup(["--no-start", "--without-tailscale"]);
    expect(result.code).toBe(0);
    expect(saved("PUBLIC_ORIGIN")).toBeUndefined();
    expect(saved("TRUSTED_PROXIES")).toBeUndefined();
    expect(saved("ALLOWED_HOSTS")).toContain("agent.example.com");
  });
});
