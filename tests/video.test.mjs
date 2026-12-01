// Copyright © 2026 Vant <sl_kevln@163.com>
import {listenForFetch} from './video-http-helper.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath,symlink,rmdir,unlink,readdir,link,stat} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join,dirname,delimiter,isAbsolute,relative,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createVideoChannel,isVideoUploadBase64,assertVideoRuntime,LocalVideoRuntime,projectPath,
  configuredVideoModels,migrateVideoSettings,validateVideoSettings} from '../lib/video.mjs';
import sharp from 'sharp';
import {execute as runProcess} from '../lib/video/process.mjs';
const ffmpeg=process.env.VANT_FFMPEG||(process.env.PATH||'').split(delimiter).map(path=>join(path,process.platform==='win32'?'ffmpeg.exe':'ffmpeg')).find(existsSync)||'';
const videoSupported=(()=>{try{assertVideoRuntime();return true;}catch{return false;}})();
const {DatabaseSync}=videoSupported?await import('node:sqlite'):{};
const requiresMedia=!videoSupported?'Video requires Node.js 22.13 or newer':!existsSync(ffmpeg);
async function safeRemove(path){const canonical=await realpath(path),base=await realpath(tmpdir()),delta=relative(base,canonical);assert.ok(isAbsolute(canonical)&&delta&&!delta.startsWith('..')&&!isAbsolute(delta));await rm(canonical,{recursive:true,force:true,maxRetries:5,retryDelay:25});}
const model={id:'fixture',name:'Local protocol fixture',adapter:'comfyui',fields:{duration:{label:'Duration',type:'number',default:1,minimum:0.125,maximum:2},fps:{label:'FPS',type:'integer',default:8,minimum:1,maximum:30},width:{label:'Width',type:'integer',default:64,minimum:16,maximum:512},height:{label:'Height',type:'integer',default:64,minimum:16,maximum:512}},modes:{text:{first:false,last:false,middle:false,references:false,template:'fixture'},boundary:{first:true,last:true,middle:false,references:false,template:'fixture'}},frames:{multiple:1,offset:1,maximum:128},maximumPixels:512*512};
const template={graph:{'1':{class_type:'Sink',inputs:{prompt:'$prompt',frames:'$frames',width:'$width',height:'$height',first:'$first',last:'$last'}}},requiredModels:[]};
let movie;
async function fixture(t){const root=await mkdtemp(join(tmpdir(),'dsh-video-'));t.after(()=>safeRemove(root));await mkdir(join(root,'.vant/config'),{recursive:true});if(!movie){const path=join(root,'fixture.mp4');await runProcess(ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=64x64:r=8:d=2','-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-y',path],{cwd:root});movie=await readFile(path)}
 const calls=[],runs=new Map();let submissions=0,loseReceipt=false,viewBytes=movie;const server=createServer(async(req,res)=>{const u=new URL(req.url,'http://local');let body='';for await(const part of req)body+=part;calls.push({method:req.method,path:u.pathname,body});const json=value=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value))};if(u.pathname==='/system_stats')return json({system:{},devices:[]});if(u.pathname==='/object_info')return json({Sink:{input:{required:{}}},LoadImage:{input:{required:{}}}});if(u.pathname==='/upload/image')return json({name:'fixture.png',subfolder:''});if(u.pathname==='/prompt'){const data=JSON.parse(body),id=`upstream-${++submissions}`;runs.set(id,{id,client:data.client_id,extra:data.extra_data,status:'pending',completed:false});return json(loseReceipt?{}:{prompt_id:id})}if(u.pathname==='/queue'&&req.method==='POST'){const request=JSON.parse(body);for(const id of request.delete||[])if(runs.get(id)?.status==='pending')runs.get(id).status='removed';return json({ok:true})}if(u.pathname==='/queue')return json({queue_running:[...runs.values()].filter(r=>r.status==='running').map(r=>[0,r.id,{},r.extra]),queue_pending:[...runs.values()].filter(r=>r.status==='pending').map(r=>[0,r.id,{},r.extra])});const entry=run=>({prompt:[0,run.id,{},run.extra],status:{completed:run.completed,status_str:run.completed?'success':'running'},outputs:run.completed?{'1':{videos:[{filename:'fixture.mp4',subfolder:'',type:'output'}]}}:{}});if(u.pathname==='/history')return json(Object.fromEntries([...runs].filter(([,r])=>r.status!=='removed').map(([id,r])=>[id,entry(r)])));if(u.pathname.startsWith('/history/')){const id=decodeURIComponent(u.pathname.split('/').at(-1)),run=runs.get(id);return json(run&&run.status!=='removed'?{[id]:entry(run)}:{})}if(u.pathname==='/view'){res.writeHead(200,{'content-type':'video/mp4'});res.end(viewBytes);return}res.writeHead(404);res.end();});await listenForFetch(server);t.after(()=>new Promise(resolve=>server.close(resolve)));const endpoint=`http://127.0.0.1:${server.address().port}/`,api=createVideoChannel({root,workspaceId:'fixture'});t.after(()=>api.dispose());await api.models.save({localEndpoint:endpoint,localInstallRoot:'',ffmpegPath:ffmpeg,models:[model],templates:{fixture:template}});return {root,api,calls,runs,endpoint,submissions:()=>submissions,view:value=>{viewBytes=value},loseReceipt:value=>{loseReceipt=value},complete:()=>{const run=[...runs.values()].at(-1);run.completed=true;run.status='done';return run.id}};
}
async function runAndAccept(f,task,opId,requestId){let op=task.operations.find(o=>o.id===opId);task=await f.api.execute('operation.run',{taskId:task.id,operationId:op.id,revision:op.revision,requestId});assert.equal(task.operations.find(o=>o.id===opId).runs.at(-1).status,'running');f.complete();task=await f.api.execute('operation.resume',{taskId:task.id,operationId:opId});op=task.operations.find(o=>o.id===opId);assert.equal(op.runs.at(-1).status,'succeeded');return f.api.execute('operation.accept',{taskId:task.id,operationId:opId,revision:op.revision,runId:op.runs.at(-1).id});}

