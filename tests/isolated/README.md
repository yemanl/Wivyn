# Isolated Electron runner inputs

The image pins the multi-platform Node 22.22.3 Bookworm manifest by digest;
pnpm 10.6.0 and all workspace dependencies use the frozen lockfile. Debian
system libraries receive Bookworm repository updates at image build time;
this is not a bit-for-bit OS package snapshot. The build log records versions.
Docker selects the daemon architecture; the runner never forces emulation.

`seccomp.json` is the Docker default profile from
[Moby profiles commit 4b8214fc4971e06172938a1f1554ccff6647ee80](https://github.com/moby/profiles/blob/4b8214fc4971e06172938a1f1554ccff6647ee80/seccomp/default.json),
with its license retained in `LICENSE.moby`. The only addition is an unconditional
allow rule for `clone`, `setns` and `unshare` to create Chromium's nested user
namespaces, following [Playwright Docker guidance](https://playwright.dev/docs/docker).
The profile retains the default-deny policy. Playwright's older example profile
lacks modern syscalls such as `openat2`: on this Docker 29.8.2/OrbStack version it
caused a runc/libpathrs crash before the application started. The current Moby
baseline passes the actual non-root `unshare --user --map-root-user true` probe.
We use a private 1 GiB `/dev/shm`, not the upstream host IPC suggestion.
Electron runs as the image's unprivileged `node` user with
`chromiumSandbox: true`; no sandbox-disabling flags or extra capabilities.

Only the explicit `.dockerignore` source/config allowlist enters the build.
There are no host bind mounts, published ports, forwarded environment variables,
host sockets, credentials or display access. The runtime has `--network none`;
the real Engine uses only the container's loopback synthetic provider.
Node/pnpm/Electron downloads need network access during image build. Electron's
installer honors standard Docker build HTTP(S)_PROXY/NO_PROXY configuration;
proxy settings are not forwarded into the runtime. Dependency installation is
cached separately from source changes.
See [E2E](../../docs/E2E.md) for operation, artifacts, limitations and evidence.

The host runner accepts only local Unix-socket Docker endpoints and pins all
commands to the resolved socket. It explicitly selects the daemon-bound default
builder, so remote contexts/hosts are rejected and remote buildx selections do
not receive source. The local CLI/config/socket remain trusted; see the
[endpoint policy and limitations](../../docs/E2E.md).
