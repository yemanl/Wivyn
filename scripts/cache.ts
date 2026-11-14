if(process.argv.includes('--isolated'))await import('./cache-core.js');
else await import('./cache-gui.js');
export {};
