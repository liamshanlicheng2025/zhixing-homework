import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {crc32} from 'node:zlib';
import worker from './worker.js';

const source=new URL('./schema.sql',import.meta.url);
const script=readFileSync(new URL('./docs/cloud.js',import.meta.url),'utf8');
test('Cloud · 实际网页上传逻辑与 Worker 接口联调，失败时清除同批暂存文件',async t=>{
  const {env,ctx,admin,student,store,drain,ok,db,shards,request}=setup(t);
  const health=await worker.fetch(new Request('https://api.example/api/health'),env,ctx);
  assert.deepEqual(await health.json(),{ok:true,cap:2700000000});
  const app=readFileSync(new URL('./docs/app.js',import.meta.url),'utf8');
  const context=vm.createContext({TextEncoder,Response,Blob,btoa,atob,setTimeout,Uint8Array,DataView,main:{querySelector:()=>null},
    window:{PRACTICE_API:'https://demo.example',PRACTICE_CLOUD:true},
    fetch:async(url,init)=>{
      const h=new Headers(init.headers);
      h.set('Content-Length',String(new Blob([init.body]).size));
      h.set('Origin',env.SITE_ORIGIN);
      return worker.fetch(new Request(url,{...init,headers:h}),env,ctx);
    }});
  vm.runInContext(script+'\n'+app.slice(app.indexOf('async function api('),app.indexOf('function reset()')),context);
  const teacher={auth:await admin()},person={auth:await student()};
  context.session=teacher;
  assert.ok(await context.cloudCommit('probe',{},[new File([Buffer.alloc(10000000)],'传输检测.txt')],teacher));
  await drain();assert.equal(store.size,0);
  const {id:job}=await context.api('publish',{title:'实验',start:Date.now()-1000,end:Date.now()+60000,body:'作业说明'},[new File(['tip'],'任务书.pdf')]);
  context.session=person;
  const first=await context.api('submit',{job,version:null},[new File(['abc'],'习作.docx'),new File(['xyz'],'配图.png')]);
  assert.equal(first.receipt.files.length,2);
  assert.equal(store.size,3);
  await assert.rejects(context.api('submit',{job,version:first.version},[new File(['1'],'有效.txt'),new File(['bad'],'不可上传.exe')]));
  await drain();assert.equal(store.size,3);
  context.session=teacher;
  const result=await context.api('review',{job});
  assert.equal(result.entries[0].files[0].name,'习作.docx');
  const file=await context.api('file',{id:result.entries[0].files[0].id},null,true);
  assert.equal(await file.text(),'abc');
  const bytes=Buffer.alloc(10000000);for(let j=0;j<bytes.length;j++)bytes[j]=j%251;
  context.session=person;
  const meta={job,version:first.version};
  await assert.rejects(context.api('submit',meta,[new File([bytes,'a'],'过大.pdf')]));
  db.exec('UPDATE slots SET used=335000000');
  assert.equal((await request('begin',{name:'空间测试.pdf',job,size:3000000},person.auth)).status,507);
  db.exec('UPDATE slots SET used=coalesce((SELECT sum(size+4096) FROM objects o WHERE o.slot=slots.slot),0)');
  const begin=await ok('begin',{name:'测试.pdf',job,size:500000},person.auth);
  assert.equal((await request('finish',{id:begin.id},person.auth)).status,409);
  await ok('discard',{ids:[begin.id]},person.auth);
  await drain();assert.equal(store.size,3);
  const latest=await context.api('submit',meta,[new File([bytes],'提交.pdf')]);
  await drain();assert.equal(store.size,2);
  const item=latest.receipt.files[0];
  assert.equal((await context.api('capacity').catch(e=>e)).status,403);
  const restored=await context.api('file',{id:item.id},null,true);
  assert.equal(Buffer.compare(Buffer.from(await restored.arrayBuffer()),bytes),0);
  assert.equal(db.prepare('SELECT bytes FROM usage_total').get().bytes,10000003);
  assert.equal(shards.reduce((n,s)=>n+s.db.prepare('SELECT count(*) n FROM parts').get().n,0),28);
  const ins=db.prepare("INSERT INTO objects(id,owner,name,size,job,status,expiry,slot) SELECT ?,'dummy','x',3000000,1,'live',NULL,slot FROM slots ORDER BY used LIMIT 1");
  for(let i=0;i<700;i++)ins.run('demo'+i);
  assert.ok(db.prepare('select max(used) n from slots').get().n<245000000);
  console.log('700 student allocation simulation passed');
  await ok('close',{job},teacher.auth);
  assert.equal((await request('file',{id:item.id,part:0},person.auth)).status,403);
  assert.ok((await ok('file',{id:item.id,part:0},teacher.auth)).data);
  
});
function setup(t){
  function wrap(){const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());

  function prepare(text,args=[]){
    const st=db.prepare(text);
    return {
      bind:(...a)=>prepare(text,a),
      first:async()=>st.get(...args)??null,
      all:async()=>({results:st.all(...args)}),
      run:async()=>({meta:st.run(...args)}),
      sync:()=>st.run(...args)
    };
  }
  const DB={prepare,async batch(stmts){
    db.exec('BEGIN');
    try{const result=stmts.map(s=>s.sync());db.exec('COMMIT');return result}
    catch(e){db.exec('ROLLBACK');throw e}
  }};
  return {db,DB};}
  const {db,DB}=wrap();
  db.exec(readFileSync(source,'utf8'));
  const shards=Array.from({length:9},wrap);
  const store={get size(){return db.prepare('select count(*) n from objects').get().n}},tasks=[];
  const env={DB,...Object.fromEntries(shards.map((s,i)=>['FILES'+(i+1),s.DB])),SITE_ORIGIN:'https://unit.github.io',TEACHER_PASSWORD:'test-password'};
  const ctx={waitUntil(p){tasks.push(p)}};
  async function request(route,meta,token='',more={}){
    const body=meta instanceof Blob?meta:JSON.stringify(meta);
    const headers={'Origin':env.SITE_ORIGIN,'X-Practice':'1','Content-Length':String(new Blob([body]).size),'Authorization':'Bearer '+token,...more};
    const req=new Request('https://api.example/api/'+route,{method:'POST',headers,body});
    const res=await worker.fetch(req,env,ctx);
    const data=res.headers.get('Content-Type')?.includes('application/json')?await res.json():await res.text();
    return {status:res.status,data,headers:res.headers};
  }
  const ok=async(...args)=>{const r=await request(...args);assert.equal(r.status,200,JSON.stringify(r.data));return r.data};
  const student=async(name='王明')=>(await ok('login',{grade:'二',room:'1',name})).auth;
  const admin=async()=>(await ok('teacher',{password:env.TEACHER_PASSWORD})).auth;
  const publish=async(a,extra={})=>(await ok('publish',{start:Date.now()-10000,end:Date.now()+60000,body:'说明',title:'实践',...extra},a)).id;
  const upload=(s,job,name='成果.txt',text='记录')=>ok('upload',new Blob([text]),s,{'X-Job':String(job),'X-File-Name':encodeURIComponent(name)});
  const drain=async()=>{await Promise.all(tasks.splice(0))};
  return {shards,db,env,ctx,store,request,ok,student,admin,publish,upload,drain};
}
test('Cloud · 独立教师身份、跨域、三项信息、会话注销',async t=>{
  const {request,ok,student}=setup(t);
  assert.equal((await request('teacher',{password:'wrong'})).status,403);
  const s=await student();
  for(const meta of [{name:'A'},{grade:'一'},{room:'11'}]){
    assert.equal((await request('login',{name:'李明',grade:'二',room:'3',...meta})).status,400);
  }
  assert.equal((await request('state',{},s,{Origin:'https://other.example'})).status,403);
  assert.equal((await request('jobs',{},s)).status,403);
  assert.equal((await ok('state',{},s)).job,null);
  await ok('logout',{},s);assert.equal((await request('state',{},s)).status,401);
});
