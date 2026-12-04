import test from 'node:test';
import assert from 'node:assert/strict';
import {importPlanSchema,createLevelFromPlan,verifyImportPlan,planReference,reconcileImportPlan,inspectImportLevel,analyzeImportPlanWarnings} from '../src/import-plan.ts';
import {syntheticPlan as p,syntheticHost,memoryStore} from './import-plan-fixture.ts';
test('two named levels, first dialogue only and organizer styles are verified against full plan',async()=>{
 const f=syntheticHost(),s=memoryStore();assert.equal((await createLevelFromPlan(p,'brief',f.host,s,true)).status,'partial');
 assert.equal((await createLevelFromPlan(p,'dialog',f.host,s,true)).status,'complete');
 const n=f.calls.length;await createLevelFromPlan(p,'dialog',f.host,s,true);assert.equal(f.calls.length,n);
 assert.deepEqual(f.levels.map(l=>l.level_name),['Брифинг','Нейродиалог 1']);assert.ok(!JSON.stringify(f.levels).includes('Луна'));assert.equal(f.messages.length,1);
 f.levels[0]!.level_name='';f.levels[1]!.tasks[0]!.task_text=p.sources[0]!.text;f.messages.length=0;
 const report=await verifyImportPlan(p,f.host,(await s.load())!);assert.equal(report.status,'partial');assert.deepEqual(report.issues.map(i=>i.reason),['level-name-mismatch','task-content-or-recipient-mismatch','organizer-text-or-all-levels-mismatch']);
});
test('source classification rejects author instruction as task and missing references',()=>{
 const bad=structuredClone(p);bad.levels[1]!.task={text:p.sources[0]!.text,sourceKeys:['r0'],replaceNlToBr:false};assert.equal(importPlanSchema.safeParse(bad).success,false);
 bad.levels[1]!.task.sourceKeys=['missing'];assert.equal(importPlanSchema.safeParse(bad).success,false);
});
test('unknown creation or task write never retries; known created ID survives',async()=>{
 for(const fail of ['create','tasks']){const f=syntheticHost(),s=memoryStore();f.setFail(fail);const first=await createLevelFromPlan(p,'brief',f.host,s,true);assert.equal(first.status,'partial');const n=f.calls.length;f.setFail('');await createLevelFromPlan(p,'brief',f.host,s,true);assert.equal(f.calls.length,n);assert.equal(f.levels.length,1);if(fail==='tasks')assert.equal(first.levels.brief,100);}
});
test('unresolved requirements, wrong scope, order and confirmation stop creation',async()=>{
 const f=syntheticHost(),s=memoryStore();await assert.rejects(createLevelFromPlan({...p,unresolved:['Upload CSS unsupported']},'brief',f.host,s,true));
 await assert.rejects(createLevelFromPlan({...p,domain:'other.invalid'},'brief',f.host,s,true));await assert.rejects(createLevelFromPlan(p,'brief',f.host,s,false));
 assert.equal((await createLevelFromPlan(p,'dialog',f.host,s,true)).status,'partial');assert.equal(f.calls.length,0);
});
test('changed plans and post-write drift cannot claim complete',async()=>{
 const f=syntheticHost(),s=memoryStore();await createLevelFromPlan(p,'brief',f.host,s,true);
 await assert.rejects(createLevelFromPlan({...p,request:'different'},'brief',f.host,s,true));
 assert.notEqual(planReference({...p,request:'different'}),planReference(p));
});

test('a changed principal cannot resume or verify a stored plan',async()=>{
 const f=syntheticHost(),s=memoryStore();await createLevelFromPlan(p,'brief',f.host,s,true);const n=f.calls.length;
 f.host.identity=async()=> 'another-session';await assert.rejects(createLevelFromPlan(p,'dialog',f.host,s,true),/different host/);
 await assert.rejects(verifyImportPlan(p,f.host,(await s.load())!),/different host/);assert.equal(f.calls.length,n);
});
test('invalid settings are rejected before an executor can create a blank level',()=>{
 const bad=structuredClone(p);bad.levels[0]!.settings=[{resource:'completion',fields:{all_sectors:false}}];assert.equal(importPlanSchema.safeParse(bad).success,false);
});