test('video script plans, accepts real tail frames, composes and refines actual FFmpeg media',{skip:requiresMedia},async t=>{
 const f=await fixture(t);let task=await f.api.execute('task.create',{name:'Story'});const script={brief:'Two shots',modelId:model.id,mode:'text',parameters:{duration:1,fps:8,width:64,height:64},inputs:[],shots:[{id:'one',name:'One',prompt:'First shot',duration:1,newClip:false,inputs:[],transition:{type:'continue',duration:0,note:''}},{id:'two',name:'Two',prompt:'Second shot',duration:1,newClip:true,inputs:[],transition:{type:'cut',duration:0,note:''}}]};task=await f.api.execute('script.update',{taskId:task.id,revision:task.revision,script});const plan=await f.api.execute('script.plan',{taskId:task.id});assert.equal(plan.errors.length,0);assert.equal(plan.segments.length,2);assert.equal(f.submissions(),0);task=await f.api.execute('script.apply',{taskId:task.id,revision:task.revision});assert.equal(f.submissions(),0);task=await runAndAccept(f,task,task.plan.segments[0].operationId,'run-one');const second=task.operations.find(op=>op.id===task.plan.segments[1].operationId);assert.ok(second.dependency.assetId);assert.ok(second.config.inputs.some(i=>i.kind==='first'&&i.assetId===second.dependency.assetId));task=await runAndAccept(f,task,second.id,'run-two');task=await f.api.execute('film.compose',{taskId:task.id,revision:task.revision,requestId:'film-one'});const original=task.currentFilmId,film=task.films[0];assert.ok(Math.abs(film.duration-2)<0.2);const media=await f.api.media({kind:'film',taskId:task.id,filmId:film.id});assert.equal(media.type,'video/mp4');assert.ok(media.size>100);task=await f.api.execute('film.compose',{taskId:task.id,revision:task.revision,requestId:'film-one'});assert.equal(task.films.length,1);
 task=await f.api.execute('film.refine',{taskId:task.id,revision:task.revision,requestId:'refine-one',filmId:original,start:0.25,end:1.25,modelId:model.id,prompt:'Refine middle'});const refinement=task.refinements[0],refOp=task.operations.find(op=>op.id===refinement.operationIds[0]);assert.ok(refOp.config.inputs.some(i=>i.kind==='first'));assert.ok(refOp.config.inputs.some(i=>i.kind==='last'));task=await runAndAccept(f,task,refOp.id,'run-refine');task=await f.api.execute('film.preview',{taskId:task.id,revision:task.revision,requestId:'preview-one',refinementId:refinement.id});assert.equal(task.currentFilmId,original);const candidate=task.films.at(-1);assert.equal(candidate.parentId,original);task=await f.api.execute('film.adopt',{taskId:task.id,revision:task.revision,filmId:candidate.id});assert.equal(task.currentFilmId,candidate.id);task=await f.api.execute('film.undo',{taskId:task.id,revision:task.revision});assert.equal(task.currentFilmId,original);assert.equal(f.submissions(),3);
});


