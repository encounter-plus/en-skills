import {z} from 'zod';
import {createHash} from 'node:crypto';

const text=z.string().min(1).refine(v=>v.trim().length>0,{message:'Nonblank text required'});
const optionalName=z.string().max(1000).refine(v=>v.length===0||v.trim().length>0,{message:'Name cannot be whitespace-only; use "" to leave unnamed'});
const key=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/).refine(v=>!['constructor','prototype','__proto__'].includes(v)),id=z.number().int().positive();
const source=z.object({key,reference:text,role:z.enum(['player-content','author-requirement','reference','excluded']),text:text}).strict();
const duration=z.number().int().min(0);
const validAbsoluteDate=(v:string)=>/^\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d{2}:\d{2} [AP]M$/.test(v)||/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2}$/.test(v);
const foldYo=(s:string)=>s.toLowerCase().replaceAll('ё','е');
const escapeRe=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const containsCodeToken=(haystack:string,code:string):boolean=>{
 const needle=foldYo(code.trim());
 if(needle.length<2)return false;
 return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(needle)}(?![\\p{L}\\p{N}_])`,'iu').test(foldYo(haystack));
};

const setting=z.discriminatedUnion('resource',[
 z.object({resource:z.literal('autopass'),fields:z.object({timeout_hours:duration,timeout_minutes:duration.max(59),timeout_seconds:duration.max(59),penalty_enabled:z.boolean(),penalty_hours:duration,penalty_minutes:duration.max(59),penalty_seconds:duration.max(59)}).strict()}).strict(),
 z.object({resource:z.literal('completion'),fields:z.object({all_sectors:z.boolean(),required_sectors_count:z.number().int().positive().optional()}).strict().refine(v=>v.all_sectors||v.required_sectors_count!==undefined,{message:'Required sector threshold missing'})}).strict()
]);
const task=z.object({text,sourceKeys:z.array(text).min(1),replaceNlToBr:z.boolean().default(true),forMemberId:z.number().int().nonnegative().optional(),targetTaskId:id.optional()}).strict();
const sectorBase=z.object({key,name:optionalName,answers:z.array(text).min(1).max(200)}).strict();
const sector=sectorBase.refine(s=>new Set(s.answers).size===s.answers.length,{message:'Duplicate exact answer inside a single sector'});

const bonusBase=z.object({
 key,name:optionalName,text:z.string(),help:z.string(),answers:z.array(text).min(1),rewardSeconds:duration,isNegative:z.boolean(),
 relativeEnabled:z.boolean().optional(),relativeSeconds:duration.optional(),
 delayEnabled:z.boolean().optional(),delaySeconds:duration.optional(),
 absoluteEnabled:z.boolean().optional(),absoluteFrom:z.string().optional(),absoluteTo:z.string().optional(),
 forMemberId:z.literal(0).optional(),
}).strict();
const bonus=bonusBase.superRefine((b,ctx)=>{
 if(new Set(b.answers).size!==b.answers.length)ctx.addIssue({code:'custom',message:'Duplicate exact answer inside a single bonus: '+b.key});
 if(b.relativeEnabled&&b.relativeSeconds===undefined)ctx.addIssue({code:'custom',message:'relativeSeconds required when relativeEnabled is true'});
 if(!b.relativeEnabled&&b.relativeSeconds!==undefined)ctx.addIssue({code:'custom',message:'relativeSeconds requires relativeEnabled: true'});
 if(b.delayEnabled&&b.delaySeconds===undefined)ctx.addIssue({code:'custom',message:'delaySeconds required when delayEnabled is true'});
 if(!b.delayEnabled&&b.delaySeconds!==undefined)ctx.addIssue({code:'custom',message:'delaySeconds requires delayEnabled: true'});
 if(b.absoluteEnabled&&(!b.absoluteFrom||!b.absoluteTo))ctx.addIssue({code:'custom',message:'absoluteFrom and absoluteTo required when absoluteEnabled is true'});
 if(!b.absoluteEnabled&&(b.absoluteFrom!==undefined||b.absoluteTo!==undefined))ctx.addIssue({code:'custom',message:'absoluteFrom/absoluteTo require absoluteEnabled: true'});
 if(b.absoluteFrom&&!validAbsoluteDate(b.absoluteFrom))ctx.addIssue({code:'custom',message:'absoluteFrom must use DD.MM.YYYY HH:mm:ss or M/D/YYYY h:mm:ss AM/PM'});
 if(b.absoluteTo&&!validAbsoluteDate(b.absoluteTo))ctx.addIssue({code:'custom',message:'absoluteTo must use DD.MM.YYYY HH:mm:ss or M/D/YYYY h:mm:ss AM/PM'});
 const visible=b.name+'\n'+b.text;
 for(const answer of b.answers){
  if(containsCodeToken(visible,answer))ctx.addIssue({code:'custom',message:'Bonus answer must not appear in bonus name or visible text before completion: '+b.key});
 }
});

const hint=z.object({
 key,text,timeout:duration,isPenalty:z.boolean(),
 allowCodeInHint:z.boolean().optional(),
 penaltyComment:z.string().optional(),penaltyTime:duration.optional(),requestPenaltyConfirm:z.boolean().optional(),
}).strict().refine(v=>!v.isPenalty||(v.penaltyComment!==undefined&&v.penaltyTime!==undefined&&v.requestPenaltyConfirm!==undefined),{message:'Penalty hint needs all penalty fields'});
const levelMessage=z.object({key,text,replaceNlToBr:z.boolean().optional()}).strict();
const level=z.object({key,name:text,sourceKeys:z.array(text).min(1),task,additionalTasks:z.array(task).optional(),targetLevelId:id.optional(),expectedResources:z.record(z.string(),text).optional(),sectors:z.array(sector).optional(),bonuses:z.array(bonus).optional(),hints:z.array(hint).optional(),messages:z.array(levelMessage).optional(),settings:z.array(setting).default([])}).strict();
export const assetSchema=z.object({key,filename:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(css|js|png|jpg|gif)$/),mime:z.enum(['text/css','text/javascript','application/javascript','image/png','image/jpeg','image/gif']),content:text,encoding:z.enum(['utf8','base64']),sourceKeys:z.array(text).min(1),authorApprovedScript:z.boolean().optional()}).strict();
const organizerSchema=z.object({sourceKeys:z.array(text).min(1),text,allLevels:z.boolean().default(true),levelKeys:z.array(key).min(1).optional(),replaceNlToBr:z.boolean().optional()}).strict().superRefine((v,ctx)=>{
 if(v.allLevels&&v.levelKeys!==undefined)ctx.addIssue({code:'custom',message:'levelKeys cannot be combined with allLevels: true'});
 if(!v.allLevels&&(!v.levelKeys||!v.levelKeys.length))ctx.addIssue({code:'custom',message:'Scoped organizer message requires levelKeys when allLevels is false'});
 if(v.levelKeys&&new Set(v.levelKeys).size!==v.levelKeys.length)ctx.addIssue({code:'custom',message:'Duplicate levelKeys in organizer'});
});

export const importPlanSchema=z.object({schemaVersion:z.literal(1),domain:text,gameId:id,request:text,sources:z.array(source).min(1),levels:z.array(level).min(1).max(20),assets:z.array(assetSchema).optional(),organizer:organizerSchema.optional(),bonusBatchSize:z.number().int().min(1).max(100).optional(),unresolved:z.array(text).describe('Blocking requirements inside the requested scope that cannot yet be fulfilled. Use [] when none. Explicitly excluded sections and author-approved unchanged settings are NOT blockers; mark excluded source roles instead.')}).strict().superRefine((p,ctx)=>{
 const keys=new Map(p.sources.map(s=>[s.key,s]));
 if(keys.size!==p.sources.length||new Set(p.levels.map(l=>l.key)).size!==p.levels.length)ctx.addIssue({code:'custom',message:'Source and level keys must be unique'});
 for(const l of p.levels){
  for(const k of [...l.sourceKeys,...[l.task,...l.additionalTasks??[]].flatMap(t=>t.sourceKeys)])if(!keys.has(k))ctx.addIssue({code:'custom',message:'Unknown source key: '+k});
  for(const t of [l.task,...l.additionalTasks??[]])for(const k of t.sourceKeys)if(keys.get(k)?.role!=='player-content')ctx.addIssue({code:'custom',message:'Task sources must be player-content: '+k});
  if(p.sources.some(s=>s.role==='author-requirement'&&s.text===l.task.text))ctx.addIssue({code:'custom',message:'Author requirement cannot be the player task'});
  if(new Set(l.settings.map(s=>s.resource)).size!==l.settings.length)ctx.addIssue({code:'custom',message:'Duplicate settings resource'});
  for(const values of [l.sectors??[],l.bonuses??[],l.hints??[],l.messages??[]])if(new Set(values.map(v=>v.key)).size!==values.length)ctx.addIssue({code:'custom',message:'Duplicate entity key'});
  const tasks=[l.task,...l.additionalTasks??[]].map(t=>JSON.stringify([t.text,t.forMemberId??0,t.targetTaskId??null]));if(new Set(tasks).size!==tasks.length)ctx.addIssue({code:'custom',message:'Ambiguous duplicate task'});
  if(l.targetLevelId&&!l.expectedResources)ctx.addIssue({code:'custom',message:'Existing level requires expectedResources from inspect_import_level'});
 }
 const targets=p.levels.flatMap(l=>l.targetLevelId?[l.targetLevelId]:[]);if(new Set(targets).size!==targets.length)ctx.addIssue({code:'custom',message:'Duplicate target level'});
 const assets=p.assets??[];if(new Set(assets.map(a=>a.key)).size!==assets.length||new Set(assets.map(a=>a.filename)).size!==assets.length)ctx.addIssue({code:'custom',message:'Duplicate asset key or filename'});
 for(const a of assets){
  for(const k of a.sourceKeys)if(!keys.has(k))ctx.addIssue({code:'custom',message:'Unknown asset source'});
  const isCss=a.filename.endsWith('.css'),isJs=a.filename.endsWith('.js');
  if(isCss!==(a.mime==='text/css')||(isCss&&a.encoding!=='utf8'))ctx.addIssue({code:'custom',message:'CSS requires utf8 and text/css'});
  if(isJs!==['text/javascript','application/javascript'].includes(a.mime)||(isJs&&a.encoding!=='utf8'))ctx.addIssue({code:'custom',message:'JS requires utf8 and text/javascript or application/javascript'});
  if(isJs&&a.authorApprovedScript!==true)ctx.addIssue({code:'custom',message:'JS asset requires explicit authorApprovedScript: true confirmation: '+a.key});
  if(isJs&&a.sourceKeys.some(k=>keys.get(k)?.role!=='author-requirement'))ctx.addIssue({code:'custom',message:'JS asset sources must be author-requirement: '+a.key});
 }
 for(const m of JSON.stringify(p).matchAll(/\{\{asset:([a-zA-Z0-9_-]+)\}\}/g))if(!assets.some(a=>a.key===m[1]))ctx.addIssue({code:'custom',message:'Unknown asset placeholder: '+m[1]});
 for(const k of p.organizer?.sourceKeys??[])if(keys.get(k)?.role!=='author-requirement')ctx.addIssue({code:'custom',message:'Organizer source must be an author requirement'});
 for(const lk of p.organizer?.levelKeys??[])if(!p.levels.some(l=>l.key===lk))ctx.addIssue({code:'custom',message:'Unknown organizer levelKey: '+lk});
 const used=new Set([...p.levels.flatMap(l=>[...l.sourceKeys,...l.task.sourceKeys]),...assets.flatMap(a=>a.sourceKeys),...(p.organizer?.sourceKeys??[])]);
 for(const s of p.sources)if(s.role==='author-requirement'&&!used.has(s.key)&&!p.unresolved.length)ctx.addIssue({code:'custom',message:'Unaccounted author requirement: '+s.key});
});

export type ImportPlan=z.infer<typeof importPlanSchema>;
export type Asset=z.infer<typeof assetSchema>;
export type Data=Record<string,unknown>;
type Intent={kind:'create'|'write'|'message'|'asset';levelKey?:string;levelId?:number;resource?:string;entityKey?:string;wanted?:Data;occurrence?:number;before?:Data;asset?:Asset;assetKey?:string};
export type Step={status:'prepared'|'dispatching'|'applied'|'rejected'|'unknown';error?:string;errorCode?:string;dispatchUncertain?:boolean;intent?:Intent};
export type Journal={planRef:string;binding?:string;levels:Record<string,number>;entityIds?:Record<string,number>;bonusBaseIds?:Record<string,number[]>;assets?:Record<string,string>;resourceVersions?:Record<string,string>;steps:Record<string,Step>};
export interface ImportStore {exclusive<T>(work:()=>Promise<T>):Promise<T>;load():Promise<Journal|undefined>;save(j:Journal):Promise<void>}
export interface PlanHost {
 domain:string;identity(gameId:number):Promise<string>;preflight(plan:ImportPlan):Promise<void>;
 index(gameId:number):Promise<{levels:{level_id:number;level_name:string}[]}>;
 create(gameId:number):Promise<{status?:string;created?:{level_id:number}[]}>;
 read(gameId:number,levelId:number,resource:string):Promise<Data>;
 write(gameId:number,levelId:number,resource:string,fields:Data,version:string):Promise<{status?:string;receipt?:Data}>;
 message(gameId:number,levelId:number,text:string,levelIds:number[],allLevels?:boolean,replaceNlToBr?:boolean):Promise<void>;
 answer?(gameId:number,levelId:number,sectorId:number,answer:string):Promise<void>;
 asset?(gameId:number,asset:Asset,upload:boolean):Promise<{url:string;sha256:string}|undefined>;
}

export function formatDurationHuman(seconds:number):string{
 const h=Math.floor(seconds/3600),m=Math.floor((seconds%3600)/60),s=seconds%60;
 return `${h}ч ${m}м ${s}с (${seconds}с)`;
}
export interface PlanWarning {levelKey:string;entityKey?:string;code:string;message:string}
const hasMultilineHtml=(value:string)=>value.includes('\n')&&/<(?:style|script|table|tr|td|div|details|ul|ol|li)\b/i.test(value);
const isGenericBonusName=(value:string)=>{
 const t=value.trim();
 return t.length>0&&/^(?:(?:№|#)?\d+\s*[.)\-:]?\s*)?(?:бонус|bonus)(?:\s*(?:№|#|-|:)?\s*\d+)?\.?$/i.test(t);
};

/** Non-blocking semantic & anti-spoiler checks surfaced to the model and author before writing and on verification. */
export function analyzeImportPlanWarnings(p:ImportPlan):{warnings:PlanWarning[];durationSummary:{levelKey:string;entityKey:string;kind:string;duration:string;isNegative?:boolean;relativeLimit?:string}[]}{
 const warnings:PlanWarning[]=[];
 const durationSummary:{levelKey:string;entityKey:string;kind:string;duration:string;isNegative?:boolean;relativeLimit?:string}[]=[];
 const norm=(s:string)=>foldYo(s.replace(/\s+/g,' ').trim());
 for(const l of p.levels){
  const taskNorm=norm(l.task.text);
  for(const [idx,t] of [l.task,...l.additionalTasks??[]].entries()){
   if(t.replaceNlToBr&&hasMultilineHtml(t.text))warnings.push({levelKey:l.key,entityKey:'task-'+idx,code:'multiline-html-with-nl-to-br',message:`Task "task-${idx}" has replaceNlToBr: true with multiline HTML — verify whether replaceNlToBr: false is intended.`});
  }
  const levelCodes:string[]=[];
  const seenSectorNames=new Map<string,string[]>();
  for(const s of l.sectors??[]){
   if(s.name.length>0){const list=seenSectorNames.get(s.name)??[];list.push(s.key);seenSectorNames.set(s.name,list);}
   for(const a of s.answers)if(a.trim().length>=2)levelCodes.push(a.trim());
  }
  for(const [name,sectorKeys] of seenSectorNames)if(sectorKeys.length>1)warnings.push({levelKey:l.key,code:'duplicate-sector-name',message:`Sector name "${name}" is repeated across sectors (${sectorKeys.join(', ')}) — allowed, verify with author.`});

  const seenBonusNames=new Map<string,string[]>();
  const seenBonusAnswers=new Map<string,string[]>();
  for(const b of l.bonuses??[]){
   if(b.name.length>0){const list=seenBonusNames.get(b.name)??[];list.push(b.key);seenBonusNames.set(b.name,list);}
   if(isGenericBonusName(b.name))warnings.push({levelKey:l.key,entityKey:b.key,code:'generic-bonus-name',message:`Bonus "${b.name}" (${b.key}) has a generic numbered/placeholder name — leave name empty ("") unless meaningful, because Encounter renders empty names as "Бонус N" and named bonuses as "Бонус N: Название".`});
   durationSummary.push({levelKey:l.key,entityKey:b.key,kind:b.isNegative?'penalty-bonus':'bonus',duration:formatDurationHuman(b.rewardSeconds),isNegative:b.isNegative,...(b.relativeEnabled&&b.relativeSeconds!==undefined?{relativeLimit:formatDurationHuman(b.relativeSeconds)}:{})});
   for(const a of b.answers){
    const keyA=foldYo(a.trim());
    const list=seenBonusAnswers.get(keyA)??[];list.push(b.key);seenBonusAnswers.set(keyA,list);
    if(a.trim().length>=2)levelCodes.push(a.trim());
   }
   if(b.text.trim().length>0&&b.help.trim().length===0&&!b.isNegative)warnings.push({levelKey:l.key,entityKey:b.key,code:'bonus-text-without-help',message:`Bonus "${b.name}" (${b.key}) has visible text (shown before code entry) and empty help (shown after code entry) — verify text/help roles are not swapped.`});
   if(b.text.trim().length>0&&b.isNegative)warnings.push({levelKey:l.key,entityKey:b.key,code:'penalty-bonus-visible-text',message:`Penalty bonus "${b.name}" (${b.key}) has non-empty visible text (shown before code entry) — usually penalty bonus text should be empty.`});
  }
  for(const [name,bonusKeys] of seenBonusNames)if(bonusKeys.length>1)warnings.push({levelKey:l.key,code:'duplicate-bonus-name',message:`Bonus name "${name}" is repeated across bonuses (${bonusKeys.join(', ')}) — allowed, verify with author.`});
  for(const [ans,bonusKeys] of seenBonusAnswers)if(bonusKeys.length>1)warnings.push({levelKey:l.key,code:'shared-bonus-answer',message:`Answer "${ans}" appears in multiple bonuses (${bonusKeys.join(', ')}) — verify whether intentional (e.g. expiring + permanent bonus) or accidental duplicate.`});

  for(const m of l.messages??[]){
   if((m.replaceNlToBr??true)&&hasMultilineHtml(m.text))warnings.push({levelKey:l.key,entityKey:m.key,code:'multiline-html-with-nl-to-br',message:`Message "${m.key}" has replaceNlToBr: true with multiline HTML — verify whether replaceNlToBr: false is intended.`});
  }

  for(const h of l.hints??[]){
   durationSummary.push({levelKey:l.key,entityKey:h.key,kind:h.isPenalty?'penalty-hint':'hint',duration:formatDurationHuman(h.timeout)});
   const hintNorm=norm(h.text);
   const hintLines=h.text.split(/\r?\n/).map(norm).filter(line=>line.length>=25);
   if((hintNorm.length>=25&&taskNorm.includes(hintNorm))||hintLines.some(line=>taskNorm.includes(line)))warnings.push({levelKey:l.key,entityKey:h.key,code:'hint-duplicated-in-task',message:`Hint "${h.key}" text appears inside task text — check for spoiler leak from hints into task.`});
   if(!h.allowCodeInHint){
    const leaked=levelCodes.filter(c=>containsCodeToken(h.text,c));
    if(leaked.length)warnings.push({levelKey:l.key,entityKey:h.key,code:'code-in-hint',message:`Hint "${h.key}" contains level code(s) [${[...new Set(leaked)].slice(0,5).join(', ')}] — verify this is not an unintended code leak (set allowCodeInHint:true for replacement/travel codes).`});
   }
  }
  for(const st of l.settings){
   if(st.resource==='autopass'){
    const sec=st.fields.timeout_hours*3600+st.fields.timeout_minutes*60+st.fields.timeout_seconds;
    durationSummary.push({levelKey:l.key,entityKey:'autopass',kind:'autopass',duration:formatDurationHuman(sec)});
   }
  }
 }
 if(p.organizer&&(p.organizer.replaceNlToBr??false)&&hasMultilineHtml(p.organizer.text)){
  warnings.push({levelKey:'organizer',code:'multiline-html-with-nl-to-br',message:'Organizer message has replaceNlToBr: true with multiline HTML/CSS/JS — set replaceNlToBr: false.'});
 }
 return {warnings,durationSummary};
}

const canonical=(v:unknown):string=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical((v as Data)[k])).join(',')+'}':JSON.stringify(v);
export const resourceFingerprint=(v:unknown)=>createHash('sha256').update(canonical(v)).digest('hex');
export const planReference=(p:unknown)=>resourceFingerprint(p);
export const planError=(code:string,message:string)=>Object.assign(new Error(message),{code});
const rows=(v:unknown):Data[]=>Array.isArray(v)?v as Data[]:[];
const fields=(v:Data)=>v.fields&&typeof v.fields==='object'?v.fields as Data:v;
const equal=(a:unknown,b:unknown)=>canonical(a)===canonical(b);
const subset=(actual:Data,expected:Data)=>Object.entries(expected).every(([k,v])=>equal(actual[k],v));
export const assetBytes=(a:Asset)=>Buffer.from(a.content,a.encoding==='utf8'?'utf8':'base64');
export const assetHash=(a:Asset)=>createHash('sha256').update(assetBytes(a)).digest('hex');
const uncertain=(s:Step)=>s.status==='dispatching'||s.status==='unknown';
function binding(p:ImportPlan,h:PlanHost){if(p.domain!==h.domain)throw planError('plan-scope-mismatch','Plan domain differs from active host');}
async function checkJournal(p:ImportPlan,h:PlanHost,j:Journal){binding(p,h);if(j.planRef!==planReference(p))throw planError('plan-mismatch','Journal belongs to a different plan');if(j.binding&&j.binding!==await h.identity(p.gameId))throw planError('plan-session-mismatch','Stored import belongs to a different host session or principal');}
function render(value:string,j:Journal){return value.replace(/\{\{asset:([a-zA-Z0-9_-]+)\}\}/g,(_,key)=>{const url=j.assets?.[key];if(!url)throw planError('asset-missing','Upload and verify asset first: '+key);return url.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll("'",'&#39;');});}
const taskFields=(t:ImportPlan['levels'][number]['task'],j:Journal)=>({task_text:render(t.text,j),replace_nl_to_br:t.replaceNlToBr,for_member_id:t.forMemberId??0,...(t.targetTaskId?{task_id:t.targetTaskId}:{})});
const bonusFields=(b:NonNullable<ImportPlan['levels'][number]['bonuses']>[number],j:Journal,lid:number):Data=>({
 bonus_name:b.name,bonus_text:render(b.text,j),help_text:render(b.help,j),new_answers:b.answers,
 reward_seconds:b.rewardSeconds,is_negative:b.isNegative,all_levels:false,level_ids:[lid],
 ...(b.relativeEnabled!==undefined?{relative_enabled:b.relativeEnabled}:{}),
 ...(b.relativeSeconds!==undefined?{relative_seconds:b.relativeSeconds}:{}),
 ...(b.delayEnabled!==undefined?{delay_enabled:b.delayEnabled}:{}),
 ...(b.delaySeconds!==undefined?{delay_seconds:b.delaySeconds}:{}),
 ...(b.absoluteEnabled!==undefined?{absolute_enabled:b.absoluteEnabled}:{}),
 ...(b.absoluteFrom!==undefined?{absolute_from:b.absoluteFrom}:{}),
 ...(b.absoluteTo!==undefined?{absolute_to:b.absoluteTo}:{}),
});

type PlannedEntity={key:string;resource:string;wanted:Data;occurrence:number;totalCopies:number};
const BONUS_TIMING_FLAGS=['relative_enabled','delay_enabled','absolute_enabled'] as const;
const rowIdKey=(r:string)=>r==='tasks'?'task_id':r==='sectors'?'sector_id':r==='bonuses'?'bonus_id':r==='hints'?'help_id':'message_id';

function normalizedSig(resource:string,wanted:Data):string{
 if(resource==='bonuses')return resource+':'+canonical({...wanted,relative_enabled:Boolean(wanted.relative_enabled),delay_enabled:Boolean(wanted.delay_enabled),absolute_enabled:Boolean(wanted.absolute_enabled)});
 if(resource==='messages')return resource+':'+canonical({...wanted,replace_nl_to_br:Boolean(wanted.replace_nl_to_br),level_ids:rows(wanted.level_ids).map(Number).sort((a,b)=>a-b)});
 return resource+':'+canonical(wanted);
}

function entities(l:ImportPlan['levels'][number],j:Journal,lid:number):PlannedEntity[]{
 const raw:[string,string,Data][]=[
  ...[l.task,...l.additionalTasks??[]].map((t,i):[string,string,Data]=>['task-'+i,'tasks',taskFields(t,j)]),
  ...(l.sectors??[]).map((s):[string,string,Data]=>['sector-'+s.key,'sectors',{sector_name:s.name,new_answers:s.answers}]),
  ...(l.bonuses??[]).map((b):[string,string,Data]=>['bonus-'+b.key,'bonuses',bonusFields(b,j,lid)]),
  ...(l.messages??[]).map((m):[string,string,Data]=>['message-'+m.key,'messages',{message_text:render(m.text,j),all_levels:false,level_ids:[lid],replace_nl_to_br:m.replaceNlToBr??true}]),
  ...(l.hints??[]).map((v):[string,string,Data]=>['hint-'+v.key,'hints',{help_text:render(v.text,j),timeout:v.timeout,is_penalty:v.isPenalty,for_member_id:0,...(v.isPenalty?{penalty_comment:v.penaltyComment,penalty_time:v.penaltyTime,request_penalty_confirm:v.requestPenaltyConfirm}:{})}]),
 ];
 const totals=new Map<string,number>();
 for(const [,resource,wanted] of raw){const sig=normalizedSig(resource,wanted);totals.set(sig,(totals.get(sig)??0)+1);}
 const seen=new Map<string,number>();
 return raw.map(([k,resource,wanted])=>{
  const sig=normalizedSig(resource,wanted),occurrence=(seen.get(sig)??0)+1;seen.set(sig,occurrence);
  return {key:k,resource,wanted,occurrence,totalCopies:totals.get(sig)!};
 });
}

function collection(v:Data,r:string){return r==='hints'?[...rows(v.helps),...rows(v.penalty_helps)]:rows(v[r]);}
function matchesRow(v:Data,r:string,row:Data,w:Data):boolean{
 for(const [k,value] of Object.entries(w)){
  if(k==='new_answers'){
   const actual=(r==='sectors'?rows(v.answers).filter(a=>a.sector_id===row.sector_id):rows(row.answers)).map(a=>a.answer_text);
   if(!equal(actual,value))return false;
  }else if(r==='bonuses'&&(BONUS_TIMING_FLAGS as readonly string[]).includes(k)){
   if(Boolean(row[k])!==Boolean(value))return false;
  }else if(r==='messages'&&k==='level_ids'){
   const a=rows(row.level_ids).map(Number).sort((x,y)=>x-y),b=rows(value).map(Number).sort((x,y)=>x-y);
   if(!equal(a,b))return false;
  }else if(r==='messages'&&k==='replace_nl_to_br'){
   if(row.replace_nl_to_br!==undefined&&Boolean(row.replace_nl_to_br)!==Boolean(value))return false;
  }else if(!equal(row[k],value))return false;
 }
 if(r==='bonuses'){
  if(!BONUS_TIMING_FLAGS.every(flag=>Boolean(row[flag])===Boolean(w[flag])))return false;
  if(row.relative_enabled&&w.relative_seconds===undefined)return false;
  if(row.delay_enabled&&w.delay_seconds===undefined)return false;
  if(row.absolute_enabled&&(w.absolute_from===undefined||w.absolute_to===undefined))return false;
 }
 if(r==='hints'){
  if(Boolean(row.is_penalty)!==Boolean(w.is_penalty))return false;
 }
 return true;
}
function matches(v:Data,r:string,w:Data){return collection(v,r).filter(row=>matchesRow(v,r,row,w));}
const isCollection=(r:string)=>['tasks','sectors','bonuses','hints','messages'].includes(r);
function satisfied(v:Data,r:string,w:Data,minCount=1,exact=false){if(!isCollection(r))return subset(fields(v),w);const count=matches(v,r,w).length;return exact?count===minCount:count>=minCount;}

/** Bijective assignment of remote rows to planned entities (first by recorded entityIds, then exact normalized match). */
function assignEntities(v:Data,r:string,planned:PlannedEntity[],levelKey:string,entityIds?:Record<string,number>){
 const remote=collection(v,r),idKey=rowIdKey(r);
 const usedIdx=new Set<number>();
 const assigned=new Map<string,Data>();
 for(const e of planned){
  const rid=entityIds?.[levelKey+':'+e.key];
  if(rid===undefined)continue;
  const idx=remote.findIndex((row,i)=>!usedIdx.has(i)&&Number(row[idKey])===rid&&matchesRow(v,r,row,e.wanted));
  if(idx>=0){usedIdx.add(idx);assigned.set(e.key,remote[idx]!);}
 }
 // Match more-specific entities first so optional fields cannot be stolen by less-specific ones.
 const remaining=planned.filter(e=>!assigned.has(e.key)).sort((a,b)=>Object.keys(b.wanted).length-Object.keys(a.wanted).length);
 for(const e of remaining){
  const idx=remote.findIndex((row,i)=>!usedIdx.has(i)&&matchesRow(v,r,row,e.wanted));
  if(idx>=0){usedIdx.add(idx);assigned.set(e.key,remote[idx]!);}
 }
 const extra=remote.filter((_,i)=>!usedIdx.has(i));
 return {assigned,extra};
}

function matchesOrganizerRow(m:Data,organizer:NonNullable<ImportPlan['organizer']>,j:Journal,targetIds?:number[]):boolean{
 if(m.message_text!==render(organizer.text,j))return false;
 if(m.all_levels!==organizer.allLevels)return false;
 if(m.replace_nl_to_br!==undefined&&Boolean(m.replace_nl_to_br)!==Boolean(organizer.replaceNlToBr??false))return false;
 if(!organizer.allLevels){
  const actualIds=rows(m.level_ids).map(Number).sort((a,b)=>a-b);
  const expectedIds=[...(targetIds??[])].sort((a,b)=>a-b);
  if(!equal(actualIds,expectedIds))return false;
 }
 return true;
}

export async function inspectImportLevel(h:PlanHost,gameId:number,levelId:number){const resources:Record<string,Data>={},fingerprints:Record<string,string>={};for(const r of ['meta','tasks','sectors','bonuses','hints','messages','autopass','completion']){resources[r]=await h.read(gameId,levelId,r);fingerprints[r]=resourceFingerprint(resources[r]);}return {levelId,resources,expectedResources:fingerprints};}

export async function verifyImportPlan(p:ImportPlan,h:PlanHost,j:Journal){
 await checkJournal(p,h,j);const issues:{key:string;reason:string}[]=p.unresolved.map(reason=>({key:'unresolved',reason}));
 const analysis=analyzeImportPlanWarnings(p);
 for(const a of p.assets??[]){try{const observed=await h.asset?.(p.gameId,a,false);if(!observed||observed.sha256!==assetHash(a)||j.assets?.[a.key]!==observed.url)issues.push({key:a.key,reason:'asset-missing-or-content-mismatch'});}catch{issues.push({key:a.key,reason:'asset-read-unavailable'});}}
 const index=await h.index(p.gameId);let last=-1;
 for(const l of p.levels){const lid=j.levels[l.key],position=index.levels.findIndex(x=>x.level_id===lid),actual=index.levels[position];if(!actual){issues.push({key:l.key,reason:'level-missing'});continue;}
  if(position<=last)issues.push({key:l.key,reason:'level-order-mismatch'});last=position;if(actual.level_name!==l.name)issues.push({key:l.key,reason:'level-name-mismatch'});
  try{
   const cache=new Map<string,Data>();
   const readOnce=async(r:string)=>{if(!cache.has(r))cache.set(r,await h.read(p.gameId,lid,r));return cache.get(r)!;};
   const planned=entities(l,j,lid);
   const byResource=new Map<string,PlannedEntity[]>();
   for(const e of planned){const list=byResource.get(e.resource)??[];list.push(e);byResource.set(e.resource,list);}
   for(const [resource,items] of byResource){
    const observed=await readOnce(resource);
    const {assigned,extra}=assignEntities(observed,resource,items,l.key,j.entityIds);
    for(const e of items){
     if(!assigned.has(e.key))issues.push({key:l.key,reason:resource==='tasks'?'task-content-or-recipient-mismatch':e.key+'-mismatch'});
    }
    if(!l.targetLevelId&&resource!=='messages'&&collection(observed,resource).length>items.length){
     issues.push({key:l.key,reason:`extra-${resource}-detected`});
    }
   }
   for(const s of l.settings)if(!subset(fields(await readOnce(s.resource)),s.fields))issues.push({key:l.key,reason:s.resource+'-mismatch'});
  }catch{issues.push({key:l.key,reason:'read-unavailable'});}
 }
 if(p.organizer){
  try{
   const anchorKey=p.organizer.allLevels?p.levels[0]!.key:p.organizer.levelKeys![0]!;
   const anchorId=j.levels[anchorKey]!;
   const targetIds=p.organizer.allLevels?undefined:p.organizer.levelKeys!.map(k=>j.levels[k]!).sort((a,b)=>a-b);
   const messages=rows((await h.read(p.gameId,anchorId,'messages')).messages);
   const found=messages.filter(m=>matchesOrganizerRow(m,p.organizer!,j,targetIds));
   if(found.length===0)issues.push({key:'organizer',reason:'organizer-text-or-all-levels-mismatch'});
   else if(found.length>1)issues.push({key:'organizer',reason:'organizer-duplicate-detected'});
  }catch{issues.push({key:'organizer',reason:'read-unavailable'});}
 }
 for(const [key,s]of Object.entries(j.steps))if(s.status!=='applied')issues.push({key,reason:uncertain(s)?'uncertain-dispatch-reconciliation-required':'step-not-applied'});
 return {status:issues.length?(Object.keys(j.levels).length?'partial':'blocked'):'complete',planRef:j.planRef,levels:j.levels,issues,warnings:analysis.warnings,durationSummary:analysis.durationSummary};
}

/** Reconciliation changes the local journal only. Absence after a timeout never proves non-dispatch unless explicitly confirmed. */
export async function reconcileImportPlan(p:ImportPlan,h:PlanHost,store:ImportStore,attribution?:{levelKey:string;levelId:number;authorConfirmation:string},options?:{resumeUnchanged?:boolean}){return store.exclusive(async()=>{
 const j=await store.load();if(!j)throw planError('journal-missing','No dispatched import to reconcile');await checkJournal(p,h,j);
 const resolutions:{step:string;status:string;observedState?:'target-applied'|'unchanged-before-state'|'external-drift';reason?:string}[]=[];
 for(const [name,s]of Object.entries(j.steps)){if(!uncertain(s)||!s.intent)continue;const i=s.intent;let applied=false;
  try{if(i.kind==='create'){const before=rows(i.before?.levels),after=(await h.index(p.gameId)).levels,candidates=after.filter(a=>!before.some(b=>b.level_id===a.level_id));
    // A lost anonymous create cannot be attributed safely, even if only one new ID exists.
    if(attribution&&attribution.levelKey===i.levelKey){const candidate=candidates.find(a=>a.level_id===attribution.levelId);if(!attribution.authorConfirmation.trim()||candidates.length!==1||!candidate||candidate.level_name!==''||Object.values(j.levels).includes(candidate.level_id)||before.some(b=>!after.some(a=>a.level_id===b.level_id&&a.level_name===b.level_name)))throw planError('ambiguous-created-level','Attribution does not identify one unchanged empty new level');const tasks=await h.read(p.gameId,candidate.level_id,'tasks');if(rows(tasks.tasks).length)throw planError('created-level-not-empty','Candidate already has content; explicit existing-level plan required');j.levels[i.levelKey!]=candidate.level_id;}
    applied=!!j.levels[i.levelKey!]&&candidates.some(a=>a.level_id===j.levels[i.levelKey!]);
    if(!applied){resolutions.push({step:name,status:'unknown',reason:'Creation has no receipt. Inspect candidate IDs '+candidates.map(c=>c.level_id).join(',')+'; explicit attribution is required.'});continue;}
   }else if(i.kind==='asset'){const planned=i.asset??p.assets?.find(a=>a.key===i.assetKey);if(!planned)throw planError('asset-missing','Asset absent from immutable plan');const a=await h.asset?.(p.gameId,planned,false);applied=!!a&&a.sha256===assetHash(planned);if(applied)(j.assets??={})[planned.key]=a!.url;
   }else {
    const readResource=i.resource==='bonus-create'?'bonuses':i.resource!;
    const observed=await h.read(p.gameId,i.levelId!,readResource);
    const minCount=i.occurrence??1;
    const recordedSectorId=readResource==='sectors'&&i.entityKey&&i.levelKey?j.entityIds?.[i.levelKey+':'+i.entityKey]:undefined;
    if(i.kind==='message'){
     const found=rows(observed.messages).filter(m=>matchesRow(observed,'messages',m,i.wanted!));
     applied=found.length>=minCount;
    }else if(recordedSectorId!==undefined){
     const targetSector=rows(observed.sectors).find(sec=>Number(sec.sector_id)===recordedSectorId);
     applied=!!targetSector&&matchesRow(observed,'sectors',targetSector,i.wanted!);
    }else{
     applied=satisfied(observed,readResource,i.wanted!,minCount,false);
    }
    if(applied){
     if(readResource==='bonuses'&&i.entityKey&&i.levelKey){
      const priorIds=new Set(rows(i.before?.bonus_ids??rows(i.before?.bonuses).map(b=>b.bonus_id)).map(Number));
      const added=matches(observed,'bonuses',i.wanted!).find(b=>!priorIds.has(Number(b.bonus_id)));
      if(added)(j.entityIds??={})[i.levelKey+':'+i.entityKey]=Number(added.bonus_id);
     }
     if(readResource==='sectors'&&i.entityKey&&i.levelKey){
      const priorIds=new Set(rows(i.before?.sectors).map(b=>Number(b.sector_id)));
      const added=matches(observed,'sectors',i.wanted!).find(b=>!priorIds.has(Number(b.sector_id)));
      if(added)(j.entityIds??={})[i.levelKey+':'+i.entityKey]=Number(added.sector_id);
     }
     (j.resourceVersions??={})[i.levelId+':'+readResource]=resourceFingerprint(observed);
    }else if(i.before){
     const unchanged=i.resource==='bonus-create'
      ? equal(rows(observed.bonuses).map(b=>Number(b.bonus_id)).sort((a,b)=>a-b),rows(i.before.bonus_ids).map(Number).sort((a,b)=>a-b))
      : resourceFingerprint(observed)===resourceFingerprint(i.before);
     if(unchanged){
      const safeToResume=options?.resumeUnchanged===true||(!s.dispatchUncertain&&['human-verification-required','session-changed'].includes(s.errorCode??''));
      if(safeToResume){s.status='rejected';await store.save(j);}
      resolutions.push({step:name,status:s.status,observedState:'unchanged-before-state',reason:safeToResume?'Prior state verified unchanged; step marked resumable without blind replay':'Prior state unchanged on readback; confirm no in-flight request remains and pass resumeUnchanged: true to continue'});
      continue;
     }
     resolutions.push({step:name,status:'unknown',observedState:'external-drift',reason:'External author edit or unexpected state observed outside planned fields; inspect before continuing'});
     continue;
    }
   }
   if(applied){s.status='applied';delete s.error;delete s.errorCode;delete s.dispatchUncertain;await store.save(j);}
   resolutions.push({step:name,status:s.status,...(applied?{observedState:'target-applied' as const}:{reason:'Expected exact object count not observed; no automatic mutation replay permitted'})});
  }catch(e){resolutions.push({step:name,status:'unknown',reason:(e as Error).message});}
 }
 return {...await verifyImportPlan(p,h,j),resolutions};
 });}

/** Persist intent before dispatch, fence existing resources, never repeat uncertain mutations. */
export async function createLevelFromPlan(p:ImportPlan,key:string,h:PlanHost,store:ImportStore,confirmed:boolean){
 if(!confirmed)throw planError('confirmation-required','Confirm complete import plan');binding(p,h);if(p.unresolved.length)throw planError('plan-unresolved','Resolve in-scope blockers before writing');
 const l=p.levels.find(l=>l.key===key);if(!l)throw planError('unknown-plan-level','Choose a stored level key');
 return store.exclusive(async()=>{const ref=planReference(p),j=await store.load()??{planRef:ref,levels:{},steps:{}};await checkJournal(p,h,j);
 if(Object.values(j.steps).some(uncertain))return {status:'partial',planRef:ref,levels:j.levels,error:{code:'unknown-after-dispatch',message:'Call reconcile_import_plan before further writes'},steps:j.steps};
 j.binding=await h.identity(p.gameId);await store.save(j);await h.preflight(p);
 const run=async(name:string,intent:Intent,work:()=>Promise<{status?:string;receipt?:Data}|void>)=>{if(j.steps[name]?.status==='applied')return;j.steps[name]={status:'prepared',intent};await store.save(j);j.steps[name]!.status='dispatching';await store.save(j);
  try{const result=await work();if(result?.status&&result.status!=='applied'){j.steps[name]!.status=['conflict','rejected'].includes(result.status)?'rejected':'unknown';await store.save(j);throw planError('write-'+result.status,'Write stopped: '+name);}j.steps[name]!.status='applied';await store.save(j);}catch(e){if(j.steps[name]!.status!=='rejected')j.steps[name]!.status=(e as {dispatchState?:string}).dispatchState==='not-dispatched'?'rejected':'unknown';j.steps[name]!.error=(e as Error).message;const errCode=(e as {code?:string}).code;if(typeof errCode==='string')j.steps[name]!.errorCode=errCode;if((e as {dispatchUncertain?:boolean}).dispatchUncertain===true)j.steps[name]!.dispatchUncertain=true;await store.save(j);throw e;}};
 try{
  for(const previous of p.levels.slice(0,p.levels.indexOf(l)))if(!j.levels[previous.key])throw planError('plan-order','Apply preceding plan levels first');
  for(const a of p.assets??[]){if(j.steps['asset:'+a.key]?.status==='applied')continue;if(!h.asset)throw planError('asset-unsupported','Host does not support resource uploads');const existing=await h.asset(p.gameId,a,false);if(existing){if(existing.sha256!==assetHash(a))throw planError('asset-conflict','Existing filename has different bytes: '+a.filename);(j.assets??={})[a.key]=existing.url;j.steps['asset:'+a.key]={status:'applied'};await store.save(j);continue;}
   await run('asset:'+a.key,{kind:'asset',assetKey:a.key},async()=>{const uploaded=await h.asset!(p.gameId,a,true);if(!uploaded||uploaded.sha256!==assetHash(a))throw planError('asset-unverified','Upload bytes not verified');(j.assets??={})[a.key]=uploaded.url;});}
  if(!j.levels[key]){const before=await h.index(p.gameId);if(l.targetLevelId){if(!before.levels.some(v=>v.level_id===l.targetLevelId))throw planError('target-missing','Specified level ID does not exist');if(!l.expectedResources)throw planError('snapshot-required','Inspect existing level before preparing the plan');j.levels[key]=l.targetLevelId;await store.save(j);}else await run(key+':create',{kind:'create',levelKey:key,before},async()=>{const r=await h.create(p.gameId);if(r.status!=='applied'||r.created?.length!==1)return {status:r.status??'unknown'};j.levels[key]=r.created[0]!.level_id;await store.save(j);return r;});}
  const lid=j.levels[key]!;
  const put=async(name:string,r:string,wanted:Data,occurrence=1,entityKey?:string)=>{if(j.steps[name]?.status==='applied')return;const before=await h.read(p.gameId,lid,r);
   if(satisfied(before,r,wanted,occurrence,false)){j.steps[name]={status:'applied'};await store.save(j);return;}
   const expected=j.resourceVersions?.[lid+':'+r]??(l.targetLevelId?l.expectedResources?.[r]:undefined);
   if(expected&&resourceFingerprint(before)!==expected||l.targetLevelId&&!expected)throw planError('content-conflict','Existing resource changed since inspection: '+r);
   if(r==='tasks'&&wanted.task_id&&!rows(before.tasks).some(t=>t.task_id===wanted.task_id))throw planError('task-not-found','Target task ID absent; inspect the level');
   if(r==='messages'){await run(name,{kind:'message',levelKey:key,levelId:lid,resource:r,entityKey,wanted,occurrence,before},async()=>{await h.message(p.gameId,lid,String(wanted.message_text),[lid],false,wanted.replace_nl_to_br as boolean|undefined);const after=await h.read(p.gameId,lid,r);if(!satisfied(after,r,wanted,occurrence,false))throw planError('readback-mismatch','Message result does not match plan');(j.resourceVersions??={})[lid+':'+r]=resourceFingerprint(after);});return;}
   if(typeof before.version!=='string')throw planError('missing-read-version','Complete version required: '+r);
   await run(name,{kind:'write',levelKey:key,levelId:lid,resource:r,entityKey,wanted,occurrence,before},async()=>{
    const result=await h.write(p.gameId,lid,r,wanted,before.version as string);
    if(result.status==='applied'){
     const after=await h.read(p.gameId,lid,r);
     if(!satisfied(after,r,wanted,occurrence,false))throw planError('readback-mismatch','Write result does not match plan');
     if(r==='sectors'&&entityKey){
      const priorIds=new Set(rows(before.sectors).map(s=>Number(s.sector_id)));
      const created=rows(after.sectors).find(s=>!priorIds.has(Number(s.sector_id)));
      if(created)(j.entityIds??={})[key+':'+entityKey]=Number(created.sector_id);
     }
     (j.resourceVersions??={})[lid+':'+r]=resourceFingerprint(after);
    }
    return result;
   });};
  await put(key+':meta','meta',{level_name:l.name});

  const allEntities=entities(l,j,lid);
  const plannedBonuses=allEntities.filter(e=>e.resource==='bonuses');
  const plannedOther=allEntities.filter(e=>e.resource!=='bonuses');

  // Non-bonus entities (tasks, sectors, messages, hints)
  for(const e of plannedOther){
   const answers=e.wanted.new_answers as string[]|undefined;
   if(e.resource!=='sectors'||!answers||answers.length<=10){await put(key+':'+e.key,e.resource,e.wanted,e.occurrence,e.key);continue;}
   const full=await h.read(p.gameId,lid,'sectors');
   const assignedSectors=assignEntities(full,'sectors',plannedOther.filter(x=>x.resource==='sectors'),key,j.entityIds).assigned;
   if(assignedSectors.has(e.key)){
    (j.entityIds??={})[key+':'+e.key]=Number(assignedSectors.get(e.key)!.sector_id);
    j.steps[key+':'+e.key]={status:'applied'};await store.save(j);continue;
   }
   if(!h.answer)throw planError('answer-unsupported','Host cannot append sector answers');
   // Create sector with first 10 answers using distinct occurrence count among un-appended sectors, recording exact sector_id.
   const stepName=key+':'+e.key;
   if(j.steps[stepName]?.status!=='applied'){
    const before=await h.read(p.gameId,lid,'sectors');
    const expected=j.resourceVersions?.[lid+':sectors']??(l.targetLevelId?l.expectedResources?.sectors:undefined);
    if(expected&&resourceFingerprint(before)!==expected||l.targetLevelId&&!expected)throw planError('content-conflict','Existing resource changed since inspection: sectors');
    if(typeof before.version!=='string')throw planError('missing-read-version','Complete version required: sectors');
    const first10={...e.wanted,new_answers:answers.slice(0,10)};
    const priorMatches=matches(before,'sectors',first10).length;
    await run(stepName,{kind:'write',levelKey:key,levelId:lid,resource:'sectors',entityKey:e.key,wanted:first10,occurrence:priorMatches+1,before},async()=>{
     const result=await h.write(p.gameId,lid,'sectors',first10,before.version as string);
     if(result.status==='applied'){
      const after=await h.read(p.gameId,lid,'sectors');
      const priorIds=new Set(rows(before.sectors).map(s=>Number(s.sector_id)));
      const created=rows(after.sectors).find(s=>!priorIds.has(Number(s.sector_id)));
      if(!created||!matchesRow(after,'sectors',created,first10))throw planError('readback-mismatch','Created sector does not match plan');
      (j.entityIds??={})[key+':'+e.key]=Number(created.sector_id);
      (j.resourceVersions??={})[lid+':sectors']=resourceFingerprint(after);
     }
     return result;
    });
   }
   for(let i=10;i<answers.length;i++){const name=key+':'+e.key+':answer-'+i;if(j.steps[name]?.status==='applied')continue;
    const before=await h.read(p.gameId,lid,'sectors'),wanted={...e.wanted,new_answers:answers.slice(0,i+1)};
    const recordedId=j.entityIds?.[key+':'+e.key];
    let targetSector=recordedId!==undefined?rows(before.sectors).find(s=>Number(s.sector_id)===recordedId):undefined;
    if(!targetSector){
     const previous={...e.wanted,new_answers:answers.slice(0,i)},found=matches(before,'sectors',previous);
     targetSector=found[0];
    }
    if(!targetSector||j.resourceVersions?.[lid+':sectors']&&resourceFingerprint(before)!==j.resourceVersions[lid+':sectors'])throw planError('answer-conflict','Sector changed before appending exact answer');
    if(matchesRow(before,'sectors',targetSector,wanted)){j.steps[name]={status:'applied'};await store.save(j);continue;}
    const targetSectorId=Number(targetSector.sector_id);
    await run(name,{kind:'write',levelKey:key,levelId:lid,resource:'sectors',entityKey:e.key,wanted,occurrence:e.occurrence,before},async()=>{
     await h.answer!(p.gameId,lid,targetSectorId,answers[i]!);
     const after=await h.read(p.gameId,lid,'sectors');
     const actual=rows(after.sectors).find(s=>Number(s.sector_id)===targetSectorId);
     if(!actual||!matchesRow(after,'sectors',actual,wanted))throw planError('readback-mismatch','Answer append did not verify');
     (j.resourceVersions??={})[lid+':sectors']=resourceFingerprint(after);
    });
   }
  }

  // O(N) bonus creation via 'bonus-create' with lightweight batch membership verification every batchSize bonuses.
  if(plannedBonuses.length){
   const batchSize=p.bonusBatchSize??50;
   const anyBonusApplied=plannedBonuses.some(b=>j.steps[key+':'+b.key]?.status==='applied');
   const existingAssigned=new Map<string,number>();
   const baseKey=String(lid);
   if(l.targetLevelId||anyBonusApplied){
    const initial=await h.read(p.gameId,lid,'bonuses');
    const presentIds=new Set(rows(initial.bonuses).map(b=>Number(b.bonus_id)));
    if(l.targetLevelId&&!j.bonusBaseIds?.[baseKey]){
     if(!l.expectedResources?.bonuses||resourceFingerprint(initial)!==l.expectedResources.bonuses)throw planError('content-conflict','Existing resource changed since inspection: bonuses');
     (j.bonusBaseIds??={})[baseKey]=[...presentIds].sort((a,b)=>a-b);
     await store.save(j);
    }else if(l.targetLevelId&&j.bonusBaseIds?.[baseKey]){
     const allowedIds=new Set<number>(j.bonusBaseIds[baseKey]!);
     for(const b of plannedBonuses){const rid=j.entityIds?.[key+':'+b.key];if(rid!==undefined)allowedIds.add(rid);}
     for(const id of allowedIds)if(!presentIds.has(id))throw planError('content-conflict','Expected bonus disappeared between runs: '+id);
     for(const id of presentIds)if(!allowedIds.has(id))throw planError('content-conflict','External bonus added between runs: '+id);
    }
    const assigned=assignEntities(initial,'bonuses',plannedBonuses,key,j.entityIds).assigned;
    for(const [bKey,row] of assigned)existingAssigned.set(bKey,Number(row.bonus_id));
    if(anyBonusApplied){
     for(const b of plannedBonuses){
      const recorded=j.entityIds?.[key+':'+b.key];
      if(recorded!==undefined&&!presentIds.has(recorded))throw planError('content-conflict','Previously created bonus missing on resume: '+b.key);
     }
    }
   }
   const trackedBonusIds=new Set<number>(existingAssigned.values());
   let bonusBatch:{entityKey:string;bonusId:number}[]=[];
   const verifyBonusBatch=async()=>{
    if(!bonusBatch.length)return;
    const observed=await h.read(p.gameId,lid,'bonus-create');
    const remoteIds=new Set(rows(observed.bonus_ids).map(Number));
    for(const item of bonusBatch)if(!remoteIds.has(item.bonusId))throw planError('batch-verification-mismatch','Bonus batch verification failed: '+item.entityKey);
    for(const id of trackedBonusIds)if(!remoteIds.has(id))throw planError('batch-verification-mismatch','Previously created bonus disappeared during batch: '+id);
    bonusBatch=[];
   };
   for(const e of plannedBonuses){
    const stepName=key+':'+e.key;
    if(j.steps[stepName]?.status==='applied'){
     const existingId=j.entityIds?.[stepName]??existingAssigned.get(e.key);
     if(existingId!==undefined)trackedBonusIds.add(existingId);
     continue;
    }
    if(existingAssigned.has(e.key)){
     const existingId=existingAssigned.get(e.key)!;
     (j.entityIds??={})[stepName]=existingId;
     j.steps[stepName]={status:'applied'};await store.save(j);
     trackedBonusIds.add(existingId);
     continue;
    }
    const before=await h.read(p.gameId,lid,'bonus-create');
    if(typeof before.version!=='string')throw planError('missing-read-version','Complete version required: bonus-create');
    let createdId:number|undefined;
    await run(stepName,{kind:'write',levelKey:key,levelId:lid,resource:'bonus-create',entityKey:e.key,wanted:e.wanted,occurrence:e.occurrence,before},async()=>{
     const result=await h.write(p.gameId,lid,'bonus-create',e.wanted,before.version as string);
     if(result.status==='applied'){
      const receipt=result.receipt;
      if(receipt&&typeof receipt.bonus_id==='number'){
       if(!matchesRow({bonuses:[receipt]},'bonuses',receipt,e.wanted))throw planError('readback-mismatch','Created bonus receipt does not match plan');
       createdId=Number(receipt.bonus_id);
       (j.entityIds??={})[stepName]=createdId;
      }else{
       const after=await h.read(p.gameId,lid,'bonus-create');
       const priorIds=new Set(rows(before.bonus_ids).map(Number));
       const added=rows(after.bonus_ids).map(Number).filter(id=>!priorIds.has(id));
       if(added.length!==1)throw planError('readback-mismatch','Created bonus ID not observed');
       createdId=added[0]!;
       (j.entityIds??={})[stepName]=createdId;
      }
     }
     return result;
    });
    if(createdId!==undefined){
     trackedBonusIds.add(createdId);
     bonusBatch.push({entityKey:e.key,bonusId:createdId});
     if(bonusBatch.length>=batchSize)await verifyBonusBatch();
    }
   }
   if(bonusBatch.length)await verifyBonusBatch();
  }

  for(const s of l.settings)await put(key+':'+s.resource,s.resource,s.fields);
  if(p.organizer&&p.levels.every(l=>j.levels[l.key])&&j.steps.organizer?.status!=='applied'){
   const anchorKey=p.organizer.allLevels?p.levels[0]!.key:p.organizer.levelKeys![0]!;
   const anchor=j.levels[anchorKey]!;
   const targetIds=p.organizer.allLevels?(await h.index(p.gameId)).levels.map(l=>l.level_id):p.organizer.levelKeys!.map(k=>j.levels[k]!);
   const replaceNlToBr=p.organizer.replaceNlToBr??false;
   const wanted:Data={message_text:render(p.organizer.text,j),all_levels:p.organizer.allLevels,replace_nl_to_br:replaceNlToBr,...(p.organizer.allLevels?{}:{level_ids:[...targetIds].sort((a,b)=>a-b)})};
   const before=await h.read(p.gameId,anchor,'messages');
   const existing=rows(before.messages).filter(m=>matchesOrganizerRow(m,p.organizer!,j,p.organizer!.allLevels?undefined:targetIds));
   if(existing.length>=1){j.steps.organizer={status:'applied'};await store.save(j);}
   else await run('organizer',{kind:'message',levelId:anchor,resource:'messages',wanted,before},async()=>h.message(p.gameId,anchor,String(wanted.message_text),targetIds,p.organizer!.allLevels,replaceNlToBr));
  }
 }catch(e){return {status:'partial',planRef:ref,levels:j.levels,error:{code:(e as Error&{code?:string}).code??'import-stopped',message:(e as Error).message},steps:j.steps};}
 return {...await verifyImportPlan(p,h,j),steps:j.steps};});
}