test('lost task response is reconciled without replay and complete import resumes',async()=>{
 const f=syntheticHost(),s=memoryStore();f.failAfter('tasks');await createLevelFromPlan(p,'brief',f.host,s,true);
 assert.equal(f.levels[0]!.tasks.length,1);const n=f.calls.length;await createLevelFromPlan(p,'brief',f.host,s,true);assert.equal(f.calls.length,n);
 await reconcileImportPlan(p,f.host,s);await createLevelFromPlan(p,'brief',f.host,s,true);assert.equal(f.calls.length,n);
 assert.equal((await createLevelFromPlan(p,'dialog',f.host,s,true)).status,'complete');
});
test('read failure before dispatch is retryable without poisoning the journal',async()=>{
 const f=syntheticHost(),s=memoryStore(),read=f.host.read;let once=true;f.host.read=async(...args)=>{if(args[2]==='tasks'&&once){once=false;throw Error('read unavailable');}return read(...args);};
 await createLevelFromPlan(p,'brief',f.host,s,true);assert.ok(!Object.values((await s.load())!.steps).some(v=>v.status==='unknown'));
 await createLevelFromPlan(p,'brief',f.host,s,true);assert.equal(f.levels[0]!.tasks.length,1);
});
test('existing ID preserves unrelated tasks; rejects stale snapshots; replaces explicit task only',async()=>{
 const f=syntheticHost(),s=memoryStore();await f.host.create(42);f.levels[0]!.tasks.push({task_id:7,task_text:'old',replace_nl_to_br:false,for_member_id:0},{task_id:8,task_text:'keep',replace_nl_to_br:false,for_member_id:0});
 const snapshot=await inspectImportLevel(f.host,42,100),plan=structuredClone(p);plan.levels[0]!.targetLevelId=100;plan.levels[0]!.expectedResources=snapshot.expectedResources;plan.levels[0]!.task.targetTaskId=7;
 f.levels[0]!.level_name='external edit';assert.equal((await createLevelFromPlan(plan,'brief',f.host,s,true)).error?.code,'content-conflict');assert.equal(f.levels[0]!.tasks[0]!.task_text,'old');
 f.levels[0]!.level_name='';await createLevelFromPlan(plan,'brief',f.host,s,true);assert.equal(f.levels.length,1);assert.equal(f.levels[0]!.tasks[1]!.task_text,'keep');assert.equal(f.levels[0]!.tasks[0]!.task_text,p.levels[0]!.task.text);
});
test('asset loss reconciles; sectors exact answers, bonuses, hints and multiple tasks verify',async()=>{
 const f=syntheticHost(),s=memoryStore(),plan=structuredClone(p);plan.assets=[{key:'css',filename:'dialog.css',mime:'text/css',encoding:'utf8',content:'.neuro{color:blue}',sourceKeys:['r0']}];plan.organizer!.text='<link rel="stylesheet" href="{{asset:css}}">';
 const l=plan.levels[0]!;l.additionalTasks=[{text:'extra',sourceKeys:['r1'],replaceNlToBr:false,forMemberId:0}];l.sectors=[{key:'s',name:'Старт',answers:['001','Конь6']}];l.bonuses=[{key:'b',name:'Бонус 1',text:'Текст',help:'Помощь',answers:['ЗВЕЗДА42'],rewardSeconds:60,isNegative:false}];l.hints=[{key:'h',text:'Посмотри вверх',timeout:30,isPenalty:false}];
 f.failAfter('asset');await createLevelFromPlan(plan,'brief',f.host,s,true);assert.equal(f.levels.length,0);await reconcileImportPlan(plan,f.host,s);await createLevelFromPlan(plan,'brief',f.host,s,true);assert.equal((await createLevelFromPlan(plan,'dialog',f.host,s,true)).status,'complete');assert.equal(f.calls.filter(c=>c==='asset').length,1);assert.deepEqual(f.levels[0]!.answers.map(a=>a.answer_text),['001','Конь6']);
 f.levels[0]!.helps[0]!.timeout=99;assert.equal((await verifyImportPlan(plan,f.host,(await s.load())!)).status,'partial');
});
test('lost anonymous creation is not silently attributed to another author level',async()=>{
 const f=syntheticHost(),s=memoryStore();f.setFail('create');await createLevelFromPlan(p,'brief',f.host,s,true);f.setFail('');const result=await reconcileImportPlan(p,f.host,s);assert.equal(result.resolutions[0]!.status,'unknown');assert.match(result.resolutions[0]!.reason!,/attribution/);await createLevelFromPlan(p,'brief',f.host,s,true);assert.equal(f.levels.length,1);
});

