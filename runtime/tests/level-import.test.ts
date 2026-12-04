import test from 'node:test';
import assert from 'node:assert/strict';
import {applyLevelImport,type ImportHost} from '../src/level-import.ts';
const defaults={bonus_text:'',reward_seconds:15,is_negative:false,all_levels:false,level_ids:[7]};
const plan={schemaVersion:1,domain:'fixture.en.cx',gameId:42,levelId:7,confirmed:true,sectors:[{name:'Answer',answers:['001','Word']}],bonusDefaults:defaults,bonuses:[{sourceKey:'row1',fields:{bonus_name:'A1',help_text:'<b>Literal</b>',new_answers:['001']}},{sourceKey:'row2',fields:{bonus_name:'B1',help_text:'<b>Another</b>',new_answers:['конь6']}}]};
function fixture(){
 let sectors:any={version:'s0',sectors:[{sector_id:1,sector_name:'Answer'}],answers:[{sector_id:1,answer_text:'001'},{sector_id:1,answer_text:'Word'}]};
 let bonuses:any[]=[{...defaults,...plan.bonuses[0].fields,bonus_id:10,answers:[{answer_text:'001'}]}];
 const writes:any[]=[],checkpoints:any[]=[],reads:string[]=[];let unknown=false;
 const host:ImportHost={read:async resource=>{reads.push(resource);return structuredClone(resource==='sectors'?sectors:resource==='bonuses'?{bonuses}:{version:'b'+bonuses.length,bonus_ids:bonuses.map(b=>b.bonus_id)});},resolve:async fields=>fields,checkpoint:async value=>{checkpoints.push(structuredClone(value));},progress(){},addAnswer:async(id,answer)=>{writes.push({answer});sectors.answers.push({sector_id:id,answer_text:answer});},create:async(resource,fields,version)=>{
  writes.push({resource,fields,version});if(unknown)throw new Error('unknown-after-dispatch');
  if(resource==='sectors'){sectors.sectors.push({sector_id:2,sector_name:fields.sector_name});sectors.answers.push(...(fields.new_answers??[]).map((answer_text:string)=>({sector_id:2,answer_text})));return {status:'applied',receipt:{created_sector_id:2}};}
  assert.equal(version,'b'+bonuses.length);const b={...fields,bonus_id:11,answers:fields.new_answers.map((answer_text:string)=>({answer_text}))};bonuses.push(b);return {status:'applied',receipt:b};
 }};
 return {host,writes,checkpoints,reads,bonuses,sectors,set unknown(value:boolean){unknown=value;}};
}
test('whole plan is resolved before writes; exact existing objects are skipped and final collections reread',async()=>{
 const f=fixture();const result=await applyLevelImport(plan,f.host);assert.equal(result.status,'verified');assert.equal(f.writes.length,1);assert.equal(f.writes[0].fields.new_answers[0],'конь6');assert.equal(f.checkpoints.at(-1).status,'verified');assert.deepEqual(f.reads.slice(-2),['bonuses','sectors']);
 await applyLevelImport(plan,f.host,f.checkpoints.at(-1));assert.equal(f.writes.length,1,'restart is idempotent after a complete reread');
});
test('invalid last row and mismatched existing HTML stop before any write',async()=>{
 const f=fixture();await assert.rejects(applyLevelImport({...plan,bonuses:[...plan.bonuses,{sourceKey:'bad',fields:{bonus_name:'C1'}}]},f.host));assert.equal(f.writes.length,0);
 f.bonuses[0].help_text='foreign edit';await assert.rejects(applyLevelImport(plan,f.host),/differs/);assert.equal(f.writes.length,0);
});
test('uncertain dispatch is journaled once, never retried while absent, and reconciles only exact observed content',async()=>{
 const f=fixture();f.unknown=true;await assert.rejects(applyLevelImport(plan,f.host),/unknown/);assert.equal(f.writes.length,1);const journal=f.checkpoints.at(-1);assert.equal(journal.steps.at(-1).status,'unknown');
 await assert.rejects(applyLevelImport(plan,f.host,journal),/no automatic retry/);assert.equal(f.writes.length,1);
 f.bonuses.push({...defaults,...plan.bonuses[1].fields,bonus_id:11,answers:[{answer_text:'конь6'}]});const result=await applyLevelImport(plan,f.host,journal);assert.equal(result.status,'verified');assert.equal(f.writes.length,1);
});
test('sector alternatives are added serially to the same sector without rewriting existing answers',async()=>{
 const f=fixture();f.sectors.answers.pop();await applyLevelImport(plan,f.host);assert.deepEqual(f.writes[0],{answer:'Word'});assert.equal(f.sectors.sectors.length,1);
});
test('changed journal and extra remote objects are rejected; duplicate bonus/sector names, stacked answers and >200 bonuses verify in batches',async()=>{
 for(const kind of ['journal','extra']){const f=fixture();let input:any=plan,previous;
  if(kind==='journal')previous={planIdentity:'foreign'};
  if(kind==='extra')f.bonuses.push({bonus_name:'Foreign',bonus_id:99,answers:[{answer_text:'x'}]});
  await assert.rejects(applyLevelImport(input,f.host,previous));assert.equal(f.writes.length,0);
 }
 // Stacked bonuses with identical name/text/answer and different expiration timers + duplicate sector names
 const stacked={...plan,batchSize:50,sectors:[{name:'слово',answers:['жиголо']},{name:'слово',answers:['узелок']}],bonuses:[
  {sourceKey:'b1',fields:{bonus_name:'Быстрый',help_text:'H',new_answers:['КОД1'],relative_enabled:true,relative_seconds:300}},
  {sourceKey:'b2',fields:{bonus_name:'Быстрый',help_text:'H',new_answers:['КОД1']}},
 ]};
 const f2=fixture();f2.sectors.sectors.length=0;f2.sectors.answers.length=0;f2.bonuses.length=0;
 let nextBonusId=100,nextSectorId=10;
 f2.host.create=async(resource,fields)=>{
  f2.writes.push({resource,fields});
  if(resource==='sectors'){const sid=nextSectorId++;f2.sectors.sectors.push({sector_id:sid,sector_name:fields.sector_name});f2.sectors.answers.push(...fields.new_answers.map((answer_text:string)=>({sector_id:sid,answer_text})));return {status:'applied',receipt:{created_sector_id:sid}};}
  const b={...fields,bonus_id:nextBonusId++,answers:fields.new_answers.map((answer_text:string)=>({answer_text}))};f2.bonuses.push(b);return {status:'applied',receipt:b};
 };
 const res=await applyLevelImport(stacked,f2.host);
 assert.equal(res.status,'verified');assert.equal(res.sectors,2);assert.equal(res.bonuses,2);
 // >200 bonuses (210) processed in batches of 50 with intermediate batch verification reads
 const big={...plan,batchSize:50,sectors:[],bonuses:Array.from({length:210},(_,i)=>({sourceKey:'p'+i,fields:{bonus_name:'Штраф 10 секунд',help_text:'',reward_seconds:10,is_negative:true,new_answers:['штраф'+i]}}))};
 const f3=fixture();f3.sectors.sectors.length=0;f3.sectors.answers.length=0;f3.bonuses.length=0;
 let bid=1000;
 f3.host.create=async(_resource,fields)=>{const b={...fields,bonus_id:bid++,answers:fields.new_answers.map((answer_text:string)=>({answer_text}))};f3.bonuses.push(b);return {status:'applied',receipt:b};};
 const bigRes=await applyLevelImport(big,f3.host);
 assert.equal(bigRes.status,'verified');assert.equal(bigRes.bonuses,210);
 // O(N): only initial + final full 'bonuses' read (2), intermediate batches verify via lightweight 'bonus-create'
 assert.equal(f3.reads.filter(r=>r==='bonuses').length,2);
 assert.ok(f3.reads.filter(r=>r==='bonus-create').length>=215);
});

