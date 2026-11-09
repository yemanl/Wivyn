// stdout carries only the protocol, so anything that logs goes to stderr instead. This runs before the core is
// imported, so a library that logs while loading cannot corrupt the channel either.
console.log = console.info = console.debug = console.error;

const { startCore } = await import('./runtime/serve.js');
await startCore();