test('author-confirmed unique empty created ID can recover an anonymous create',async()=>{const f=syntheticHost(),s=memoryStore();f.setFail('create');await createLevelFromPlan(p,'brief',f.host,s,true);f.setFail('');const r=await reconcileImportPlan(p,f.host,s,{levelKey:'brief',levelId:100,authorConfirmation:'Synthetic author verified ID 100'});assert.equal(r.resolutions[0]!.status,'applied');await createLevelFromPlan(p,'brief',f.host,s,true);assert.equal(f.levels.length,1);assert.equal(f.levels[0]!.level_name,'Брифинг');});
test('scoped message stays on its planned level',async()=>{const f=syntheticHost(),s=memoryStore(),plan=structuredClone(p);plan.levels[0]!.messages=[{key:'notice',text:'Only briefing'}];await createLevelFromPlan(plan,'brief',f.host,s,true);assert.equal((await createLevelFromPlan(plan,'dialog',f.host,s,true)).status,'complete');assert.deepEqual(f.messages.find(m=>m.message_text==='Only briefing')!.level_ids,[100]);});

test('host pre-dispatch rejection remains retryable, unlike an unknown transport outcome',async()=>{const f=syntheticHost(),s=memoryStore(),write=f.host.write;let once=true;f.host.write=async(...args)=>{if(once){once=false;throw Object.assign(Error('host unavailable before dispatch'),{dispatchState:'not-dispatched'});}return write(...args);};await createLevelFromPlan(p,'brief',f.host,s,true);assert.equal((await s.load())!.steps['brief:meta']!.status,'rejected');await createLevelFromPlan(p,'brief',f.host,s,true);assert.equal(f.levels[0]!.level_name,'Брифинг');});

test('answers beyond native ten-slot creation recover individually without duplicates',async()=>{const f=syntheticHost(),s=memoryStore(),plan=structuredClone(p);plan.levels[0]!.sectors=[{key:'codes',name:'Codes',answers:Array.from({length:12},(_,i)=>'00'+i)}];f.failAfter('answer');await createLevelFromPlan(plan,'brief',f.host,s,true);assert.equal(f.levels[0]!.answers.length,11);await reconcileImportPlan(plan,f.host,s);await createLevelFromPlan(plan,'brief',f.host,s,true);assert.equal(f.levels[0]!.answers.length,12);assert.equal((await createLevelFromPlan(plan,'dialog',f.host,s,true)).status,'complete');});