test('new sector includes answers in its creation with no alias calls',async()=>{const f=fixture();f.sectors.sectors.length=0;f.sectors.answers.length=0;await applyLevelImport(plan,f.host);assert.deepEqual(f.writes[0].fields,{sector_name:'Answer',new_answers:['001','Word']});assert.equal(f.writes.filter(row=>'answer'in row).length,0);});

test('empty sector and bonus names work; duplicate answers inside a single sector, code-in-bonus-name and missing batch bonuses fail closed',async()=>{
 const dupSector={...plan,sectors:[{name:'',answers:['001','001']}],bonuses:[]};
 await assert.rejects(applyLevelImport(dupSector,fixture().host));
 const leakyBonus={...plan,sectors:[],bonuses:[{sourceKey:'l1',fields:{bonus_name:'Код МЕЧ104',help_text:'',new_answers:['МЕЧ104'],reward_seconds:10,is_negative:true}}]};
 await assert.rejects(applyLevelImport(leakyBonus,fixture().host),/must not appear/);
 const unnamed={...plan,sectors:[{name:'',answers:['0427','04 27','0 4 2 7']}],bonuses:[
  {sourceKey:'u1',fields:{bonus_name:'',help_text:'Фраза 1',new_answers:['к1'],reward_seconds:30,is_negative:false}},
  {sourceKey:'u2',fields:{bonus_name:'',help_text:'Фраза 2',new_answers:['к2'],reward_seconds:30,is_negative:false}},
 ]};
 const f=fixture();f.sectors.sectors.length=0;f.sectors.answers.length=0;f.bonuses.length=0;
 let bid=500,sid=50;
 f.host.create=async(resource,fields)=>{
  if(resource==='sectors'){const id=sid++;f.sectors.sectors.push({sector_id:id,sector_name:fields.sector_name});f.sectors.answers.push(...fields.new_answers.map((answer_text:string)=>({sector_id:id,answer_text})));return {status:'applied',receipt:{created_sector_id:id}};}
  const b={...fields,bonus_id:bid++,answers:fields.new_answers.map((answer_text:string)=>({answer_text}))};f.bonuses.push(b);return {status:'applied',receipt:b};
 };
 const res=await applyLevelImport(unnamed,f.host);
 assert.equal(res.status,'verified');assert.equal(res.sectors,1);assert.equal(res.bonuses,2);
 // Re-run is idempotent
 const res2=await applyLevelImport(unnamed,f.host);
 assert.equal(res2.status,'verified');assert.equal(f.bonuses.length,2);
 // Batch verification catches missing bonus
 const fDrop=fixture();fDrop.sectors.sectors.length=0;fDrop.sectors.answers.length=0;fDrop.bonuses.length=0;
 fDrop.host.create=async(_r,fields)=>({status:'applied',receipt:{...fields,bonus_id:777,answers:fields.new_answers.map((answer_text:string)=>({answer_text}))}});
 await assert.rejects(applyLevelImport({...unnamed,sectors:[],batchSize:1},fDrop.host),/Batch bonus verification failed/);
});
