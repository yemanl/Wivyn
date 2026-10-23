import { PrivateTransportRequiredError } from './agent.js';
import { startEngine } from './server.js';

let server;
try { server = await startEngine(process.env.WIVYN_DATA_DIRECTORY ? { dataDirectory: process.env.WIVYN_DATA_DIRECTORY } : {}); }
catch (error) { process.stderr.write(error instanceof PrivateTransportRequiredError ? `${error.message}\n` : 'Wivyn engine could not start. Check data ownership, local ports, and configuration.\n'); process.exit(1); }
process.stdout.write('Wivyn engine listening at http://127.0.0.1:4318\n');
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void server.shutdown().catch(() => { process.stderr.write('Wivyn engine shutdown failed.\n'); process.exitCode = 1; });
  });
}