test('anti-spoiler guard rejects bonus code in name/text; duplicate names, stacked timed bonuses, JS assets and scoped organizer work',async()=>{
 const leaky=structuredClone(p);
 leaky.levels[0]!.bonuses=[{key:'b1',name:'МЕЧ104',text:'',help:'',answers:['МЕЧ104'],rewardSeconds:30,isNegative:true}];
 assert.equal(importPlanSchema.safeParse(leaky).success,false);
 const leakyText=structuredClone(p);
 leakyText.levels[0]!.bonuses=[{key:'b1',name:'Бонус 1',text:'Введите код МЕЧ104',help:'Фраза',answers:['МЕЧ104'],rewardSeconds:0,isNegative:false}];
 assert.equal(importPlanSchema.safeParse(leakyText).success,false);
 // Token boundary: "кот" inside "котёнок" must NOT false-positive, while "ежик" matches "ёжик"
 const nonFalsePos=structuredClone(p);
 nonFalsePos.levels[0]!.bonuses=[{key:'b1',name:'Котёнок',text:'',help:'Фраза',answers:['кот'],rewardSeconds:0,isNegative:false}];
 assert.equal(importPlanSchema.safeParse(nonFalsePos).success,true);
 const yoLeaky=structuredClone(p);
 yoLeaky.levels[0]!.bonuses=[{key:'b1',name:'Найди ёжик',text:'',help:'Фраза',answers:['ежик'],rewardSeconds:0,isNegative:false}];
 assert.equal(importPlanSchema.safeParse(yoLeaky).success,false);
 // Unapproved JS asset rejected
 const unapprovedJs=structuredClone(p);
 unapprovedJs.assets=[{key:'coords',filename:'coords.js',mime:'application/javascript',encoding:'utf8',content:'console.log(1);',sourceKeys:['r0']}];
 assert.equal(importPlanSchema.safeParse(unapprovedJs).success,false);

 const valid=structuredClone(p);
 valid.assets=[{key:'coords',filename:'coords.js',mime:'application/javascript',encoding:'utf8',content:'console.log(1);',sourceKeys:['r0'],authorApprovedScript:true}];
 valid.organizer={sourceKeys:['r0'],text:'<script src="{{asset:coords}}"></script>',allLevels:false,levelKeys:['dialog'],replaceNlToBr:false};
 valid.levels[0]!.sectors=[{key:'s1',name:'слово',answers:['жиголо']},{key:'s2',name:'слово',answers:['узелок']}];
 valid.levels[0]!.bonuses=[
  {key:'b1',name:'Награда',text:'',help:'Молодцы',answers:['ЗВЕЗДА42'],rewardSeconds:60,isNegative:false,relativeEnabled:true,relativeSeconds:300},
  {key:'b2',name:'Награда',text:'',help:'Молодцы',answers:['ЗВЕЗДА42'],rewardSeconds:60,isNegative:false},
 ];
 valid.levels[0]!.hints=[{key:'h1',text:'Б1 — окно<br>Б2 — стена',timeout:900,isPenalty:false}];
 assert.equal(importPlanSchema.safeParse(valid).success,true);

 const analysis=analyzeImportPlanWarnings(valid);
 assert.ok(analysis.warnings.some(w=>w.code==='shared-bonus-answer'));
 assert.ok(analysis.warnings.some(w=>w.code==='duplicate-sector-name'));
 assert.ok(analysis.warnings.some(w=>w.code==='duplicate-bonus-name'));
 assert.ok(analysis.durationSummary.some(d=>d.relativeLimit==='0ч 5м 0с (300с)'));

 const f=syntheticHost(),s=memoryStore();
 await createLevelFromPlan(valid,'brief',f.host,s,true);
 const final=await createLevelFromPlan(valid,'dialog',f.host,s,true);
 assert.equal(final.status,'complete');
 assert.equal(f.levels[0]!.sectors.length,2);
 assert.equal(f.levels[0]!.bonuses.length,2);
 assert.equal(f.levels[0]!.bonuses[0]!.relative_seconds,300);
 assert.equal(f.messages[0]!.all_levels,false);
 assert.deepEqual(f.messages[0]!.level_ids,[101]);
 // Verify catches wrong replace_nl_to_br and duplicate organizer
 f.messages[0]!.replace_nl_to_br=true;
 const badOrg=await verifyImportPlan(valid,f.host,(await s.load())!);
 assert.equal(badOrg.status,'partial');
 assert.ok(badOrg.issues.some(i=>i.reason==='organizer-text-or-all-levels-mismatch'));
 f.messages[0]!.replace_nl_to_br=false;
 f.messages.push(structuredClone(f.messages[0]!));
 const dupOrg=await verifyImportPlan(valid,f.host,(await s.load())!);
 assert.ok(dupOrg.issues.some(i=>i.reason==='organizer-duplicate-detected'));
});

