'use strict';
const $=id=>document.getElementById(id),main=$('main'),modal=$('modal');
const escapeHTML=v=>String(v??'').replace(/[&"'<>]/g,c=>({'&':'&amp;','"':'&quot;',"'":'&#39;','<':'&lt;','>':'&gt;'}[c]));
const E=escapeHTML;
const icons={
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4.8 2.4Q12 12.5 12 14m0 3h.01',
  info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 11v5m0-9h.01',
  arrow:'M4 12h16m-7-7 7 7-7 7',down:'m6 9 6 6 6-6',
  close:'M6 6l12 12M6 18 18 6',shield:'M12 2q4 3 9 3v6q0 7-9 11-9-4-9-11V5q5 0 9-3m-4 10 3 3 5-6',
  exit:'M10 4H4v16h6m0-8h12m-5-5 5 5-5 5',clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2',
  file:'M5 2h9l5 5v15H5zM14 2v6h5M9 13h6m-6 4h4',
  calendar:'M3 5h18v16H3zM3 10h18M8 3v4m8-4v4',box:'M3 13l4-9h10l4 9v7H3zM3 13h5q4 7 8 0h5',
  download:'M12 2v13m-5-5 5 5 5-5M4 16v5h16v-5',upload:'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5',
  folder:'M2 6q0-2 2-2h6l3 3h7q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z M2 10h20',
  eye:'M2 12Q12-4 22 12 12 28 2 12 M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  check:'M4 12l5 5L20 6',refresh:'M20 10a8 8 0 1 0 0 5M20 4v6h-6'
};
const I=n=>`<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[n]}"/></svg>`;
const B=(action,label,style='',ico='',data='')=>`<button type="button" class="${style}" data-action="${action}" data-id="${E(data)}" title="${E(label)}" aria-label="${E(label)}">${ico?I(ico):''}<span>${E(label)}</span></button>`;
const cappedStudent=()=>window.PRACTICE_CLOUD&&!session?.admin;
const helpLimits=()=>cappedStudent()?'最多 20 个文件，合计不超过 10 MB（含保留的文件）':'最多 20 个文件，单个不超过 40 MiB，合计不超过 80 MiB';
const MB=1024*1024,formats='doc docx ppt pptx xls xlsx pdf jpg jpeg png webp gif txt csv mp4 mp3 wav webm zip rar 7z odt odp ods'.split(' ');
const ext=f=>f.name.split('.').pop().toLowerCase(),size=f=>f.size<MB?Math.ceil(f.size/1024)+' KB':(f.size/MB).toFixed(1)+' MB';
const date=(ms,input=false)=>new Date(ms+28800000).toISOString().slice(0,16).replace('T',input?'T':' ');
const who=()=>`初${session.who.grade} · ${session.who.room} 班 · ${E(session.who.name)}`;
let session=null,state=null,jobs=[],entries=[],selected=0,tab='review',editing=false,draft=[],busy=false,offset=0,seq=0,toastTimer,urls=[];
const openJob=()=>jobs.find(j=>!j.closed&&j.end>Date.now()+offset);
const jobById=()=>jobs.find(j=>j.id===selected);
function toast(t){clearTimeout(toastTimer);$('toast').textContent=t;toastTimer=setTimeout(()=>$('toast').textContent='',4200)}
function clearPreview(){urls.forEach(u=>URL.revokeObjectURL(u));urls=[];modal.innerHTML=''}
function objectURL(blob){const u=URL.createObjectURL(blob);urls.push(u);return u}
modal.onclose=()=>{if(!modal.open)clearPreview()};
function show(title,html,wide=false){
  clearPreview();modal.className=wide?'preview':'';
  modal.innerHTML=`<div class="row spread"><h2>${E(title)}</h2><button aria-label="关闭" type="button" data-action="dismiss">${I('close')}</button></div>${html}`;
  if(!modal.open)modal.showModal();
}
function confirmAction(title,text,label){
  show(title,`<p>${E(text)}</p><div class="actions">${B('dismiss','取消','line')}<button id="yes" class="primary">${E(label)}</button></div>`);
  return new Promise(resolve=>{
    $('yes').onclick=()=>{resolve(true);modal.close()};
    modal.addEventListener('close',()=>resolve(false),{once:true});
  });
}
function help(){
  show('使用说明',`
    <p><b>1　核对身份</b><br>选择初二或初三，填写一位数字的班级和中文姓名。每次打开或刷新页面，都要重新填写。</p>
    <p><b>2　提交文件</b><br>可一次添加多份文件，${helpLimits()}。点击提交，看到提交时间后才算成功。</p>
    <p><b>3　查看与修改</b><br>本次登录期间可以预览、下载和修改。退出后无法查看原件，再次提交要重新上传整套文件。每份作业只保留最新一次成功提交的版本。</p>
    <p><b>4　注意截止时间</b><br>所有时间均为北京时间。截止后不能补交或修改。若同班同名或信息有误，请先联系老师。</p>`);
}
async function api(route,meta={},files=null,binary=false){
  const started=session;
  if(binary&&route==="file"&&window.PRACTICE_CLOUD)return readCloudFile(meta,started);
  if(files&&window.PRACTICE_CLOUD)return cloudCommit(route,meta,files,started);
  const headers={'X-Practice':'1'};
  if(session)headers.Authorization='Bearer '+session.auth;
  let body=JSON.stringify(meta);
  if(files){const form=new FormData();form.append('meta',body);files.forEach(f=>form.append('files',f,f.name));body=form}
  else headers['Content-Type']='application/json';
  let r;
  try{r=await fetch(window.PRACTICE_API.replace(/\/$/,'')+'/api/'+route,{method:'POST',headers,body,cache:'no-store',keepalive:route==='logout'})}
  catch{throw Error('连接失败，请检查网络并重试。')}
  if(started!==session)throw Error('会话已结束');
  if(r.ok&&binary)return r;
  const data=await r.json().catch(()=>({error:'服务响应异常，请稍后再试'}));
  if(!r.ok||data.error){
    if(r.status===401)reset();
    throw Object.assign(Error(data.error||'操作未成功'),{status:r.status});
  }
  return data;
}
function reset(){
  session=state=null;jobs=[];entries=[];draft=[];editing=false;tab='review';selected=0;seq++;busy=false;
  if(modal.open)modal.close();
  loginPage();
}
function navigation(){
  $('nav').innerHTML=(session?`<span class="user">${session.admin?'教师端':who()}</span>`:'')+B('help','使用说明','','help')+(session?B('logout','退出','','exit'):B('teacher','教师登录','line','shield'));
}
function loginPage(){
  navigation();main.className='entry';
  main.innerHTML=`<div class="welcome"><div class="art"><div class="intro"><h1>你好，同学！</h1><p>在这里，提交你的实践成果。</p></div><img src="art.svg" alt=""></div>
  <form id="login" class="login" autocomplete="off" novalidate>
  <h2>填写个人信息</h2>
  <div class="field"><label for="grade">年级</label><div class="compound"><b>初</b><select id="grade" class="placeholder" required><option value="" disabled selected>请选择年级</option><option>二</option><option>三</option></select>${I('down')}</div></div>
  <div class="field"><label for="room">班级</label><div class="compound"><input id="room" inputmode="numeric" placeholder="请输入一位数字" pattern="[0-9]" maxlength="1" required><span>班</span></div></div>
  <div class="field"><label for="name">姓名</label><input id="name" placeholder="请输入中文姓名" maxlength="60" required></div>
  <div class="tip">${I('info')}进入前，请仔细核对年级、班级和姓名。</div>
  <button class="primary" type="submit">进入 ${I('arrow')}</button><p class="error" id="error" role="alert"></p></form></div>
  <div class="foot">${I('shield')}每份作业仅保留最新一次提交记录</div>`;
  $('grade').value='';$('room').value='';$('name').value='';
  $('grade').onchange=()=>$('grade').classList.remove('placeholder');
  $('room').oninput=e=>{e.target.value=e.target.value.replace(/[^0-9]/g,'').slice(0,1)};
  const cleanName=()=>{$('name').value=Array.from($('name').value.replace(/[^\p{Unified_Ideograph}]/gu,'')).slice(0,30).join('')};
  $('name').oninput=e=>{if(!e.isComposing)cleanName()};$('name').oncompositionend=cleanName;
  $('login').onsubmit=async e=>{
    e.preventDefault();if(busy)return;
    const grade=$('grade').value,room=$('room').value,name=$('name').value;
    if(!grade||!/^[0-9]$/.test(room)||!/^\p{Unified_Ideograph}{1,30}$/u.test(name)){
      $('error').textContent='请选择年级，填写一位数字班级和汉字姓名。';return;
    }
    busy=true;const btn=e.target.querySelector('button');btn.disabled=true;
    try{
      session=await api('login',{grade,room,name});
      navigation();main.className='';main.innerHTML='<p class="note">正在读取作业…</p>';
      if(session.admin)await loadJobs();else await refreshStudent(true);
    }catch(err){if(session)reset();$('error').textContent=err.message}
    finally{busy=false;btn.disabled=false}
  };
}
const badge=j=>j.closed||j.end<=Date.now()+offset?'<span class="badge off">已截止</span>':j.start>Date.now()+offset?'<span class="badge wait">待开始</span>':'<span class="badge">提交中</span>';
function fileRow(f,remove='',checkbox=false){
  return `<div class="file">${checkbox?'<input type="checkbox" class="choose" aria-label="选择 '+E(f.name)+'" value="'+f.id+'">':''}${I('file')}<div>${E(f.name)}<small>${size(f)}</small></div>${f.id?B('view','预览','','eye',f.id)+B('get','下载','','download',f.id):''}${remove!==''?B('remove','移除','','close',remove):''}</div>`;
}
function jobCard(j){
  return `<div class="panel"><div class="row spread"><h2>${E(j.title)}</h2>${badge(j)}</div>
    <div class="meta"><span>${I('calendar')}开始　${date(j.start)}</span><span>${I('clock')}${j.closed&&j.closed<j.end?'提前截止':'截止'}　${date(j.closed||j.end)}</span></div>
    ${j.body?'<p class="description">'+E(j.body)+'</p>':''}
    ${j.files.length?'<h3 class="description">作业附件</h3>'+j.files.map(f=>j.cleared?historicFile(f):fileRow(f)).join(''):''}</div>`;
}
function uploadHTML(){
  return `<input type="file" hidden id="files" multiple accept="${formats.map(x=>'.'+x).join(',')}">
    <button type="button" id="drop" class="drop">${I('upload')}选择文件或拖放到这里<small>支持 Word、图片、PPT、PDF、表格、音视频和压缩包等</small></button>
    <small>${helpLimits()}</small><div id="draft"></div>`;
}
function drawDraft(){
  $('draft').innerHTML=draft.map((f,i)=>fileRow(f,i)).join('')+(draft.length?'<p class="note">共 '+draft.length+' 个文件 · '+(cappedStudent()?(draft.reduce((n,f)=>n+f.size,0)/1e6).toFixed(2)+' / 10 MB':size({size:draft.reduce((n,f)=>n+f.size,0)}))+'</p>':'');
}
function bindUpload(){
  const drop=$('drop'),picker=$('files');
  function add(list){
    if(busy)return;
    const next=[...draft];
    for(const f of list){
      if(cappedStudent()&&f.size>studentLimit)return toast('每次提交的全部文件合计不能超过 10 MB。');
      if(!f.name.includes('.')||!formats.includes(ext(f))||!f.size||f.size>40*MB)return toast(f.name+' 格式不支持、为空或超过 40 MiB');
      const i=next.findIndex(a=>a.name.toLowerCase()===f.name.toLowerCase());
      if(i!==-1){if(!confirm('替换列表中的同名文件 “'+f.name+'” 吗？'))continue;next.splice(i,1)}
      next.push(f);
    }
    if(next.length>20||next.reduce((t,f)=>t+f.size,0)>(cappedStudent()?studentLimit:80*MB))return toast(helpLimits());
    draft=next;drawDraft();
  }
  picker.onchange=()=>{add([...picker.files]);picker.value=''};
  drop.onclick=()=>picker.click();drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')};
  drop.ondragleave=()=>drop.classList.remove('over');drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');add([...e.dataTransfer.files])};
  drawDraft();
}
async function refreshStudent(force=false){
  const n=++seq,data=await api('state');if(n!==seq)return;
  offset=data.now-Date.now();
  if(!force&&state&&state.job?.id===data.job?.id&&state.version===data.version)return;
  if(state?.job&&state.job.id!==data.job?.id){modal.close();toast('作业已更新，原作业已停止收件')}
  else if(state&&state.version!==data.version){modal.close();toast('该身份的提交已有变化，请核对后再操作')}
  state=data;editing=false;draft=[];studentPage();
}
function studentPage(){
  const {job:j,receipt:r,previous}=state;
  main.innerHTML=`<div class="row spread headline"><div><h1>我的作业</h1><p class="note">${who()}</p></div>${B('refresh','刷新','line','refresh')}</div>`;
  if(!j){main.insertAdjacentHTML('beforeend',`<section class="panel empty">${I('box')}<h2>暂无需要提交的作业</h2><p class="note">新作业开始后，会自动显示在这里。</p></section>`);return}
  const done=r&&!editing;
  main.insertAdjacentHTML('beforeend',jobCard(j)+`<section class="panel">
    <div class="row spread"><h2>${done?'已提交':editing?'修改提交':'提交作业'}</h2>${done?B('edit','修改提交','line'):''}</div>
    ${done?`<div class="good">${I('check')} 提交成功　${date(r.stamp)}（北京时间）</div>${r.files.map(f=>fileRow(f)).join('')}<p class="description note">退出或刷新后，本次预览将关闭。截止前可重新提交整套文件。</p>`:
    `${previous?'<div class="warn">该信息已有提交记录。为保护隐私，不展示之前的文件。再次提交会替换原有的全部文件，请确认身份并上传完整作业。</div>':''}
    ${uploadHTML()}<div class="actions">${editing?B('cancel','取消修改','line'):''}${B('submit',editing?'保存修改':previous?'重新提交':'提交','primary','upload')}</div>`}
  </section><div class="foot">${I('shield')}每份作业只保留最新版，截止后无法修改。时间均为北京时间。</div>`);
  if(!done)bindUpload();
}

async function listEntries(job){
  const out=[];let cursor=null;
  do{
    const page=await api('review',{job,cursor});
    out.push(...page.entries);cursor=page.next;
  }while(cursor);
  const pinyin=new Intl.Collator('zh-Hans-CN-u-co-pinyin',{numeric:true});
  return out.sort((a,b)=>pinyin.compare(a.grade+a.room+a.name,b.grade+b.room+b.name));
}
async function loadJobs(){
  const n=++seq,data=await api('jobs');if(n!==seq)return;
  jobs=data.jobs;offset=data.now-Date.now();
  capacityState=data.cap?{used:data.used,cap:data.cap}:null;
  if(!jobById())selected=jobs[0]?.id||0;
  entries=[];
  if(tab==='review'&&selected){
    const result=await listEntries(selected);if(n!==seq)return;
    entries=result;
  }
  adminPage();
}
const group=(items,key)=>[...new Set(items.map(x=>x[key]))].map(value=>[value,items.filter(x=>x[key]===value)]);
function folder(label,items,content){
  return `<details open><summary><span class="row">${I('folder')}${E(label)}<small>${items.length} 人</small></span>${I('down')}</summary>${content}</details>`;
}
function tree(historical=false){
  return group(entries,'grade').map(([g,arr])=>folder('初'+g,arr,
    group(arr,'room').map(([room,people])=>folder(room+' 班',people,
      (historical?'':'<button class="mini" data-action="class">选中 / 取消全班</button>')+people.map(p=>
        `<div class="person"><div class="row spread"><div class="row">${historical?'':`<input aria-label="选择${E(p.name)}的全部文件" type="checkbox" class="personCheck">`}<b>${E(p.name)}</b></div><small>${date(p.stamp)} 提交</small></div>${p.files.map(f=>historical?historicFile(f):fileRow(f,'',true)).join('')}</div>`
      ).join(''))).join(''))).join('');
}
function reviewPage(){
  if(!jobs.length)return `<section class="panel empty">${I('box')}<h2>还没有作业</h2><p class="note">发布第一份作业后，就可以在这里审阅提交。</p><br>${B('publishTab','布置作业','primary')}</section>`;
  return `<div class="panel"><label for="chooser">选择作业</label><div class="pick"><select id="chooser">${jobs.map(j=>`<option value="${j.id}" ${j.id===selected?'selected':''}>${E(j.title)}　·　${date(j.start).slice(0,10)}　·　${j.total} 人提交</option>`).join('')}</select>${I('down')}</div></div>
    ${jobCard(jobById())}${archiveCard(jobById())}
    <section class="panel review"><div class="row spread"><h2>学生提交 · ${entries.length} 人</h2>${entries.length&&!jobById().cleared?`<div class="row wrap">${B('selectAll','全选','line')}${B('zip','批量下载 (0)','primary','download')}</div>`:''}</div>
    ${entries.length?tree(!!jobById().cleared):'<p class="note">暂未收到文件。</p>'}</section>`;
}
function publishPage(){
  const current=openJob();
  return `<form class="panel" id="publish"><h2>布置新作业</h2>
  ${current?`<div class="warn">《${E(current.title)}》尚未截止，暂时不能直接发布下一份。提交时需确认提前截止该作业，再发布新作业。</div>`:'<p class="note">开始与截止时间均使用北京时间。</p>'}
  <div class="field description"><label for="title">作业名称</label><input id="title" required maxlength="100" placeholder="请输入作业名称"></div>
  <div class="duo"><div class="field"><label for="start">开始时间（北京时间）</label><input type="datetime-local" required id="start" value="${date(Date.now()+offset,true)}"></div>
  <div class="field"><label for="end">截止时间（北京时间）</label><input type="datetime-local" id="end" required></div></div>
  <div class="field"><label for="body">作业描述 <small>（选填）</small></label><textarea id="body" maxlength="6000" placeholder="填写任务内容、文件要求或注意事项"></textarea></div>
  <div class="field"><div class="label">作业附件 <small>（选填）</small></div>${uploadHTML()}</div>
  <div class="actions"><button class="primary" type="submit">${current?'确认并发布':'发布作业'} ${I('arrow')}</button></div></form>`;
}
function adminPage(){
  main.innerHTML=`<div class="row spread headline"><div><h1>作业管理</h1><small>教师端　/　北京时间</small></div>${tab==='publish'?'':B('refresh','刷新','line','refresh')}</div>
  <div id="capacity">${capacityHTML()}</div><div class="tabs">${[['review','审阅作业'],['publish','布置作业'],['close','截止作业']].map(([t,title])=>B(t+'Tab',title,t===tab?'current':'')).join('')}</div>
  ${tab==='review'?reviewPage():tab==='publish'?publishPage():openJob()?jobCard(openJob())+`<div class="actions">${B('close','提前截止','danger','clock',openJob().id)}</div>`:'<div class="panel empty"><h2>暂无可截止的作业</h2><p class="note">历史提交可以在“审阅作业”中查看。</p></div>'}`;
  if($('chooser'))$('chooser').onchange=e=>{if(busy){e.target.value=String(selected);return}selected=Number(e.target.value);run(loadJobs)};
  if($('publish')){
    bindUpload();$('publish').onsubmit=e=>{e.preventDefault();run(publish,e.submitter)};
  }
  if(tab==='review'&&main.querySelector('.choose'))syncChecks();
}
function syncChecks(){
  for(const p of main.querySelectorAll('.person')){
    const c=p.querySelector('.personCheck'),a=[...p.querySelectorAll('.choose')];
    c.checked=a.every(el=>el.checked);c.indeterminate=!c.checked&&a.some(el=>el.checked);
  }
  const n=main.querySelectorAll('.choose:checked').length,b=main.querySelector('[data-action="zip"]');
  b.querySelector('span').textContent='批量下载 ('+n+')';b.disabled=!n;
  main.querySelector('[data-action="selectAll"] span').textContent=n===main.querySelectorAll('.choose').length?'取消全选':'全选';
}
main.addEventListener('change',e=>{
  if(busy&&e.target.matches('.choose,.personCheck')){e.target.checked=!e.target.checked;return}
  if(e.target.matches('.personCheck'))e.target.closest('.person').querySelectorAll('.choose').forEach(x=>x.checked=e.target.checked);
  if(e.target.matches('.personCheck,.choose'))syncChecks();
});
async function publish(){
  const m={title:$('title').value.trim(),body:$('body').value,start:Date.parse($('start').value+':00+08:00'),end:Date.parse($('end').value+':00+08:00')};
  if(!m.title||!(m.end>Math.max(m.start,Date.now()+offset)))throw Error('请填写作业名称，截止时间须晚于开始时间和当前时间');
  const current=openJob();
  if(current){
    if(!await confirmAction('上一份作业尚未截止','发布后会立即截止《'+current.title+'》，学生将无法修改其提交。即使新作业稍后才开始，旧作业也会现在截止。','截止并发布'))return;
    m.close=current.id;
  }
  const result=await api('publish',m,draft);
  draft=[];selected=result.id;tab='review';await loadJobs();toast('作业已发布');
}
async function submit(){
  if(!draft.length)throw Error('请先选择要提交的文件');
  if(cappedStudent()&&draft.reduce((n,f)=>n+f.size,0)>studentLimit)throw Error(helpLimits());
  if(state.version&&!await confirmAction('确认替换本次作业？',who()+'，将以当前列表中的 '+draft.length+' 个文件为准。未保留的旧文件将被删除。','确认替换'))return;
  if(!state?.job)return;
  seq++;
  state=await api('submit',{job:state.job.id,version:state.version,keep:draft.filter(f=>f.id).map(f=>f.id)},draft.filter(f=>!f.id));
  draft=[];editing=false;studentPage();toast('已收到你的作业');
}
function findFile(id){
  return [...jobs.flatMap(j=>j.files),...entries.flatMap(e=>e.files),...(state?.job?.files||[]),...(state?.receipt?.files||[])].find(f=>f.id===id);
}
async function save(r,name){
  if(window.showSaveFilePicker&&name.endsWith('.zip')&&window.isSecureContext&&navigator.userActivation.isActive){
    try{const handle=await window.showSaveFilePicker({suggestedName:name});await r.body.pipeTo(await handle.createWritable());return}
    catch(e){if(e.name==='AbortError')return;if(r.bodyUsed)throw e}
  }
  const a=document.createElement('a');a.href=URL.createObjectURL(await r.blob());a.download=name;
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
async function preview(f){
  show(f.name,`<div id="viewer"><p>正在加载预览…</p></div><div class="actions">${B('get','下载原件','primary','download',f.id)}</div>`,true);
  const el=$('viewer'),kind=ext(f);
  try{
    let blob;
    const office=/^(docx?|pptx?|xlsx?|od[pts])$/.test(kind);
    try{blob=await (await api('file',{id:f.id,preview:office},null,true)).blob()}
    catch(e){
      if(!['docx','pptx','xlsx'].includes(kind)||![422,500].includes(e.status))throw e;
      blob=await (await api('file',{id:f.id},null,true)).blob();
      if(el.isConnected)await officePreview(blob,kind,el,objectURL);
      return;
    }
    if(!el.isConnected)return;
    el.replaceChildren();
    const type=blob.type;
    const tag=type==='application/pdf'?'iframe':type.startsWith('image/')?'img':type.startsWith('video/')?'video':type.startsWith('audio/')?'audio':type.startsWith('text/')?'pre':null;
    if(!tag)throw Error('此格式不支持直接预览，请下载原件查看。');
    const v=document.createElement(tag);
    if(tag==='pre')v.textContent=await blob.slice(0,1024*1024).text();
    else{v.controls=true;v.title=f.name;v.src=objectURL(blob);v.onerror=()=>{el.textContent='浏览器无法预览该文件，请下载后查看。'};}
    el.append(v);
  }catch(e){el.textContent=e.message}
}
async function run(fn,btn){
  if(busy)return;
  seq++;
  busy=true;
  const original=btn?.innerHTML;
  if(btn){btn.disabled=true;if(btn.dataset.action==='zip')btn.querySelector('span').textContent='处理中…';else if(btn.dataset.action==='submit'||btn.type==='submit')btn.textContent='处理中…'}
  try{await fn()}
  catch(e){toast(e.message);if(e.status===409&&!session?.admin&&session)await refreshStudent().catch(()=>{})}
  finally{busy=false;if(btn&&btn.isConnected){btn.disabled=false;btn.innerHTML=original}if(main.querySelector('.choose'))syncChecks()}
}
document.addEventListener('click',e=>{
  const btn=e.target.closest('button[data-action]');if(!btn)return;
  const {action:a,id}=btn.dataset;
  if(a==='dismiss'){modal.close();return}
  if(busy)return;
  if(a==='help'){help();return}
  if(a==='view'){preview(findFile(id));return}
  run(async()=>{
    switch(a){
      case 'teacher':teacherDialog();break;
      case 'logout':try{await api(a)}finally{reset()}break;
      case 'refresh':if(session.admin)await loadJobs();else await refreshStudent();toast('已刷新');break;
      case 'edit':editing=true;draft=[...state.receipt.files];studentPage();break;
      case 'cancel':editing=false;draft=[];studentPage();break;
      case 'remove':draft.splice(Number(id),1);drawDraft();break;
      case 'submit':await submit();break;
      case 'get':await save(await api('file',{id},null,true),findFile(id).name);break;
      case 'close':
        if(await confirmAction('提前截止作业？','截止后学生不能再提交或修改，已收到的文件会保留。','确认截止')){
          await api('close',{job:Number(id)});await loadJobs();toast('已截止');
        }break;
      case 'reviewTab':case 'closeTab':case 'publishTab':
        if(tab===a.slice(0,-3))return;
        if(tab==='publish'&&(draft.length||$('title').value||$('body').value)&&!await confirmAction('离开布置页面？','未发布的内容将丢失。','离开'))return;
        tab=a.slice(0,-3);draft=[];await loadJobs();break;
      case 'class':case 'selectAll':{
        const boxes=[...(a==='class'?btn.closest('details'):main).querySelectorAll('.choose')];
        const value=!boxes.every(b=>b.checked);boxes.forEach(b=>b.checked=value);syncChecks();break;
      }
      case 'probe':{
        if(!session?.admin||!await confirmAction('检测文件传输','将自动生成 10 MB 测试数据，上传后下载比对并清理。约使用 27 MB 流量，不会发布作业。','开始检测'))break;
        const sample=new Uint8Array(10000000);
        for(let i=0;i<sample.length;i+=65536)crypto.getRandomValues(sample.subarray(i,i+65536));
        await cloudCommit('probe',{},[new File([sample],'传输检测.txt')],session);
        show('文件传输正常','<p>10 MB 测试文件已上传，下载后逐字节比对一致。已请求清理测试文件。</p>');
        break;
      }
      case 'archive':await makeArchive(jobById());break;
      case 'archiveVerify':chooseArchive(jobById());break;
      case 'archiveClear':askClear(jobById());break;
      case 'archiveRetry':await purgeArchive(jobById());break;
      case 'zip':{
        const ids=[...main.querySelectorAll('.choose:checked')].map(b=>b.value);
        const name=jobById().title.replace(/[\\/:*?"<>|]/g,'_')+'.zip';
        if(window.PRACTICE_CLOUD)await cloudZip(ids,name);
        else await save(await api('zip',{job:selected,ids},null,true),name);
        break;
      }
    }
  },btn);
});
window.addEventListener('beforeunload',e=>{if(archiving){e.preventDefault();e.returnValue=true}});
window.addEventListener('pagehide',()=>{if(session)api('logout').catch(()=>{});reset()});
window.addEventListener('pageshow',e=>{if(e.persisted)reset()});
let polling=false;
async function tick(){
  if(!session||busy||polling||document.hidden)return;
  polling=true;
  try{
    if(!session.admin)await refreshStudent();
    else if(!modal.open){
      if(window.PRACTICE_CLOUD){
        const latest=await api('capacity');
        if(!session?.admin||busy||!$('capacity'))return;
        capacityState=latest;$('capacity').innerHTML=capacityHTML();
      }
      if(tab==='publish')return;
      const j=tab==='review'?jobById():jobs[0],tag=main.querySelector('.badge');
      if(j&&tag&&tag.outerHTML!==badge(j)){
        tag.outerHTML=badge(j);
        if(tab==='review'||!openJob())await loadJobs();
      }
    }
  }catch(e){toast(e.message)}finally{polling=false}
}
setInterval(tick,window.PRACTICE_CLOUD?60000:10000);
if(window.PRACTICE_CLOUD)setInterval(()=>{
  if(session&&!session.admin&&state?.job&&state.job.end<=Date.now()+offset)tick();
},2000);
document.addEventListener('visibilitychange',tick);
function teacherDialog(){
  show('教师登录',`<form id="teacher" autocomplete="off"><p><label for="password">教师口令</label><input type="password" required id="password" autocomplete="off" placeholder="请输入教师口令"></p><div class="error" id="teacherError" role="alert"></div><div class="actions">${B('dismiss','取消','line')}<button type="submit" class="primary">登录</button></div></form>`);
  $('password').focus();
  $('teacher').onsubmit=async e=>{
    e.preventDefault();if(busy)return;
    const box=$('teacherError');busy=true;
    try{
      const info=await api('teacher',{password:$('password').value});
      if(!box.isConnected||!modal.open)return;
      session=info;modal.close();navigation();main.className='';
      main.innerHTML='<p class="note">正在读取作业…</p>';await loadJobs();
    }catch(err){if(session){reset();toast(err.message)}else box.textContent=err.message}
    finally{busy=false}
  };
}
loginPage();