test('resume reconciles the original external ID after a lost receipt and never submits again',{skip:requiresMedia},async t=>{
 const f=await fixture(t);let task=await f.api.execute('task.create',{name:'Resume'});task=await f.api.execute('operation.create',{taskId:task.id,name:'Shot',modelId:model.id});let op=task.operations[0];task=await f.api.execute('operation.update',{taskId:task.id,operationId:op.id,revision:op.revision,config:{...op.config,prompt:'A shot'}});op=task.operations[0];f.loseReceipt(true);task=await f.api.execute('operation.run',{taskId:task.id,operationId:op.id,revision:op.revision,requestId:'stable-run'});assert.equal(task.operations[0].runs[0].status,'unknown');const original=[...f.runs.keys()][0];task=await f.api.execute('operation.run',{taskId:task.id,operationId:op.id,revision:0,requestId:'stable-run'});assert.equal(f.submissions(),1);task=await f.api.execute('operation.resume',{taskId:task.id,operationId:op.id});assert.equal(task.operations[0].runs[0].upstreamId,original);const settings=await f.api.models.get();await f.api.models.save({...settings,localEndpoint:'http://127.0.0.1:9/'});f.complete();task=await f.api.execute('operation.resume',{taskId:task.id,operationId:op.id});assert.equal(task.operations[0].runs[0].status,'succeeded');assert.equal(f.submissions(),1);assert.ok(f.calls.some(c=>c.path===`/history/${original}`));
});


test('queued cancellation addresses only the original upstream ID and does not interrupt shared running jobs',{skip:requiresMedia},async t=>{
 const f=await fixture(t);let task=await f.api.execute('task.create',{name:'Cancel'});task=await f.api.execute('operation.create',{taskId:task.id,name:'Shot',modelId:model.id});let op=task.operations[0];task=await f.api.execute('operation.update',{taskId:task.id,operationId:op.id,revision:op.revision,config:{...op.config,prompt:'A shot'}});op=task.operations[0];task=await f.api.execute('operation.run',{taskId:task.id,operationId:op.id,revision:op.revision,requestId:'queued-run'});op=task.operations[0];const run=op.runs[0];f.runs.get(run.upstreamId).status='running';await assert.rejects(f.api.execute('operation.cancel',{taskId:task.id,operationId:op.id,revision:op.revision,runId:run.id}),error=>error.code==='video-running-cancel-unavailable');f.runs.get(run.upstreamId).status='pending';task=await f.api.execute('operation.cancel',{taskId:task.id,operationId:op.id,revision:op.revision,runId:run.id});assert.equal(task.operations[0].runs[0].stopConfirmed,true);assert.equal(task.operations[0].runs[0].cancelled,true);assert.equal(f.submissions(),1);assert.ok(!f.calls.some(call=>call.path==='/interrupt'));assert.deepEqual(JSON.parse(f.calls.find(call=>call.method==='POST'&&call.path==='/queue').body),{delete:[run.upstreamId]});
});


