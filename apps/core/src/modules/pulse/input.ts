import { basename } from 'node:path';
import type { workspaceActivity } from './workspace.js';
import { localDay } from '../../runtime/local-day.js';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { Pad } from '../../runtime/mind.js';
import type { InputContribution, InputPart } from '../conversations/input.js';
import { promptConstants } from './prompts.js';
import { injectionHistory } from './injection-history.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
export const INJECTIONS_SCHEMA=`CREATE TABLE injections (
 conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, node_ids TEXT NOT NULL,
 tokens INTEGER NOT NULL, mood TEXT NOT NULL, created_at INTEGER NOT NULL,
 epoch INTEGER NOT NULL, mood_written INTEGER NOT NULL, content TEXT NOT NULL,
 PRIMARY KEY(conversation_id,request_id)
);
CREATE INDEX injections_context ON injections(conversation_id,epoch,created_at);`;
export const WINDOW_VERSIONS_SCHEMA = "ALTER TABLE injections ADD COLUMN window_versions TEXT NOT NULL DEFAULT '{}';";
// Historical journal row images omit this runtime field; nullable columns project to NULL on replay.
export const WINDOW_VERSIONS_NULLABLE_SCHEMA = `ALTER TABLE injections RENAME COLUMN window_versions TO saved_window_versions;
ALTER TABLE injections ADD COLUMN window_versions TEXT;
UPDATE injections SET window_versions=saved_window_versions;
ALTER TABLE injections DROP COLUMN saved_window_versions;`;
export const INNER_TOKEN_BUDGET = 1200;
const escapeXml=(text:string)=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const band=(value:number)=>value<=-0.6?promptConstants.low:value<=-0.15?promptConstants.slightlyLow:value<0.15?promptConstants.even:value<0.6?promptConstants.slightlyHigh:promptConstants.high;
const dimensions=['valence','arousal','dominance'] as const;
export function mindInput(db:DatabaseSync,ctx:ModuleContext,workspace:ReturnType<typeof workspaceActivity>):InputContribution{
  const history=injectionHistory(db);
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
      const {excluded,windows:priorWindows,ownerLine:priorOwnerLine}=history.read(input.conversationId,state.epoch);
      const emotion=ctx.has('emotion')?ctx.use('emotion'):null;
      const m0=emotion?.moodAt(now)??{valence:0,arousal:0,dominance:0,felt:null,at:now};
      const due=emotion?.dueConcerns(now,input.message)??[];
      const activation=ctx.has('memory')?ctx.use('memory').activate({text:input.message,cwd:input.cwd,mood:m0,concerns:due.map(c=>c.summary+' '+c.whenToSurface),exclude:excluded,now}):{focus:[],tips:[],markers:[]};
      const mood=emotion?.resonate(activation.markers,now)??m0;
      const owner=ctx.has('self')?ctx.use('self').ownerState(now):null;
      const oldMood=previousMood?JSON.parse(String(previousMood.mood)) as Pad&{felt?:string|null}:null;
      const gap=prior?Math.max(0,now-Number(prior.created_at)):0;
      const windowLines=windows.filter(row=>row.conversationId!==input.conversationId).flatMap(row=>{
        const saved=db.prepare('SELECT w.scene,w.updated_at,a.last_owner_at,a.last_wivyn_at FROM workspace w JOIN workspace_activity a USING(conversation_id) WHERE conversation_id=?').get(row.conversationId);
        if(!saved||!saved.scene)return [];
        const version=JSON.stringify([row.title,row.project?.cwd??null,saved.scene,saved.updated_at,saved.last_owner_at,saved.last_wivyn_at]);
        if(priorWindows.get(row.conversationId)===version)return [];
        const at=Math.max(Number(saved.updated_at),Number(saved.last_owner_at??0),Number(saved.last_wivyn_at??0));
        const minutes=Math.floor(Math.max(0,now-at)/60000);
        const age=minutes>=1440?`${Math.floor(minutes/1440)} ${promptConstants.days}`:minutes>=60?`${Math.floor(minutes/60)} ${promptConstants.hours}`:`${minutes} ${promptConstants.minutes}`;
        const scene=String(saved.scene).replace(/\s+/gu,' ').split(/[。！？.!?]/u)[0]!.slice(0,48);
        const line=`<window>${escapeXml(row.title.slice(0,32))}${row.project?` (${escapeXml(basename(row.project.cwd).slice(0,24))})`:''}: ${escapeXml(scene)}; ${age} ${promptConstants.ago}</window>`;
        return [{id:row.conversationId,version,line,at}];
      }).sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id));
      const meaningful=windowLines.length>0||gap>=10800000||activation.focus.length>0||activation.tips.length>0||due.length>0||dimensions.some(d=>Math.abs(mood[d])>=0.15)||Boolean(mood.felt)||Boolean(owner);
      const feltChanged=Boolean(mood.felt)&&mood.felt!==(oldMood?.felt??null);
      const moodGate=Boolean(emotion)&&meaningful&&(!oldMood||gap>=3600000||feltChanged||dimensions.some(d=>Math.abs(mood[d]-oldMood[d])>=0.05));
      const lines:string[]=[];
      const ids:string[]=[];
      const wrap=()=>`<inner>\n${promptConstants.inner}\n${lines.join('\n')}\n</inner>`;
      function add(text:string,id?:string){
        lines.push(text);
        if(estimateTokens(wrap())>INNER_TOKEN_BUDGET){lines.pop();return false;}
        if(id)ids.push(id);
        return true;
      }
      const wroteMood=moodGate&&add(`${promptConstants.mood}: ${promptConstants.valence} ${band(mood.valence)}, ${promptConstants.arousal} ${band(mood.arousal)}, ${promptConstants.control} ${band(mood.dominance)}.${gap<21600000&&mood.felt?` ${promptConstants.lastFelt}: ${escapeXml(mood.felt)}.`:''}`);
      if(owner){
        const words=[promptConstants.low,promptConstants.slightlyLow,promptConstants.even,promptConstants.slightlyHigh,promptConstants.high];
        const line=`${promptConstants.ownerState}: ${promptConstants.energy} ${words[owner.energy+2]}, ${promptConstants.load} ${words[owner.load+2]}, ${promptConstants.mode} ${promptConstants[owner.mode]}.`;
        if(line!==priorOwnerLine)add(line);
      }
      for(const concern of due)add(`<concern id="${escapeXml(concern.id)}">${escapeXml(concern.summary)}</concern>`);
      for(const {node} of activation.focus){
        if(!add(`<m id="${escapeXml(node.id)}" at="${localDay(node.createdAt).date}">${escapeXml(node.content)}</m>`,node.id))add(`<tip id="${escapeXml(node.id)}">${escapeXml(node.title)}: ${escapeXml(node.whenToRecall)}</tip>`,node.id);
      }
      for(const tip of activation.tips)add(`<tip id="${escapeXml(tip.id)}">${escapeXml(tip.title)}: ${escapeXml(tip.whenToRecall)}</tip>`,tip.id);
      if(gap>=10800000){
        const days=Math.round((Date.parse(`${localDay(now).date}T00:00:00Z`)-Date.parse(`${localDay(Number(prior!.created_at)).date}T00:00:00Z`))/86400000);
        add(`${promptConstants.elapsed}: ${days>0?`${days} ${promptConstants.days}`:`${Math.floor(gap/3600000)} ${promptConstants.hours}`}.`);
      }
      const renderedWindows:Record<string,string>={};
      for(const window of windowLines)if(add(window.line))renderedWindows[window.id]=window.version;
      const content=lines.length?wrap():'';
      db.prepare('INSERT INTO injections (conversation_id,request_id,node_ids,tokens,mood,created_at,epoch,mood_written,content,window_versions) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(conversation_id,request_id) DO UPDATE SET node_ids=excluded.node_ids,tokens=excluded.tokens,mood=excluded.mood,created_at=excluded.created_at,epoch=excluded.epoch,mood_written=excluded.mood_written,content=excluded.content,window_versions=excluded.window_versions').run(input.conversationId,input.requestId,JSON.stringify(ids),content?estimateTokens(content):0,JSON.stringify(mood),now,state.epoch,Number(wroteMood),content,JSON.stringify(renderedWindows));
      history.append(input.conversationId,state.epoch,{node_ids:JSON.stringify(ids),content,created_at:now,window_versions:JSON.stringify(renderedWindows)});
      return content?[{type:'text',text:content} satisfies InputPart]:[];
    }catch(error){
      console.error('pulse input failed',error instanceof Error?error.name:'Error');
      return [];
    }
  };
}
