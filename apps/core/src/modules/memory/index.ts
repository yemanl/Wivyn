import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { memory as contract, serve } from '@wivyn/protocol';
import { defineTool, defineModule, Type, type ModuleTool } from '../../runtime/module.js';
import { openSearchIndex, type SearchIndex } from './search.js';
import { activationEngine } from './activation.js';
import { openMemoryStore, type MemoryStore } from './store.js';
import { memoryEncoding } from './encoding.js';
import { forgetting } from './forgetting.js';
import type { MemoryApi } from './types.js';
import { promptConstants } from './prompts.js';

declare module '../../runtime/module.js' { interface ModuleApis { memory: MemoryApi } }
const lines = (items: readonly string[], none: string) => items.length ? items.join('\n') : none;
export default defineModule(ctx => {
  let index: SearchIndex;
  let mind: MemoryStore;
  let activation: ReturnType<typeof activationEngine>;
  let encoding: ReturnType<typeof memoryEncoding>;
  let queue = Promise.resolve();
  function search(query: string, { project, except, limit = 10 }: { project?: string; except?: string; limit?: number } = {}) {
    const task = queue.then(async () => {
      await index.refresh(ctx.use('conversations'));
      return { sessions: index.searchSessions(query, limit, { project, except }) };
    });
    queue = task.then(() => {}, () => {});
    return task;
  }
  const recall: ModuleTool = {
    ...defineTool({ name: 'memory_recall', description: promptConstants.recall!, replay: 'safe',
      parameters: Type.Object({ query: Type.String({minLength:1,maxLength:2000}), kinds: Type.Optional(Type.Array(Type.Union([Type.Literal('episode'),Type.Literal('concept'),Type.Literal('belief'),Type.Literal('procedure')]),{maxItems:4})), scope: Type.Optional(Type.String({maxLength:4096})) }),
      async execute({query,kinds,scope},api,context) {
        const conversations=ctx.use('conversations');
        const child=(await conversations.idOf(api.conversationId))!==(await conversations.rootOf(api.conversationId));
        if(child)kinds=(kinds??['concept','procedure']).filter(kind=>kind==='concept'||kind==='procedure');
        const recalled = await activation.recall({text:query,...kinds?{kinds}:{},...scope?{scope}:{}},context.abortSignal);
        return {output:[{type:'text',text:JSON.stringify(recalled.map(({node})=>node))}]};
      },
    }), effect:'none',
  };
  const sessionSearch: ModuleTool = {
    ...defineTool({ name: 'session_search', description: promptConstants.sessionSearch!, replay:'safe',
      parameters:Type.Object({query:Type.String({minLength:1,maxLength:200}),project:Type.Optional(Type.String({maxLength:4096}))}),
      async execute({query,project},api){
        const except=await ctx.use('conversations').rootOf(api.conversationId);
        const {sessions}=await search(query,{...project?{project}:{},...except?{except}:{}});
        return {output:[{type:'text',text:lines(sessions.map(hit=>`${hit.title} · ${hit.at.slice(0,16).replace('T',' ')} · ${hit.role}${hit.project?` · ${hit.project}`:''}\n  ${hit.snippet}`),'No conversation matches.')}]};
      },
    }),effect:'none',
  };
  return {
    name:'memory', description:'Local mind graph and evidence barriers, explicit recall, and original-message session search.',
    tools:[recall,sessionSearch],
    contributes:{'pulse.participant':{
      name:'memory',validate:(ops,c)=>mind.participant.validate(ops,c),conflicts:r=>mind.participant.conflicts(r),apply:r=>mind.participant.apply(r),appliedThrough:()=>mind.participant.appliedThrough(),digest:()=>mind.participant.digest(),
    }},
    methods:serve({...contract,methods:{search:contract.methods.search}},{search:({query,project})=>search(query,{...project?{project}:{}})}),
    api:{ search, forgetting:(target,now)=>forgetting(mind,mind.fingerprint)(target,now),propose:(input,context)=>encoding.propose(input,context),blocked:(turns,text)=>encoding.blocked(turns,text),activate:cue=>activation.activate(cue),recall:(query,signal)=>activation.recall(query,signal),used:input=>activation.used(input),nodes:ids=>mind.nodes(ids),unconsolidated:now=>mind.unconsolidated(now) } satisfies MemoryApi,
    async start(){await mkdir(ctx.directory,{recursive:true,mode:0o700});mind=await openMemoryStore(ctx.directory,ctx.now);encoding=memoryEncoding(mind);activation=activationEngine(mind,undefined,ctx.now);index=await openSearchIndex(join(ctx.directory,'index.sqlite'));},
    async stop(){await queue;index?.close();mind?.close();},
  };
});
