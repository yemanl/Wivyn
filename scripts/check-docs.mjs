import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const required = ['README.md','AGENTS.md','docs/README.md','docs/PRODUCT.md','docs/ARCHITECTURE.md','docs/CONTRACTS.md','docs/SECURITY.md','docs/EVALS.md','docs/ROADMAP.md','docs/STATUS.md','docs/WORKFLOW.md','docs/BRAND.md','docs/DECISIONS/README.md','.github/ISSUE_TEMPLATE/implementation.yml','.github/PULL_REQUEST_TEMPLATE.md'];
const errors=[];
for(const f of required) if(!existsSync(join(root,f))) errors.push('Missing '+f);
let files=0, links=0;
function walk(dir){for(const d of readdirSync(dir,{withFileTypes:true})){if((d.name.startsWith('.')&&d.name!=='.github')||['node_modules','dist','build','e2e-artifacts','test-results','playwright-report'].includes(d.name))continue;const p=join(dir,d.name);if(d.isDirectory())walk(p);else if(d.isFile()&&p.endsWith('.md')){files++;const s=readFileSync(p,'utf8');if(!s.endsWith('\n')) errors.push('No newline '+p);for(const m of s.matchAll(/(?<!!)\[[^\]]+\]\(([^)]+)\)/g)){const target=m[1];if(/^(https?:\/\/|mailto:|#|data:)/.test(target))continue;const base=target.split('#')[0].split('?')[0];if(!base)continue;let decoded=base;try{decoded=decodeURIComponent(base)}catch{errors.push('Bad URL escape '+target);continue}const local=normalize(resolve(dirname(p),decoded));if(!local.startsWith(root+'/')&&local!==root)errors.push('Outside root '+target);else if(!existsSync(local))errors.push('Broken link '+p+' '+target);links++;}}}}
walk(root);
if(errors.length){console.error(errors.join('\n'));process.exitCode=1}else console.log('Documentation check passed: '+files+' Markdown files, '+links+' local links.');
