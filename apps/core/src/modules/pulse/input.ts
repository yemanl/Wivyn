import type { workspaceActivity } from './workspace.js';
import { localDay } from '../../runtime/local-day.js';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { Pad } from '../../runtime/mind.js';
import type { InputContribution, InputPart } from '../conversations/input.js';
import { promptConstants } from './prompts.js';
export const INJECTIONS_SCHEMA=`CREATE TABLE injections (
 conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, node_ids TEXT NOT NULL,
 tokens INTEGER NOT NULL, mood TEXT NOT NULL, created_at INTEGER NOT NULL,
 epoch INTEGER NOT NULL, mood_written INTEGER NOT NULL, content TEXT NOT NULL,
 PRIMARY KEY(conversation_id,request_id)
);
CREATE INDEX injections_context ON injections(conversation_id,epoch,created_at);`;
export const innerTokens=(text:string)=>Math.ceil(Buffer.byteLength(text,'utf8')/3);
const escape=(text:string)=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const band=(value:number)=>value<=-0.6?promptConstants.low:value<=-0.15?promptConstants.slightlyLow:value<0.15?promptConstants.even:value<0.6?promptConstants.slightlyHigh:promptConstants.high;
const dimensions=['valence','arousal','dominance'] as const;
export function mindInput(db:DatabaseSync,ctx:ModuleContext,workspace:ReturnType<typeof workspaceActivity>):InputContribution{
  return async input=>{
    try{
      const state=await ctx.use('conversations').inputState(input.conversationId);
      if(!state.root)return [];
      const existing=db.prepare('SELECT * FROM injections WHERE conversation_id=? AND request_id=?').get(input.conversationId,input.requestId);
      if(existing)return String(existing.content)?[{type:'text',text:String(existing.content)}]:[];
      const now=ctx.now();
      const windows=await workspace.refresh();
      if(!windows.some(row=>row.conversationId===input.conversationId))return [];
      db.prepare('UPDATE workspace_activity SET last_owner_at=? WHERE conversation_id=?').run(now,input.conversationId);
      const prior=db.prepare('SELECT * FROM injections WHERE conversation_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(input.conversationId);
      const previousMood=db.prepare('SELECT * FROM injections WHERE conversation_id=? AND epoch=? AND mood_written=1 ORDER BY created_at DESC,rowid DESC LIMIT 1').get(input.conversationId,state.epoch);
      const excluded=new Set<string>();
      let priorOwnerLine:string|undefined;
      const priorWindows=new Map<string,string>();
      for(const row of db.prepare('SELECT node_ids,content FROM injections WHERE conversation_id=? AND epoch=? ORDER BY created_at,rowid').all(input.conversationId,state.epoch)){
        for(const id of JSON.parse(String(row.node_ids)) as string[])excluded.add(id);
        for(const line of String(row.content).split('\n')){const id=line.match(/^<window id="([^"]+)"/);if(id)priorWindows.set(id[1]!,line);}
        const line=String(row.content).split('\n').find(line=>line.startsWith(`${promptConstants.ownerState}:`));
        if(line)priorOwnerLine=line;
      }
      const emotion=ctx.has('emotion')?ctx.use('emotion'):null;
      const m0=emotion?.moodAt(now)??{valence:0,arousal:0,dominance:0,felt:null,at:now};
      const due=emotion?.dueConcerns(now,input.message)??[];
      const activation=ctx.has('memory')?ctx.use('memory').activate({text:input.message,cwd:input.cwd,mood:m0,concerns:due.map(c=>c.summary+' '+c.whenToSurface),exclude:excluded,now}):{focus:[],tips:[],markers:[]};
      const mood=emotion?.resonate(activation.markers,now)??m0;
      const owner=ctx.has('self')?ctx.use('self').ownerState(now):null;
      const oldMood=previousMood?JSON.parse(String(previousMood.mood)) as Pad:null;
      const gap=prior?Math.max(0,now-Number(prior.created_at)):0;
      const windowLines=windows.filter(row=>row.conversationId!==input.conversationId).flatMap(row=>{
        const saved=db.prepare('SELECT w.scene,w.updated_at,a.last_owner_at,a.last_wivyn_at FROM workspace w JOIN workspace_activity a USING(conversation_id) WHERE conversation_id=?').get(row.conversationId);
        if(!saved||!saved.scene)return [];
        const id=escape(row.conversationId);
        const line=`<window id="${id}" at="${saved.updated_at}:${saved.last_owner_at}:${saved.last_wivyn_at}">${escape(row.title.slice(0,80))}${row.project?` (${escape(row.project.cwd.slice(0,120))})`:''}: ${escape(String(saved.scene).slice(0,240))}</window>`;
        return priorWindows.get(id)===line?[]:[line];
      });
      const meaningful=windowLines.length>0||gap>=10800000||activation.focus.length>0||activation.tips.length>0||due.length>0||dimensions.some(d=>Math.abs(mood[d])>=0.15)||Boolean(mood.felt)||Boolean(owner);
      const moodGate=Boolean(emotion)&&meaningful&&(!oldMood||gap>=21600000||dimensions.some(d=>Math.abs(mood[d]-oldMood[d])>=0.15));
      const lines:string[]=[];
      const ids:string[]=[];
      const wrap=()=>`<inner>\n${promptConstants.inner}\n${lines.join('\n')}\n</inner>`;
      function add(text:string,id?:string){
        lines.push(text);
        if(innerTokens(wrap())>400){lines.pop();return false;}
        if(id)ids.push(id);
        return true;
      }
      // Neutral blank state stays silent, including the first unrelated message.
      if(gap>=10800000){
        const days=Math.round((Date.parse(`${localDay(now).date}T00:00:00Z`)-Date.parse(`${localDay(Number(prior!.created_at)).date}T00:00:00Z`))/86400000);
        add(`${promptConstants.elapsed}: ${days>0?`${days} ${promptConstants.days}`:`${Math.floor(gap/3600000)} ${promptConstants.hours}`}.`);
      }
      for(const line of windowLines)add(line);
      const wroteMood=moodGate&&add(`${promptConstants.mood}: ${promptConstants.valence} ${band(mood.valence)}, ${promptConstants.arousal} ${band(mood.arousal)}, ${promptConstants.control} ${band(mood.dominance)}.${gap<10800000&&mood.felt?` ${promptConstants.lastFelt}: ${escape(mood.felt)}.`:''}`);
      if(owner){
        const words=[promptConstants.low,promptConstants.slightlyLow,promptConstants.even,promptConstants.slightlyHigh,promptConstants.high];
        const line=`${promptConstants.ownerState}: ${promptConstants.energy} ${words[owner.energy+2]}, ${promptConstants.load} ${words[owner.load+2]}, ${promptConstants.mode} ${promptConstants[owner.mode]}.`;
        if(line!==priorOwnerLine)add(line);
      }
      for(const {node} of activation.focus){
        if(!add(`<m id="${escape(node.id)}" at="${localDay(node.createdAt).date}">${escape(node.content)}</m>`,node.id))add(`<tip id="${escape(node.id)}">${escape(node.title)}: ${escape(node.whenToRecall)}</tip>`,node.id);
      }
      for(const tip of activation.tips)add(`<tip id="${escape(tip.id)}">${escape(tip.title)}: ${escape(tip.whenToRecall)}</tip>`,tip.id);
      for(const concern of due)add(`<concern id="${escape(concern.id)}">${escape(concern.summary)}</concern>`);
      const content=lines.length?wrap():'';
      db.prepare('INSERT INTO injections VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(conversation_id,request_id) DO UPDATE SET node_ids=excluded.node_ids,tokens=excluded.tokens,mood=excluded.mood,created_at=excluded.created_at,epoch=excluded.epoch,mood_written=excluded.mood_written,content=excluded.content').run(input.conversationId,input.requestId,JSON.stringify(ids),content?innerTokens(content):0,JSON.stringify(mood),now,state.epoch,Number(wroteMood),content);
      return content?[{type:'text',text:content} satisfies InputPart]:[];
    }catch(error){
      console.error('pulse input failed',error instanceof Error?error.name:'Error');
      return [];
    }
  };
}
