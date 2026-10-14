import { startEngine } from './server.js';

const server = await startEngine();
process.stdout.write('Wivyn engine listening at http://127.0.0.1:4318\n');
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close();
    server.closeAllConnections();
  });
}