test('runtime observations never start generation and invalid downloaded media stays tied to the original run',{skip:requiresMedia},async t=>{
 const f=await fixture(t),description=await f.api.execute('describe',{}),status=await f.api.execute('runtime.status',{});assert.ok(description.actions.includes('runtime.start'));assert.ok(description.settingsSchema.properties.localEndpoint);assert.ok((await f.api.execute('settings.presets.h3',{})).models.length);assert.equal(status.running,true);assert.equal(status.origin,'external');assert.equal(status.autoStart,false);await f.api.snapshot();await f.api.execute('script.plan',{taskId:(await f.api.execute('task.create',{name:'Observe'})).id});assert.equal(f.submissions(),0);await assert.rejects(f.api.execute('runtime.stop',{}),/不是此项目/);
 let task=await f.api.execute('task.create',{name:'Bad media'});task=await f.api.execute('operation.create',{taskId:task.id,name:'Shot',modelId:model.id});let op=task.operations[0];task=await f.api.execute('operation.update',{taskId:task.id,operationId:op.id,revision:op.revision,config:{...op.config,prompt:'A shot'}});op=task.operations[0];task=await f.api.execute('operation.run',{taskId:task.id,operationId:op.id,revision:op.revision,requestId:'bad-media'});const upstream=f.complete();f.view(Buffer.from('this is not an mp4 container'));await assert.rejects(f.api.execute('operation.resume',{taskId:task.id,operationId:op.id}),/有效视频容器/);task=await f.api.execute('task.read',{taskId:task.id});assert.equal(task.operations[0].runs[0].status,'unknown');assert.equal(task.operations[0].runs[0].upstreamId,upstream);assert.equal(f.submissions(),1);f.view(movie);task=await f.api.execute('operation.resume',{taskId:task.id,operationId:op.id});assert.equal(task.operations[0].runs[0].status,'succeeded');assert.equal(f.submissions(),1);
});


test('video domain uses the original SQLite resource identity and refuses concurrent legacy writers',{skip:requiresMedia},async t=>{
 const f=await fixture(t),resource=join(await realpath(f.root),'.vant/video'),canonical=process.platform==='win32'?resource.toLowerCase():resource,hash=createHash('sha256').update(canonical).digest('hex'),path=join(f.root,'.vant/state/locks',hash+'.sqlite');await mkdir(dirname(path),{recursive:true});const lease=new DatabaseSync(path);lease.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');try{await assert.rejects(f.api.execute('task.create',{name:'Blocked'}),error=>error.code==='video-resource-busy');}finally{lease.close()}assert.equal((await f.api.service.snapshot(f.api.workspace)).tasks.length,0);await f.api.execute('task.create',{name:'After release'});assert.equal((await f.api.service.snapshot(f.api.workspace)).tasks.length,1);
});

test('video channel keeps settings CAS atomic across independent channel instances',{skip:requiresMedia},async t=>{
 const f=await fixture(t),other=createVideoChannel({root:f.root});t.after(()=>other.dispose());
 const current=await f.api.execute('settings.get',{}),first={...current.settings,ffmpegPath:ffmpeg+'-first'},second={...current.settings,ffmpegPath:ffmpeg+'-other'};
 const results=await Promise.allSettled([f.api.execute('settings.save',{settings:first,expectedRevision:current.revision}),other.execute('settings.save',{settings:second,expectedRevision:current.revision})]);
 assert.equal(results.filter(value=>value.status==='fulfilled').length,1);assert.equal(results.find(value=>value.status==='rejected').reason.code,'video-settings-conflict');
 assert.equal((await f.api.execute('settings.get',{})).settings.ffmpegPath,results.find(value=>value.status==='fulfilled').value.settings.ffmpegPath);
});