test('analyzeImportPlanWarnings catches hint leaked in task and code leaked in hint',()=>{
 const warnPlan=structuredClone(p);
 const hintText='Используйте шифр Т9 для расшифровки всех цифр с конечек на локации';
 warnPlan.levels[0]!.task.text='Задание. '+hintText;
 warnPlan.levels[0]!.sectors=[{key:'s1',name:'Ответ',answers:['ТЕНЬ12']}];
 warnPlan.levels[0]!.hints=[
  {key:'h1',text:hintText,timeout:900,isPenalty:false},
  {key:'h2',text:'Б9 ТЕНЬ12 — справа от входа',timeout:1800,isPenalty:false},
 ];
 const {warnings}=analyzeImportPlanWarnings(warnPlan);
 assert.ok(warnings.some(w=>w.code==='hint-duplicated-in-task'));
 assert.ok(warnings.some(w=>w.code==='code-in-hint'));
});

test('O(N) 250 bonuses via bonus-create, unnamed bonuses/sector idempotency, and batch failure detection',async()=>{
 const big=structuredClone(p);
 big.bonusBatchSize=50;
 big.levels[0]!.sectors=[{key:'only',name:'',answers:['0427','04 27','0 4 2 7']}];
 big.levels[0]!.bonuses=Array.from({length:250},(_,i)=>({key:'b'+i,name:'',text:'',help:'Фраза '+i,answers:['метка'+i],rewardSeconds:30,isNegative:false}));
 assert.equal(importPlanSchema.safeParse(big).success,true);
 // Whitespace-only names rejected
 const ws=structuredClone(big);ws.levels[0]!.sectors=[{key:'only',name:'   ',answers:['0427']}];
 assert.equal(importPlanSchema.safeParse(ws).success,false);

 const f=syntheticHost(),s=memoryStore();
 await createLevelFromPlan(big,'brief',f.host,s,true);
 assert.equal(f.levels[0]!.bonuses.length,250);
 // O(N): full 'bonuses' read happened ONLY once (in verifyImportPlan), never per bonus!
 assert.equal(f.reads.filter(r=>r==='bonuses').length,1);
 assert.ok(f.calls.filter(c=>c==='bonus-create').length===250);
 // Re-running is idempotent without creating duplicates
 const beforeWrites=f.calls.length;
 await createLevelFromPlan(big,'brief',f.host,s,true);
 assert.equal(f.calls.length,beforeWrites);
 assert.equal(f.levels[0]!.bonuses.length,250);
 // Extra unexpected remote bonus caught by verifyImportPlan (exact set equality)
 f.levels[0]!.bonuses.push({bonus_id:99999,bonus_name:'Лишний',bonus_text:'',help_text:'',reward_seconds:10,is_negative:false,all_levels:false,level_ids:[100],answers:[{answer_id:99998,answer_text:'extra'}]});
 const extraReport=await verifyImportPlan(big,f.host,(await s.load())!);
 assert.ok(extraReport.issues.some(i=>i.reason==='extra-bonuses-detected'));
});

