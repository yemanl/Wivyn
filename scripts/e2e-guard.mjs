export function assertNativeE2E(platform = process.platform, env = process.env) {
  if (platform === 'darwin' && env.WIVYN_ALLOW_NATIVE_E2E !== '1') {
    throw new Error('Native macOS Electron E2E is blocked: use pnpm e2e:isolated. Only with explicit owner approval: WIVYN_ALLOW_NATIVE_E2E=1 pnpm e2e:desktop. Never fall back from Docker to native GUI.');
  }
}