test('a supplied global environment is frozen while the CLI default keeps its project settings contract',{skip:!videoSupported},async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'video-global-snapshot-')));t.after(()=>safeRemove(root));const legacy=createVideoChannel({root,fetcher:async()=>new Response('{}',{status:200})});t.after(()=>legacy.dispose());
 const initial=await legacy.execute('settings.get',{}),project=await legacy.execute('settings.save',{settings:{...initial.settings,ffmpegPath:'project-ffmpeg'},expectedRevision:initial.revision}),file=join(root,'.vant/config/video.json'),before=await readFile(file,'utf8');assert.equal(project.scope,'project');
 const snapshot={scope:'global',revision:'global-revision',settings:{...project.settings,ffmpegPath:'global-ffmpeg'}},shared=createVideoChannel({root,settingsSnapshot:snapshot,fetcher:async()=>new Response('{}',{status:200})});t.after(()=>shared.dispose());snapshot.settings.ffmpegPath='mutated-caller-value';
 const observed=await shared.execute('settings.get',{});assert.equal(observed.scope,'global');assert.equal(observed.revision,'global-revision');assert.equal(observed.settings.ffmpegPath,'global-ffmpeg');observed.settings.ffmpegPath='mutated-reader-value';assert.equal((await shared.models.get()).ffmpegPath,'global-ffmpeg');
 await assert.rejects(shared.execute('settings.save',{settings:project.settings,expectedRevision:'global-revision'}),error=>error.code==='video-global-settings-required');await assert.rejects(shared.models.save(project.settings),error=>error.code==='video-global-settings-required');assert.equal(await readFile(file,'utf8'),before);assert.equal((await legacy.execute('settings.get',{})).settings.ffmpegPath,'project-ffmpeg');
});

test('CLI reads legacy video connections without changing their CAS and only saves explicit supported modes',{skip:!videoSupported},async t=>{
 const root=await mkdtemp(join(tmpdir(),'video-mode-settings-'));t.after(()=>safeRemove(root));
 await mkdir(join(root,'.vant/config'),{recursive:true});
 const path=join(root,'.vant/config/video.json');
 const connection={id:'main',provider:'packyapi',baseUrl:'https://cf.api.fan',group:'video-sale',models:['MiniMax-H3']};
 const legacy={localEndpoint:'http://127.0.0.1:9/',connections:[connection]};
 const raw=JSON.stringify(legacy);await writeFile(path,raw);
 const cli=async (...args)=>runProcess(process.execPath,[fileURLToPath(new URL('../art-workshop.mjs',import.meta.url)),'video',...args],{cwd:root,allowFailure:true});
 const get=await cli('settings','get');assert.equal(get.code,0,get.stdout);
 const {settings,revision}=JSON.parse(get.stdout);
 const [original]=configuredVideoModels(settings);
 const expected=createHash('sha256').update(JSON.stringify(['main','packyapi','MiniMax-H3'])).digest('hex');
 assert.equal(original.id,'remote-'+expected);
 assert.deepEqual(settings.connections[0].models,[{id:'MiniMax-H3',modes:['text','boundary','reference']}]);
 assert.equal(Object.hasOwn(settings.connections[0],'group'),false);
 assert.equal(revision,createHash('sha256').update(raw).digest('hex'));
 assert.equal(await readFile(path,'utf8'),raw);
 assert.deepEqual(migrateVideoSettings(legacy),settings);
 assert.throws(()=>validateVideoSettings(legacy));
 for(const choices of [
   [{id:'MiniMax-H3',modes:[]}], [{id:'MiniMax-H3',modes:['text','text']}],
   [{id:'v6-max',modes:['reference']}], [{id:'v6',modes:['text']},{id:'v6',modes:['boundary']}]
 ]) assert.throws(()=>validateVideoSettings({...settings,connections:[{...settings.connections[0],models:choices}]}));
 settings.connections[0].models[0].modes=['boundary'];
 await writeFile(join(root,'input.json'),JSON.stringify({settings,expectedRevision:revision}));
 const save=await cli('settings','save','--input','input.json','--operation','save-modes');
 assert.equal(save.code,0,save.stdout);
 const written=JSON.parse(await readFile(path,'utf8'));
 assert.deepEqual(written.connections[0].models,[{id:'MiniMax-H3',modes:['boundary']}]);
 const [selected]=configuredVideoModels(written);
 assert.equal(selected.id,original.id);
 assert.deepEqual(Object.keys(selected.modes),['boundary']);
 assert.equal(selected.maximumReferences,0);
});