test('two identical unnamed sectors with >10 answers and 3-state reconcile (target-applied, unchanged, external-drift)',async()=>{
 const plan=structuredClone(p);
 const a1=Array.from({length:12},(_,i)=>'A'+i);
 plan.levels[0]!.sectors=[{key:'s1',name:'',answers:a1},{key:'s2',name:'',answers:a1}];
 const f=syntheticHost(),s=memoryStore();
 await createLevelFromPlan(plan,'brief',f.host,s,true);
 assert.equal(f.levels[0]!.sectors.length,2);
 assert.equal(f.levels[0]!.answers.length,24);

 // 3-state reconcile on uncertain bonus write: unchanged -> resumable with resumeUnchanged; external-drift -> blocked
 const rPlan=structuredClone(p);
 rPlan.levels[0]!.bonuses=[{key:'b1',name:'',text:'',help:'H1',answers:['КОД1'],rewardSeconds:30,isNegative:true}];
 const f2=syntheticHost(),s2=memoryStore();
 f2.setFail('bonus-create');
 await createLevelFromPlan(rPlan,'brief',f2.host,s2,true);
 f2.setFail('');
 const recUnchanged=await reconcileImportPlan(rPlan,f2.host,s2);
 assert.equal(recUnchanged.resolutions[0]!.observedState,'unchanged-before-state');
 assert.equal(recUnchanged.resolutions[0]!.status,'unknown');
 // Confirming unchanged state allows resuming cleanly
 const recResume=await reconcileImportPlan(rPlan,f2.host,s2,undefined,{resumeUnchanged:true});
 assert.equal(recResume.resolutions[0]!.status,'rejected');
 await createLevelFromPlan(rPlan,'brief',f2.host,s2,true);
 assert.equal(f2.levels[0]!.bonuses.length,1);

 // External drift during uncertain write stays blocked for author review
 const f3=syntheticHost(),s3=memoryStore();
 f3.setFail('tasks');
 await createLevelFromPlan(p,'brief',f3.host,s3,true);
 f3.setFail('');
 f3.levels[0]!.tasks.push({task_id:555,task_text:'Авторская правка',replace_nl_to_br:false,for_member_id:0});
 const recDrift=await reconcileImportPlan(p,f3.host,s3);
 assert.equal(recDrift.resolutions[0]!.observedState,'external-drift');
 assert.equal(recDrift.resolutions[0]!.status,'unknown');
});

