const MB=1024*1024, STUDENT_MAX=10000000;
const encoder=new TextEncoder();
const timestamp="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const allowed='doc docx ppt pptx xls xlsx pdf jpg jpeg png webp gif txt csv mp4 mp3 wav webm zip rar 7z odt odp ods'.split(' ');
const types={pdf:'application/pdf',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',png:'image/png',gif:'image/gif',txt:'text/plain;charset=utf-8',csv:'text/plain;charset=utf-8',mp4:'video/mp4',webm:'video/webm',mp3:'audio/mpeg',wav:'audio/wav'};
const random=()=>crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
const PART=375000, CAP=2700000000;
const partDB=(env,slot)=>env['FILES'+slot];
const initParts='CREATE TABLE IF NOT EXISTS parts(id TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(id,part))';
const ext=name=>name.split('.').pop().toLowerCase();
const isID=id=>typeof id==='string'&&/^[0-9a-f]{64}$/.test(id);
const delay=60*60*1000;
const asJob=j=>j?{...j,files:JSON.parse(j.files)}:null;
const codeFor=(j,s)=>[j.start,j.id,s.grade,s.room,s.name].join('_');
async function hash(text){
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(text)))].map(b=>b.toString(16).padStart(2,'0')).join('');
}
function check(condition,message,status=400){
  if(!condition)throw Object.assign(Error(message),{status});
}
function sql(env){
  const q=(s,...args)=>args.length?env.DB.prepare(s).bind(...args):env.DB.prepare(s);
  const first=(...v)=>q(...v).first();
  const all=async(...v)=>(await q(...v).all()).results;
  const run=(...v)=>q(...v).run();
  const guard=(s,...args)=>q('INSERT INTO commit_guard(ok) SELECT CASE WHEN ('+s+') THEN 1 ELSE 0 END',...args);
  const commit=async list=>{
    try{await env.DB.batch([...list,q('DELETE FROM commit_guard')])}
    catch(error){
      if(/stale_write|CHECK constraint|UNIQUE constraint/i.test(error.message))check(false,'作业或提交已更新，或文件已过期，请刷新后重试。',409);
      throw error;
    }
  };
  return {q,first,run,all,guard,commit};
}
async function limit(env,bucket,n,ms){
  const {first}=sql(env),now=Date.now();
  const row=await first('INSERT INTO attempts VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET n=CASE WHEN expires<=? THEN 1 ELSE n+1 END,expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END RETURNING n',bucket,now+ms,now,now);
  check(row.n<=n,'操作过于频繁，请稍后再试。',429);
}
async function login(env,m,admin,req){
  const ip=req.headers.get('CF-Connecting-IP')||'local';
  const {run}=sql(env);
  const bucket=await hash((admin?'admin/':'student/')+ip);
  await limit(env,bucket,admin?8:1500,60000);
  if(admin){
    check(env.TEACHER_PASSWORD,'尚未配置教师口令，请联系网站管理员。',503);
    check(typeof m.password==='string'&&m.password.length>0&&m.password.length<=256,'请输入教师口令。',403);
    const actual=await hash(m.password),expected=await hash(env.TEACHER_PASSWORD);
    let diff=0;
    for(let i=0;i<expected.length;i++)diff|=actual.charCodeAt(i)^expected.charCodeAt(i);
    check(diff===0,'教师口令不正确。',403);
    await run('DELETE FROM attempts WHERE bucket=?',bucket);
  }else{
    check(['二','三'].includes(m.grade)&&typeof m.room==='string'&&/^[0-9]$/.test(m.room)&&
      typeof m.name==='string'&&/^\p{Unified_Ideograph}{1,30}$/u.test(m.name),'请填写年级、一位数字班级和汉字姓名。');
  }
  const auth=random(),who=admin?{name:'教师'}:{grade:m.grade,room:m.room,name:m.name};
  await run('INSERT INTO sessions VALUES(?,?,?,?,?,?)',await hash(auth),Number(admin),who.grade||null,who.room||null,who.name,Date.now()+4*delay);
  return {who,auth,admin};
}
async function state(env,s){
  const {first}=sql(env);
  const now=Date.now();
  const j=asJob(await first('SELECT * FROM jobs WHERE closed IS NULL AND start<=? AND end>?',now,now));
  const e=j&&await first('SELECT owner,stamp,version,files FROM entries WHERE code=?',codeFor(j,s));
  const own=e&&e.owner===s.id;
  return {now,job:j,version:e?.version||null,previous:!!e&&!own,receipt:own?{stamp:e.stamp,files:JSON.parse(e.files)}:null};
}
async function receive(m,env,s){
  const {first,run}=sql(env);
  const size=m.size;
  check(Number.isInteger(size)&&size>0&&size<=(s.admin?40*MB:STUDENT_MAX),s.admin?'请上传非空文件，单个文件上限 40 MiB。':'请上传非空文件，每次合计上限 10 MB。',413);
  let name;
  if(typeof m.name==='string')name=m.name.normalize('NFC').trim();
  check(name&&encoder.encode(name).length<=180&&name.includes('.')&&allowed.includes(ext(name))&&
    !/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(name)&&!/^(\.|(?:con|prn|aux|nul|com\d|lpt\d)\.)/i.test(name),'文件名或格式不支持。');
  const job=s.admin?null:m.job;
  if(!s.admin)check(Number.isSafeInteger(job)&&await first('SELECT id FROM jobs WHERE id=? AND closed IS NULL AND start<=? AND end>?',job,Date.now(),Date.now()),'作业已截止或已更新。',409);
  const id=random();
  const added=await first("INSERT INTO objects(id,owner,name,size,job,status,expiry,slot) SELECT ?,?,?,?,?,'putting',?,slot FROM slots WHERE used+?+4096<=337000000 AND (SELECT bytes FROM usage_total WHERE id=1)+?<=? AND (SELECT coalesce(sum(size),0) FROM objects WHERE owner=? AND status IN ('ready','putting'))+?<=? AND (SELECT count(*) FROM objects WHERE owner=? AND status IN ('ready','putting'))<20 ORDER BY used, slot LIMIT 1 RETURNING id",
    id,s.id,name,size,job,Date.now()+delay,size,size,CAP,s.id,size,s.admin?80*MB:STUDENT_MAX,s.id);
  check(added?.id===id,'剩余空间或暂存额度不足，请稍后再试或联系教师。',507);
  return {id,partSize:PART};
}
async function uploadPart(env,s,m,finish){
  const {first,run}=sql(env);
  check(isID(m.id),'无效文件。');
  const f=await first("SELECT slot,size,status FROM objects WHERE id=? AND owner=? AND status IN ('putting','ready') AND expiry>?",m.id,s.id,Date.now());
  check(f,'上传已失效，请重试。',409);
  const db=partDB(env,f.slot),count=Math.ceil(f.size/PART);
  if(finish){
    if(f.status==='ready')return {ok:true};
    const result=await db.prepare('SELECT count(*) n FROM parts WHERE id=?').bind(m.id).first();
    check(result.n===count,'上传不完整，请重试。',409);
    const ready=await run("UPDATE objects SET status='ready' WHERE id=? AND status='putting' AND expiry>?",m.id,Date.now());
    check(ready.meta.changes===1,'上传已过期。',409);
    return {ok:true};
  }
  check(f.status==='putting'&&Number.isInteger(m.part)&&m.part>=0&&m.part<count,'分片无效。');
  const bytes=Math.min(PART,f.size-PART*m.part);
  check(typeof m.data==='string'&&m.data.length===4*Math.ceil(bytes/3)&&! /[^a-zA-Z0-9+/=]/.test(m.data),'分片长度或格式错误。');
  let len;try{len=atob(m.data).length}catch{}
  check(len===bytes,'分片校验失败。');
  await db.prepare('INSERT OR IGNORE INTO parts(id,part,data) VALUES(?,?,?)').bind(m.id,m.part,m.data).run();
  if(!await first('SELECT 1 FROM objects WHERE id=? AND status<>?',m.id,'trash')){
    await db.prepare('DELETE FROM parts WHERE id=?').bind(m.id).run();
    check(false,'上传已撤销。',409);
  }
  return {ok:true};
}
async function prepare(env,s,ids,job){
  check(Array.isArray(ids)&&ids.length<=20&&ids.every(isID)&&new Set(ids).size===ids.length,'请检查上传文件。');
  const {all,guard,q}=sql(env);
  const batch=[guard('EXISTS(SELECT 1 FROM sessions WHERE id=? AND expires>'+timestamp+')',s.id)];
  if(!ids.length)return {items:[],batch};
  const where="id IN (SELECT value FROM json_each(?)) AND owner=? AND job IS ? AND status='ready' AND expiry>"+timestamp;
  const args=[JSON.stringify(ids),s.id,job];
  const rows=await all('SELECT id,name,size FROM objects WHERE '+where,...args);
  check(rows.length===ids.length,'文件已过期，请重新上传。',409);
  batch.push(guard('(SELECT count(*) FROM objects WHERE '+where+')=?',...args,ids.length));
  const items=ids.map(id=>rows.find(r=>r.id===id));
  return {items,batch,attach:(jobID,code)=>q("UPDATE objects SET job=?,code=?,status='live',expiry=NULL WHERE "+where,jobID,code,...args)};
}
function validateFiles(items){
  check(items.length<=20&&items.reduce((sum,x)=>sum+x.size,0)<=80*MB,'最多 20 个文件，合计不超过 80 MB。');
  check(new Set(items.map(x=>x.name.toLowerCase())).size===items.length,'存在同名文件，请重新命名。');
}
async function publish(env,s,m){
  check(typeof m.title==='string'&&m.title.trim()&&m.title.length<=100&&typeof m.body==='string'&&m.body.length<=6000,'请检查作业名称或描述。');
  check(Number.isSafeInteger(m.start)&&m.start>0&&Number.isSafeInteger(m.end)&&m.end>Math.max(m.start,Date.now())&&m.end<253402214400000,'截止时间必须晚于开始时间和当前时间。');
  const {q,guard,commit}=sql(env);
  const {items,batch,attach}=await prepare(env,s,m.uploads??[],null);
  validateFiles(items);
  const id=Date.now()*1000+crypto.getRandomValues(new Uint16Array(1))[0]%1000;
  const close=Number.isSafeInteger(m.close)?m.close:0;
  batch.push(guard('? > '+timestamp+' AND NOT EXISTS (SELECT 1 FROM jobs WHERE closed IS NULL AND end>'+timestamp+' AND id<>?)',m.end,close),
    q('UPDATE jobs SET closed=min(end,'+timestamp+') WHERE closed IS NULL'),
    q('INSERT INTO jobs(id,title,body,start,end,files) VALUES(?,?,?,?,?,?)',id,m.title.trim(),m.body.trim(),m.start,m.end,JSON.stringify(items)));
  if(attach)batch.push(attach(id,null));
  await commit(batch);
  return {id};
}
async function submit(env,s,m,ctx){
  const {q,guard,first,commit}=sql(env);
  const j=await first('SELECT id,start FROM jobs WHERE id=? AND closed IS NULL AND start<=? AND end>?',m.job,Date.now(),Date.now());
  check(j,'作业已截止或更新。',409);
  const code=codeFor(j,s),old=await first('SELECT version,files,owner,stamp FROM entries WHERE code=?',code);
  check((old?.version??null)===m.version,'该身份已有更新的提交，请核对。',409);
  const keep=m.keep??[],files=JSON.parse(old?.files||'[]');
  check(Array.isArray(keep)&&keep.length<=20&&(!keep.length||old?.owner===s.id),'不能保留其他会话的文件。',403);
  const kept=files.filter(f=>keep.includes(f.id));
  check(kept.length===keep.length,'保留列表错误。');
  const {items,batch,attach}=await prepare(env,s,m.uploads??[],m.job);
  const combined=[...kept,...items];
  check(combined.length,'请至少上传一个文件。');
  check(combined.reduce((n,f)=>n+f.size,0)<=STUDENT_MAX,'本次全部文件合计不能超过 10 MB（含保留的文件）。',413);
  validateFiles(combined);
  const removed=files.filter(f=>!keep.includes(f.id)).map(f=>f.id);
  const version=random();
  batch.push(guard('EXISTS (SELECT 1 FROM jobs WHERE id=? AND closed IS NULL AND start<='+timestamp+' AND end>'+timestamp+') AND (SELECT version FROM entries WHERE code=?) IS ?',m.job,code,m.version),
    q('INSERT INTO entries(code,job,grade,room,name,stamp,version,owner,files) VALUES(?,?,?,?,?,max(?,'+timestamp+'),?,?,?) ON CONFLICT(code) DO UPDATE SET stamp=excluded.stamp,version=excluded.version,owner=excluded.owner,files=excluded.files',
      code,j.id,s.grade,s.room,s.name,(old?.stamp||0)+1,version,s.id,JSON.stringify(combined)));
  if(removed.length)batch.push(q("UPDATE objects SET status='trash',expiry=0 WHERE code=? AND id IN (SELECT value FROM json_each(?))",code,JSON.stringify(removed)));
  if(attach)batch.push(attach(j.id,code));
  await commit(batch);
  if(removed.length)ctx.waitUntil(dispose(env,removed));
  return state(env,s);
}
async function dispose(env,ids){
  if(!ids.length)return;
  const rows=await sql(env).all("SELECT slot,id FROM objects WHERE status='trash' AND id IN (SELECT value FROM json_each(?))",JSON.stringify(ids));
  for(const slot of new Set(rows.map(r=>r.slot))){
    const keys=rows.filter(r=>r.slot===slot).map(r=>r.id);
    await partDB(env,slot).prepare('DELETE FROM parts WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).run();
  }
  await sql(env).run("DELETE FROM objects WHERE status='trash' AND id IN (SELECT value FROM json_each(?))",JSON.stringify(ids));
}
async function cleanup(env){
  const {run,all}=sql(env);
  const t=Date.now();
  await run('DELETE FROM sessions WHERE expires<=?',t);
  await run('DELETE FROM attempts WHERE expires<=?',t);
  const rows=await all("UPDATE objects SET status='trash',expiry=0 WHERE id IN (SELECT id FROM objects WHERE expiry IS NOT NULL AND expiry<=? ORDER BY expiry LIMIT 70) RETURNING id",t);
  await dispose(env,rows.map(r=>r.id));
}


async function archiveAction(route,env,s,m){
  const {q,guard,commit,first,all}=sql(env);
  const job=m.job;
  const j=await first('SELECT id,closed,end FROM jobs WHERE id=?',job);
  check(j&&(j.closed!==null||j.end<=Date.now()),'只能归档已截止的作业。',409);
  if(route==='archive-step'){
    const record=await first('SELECT cleared FROM archives WHERE job=?',job);
    check(record?.cleared,'尚未确认清理。',409);
    // Only rows detached by a committed cleanup or earlier replacement are removable.
    const rows=await all("SELECT id FROM objects WHERE job=? AND status='trash' LIMIT 65",job);
    await dispose(env,rows.map(r=>r.id));
    return first("SELECT count(*) remaining FROM objects WHERE job=? AND status='trash'",job);
  }
  const checks=[
    guard('EXISTS(SELECT 1 FROM sessions WHERE id=? AND admin=1 AND expires>'+timestamp+')',s.id),
    guard('EXISTS(SELECT 1 FROM jobs WHERE id=? AND (closed IS NOT NULL OR end<='+timestamp+'))',job),
    guard('NOT EXISTS(SELECT 1 FROM archives WHERE job=? AND cleared IS NOT NULL)',job)
  ];
  if(route==='archive-prepare'){
    check(isID(m.digest)&&typeof m.filename==='string'&&m.filename.length<=240&&/\.zip$/i.test(m.filename)&&
      !/[\\/:*?"<>|\x00-\x1f]/.test(m.filename),'无效归档文件。');
    check([m.count,m.bytes,m.zipBytes,m.people].every(n=>Number.isSafeInteger(n)&&n>=0)&&m.count>0&&m.zipBytes>m.bytes,'归档信息不完整。');
    const ticket=random();
    await commit([...checks,
      guard("(SELECT count(*) FROM entries WHERE job=?)=? AND (SELECT count(*) FROM objects WHERE job=? AND status='live')=? AND (SELECT sum(size) FROM objects WHERE job=? AND status='live')=?",
        job,m.people,job,m.count,job,m.bytes),
      q('INSERT INTO archive_drafts VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(job) DO UPDATE SET ticket=excluded.ticket,digest=excluded.digest,file_count=excluded.file_count,bytes=excluded.bytes,zip_bytes=excluded.zip_bytes,filename=excluded.filename,created=excluded.created',
        job,ticket,m.digest,m.count,m.bytes,m.zipBytes,m.filename,Date.now())]);
    return {ticket};
  }
  if(route==='archive-verify'){
    check(isID(m.ticket)&&isID(m.digest)&&Number.isSafeInteger(m.zipBytes),'请先选择导出的 ZIP。');
    const record=await first('SELECT * FROM archive_drafts WHERE job=? AND ticket=?',job,m.ticket);
    check(record&&record.digest===m.digest&&record.zip_bytes===m.zipBytes,'ZIP 与导出的内容不一致。请核对文件或重新归档。',422);
    const receipt=random();
    await commit([...checks,
      guard('EXISTS(SELECT 1 FROM archive_drafts WHERE job=? AND ticket=?)',job,m.ticket),
      q('INSERT INTO archives VALUES(?,?,?,?,?,?,?,?,NULL) ON CONFLICT(job) DO UPDATE SET receipt=excluded.receipt,digest=excluded.digest,file_count=excluded.file_count,bytes=excluded.bytes,zip_bytes=excluded.zip_bytes,filename=excluded.filename,verified=excluded.verified',
        job,receipt,m.digest,record.file_count,record.bytes,record.zip_bytes,record.filename,Date.now()),
      q('DELETE FROM archive_drafts WHERE job=?',job)]);
    return {verified:true};
  }
  if(route==='archive-clear'){
    check(m.confirm==='确认清理'&&isID(m.receipt),'请先核验归档并输入确认文字。');
    await commit([...checks,
      guard("EXISTS(SELECT 1 FROM archives a WHERE a.job=? AND a.receipt=? AND a.cleared IS NULL AND a.file_count=(SELECT count(*) FROM objects WHERE job=a.job AND status='live') AND a.bytes=(SELECT sum(size) FROM objects WHERE job=a.job AND status='live'))",job,m.receipt),
      q('UPDATE archives SET cleared=? WHERE job=?',Date.now(),job),
      q('DELETE FROM archive_drafts WHERE job=?',job),
      q("UPDATE objects SET status='trash',expiry=0 WHERE job=? AND status='live'",job)]);
    return {detached:true};
  }
  check(false,'未找到归档操作。',404);
}

async function file(env,s,m,headers){
  const {first}=sql(env);
  check(isID(m.id),'无效文件。');
  const f=s.admin&&m.probe===true
    ?await first("SELECT id,name,size,slot FROM objects WHERE id=? AND status='ready' AND owner=? AND job IS NULL AND expiry>?",m.id,s.id,Date.now())
    :await first("SELECT id,job,code,name,size,slot FROM objects WHERE id=? AND status='live'",m.id);
  check(f,'文件已被替换或不存在。',404);
  if(!s.admin){
    const j=await first('SELECT id,start FROM jobs WHERE id=? AND closed IS NULL AND start<=? AND end>?',f.job,Date.now(),Date.now());
    check(j&&(!f.code||(codeFor(j,s)===f.code&&await first('SELECT 1 FROM entries WHERE code=? AND owner=?',f.code,s.id))),'无权访问此文件。',403);
  }
  check(!m.preview||!/^(docx?|pptx?|xlsx?|od[pts])$/.test(ext(f.name)),'此格式请下载原件查看。',422);
  const count=Math.ceil(f.size/PART);
  check(Number.isInteger(m.part)&&m.part>=0&&m.part<count,'无效分片。');
  const obj=await partDB(env,f.slot).prepare('SELECT data FROM parts WHERE id=? AND part=?').bind(f.id,m.part).first();
  check(obj,'文件已更新，请刷新。',404);
  return {count,size:f.size,type:types[ext(f.name)]||'application/octet-stream',data:obj.data};
}
async function dispatch(req,env,ctx,headers){
  const {first,all,run}=sql(env);
  const path=new URL(req.url).pathname;
  if(path==='/api/health'&&req.method==='GET'){
    check(env.TEACHER_PASSWORD&&env.DB&&env.SITE_ORIGIN,'配置尚未完成。',503);
    check((await first('SELECT count(*) n FROM slots')).n===9&&await first('SELECT id FROM usage_total WHERE id=1'),'数据库未初始化。',503);
    for(let i=1;i<=9;i++){
      const db=partDB(env,i);
      check(db,'文件库未连接。',503);
      if(!await db.prepare("SELECT name FROM sqlite_master WHERE name='parts'").first())await db.prepare(initParts).run();
    }
    return {ok:true,cap:CAP};
  }
  check(req.method==='POST'&&req.headers.get('X-Practice')==='1'&&path.startsWith('/api/'),'请求无效。',405);
  const route=path.slice(5);
  let m;
  {
    check(Number(req.headers.get('Content-Length')||Infinity)<=(route==='part'?501000:64000),'请求过大。',413);
    try{m=await req.json()}catch{}
    check(m&&typeof m==='object'&&!Array.isArray(m),'请求格式有误。');
  }
  if(route==='login'||route==='teacher')return login(env,m,route==='teacher',req);
  const auth=req.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  const s=auth&&await first('SELECT * FROM sessions WHERE id=? AND expires>?',await hash(auth),Date.now());
  check(s,'会话已失效，请重新进入。',401);
  if(route==='logout'){await run('DELETE FROM sessions WHERE id=?',s.id);return {}}
  if(route==='begin')return receive(m,env,s);
  if(route==='part'||route==='finish')return uploadPart(env,s,m,route==='finish');
  if(route==='discard'){
    check(Array.isArray(m.ids)&&m.ids.length<=20&&m.ids.every(isID),'请检查文件。');
    const discarded=await all("UPDATE objects SET status='trash',expiry=0 WHERE owner=? AND status IN ('putting','ready') AND id IN (SELECT value FROM json_each(?)) RETURNING id",s.id,JSON.stringify(m.ids));
    ctx.waitUntil(dispose(env,discarded.map(f=>f.id)));return {};
  }
  if(route==='file')return file(env,s,m,headers);
  if(!s.admin&&route==='state')return state(env,s);
  if(!s.admin&&route==='submit'){
    check(Number.isSafeInteger(m.job),'请指定作业。');
    return submit(env,s,m,ctx);
  }
  check(s.admin,'仅教师可用。',403);
  if(route==='publish')return publish(env,s,m);
  if(route==='capacity')return {used:(await first('SELECT bytes FROM usage_total WHERE id=1')).bytes,cap:CAP};
  if(route==='jobs'){
    const list=await all("SELECT j.*, (SELECT count(*) FROM entries e WHERE e.job=j.id) total, a.verified,a.receipt,a.cleared,a.filename AS savedName,a.file_count AS savedCount,a.bytes AS savedBytes, d.ticket,d.filename AS draftName,d.zip_bytes AS draftBytes,CASE WHEN a.cleared IS NULL THEN 0 ELSE (SELECT count(*) FROM objects o WHERE o.job=j.id AND o.status='trash') END AS remaining FROM jobs j LEFT JOIN archives a ON a.job=j.id LEFT JOIN archive_drafts d ON d.job=j.id ORDER BY j.id DESC");
    return {jobs:list.map(asJob),now:Date.now(),used:(await first('SELECT bytes FROM usage_total WHERE id=1')).bytes,cap:CAP};
  }
  check(Number.isSafeInteger(m.job),'请指定作业。');
  if(route.startsWith('archive-'))return archiveAction(route,env,s,m);
  if(route==='close'){
    const result=await run('UPDATE jobs SET closed='+timestamp+' WHERE id=? AND closed IS NULL AND end>'+timestamp,m.job);
    check(result.meta.changes===1,'该作业已截止。',409);return {};
  }
  if(route==='review'){
    check(m.cursor==null||typeof m.cursor==='string','无效游标。');
    const entries=await all('SELECT code,grade,room,name,stamp,files FROM entries WHERE job=? AND code>? ORDER BY code LIMIT 101',m.job,m.cursor??'');
    const more=entries.length>100;
    if(more)entries.pop();
    for(const e of entries)e.files=JSON.parse(e.files);
    return {entries,next:more?entries.at(-1).code:null};
  }
  check(false,'未找到接口。',404);
}
export default {
  async fetch(req,env,ctx){
    const headers=new Headers({'Cache-Control':'private, no-store','Vary':'Origin','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    try{
      const origin=req.headers.get('Origin');
      if(origin){
        check(origin===env.SITE_ORIGIN,'该来源未获授权。',403);
        headers.set('Access-Control-Allow-Origin',origin);
        headers.set('Access-Control-Allow-Headers','Authorization, Content-Type, X-Practice, X-Job, X-File-Name');
        headers.set('Access-Control-Allow-Methods','POST, GET, OPTIONS');
        headers.set('Access-Control-Max-Age','3600');
      }
      if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
      const result=await dispatch(req,env,ctx,headers);
      if(result instanceof Response)return result;
      return Response.json(result,{headers});
    }catch(e){
      const status=e.status||500;
      if(status===500)console.error('Request failed',e.name);
      return Response.json({error:e.status?e.message:'服务暂时不可用，请稍后重试。'},{status,headers});
    }
  },
  async scheduled(event,env,ctx){ctx.waitUntil(cleanup(env))}
};