test('disabled generation modes are rejected while a legacy frozen run keeps its exact upstream identity',{skip:!videoSupported},async t=>{
 const root=await mkdtemp(join(tmpdir(),'video-mode-frozen-run-'));t.after(()=>safeRemove(root));
 const connection={id:'main',provider:'packyapi',baseUrl:'https://cf.api.fan',models:[{id:'MiniMax-H3',modes:['boundary']}]};
 const settings={connections:[connection],models:[]};
 const calls=[];
 const api=createVideoChannel({root,runtime:{status:async()=>({})},resolveVideoCredential:async binding=>{
   assert.equal(binding.id,'main');assert.equal(Object.hasOwn(binding,'group'),false);
   return 'test-secret';
 },fetcher:async (url,options)=>{
   calls.push([options.method,url.pathname]);
   return Response.json({task:{status:'queued'}});
 }});
 t.after(()=>api.dispose());
 await api.models.save(settings);
 const [selected]=await api.models.catalog();
 let task=await api.execute('task.create',{name:'Task'});
 task=await api.execute('operation.create',{taskId:task.id,modelId:selected.id});
 let [op]=task.operations;
 const input={taskId:task.id,operationId:op.id};
 task=await api.execute('operation.update',{...input,revision:op.revision,config:{...op.config,mode:'text',prompt:'A paper sail'}});
 [op]=task.operations;
 await assert.rejects(api.execute('operation.run',{...input,revision:op.revision,requestId:'blocked'}),/生成方式|工作方式/);
 assert.equal(calls.length,0);
 const legacySnapshot={scope:'global',revision:'frozen-global',settings:{connections:[{...connection,group:'video-sale',models:['MiniMax-H3']}]}};
 const historical=createVideoChannel({root,runtime:{status:async()=>({})},settingsSnapshot:legacySnapshot});
 t.after(()=>historical.dispose());
 const [original]=await historical.models.catalog();
 delete original.connection.models;
 original.connection.group='video-sale';
 const file=join(root,'.vant/video/project.json');
 const state=JSON.parse(await readFile(file,'utf8'));
 state.tasks[0].operations[0].runs.push({id:'original-run',requestId:'original-request',status:'running',
   endpoint:connection.baseUrl,config:op.config,model:original,upstreamId:'original-upstream'});
 const raw=JSON.stringify(state);await writeFile(file,raw);
 const read=await api.execute('task.read',{taskId:task.id});
 const [legacyRun]=read.operations[0].runs;
 assert.deepEqual(legacyRun.model.connection.models,[{id:'MiniMax-H3',modes:['text','boundary','reference']}]);
 assert.equal(Object.hasOwn(legacyRun.model.connection,'group'),false);
 assert.equal(await readFile(file,'utf8'),raw);
 const resumed=await api.execute('operation.resume',{...input,runId:'original-run'});
 assert.equal(resumed.operations[0].runs[0].upstreamId,'original-upstream');
 assert.ok(calls.length > 0);
 assert.ok(calls.every(call=>JSON.stringify(call)===JSON.stringify(['GET','/v2/query/video_generation/original-upstream'])));
});