test('H1/H2/M2/L5 regressions: targetLevelId resume after partial bonuses, 2nd large sector answer reconcile, HV auto-resume, multi-level organizer',async()=>{
 // H1: resume existing targetLevelId after partial bonus creation without false content-conflict
 const f1=syntheticHost(),s1=memoryStore();
 await f1.host.create(42);
 const snap=await inspectImportLevel(f1.host,42,100);
 const existingPlan=structuredClone(p);
 existingPlan.levels[0]!.targetLevelId=100;
 existingPlan.levels[0]!.expectedResources=snap.expectedResources;
 existingPlan.levels[0]!.bonuses=[
  {key:'b1',name:'',text:'',help:'H1',answers:['КОД1'],rewardSeconds:30,isNegative:false},
  {key:'b2',name:'',text:'',help:'H2',answers:['КОД2'],rewardSeconds:30,isNegative:false},
 ];
 const origWrite=f1.host.write;
 let bonusWriteCount=0;
 f1.host.write=async(g,lid,r,fields,v)=>{
  if(r==='bonus-create'&&++bonusWriteCount===2)throw Object.assign(new Error('pre-dispatch block'),{dispatchState:'not-dispatched'});
  return origWrite(g,lid,r,fields,v);
 };
 const partial=await createLevelFromPlan(existingPlan,'brief',f1.host,s1,true);
 assert.equal(partial.status,'partial');assert.equal(f1.levels[0]!.bonuses.length,1);
 const resumed=await createLevelFromPlan(existingPlan,'brief',f1.host,s1,true);
 assert.equal(resumed.error,undefined);assert.equal(f1.levels[0]!.bonuses.length,2);

 // H2: lost answer append on 2nd identical unnamed >10-answer sector reconciles as target-applied (not external-drift)
 const f2=syntheticHost(),s2=memoryStore();
 const bigSectors=structuredClone(p);
 const a12=Array.from({length:12},(_,i)=>'A'+i);
 bigSectors.levels[0]!.sectors=[{key:'s1',name:'',answers:a12},{key:'s2',name:'',answers:a12}];
 const origAnswer=f2.host.answer!;
 let answerCalls=0;
 f2.host.answer=async(g,lid,sid,ans)=>{
  answerCalls++;
  await origAnswer(g,lid,sid,ans);
  if(answerCalls===3)throw new Error('lost answer response on 2nd sector');
 };
 await createLevelFromPlan(bigSectors,'brief',f2.host,s2,true);
 const rec2=await reconcileImportPlan(bigSectors,f2.host,s2);
 assert.equal(rec2.resolutions[0]!.observedState,'target-applied');
 assert.equal(rec2.resolutions[0]!.status,'applied');
 await createLevelFromPlan(bigSectors,'brief',f2.host,s2,true);
 assert.equal(f2.levels[0]!.answers.length,24);

 // M2: human-verification-required on bonus write records errorCode and auto-resumes when reconcile sees unchanged-before-state
 const f3=syntheticHost(),s3=memoryStore();
 const hvPlan=structuredClone(p);
 hvPlan.levels[0]!.bonuses=[{key:'b1',name:'',text:'',help:'H',answers:['HV1'],rewardSeconds:10,isNegative:true}];
 const origWrite3=f3.host.write;
 let hvOnce=true;
 f3.host.write=async(g,lid,r,fields,v)=>{
  if(r==='bonus-create'&&hvOnce){hvOnce=false;throw Object.assign(new Error('NotHumanRequest'),{code:'human-verification-required'});}
  return origWrite3(g,lid,r,fields,v);
 };
 await createLevelFromPlan(hvPlan,'brief',f3.host,s3,true);
 assert.equal((await s3.load())!.steps['brief:bonus-b1']!.errorCode,'human-verification-required');
 const recHv=await reconcileImportPlan(hvPlan,f3.host,s3);
 assert.equal(recHv.resolutions[0]!.observedState,'unchanged-before-state');
 assert.equal(recHv.resolutions[0]!.status,'rejected');
 await createLevelFromPlan(hvPlan,'brief',f3.host,s3,true);
 assert.equal(f3.levels[0]!.bonuses.length,1);

 // Low #1: HV during readback after uncertain POST (dispatchUncertain:true) does NOT auto-resume without explicit resumeUnchanged:true
 const f3b=syntheticHost(),s3b=memoryStore();
 const origWrite3b=f3b.host.write;
 let hvUncertainOnce=true;
 f3b.host.write=async(g,lid,r,fields,v)=>{
  if(r==='bonus-create'&&hvUncertainOnce){hvUncertainOnce=false;throw Object.assign(new Error('HV on readback after timeout'),{code:'human-verification-required',dispatchUncertain:true});}
  return origWrite3b(g,lid,r,fields,v);
 };
 await createLevelFromPlan(hvPlan,'brief',f3b.host,s3b,true);
 assert.equal((await s3b.load())!.steps['brief:bonus-b1']!.dispatchUncertain,true);
 const recNoAuto=await reconcileImportPlan(hvPlan,f3b.host,s3b);
 assert.equal(recNoAuto.resolutions[0]!.observedState,'unchanged-before-state');
 assert.equal(recNoAuto.resolutions[0]!.status,'unknown');
 const recExplicit=await reconcileImportPlan(hvPlan,f3b.host,s3b,undefined,{resumeUnchanged:true});
 assert.equal(recExplicit.resolutions[0]!.status,'rejected');

 // Low #3: external bonus added by author on targetLevelId between runs is caught via bonusBaseIds
 const f1b=syntheticHost(),s1b=memoryStore();
 await f1b.host.create(42);
 const snap1b=await inspectImportLevel(f1b.host,42,100);
 const existingPlan1b=structuredClone(existingPlan);
 existingPlan1b.levels[0]!.expectedResources=snap1b.expectedResources;
 const origWrite1b=f1b.host.write;
 let b1bCount=0;
 f1b.host.write=async(g,lid,r,fields,v)=>{
  if(r==='bonus-create'&&++b1bCount===2)throw Object.assign(new Error('pre-dispatch block'),{dispatchState:'not-dispatched'});
  return origWrite1b(g,lid,r,fields,v);
 };
 await createLevelFromPlan(existingPlan1b,'brief',f1b.host,s1b,true);
 f1b.levels[0]!.bonuses.push({bonus_id:77777,bonus_name:'Авторский',bonus_text:'',help_text:'',reward_seconds:5,is_negative:false,all_levels:false,level_ids:[100],answers:[{answer_id:77778,answer_text:'ext'}]});
 const extRes=await createLevelFromPlan(existingPlan1b,'brief',f1b.host,s1b,true);
 assert.equal(extRes.error?.code,'content-conflict');

 // L5/L8: multi-level scoped organizer (>1 levelKeys) + duplicate levelKeys rejected
 const dupOrg=structuredClone(p);
 dupOrg.organizer={sourceKeys:['r0'],text:'<style>.x{}</style>',allLevels:false,levelKeys:['brief','brief']};
 assert.equal(importPlanSchema.safeParse(dupOrg).success,false);
 const multiOrg=structuredClone(p);
 multiOrg.organizer={sourceKeys:['r0'],text:'<style>.x{}</style>',allLevels:false,levelKeys:['brief','dialog'],replaceNlToBr:false};
 assert.equal(importPlanSchema.safeParse(multiOrg).success,true);
 const f4=syntheticHost(),s4=memoryStore();
 await createLevelFromPlan(multiOrg,'brief',f4.host,s4,true);
 const done4=await createLevelFromPlan(multiOrg,'dialog',f4.host,s4,true);
 assert.equal(done4.status,'complete');
 assert.deepEqual(f4.messages[0]!.level_ids,[100,101]);
});

