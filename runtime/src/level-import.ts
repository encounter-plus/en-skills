import {z} from 'zod';
const text=z.string().min(1),id=z.number().int().positive();
const optionalName=z.string().max(1000).refine(v=>v.length===0||v.trim().length>0,{message:'Name cannot be whitespace-only; use "" to leave unnamed'});
export const levelImportPlan=z.object({
 schemaVersion:z.literal(1),domain:text,gameId:id,levelId:id,confirmed:z.literal(true),
 batchSize:z.number().int().min(1).max(100).optional(),
 sectors:z.array(z.object({name:optionalName,answers:z.array(text).min(1).refine(a=>new Set(a).size===a.length,{message:'Duplicate exact answer inside a single sector'})}).strict()),
 bonusDefaults:z.record(z.string(),z.unknown()),
 bonuses:z.array(z.object({sourceKey:text,fields:z.record(z.string(),z.unknown()).optional(),sourceFields:z.record(z.string(),text).optional()}).strict()),
}).strict();
export type ImportPlan=z.infer<typeof levelImportPlan>;
type Data=Record<string,any>;
export interface ImportHost {
 read(resource:'sectors'|'bonuses'|'bonus-create'):Promise<Data>;
 create(resource:'sectors'|'bonus-create',fields:Data,version:string):Promise<Data>;
 addAnswer(sectorId:number,answer:string):Promise<unknown>;
 resolve(fields:Data,pointers:Record<string,string>):Promise<Data>;
 checkpoint(value:Data):Promise<void>;
 progress(value:Data):void;
}
const foldYo=(s:string)=>s.toLowerCase().replaceAll('ё','е');
const escapeRe=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const containsCodeToken=(haystack:string,code:string):boolean=>{
 const needle=foldYo(code.trim());
 if(needle.length<2)return false;
 return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(needle)}(?![\\p{L}\\p{N}_])`,'iu').test(foldYo(haystack));
};
function equal(a:unknown,b:unknown){return JSON.stringify(a)===JSON.stringify(b);}
const BONUS_TIMING_FLAGS=['relative_enabled','delay_enabled','absolute_enabled'] as const;
function matchesBonus(actual:Data,wanted:Data){
 for(const [key,value]of Object.entries(wanted)){
  if((BONUS_TIMING_FLAGS as readonly string[]).includes(key)){if(Boolean(actual[key])!==Boolean(value))return false;continue;}
  const observed=key==='new_answers'?actual.answers?.map((row:Data)=>row.answer_text):actual[key];
  if(!equal(observed,value))return false;
 }
 return BONUS_TIMING_FLAGS.every(flag=>Boolean(actual[flag])===Boolean(wanted[flag]));
}
function matchBonuses(remote:Data[],planned:{sourceKey:string;fields:Data}[],recordedIds:Map<string,number>){
 const assigned=new Map<string,Data>();
 const usedRemoteIds=new Set<number>();
 // First bind by previously recorded journal bonus_id when still matching.
 for(const row of planned){
  const rid=recordedIds.get(row.sourceKey);
  if(rid===undefined)continue;
  const hit=remote.find(b=>b.bonus_id===rid&&!usedRemoteIds.has(b.bonus_id));
  if(hit){
   if(!matchesBonus(hit,row.fields))throw new Error('Remote bonus differs from plan: '+row.sourceKey);
   assigned.set(row.sourceKey,hit);usedRemoteIds.add(hit.bonus_id);
  }
 }
 // Next bind remaining remote bonuses by exact field match (supports duplicate names & stacked identical codes).
 for(const row of planned){
  if(assigned.has(row.sourceKey))continue;
  const hit=remote.find(b=>!usedRemoteIds.has(b.bonus_id)&&matchesBonus(b,row.fields));
  if(hit){assigned.set(row.sourceKey,hit);usedRemoteIds.add(hit.bonus_id);}
 }
 const unmatchedRemote=remote.filter(b=>!usedRemoteIds.has(b.bonus_id));
 return {assigned,unmatchedRemote};
}
/** Resolve the whole plan first, then apply serially in verified batches without a model call per object. */
export async function applyLevelImport(input:unknown,host:ImportHost,previous:Data|undefined=undefined){
 const plan=levelImportPlan.parse(input),resolved:{sourceKey:string;fields:Data}[]=[];
 const batchSize=plan.batchSize??50;
 for(const row of plan.bonuses){
  const fields=await host.resolve({...plan.bonusDefaults,...row.fields},row.sourceFields??{});
  if(typeof fields.bonus_name!=='string'||(fields.bonus_name.length>0&&!fields.bonus_name.trim())||typeof fields.bonus_text!=='string'||typeof fields.help_text!=='string'||!Array.isArray(fields.new_answers)||!fields.new_answers.length||new Set(fields.new_answers).size!==fields.new_answers.length||fields.new_answers.some((value:unknown)=>typeof value!=='string'||!value)||typeof fields.reward_seconds!=='number'||!Number.isSafeInteger(fields.reward_seconds)||fields.reward_seconds<0||typeof fields.is_negative!=='boolean'||fields.all_levels!==false||!equal(fields.level_ids,[plan.levelId]))throw new Error('Invalid or unscoped bonus plan: '+row.sourceKey);
  const visible=fields.bonus_name+'\n'+fields.bonus_text;
  for(const ans of fields.new_answers as string[])if(containsCodeToken(visible,ans))throw new Error('Bonus answer must not appear in bonus_name or bonus_text: '+row.sourceKey);
  resolved.push({sourceKey:row.sourceKey,fields});
 }
 if(new Set(resolved.map(row=>row.sourceKey)).size!==resolved.length)throw new Error('Duplicate import source key');
 const planIdentity=JSON.stringify({domain:plan.domain,gameId:plan.gameId,levelId:plan.levelId,sectors:plan.sectors,bonuses:resolved});
 if(previous&&previous.planIdentity!==planIdentity)throw new Error('Journal belongs to a different resolved plan');
 const journal:Data={schemaVersion:1,gameId:plan.gameId,levelId:plan.levelId,planIdentity,status:'prepared',steps:previous?.steps??[],startedAt:previous?.startedAt??new Date().toISOString()};
 const recordedBonusIds=new Map<string,number>();
 for(const step of journal.steps as Data[])if(typeof step.key==='string'&&typeof step.id==='number')recordedBonusIds.set(step.key,step.id);
 for(const entry of (previous?.mapping??[]) as Data[])if(typeof entry.sourceKey==='string'&&typeof entry.bonusId==='number')recordedBonusIds.set(entry.sourceKey,entry.bonusId);
 let sectors=await host.read('sectors'),bonuses=await host.read('bonuses');
 // All known conflicts are rejected before the first write.
 const initialBonuses=matchBonuses(bonuses.bonuses,resolved,recordedBonusIds);
 if(initialBonuses.unmatchedRemote.length){
  const stray=initialBonuses.unmatchedRemote[0]!;
  const sameName=resolved.find(row=>!initialBonuses.assigned.has(row.sourceKey)&&row.fields.bonus_name===stray.bonus_name);
  if(sameName)throw new Error('Remote bonus differs from plan: '+sameName.sourceKey);
  throw new Error('Remote bonus outside complete level plan');
 }
 const assignedBonuses=new Map<string,Data>(initialBonuses.assigned);
 // Match sectors sequentially supporting duplicate sector names (distinguished by sector_id & answers).
 const usedSectorIds=new Set<number>();
 const assignedSectors=new Map<number,Data>();
 for(const [idx,wanted] of plan.sectors.entries()){
  const hit=sectors.sectors.find((s:Data)=>!usedSectorIds.has(s.sector_id)&&s.sector_name===wanted.name&&sectors.answers.filter((a:Data)=>a.sector_id===s.sector_id).every((a:Data)=>wanted.answers.includes(a.answer_text)));
  if(hit){assignedSectors.set(idx,hit);usedSectorIds.add(hit.sector_id);}
 }
 for(const s of sectors.sectors as Data[]){
  if(usedSectorIds.has(s.sector_id))continue;
  if(plan.sectors.some(row=>row.name===s.sector_name))throw new Error('Remote sector has an unplanned answer');
  throw new Error('Remote sector outside complete level plan');
 }
 const unresolved=(previous?.steps as Data[]|undefined)?.find((step:Data)=>['dispatching','unknown'].includes(step.status));
 if(unresolved){
  const observed=assignedBonuses.get(unresolved.key);
  if(!observed)throw new Error('Prior uncertain write requires reconciliation; no automatic retry');
  unresolved.status='reconciled';unresolved.id=observed.bonus_id;
 }
 await host.checkpoint(journal);
 const perform=async(key:string,operation:()=>Promise<Data>)=>{
  const step:Data={key,status:'dispatching',at:new Date().toISOString()};journal.steps.push(step);journal.status='running';await host.checkpoint(journal);
  try{const result=await operation();if(result.status!=='applied')throw new Error('Write did not verify as applied');step.status='applied';step.receipt=result.receipt;if(typeof result.receipt?.bonus_id==='number')step.id=result.receipt.bonus_id;await host.checkpoint(journal);return result.receipt;}
  catch(error){step.status='unknown';journal.status='stopped';await host.checkpoint(journal);throw error;}
 };
 for(const [idx,wanted] of plan.sectors.entries()){
  let sector=assignedSectors.get(idx);
  if(!sector){
   const beforeIds=new Set((sectors.sectors as Data[]).map(s=>s.sector_id));
   await perform(`sector:${idx}:${wanted.name}`,()=>host.create('sectors',{sector_name:wanted.name,new_answers:wanted.answers.slice(0,10)},sectors.version));
   sectors=await host.read('sectors');
   sector=(sectors.sectors as Data[]).find(s=>!beforeIds.has(s.sector_id)&&s.sector_name===wanted.name);
   if(!sector)throw new Error('Created sector missing');
   assignedSectors.set(idx,sector);usedSectorIds.add(sector.sector_id);
  }
  for(const answer of wanted.answers)if(!sectors.answers.some((a:Data)=>a.sector_id===sector!.sector_id&&a.answer_text===answer)){
   await perform(`answer:${idx}:${wanted.name}:${answer}`,async()=>{const receipt=await host.addAnswer(sector!.sector_id,answer);sectors=await host.read('sectors');if(!sectors.answers.some((a:Data)=>a.sector_id===sector!.sector_id&&a.answer_text===answer))throw new Error('Answer readback failed');return {status:'applied',receipt};});
  }
 }
 let createdInBatch:{sourceKey:string;fields:Data;bonusId:number}[]=[];
 const verifyBatch=async()=>{
  if(!createdInBatch.length)return;
  const check=await host.read('bonus-create');
  const remoteIds=Array.isArray(check.bonus_ids)?new Set((check.bonus_ids as number[]).map(Number)):undefined;
  if(remoteIds){
   for(const item of createdInBatch)if(!remoteIds.has(item.bonusId))throw new Error('Batch bonus verification failed: '+item.sourceKey);
  }else{
   bonuses=await host.read('bonuses');
   for(const item of createdInBatch){
    const observed=(bonuses.bonuses as Data[]).find(b=>b.bonus_id===item.bonusId);
    if(!observed||!matchesBonus(observed,item.fields))throw new Error('Batch bonus verification failed: '+item.sourceKey);
   }
  }
  createdInBatch=[];
 };
 for(const [index,row]of resolved.entries()){
  if(!assignedBonuses.has(row.sourceKey)){
   const before=await host.read('bonus-create');
   const created=await perform(row.sourceKey,()=>host.create('bonus-create',row.fields,before.version));
   if(!matchesBonus(created,row.fields))throw new Error('Created bonus differs from plan');
   bonuses.bonuses.push(created);
   assignedBonuses.set(row.sourceKey,created);
   recordedBonusIds.set(row.sourceKey,created.bonus_id);
   createdInBatch.push({sourceKey:row.sourceKey,fields:row.fields,bonusId:created.bonus_id});
   if(createdInBatch.length>=batchSize)await verifyBatch();
  }
  host.progress({completed:index+1,total:resolved.length,name:row.fields.bonus_name,id:assignedBonuses.get(row.sourceKey)!.bonus_id});
 }
 if(createdInBatch.length)await verifyBatch();
 // Fresh whole-collection verification is distinct from per-create receipts.
 bonuses=await host.read('bonuses');sectors=await host.read('sectors');
 const finalBonuses=matchBonuses(bonuses.bonuses,resolved,recordedBonusIds);
 if(bonuses.bonuses.length!==resolved.length||finalBonuses.assigned.size!==resolved.length||finalBonuses.unmatchedRemote.length)throw new Error('Final bonus verification failed');
 if(sectors.sectors.length!==plan.sectors.length)throw new Error('Final sector verification failed');
 for(const [idx,wanted] of plan.sectors.entries()){
  const assigned=assignedSectors.get(idx),actual=assigned&&(sectors.sectors as Data[]).find(s=>s.sector_id===assigned.sector_id);
  if(!actual||!equal(sectors.answers.filter((a:Data)=>a.sector_id===actual.sector_id).map((a:Data)=>a.answer_text).sort(),[...wanted.answers].sort()))throw new Error('Final sector verification failed');
 }
 journal.status='verified';journal.verifiedAt=new Date().toISOString();journal.mapping=resolved.map(row=>({sourceKey:row.sourceKey,name:row.fields.bonus_name,bonusId:finalBonuses.assigned.get(row.sourceKey)!.bonus_id}));await host.checkpoint(journal);
 return {status:'verified',gameId:plan.gameId,levelId:plan.levelId,sectors:plan.sectors.length,bonuses:resolved.length,mapping:journal.mapping};
}