test('disposing a submitted video channel preserves the upstream generation and reopening resumes its exact identity',{skip:requiresMedia},async t=>{
 const f=await fixture(t);let task=await f.api.execute('task.create',{name:'Survives CLI exit'});task=await f.api.execute('operation.create',{taskId:task.id,name:'Shot',modelId:model.id});let op=task.operations[0];task=await f.api.execute('operation.update',{taskId:task.id,operationId:op.id,revision:op.revision,config:{...op.config,prompt:'A shot'}});op=task.operations[0];
 task=await f.api.execute('operation.run',{taskId:task.id,operationId:op.id,revision:op.revision,requestId:'survive-exit'});const original=task.operations[0].runs[0].upstreamId;
 await f.api.dispose();assert.equal(f.runs.get(original).status,'pending');assert.equal(f.calls.some(call=>call.path==='/interrupt'||call.method==='POST'&&call.path==='/queue'),false);
 f.complete();const reopened=createVideoChannel({root:f.root});t.after(()=>reopened.dispose());task=await reopened.execute('operation.resume',{taskId:task.id,operationId:op.id});assert.equal(task.operations[0].runs[0].status,'succeeded');assert.equal(task.operations[0].runs[0].upstreamId,original);assert.equal(f.submissions(),1);
});

test('video image uploads accept multi-MiB high entropy PNG without regexp recursion and enforce the decoded size limit',{skip:requiresMedia},async t=>{
 const f=await fixture(t),pixels=randomBytes(1500*1500*3),image=await sharp(pixels,{raw:{width:1500,height:1500,channels:3}}).png({compressionLevel:0}).toBuffer();assert.ok(image.length>5*1024*1024);
 const asset=await f.api.execute('material.upload',{name:'Large PNG',data:image.toString('base64')});const loaded=await f.api.execute('image',{assetId:asset.id});assert.equal(createHash('sha256').update(Buffer.from(loaded.data,'base64')).digest('hex'),createHash('sha256').update(image).digest('hex'));
 assert.equal(isVideoUploadBase64(Buffer.alloc(20*1024*1024).toString('base64')),true);
 const tooLarge=Buffer.alloc(20*1024*1024+1).toString('base64');assert.equal(isVideoUploadBase64(tooLarge),false);await assert.rejects(f.api.execute('material.upload',{name:'Too large',data:tooLarge}),/20MiB/);
 for(const invalid of ['', 'abc', 'AA=A','AAAA====','AAAA\nAA=','AAAA AAA'])assert.equal(isVideoUploadBase64(invalid),false);
});

test('missing image workshop sources remain explicitly unavailable and reads never submit generation',{skip:requiresMedia},async t=>{
 const f=await fixture(t),materials=await f.api.execute('material.list',{}),snapshot=await f.api.snapshot();assert.deepEqual(materials.sources,[]);assert.equal(materials.sourceCapabilities.workshop,false);assert.equal(materials.workshopCoverage.state,'unavailable');assert.equal(snapshot.sourceCapabilities.workshop,false);assert.equal(f.submissions(),0);
});

test('video runtime support is explicit while package import remains independent of SQLite initialization',()=>{
 for(const version of ['20.19.0','22.12.0'])assert.throws(()=>assertVideoRuntime(version),error=>error.code==='video-runtime-unsupported');
 for(const version of ['22.13.0','24.14.0'])assert.doesNotThrow(()=>assertVideoRuntime(version));
});

test('video paths reject project traversal and a junction escaping the project before any file is written',{skip:!videoSupported},async t=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),'art-video-path-'))),root=join(base,'project'),outside=join(base,'outside');await mkdir(root);await mkdir(outside);const link=join(root,'.vant');
 await symlink(outside,link,process.platform==='win32'?'junction':'dir');t.after(async()=>{if(process.platform==='win32')await rmdir(link);else await unlink(link);await safeRemove(base);});
 const api=createVideoChannel({root,fetcher:async()=>{throw new Error('No network');}});t.after(()=>api.dispose());
 await assert.rejects(api.execute('task.create',{name:'Outside write'}),error=>error.code==='path-outside-workspace');assert.deepEqual(await readdir(outside),[]);
 const {projectPath}=await import('../lib/video.mjs');await assert.rejects(projectPath(root,'../outside/result.json'),error=>error.code==='path-outside-workspace');
});

