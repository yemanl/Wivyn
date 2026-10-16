// Offline transport seams exist only in the separately compiled E2E Engine.
import { startDesktop } from '../desktop-service.js';
import { origin } from '../web/fixtures.js';
import { executionFromEnvironment } from '../execution-config.js';
const fixture = await origin((request, response) => {
  if (request.url === '/redirect') { response.writeHead(302, { Location: 'http://127.0.0.1/private' }); response.end(); return; }
  response.writeHead(200, { 'Content-Type': 'text/html' });
  response.end('<title>Synthetic source</title><p>SYNTHETIC_WEB_FACT_73</p><script>never execute</script>');
});
const { mcpServers } = executionFromEnvironment();
await startDesktop({ execution: { mcpServers, web: { enabled: () => true, fetch: fixture.fetch,
  search: { id: 'offline', async search() { return { sources: [{ url: 'http://news.acme.org/source', title: 'Synthetic source', snippet: 'SYNTHETIC_WEB_FACT_73' }], truncated: false }; } },
} } });