test('generic numbered/placeholder bonus names emit soft generic-bonus-name warning while meaningful and empty names do not',()=>{
 const plan=structuredClone(p);
 plan.levels[0]!.bonuses=[
  {key:'g1',name:'1. бонус',text:'',help:'H1',answers:['G1'],rewardSeconds:60,isNegative:false},
  {key:'g2',name:'Бонус 2',text:'',help:'H2',answers:['G2'],rewardSeconds:60,isNegative:false},
  {key:'g3',name:'Бонус №3',text:'',help:'H3',answers:['G3'],rewardSeconds:60,isNegative:false},
  {key:'g4',name:'Bonus #4',text:'',help:'H4',answers:['G4'],rewardSeconds:60,isNegative:false},
  {key:'ok1',name:'',text:'',help:'H5',answers:['OK1'],rewardSeconds:60,isNegative:false},
  {key:'ok2',name:'3 этаж',text:'',help:'H6',answers:['OK2'],rewardSeconds:60,isNegative:false},
  {key:'ok3',name:'Бонус 3 этаж',text:'',help:'H7',answers:['OK3'],rewardSeconds:60,isNegative:false},
  {key:'ok4',name:'Штраф 10 секунд',text:'',help:'',answers:['OK4'],rewardSeconds:10,isNegative:true},
 ];
 assert.equal(importPlanSchema.safeParse(plan).success,true);
 const {warnings}=analyzeImportPlanWarnings(plan);
 const generic=warnings.filter(w=>w.code==='generic-bonus-name').map(w=>w.entityKey);
 assert.deepEqual(generic,['g1','g2','g3','g4']);
});