test('video state corruption stays visible and is never replaced with empty defaults',{skip:!videoSupported},async t=>{
 const root=await mkdtemp(join(tmpdir(),'art-video-corrupt-'));t.after(()=>safeRemove(root));await mkdir(join(root,'.vant/video'),{recursive:true});const file=join(root,'.vant/video/project.json'),raw='{"version":1,"tasks":"corrupt","assets":[],"hiddenSources":[]}';await writeFile(file,raw);
 const api=createVideoChannel({root,fetcher:async()=>{throw new Error('No network');}});t.after(()=>api.dispose());await assert.rejects(api.execute('task.list',{}),/视频状态格式无效/);await assert.rejects(api.execute('task.create',{name:'Must not reset'}),/视频状态格式无效/);assert.equal(await readFile(file,'utf8'),raw);
});

test('preplanted hard links at old download temporaries cannot overwrite external files',{skip:requiresMedia},async t=>{
 const f=await fixture(t),outside=await realpath(await mkdtemp(join(tmpdir(),'video-outside-')));t.after(()=>safeRemove(outside));const sentinel=join(outside,'keep.bin'),original=Buffer.from('External content must stay unchanged');await writeFile(sentinel,original);
 let task=await f.api.execute('task.create',{name:'Safe download'});task=await f.api.execute('operation.create',{taskId:task.id,name:'Shot',modelId:model.id});let op=task.operations[0];task=await f.api.execute('operation.update',{taskId:task.id,operationId:op.id,revision:op.revision,config:{...op.config,prompt:'A shot'}});op=task.operations[0];task=await f.api.execute('operation.run',{taskId:task.id,operationId:op.id,revision:op.revision,requestId:'safe-download'});const run=task.operations[0].runs[0],oldTemporary=join(f.root,'.vant/video',run.id+'.mp4.part');await link(sentinel,oldTemporary);assert.equal((await stat(sentinel)).ino,(await stat(oldTemporary)).ino);
 f.complete();task=await f.api.execute('operation.resume',{taskId:task.id,operationId:op.id});assert.equal(task.operations[0].runs[0].status,'succeeded');assert.deepEqual(await readFile(sentinel),original);assert.deepEqual(await readFile(oldTemporary),original);assert.equal(f.submissions(),1);
});

test('deterministic imported image targets are atomically replaced without truncating external hard links',{skip:requiresMedia},async t=>{
 const f=await fixture(t),outside=await realpath(await mkdtemp(join(tmpdir(),'video-image-outside-')));t.after(()=>safeRemove(outside));const sentinel=join(outside,'keep.bin'),original=Buffer.from('Keep external imported image target');await writeFile(sentinel,original);const image=await sharp({create:{width:24,height:16,channels:4,background:'#2266bb'}}).png().toBuffer(),id=createHash('sha256').update(image).digest('hex'),target=join(f.root,'.vant/video',id+'.image');await mkdir(dirname(target),{recursive:true});await link(sentinel,target);assert.equal((await stat(sentinel)).ino,(await stat(target)).ino);
 const asset=await f.api.execute('material.upload',{name:'Safe image',data:image.toString('base64')});assert.equal(asset.id,id);assert.deepEqual(await readFile(sentinel),original);assert.deepEqual(await readFile(target),image);assert.notEqual((await stat(sentinel)).ino,(await stat(target)).ino);
});

test('root aliases share canonical paths and owned runtime identity',{skip:!videoSupported},async t=>{
 const alias=await mkdtemp(join(tmpdir(),'video-root-alias-')),actual=await realpath(alias);t.after(()=>safeRemove(actual));const one=createVideoChannel({root:alias}),two=createVideoChannel({root:actual});t.after(async()=>{await one.dispose();await two.dispose();});
 assert.equal(one.workspace.root,actual);assert.equal(two.workspace.root,actual);assert.equal(await projectPath(alias,alias),actual);assert.equal(await projectPath(alias,join(alias,'not-created','file')),join(actual,'not-created','file'));assert.equal(one.runtime.prefix,two.runtime.prefix);assert.equal(new LocalVideoRuntime({root:alias}).prefix,new LocalVideoRuntime({root:actual}).prefix);
});
