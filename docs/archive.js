'use strict';
// Capacity is decimal. A planning estimate never changes the server's upload ceiling.
const cohort=700,expectedPerStudent=3000000,perJob=cohort*expectedPerStudent,studentLimit=10000000;
const gb=n=>(n/1e9).toFixed(2)+' GB';
let capacityState=null,archiving=false;
function capacityHTML(){
  if(!window.PRACTICE_CLOUD||!capacityState)return '';
  const {used,cap}=capacityState,free=Math.max(0,cap-used),ratio=used/cap;
  const percentage=Math.min(100,Math.floor(1000*ratio)/10);
  const urgent=free<perJob||ratio>=0.8;
  const message=[ratio>=0.8?'已达到容量的 80%，请及时归档。':'',
    free<perJob?'剩余空间不足预计的一次作业，请在发布前清理已核验的归档。':''].join('');
  return `<section class="capacity${urgent?' alert':''}"><div class="row spread wrap">
    <strong>云端空间　${gb(used)} / ${gb(cap)}</strong><span>剩余 ${gb(free)}</span>${B('probe','检测文件传输','line')}
    </div><progress aria-label="空间已用 ${percentage}%" max="100" value="${percentage}"></progress>
    <div class="note">按 700 人、人均 3 MB 估算，一次 2.10 GB，20 次共 42 GB。每人合计最多 10 MB。请在每次截止后下载并核验归档，再清理云端文件，为下次作业腾出空间。</div>
    ${message?'<p role="alert">'+message+'</p>':''}</section>`;
}
function archiveCard(j){
  if(!window.PRACTICE_CLOUD||!j)return '';
  const ended=j.closed||j.end<=Date.now()+offset;
  const files=[...j.files,...entries.flatMap(e=>e.files)];
  if(!files.length)return '';
  const total=files.reduce((n,f)=>n+f.size,0);
  const info=entries.length+' 人 · '+files.length+' 个文件（含教师附件） · '+size({size:total});
  const actions=[];
  let copy='',title='作业归档';
  if(j.cleared){
    title=j.remaining?'归档已核验，正在清理':'已归档，云端原件已清理';
    copy='本地归档：'+j.savedName+'。学生姓名、提交时间和文件名已保留。';
    if(j.remaining){
      copy+=' 还有 '+j.remaining+' 个对象等待清理，系统也会定时重试。';
      actions.push(B('archiveRetry','继续清理','line','refresh'));
    }
  }else if(!ended){
    copy='截止后可将全部提交、教师附件及提交清单归档到电脑。';
  }else{
    copy='ZIP 包含全部学生提交、教师附件、作业说明和提交清单。请在电脑上操作。';
    if(j.verified){
      title='已核验本地归档';
      copy=date(j.verified)+' 核验通过 · '+j.savedName+'。确认本地文件可用后，才清理云端原件。';
      actions.push(B('archiveClear','清理云端原件','danger'));
    }
    if(j.ticket){
      copy+=' 待核验：'+j.draftName+'。请选择刚保存的 ZIP。';
      actions.push(B('archiveVerify','选择 ZIP 核验','primary','check'));
    }
    actions.push(B('archive',j.verified||j.ticket?'重新归档':'一键归档',j.verified||j.ticket?'line':'primary','download'));
  }
  return `<section class="panel archive"><div class="row spread wrap"><h2>${E(title)}</h2><small>${E(info)}</small></div>
    <p class="note">${E(copy)}</p>
    <div id="archiveProgress" hidden><p id="archiveStatus" role="status"></p><progress id="archiveMeter" max="100" value="0"></progress></div>
    <div class="actions" id="archiveButtons" ${actions.length?'':'hidden'}>${actions.join('')}</div>
    <input hidden type="file" accept=".zip" id="archiveLocal"></section>`;
}
function historicFile(f){
  return '<div class="file">'+I('file')+'<div>'+E(f.name)+'<small>'+size(f)+' · 见本地归档</small></div></div>';
}
const safeTitle=title=>Array.from(title.normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/gu,'_')).slice(0,48).join('').replace(/[. ]+$/,'')||'作业';
const csvCell=v=>{const x=String(v);return '"'+(/^[\s]*[=+@-]/.test(x)?"'":'')+x.replaceAll('"','""')+'"'};
function archiveRows(j,people){
  const root=date(j.start).slice(0,10)+'_'+safeTitle(j.title);
  const rows=[],csv=[['年级','班级','姓名','提交时间（北京时间）','文件名','字节数','归档位置']];
  const seen=new Set();
  function append(f,path,stamp){
    if(!f.id||seen.has(f.id))throw Error('文件清单有重复或缺失，请刷新。');
    seen.add(f.id);rows.push({...f,path:root+'/'+path,stamp});
  }
  for(const f of j.files)append(f,'教师附件/'+f.name,j.start);
  for(const e of people)for(const f of e.files){
    const path='初'+e.grade+'/'+e.room+'班/'+e.name+'/'+f.name;
    append(f,path,e.stamp);
    csv.push(['初'+e.grade,e.room+'班',e.name,date(e.stamp),f.name,f.size,path]);
  }
  const count=rows.length,bytes=rows.reduce((sum,f)=>sum+f.size,0);
  const doc=(name,value)=>{
    const blob=new Blob(['\ufeff'+value]);
    rows.push({path:root+'/'+name,blob,size:blob.size,stamp:j.closed||j.end});
  };
  doc('提交清单.csv',csv.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n');
  doc('作业说明.txt',[j.title,'开始时间　'+date(j.start),'截止时间　'+date(j.closed||j.end),'北京时间',
    '提交人数　'+people.length,'文件总数　'+count+'（含教师附件）','作业编号　'+j.id,'',j.body||''].join('\r\n'));
  return {rows,count,bytes,people:people.length,filename:root+'_'+j.id+'.zip'};
}

// Fixed-size block checksums make the check independent of network chunk boundaries.
async function checkedWriter(sink){
  const block=new Uint8Array(4*1024*1024),hashes=[];
  let length=0,total=0;
  async function flush(){
    if(!length)return;
    const chunk=block.slice(0,length);
    hashes.push(new Uint8Array(await crypto.subtle.digest('SHA-256',chunk)));
    await sink(chunk);
    length=0;
  }
  return {
    async write(bytes){
      total+=bytes.length;
      for(let i=0;i<bytes.length;){
        const n=Math.min(bytes.length-i,block.length-length);
        block.set(bytes.subarray(i,i+n),length);i+=n;length+=n;
        if(length===block.length)await flush();
      }
    },
    async finish(){
      await flush();
      const h=await crypto.subtle.digest('SHA-256',await new Blob(hashes).arrayBuffer());
      return {zipBytes:total,digest:Array.from(new Uint8Array(h),x=>x.toString(16).padStart(2,'0')).join('')};
    }
  };
}
async function inspectZip(file,report){
  const w=await checkedWriter(()=>{});
  const stride=4*1024*1024;
  for(let i=0;i<file.size;i+=stride){
    await w.write(new Uint8Array(await file.slice(i,i+stride).arrayBuffer()));
    report(Math.min(1,(i+stride)/file.size));
  }
  return w.finish();
}
function progress(label,value){
  const panel=$('archiveProgress');
  if(!panel)return;
  panel.hidden=false;$('archiveStatus').textContent=label;
  $('archiveMeter').value=Math.max(0,Math.min(100,Math.round(value*100)));
}
function setArchiveBusy(on){
  archiving=on;
  if($('chooser'))$('chooser').disabled=on;
  if($('archiveButtons'))$('archiveButtons').hidden=on;
  if(!on&&$('archiveProgress'))$('archiveProgress').hidden=true;
}
async function verifyLocal(j,file){
  if(!file||file.size!==j.draftBytes)throw Error('文件大小不符。请重新选择保存好的 ZIP。');
  const proof=await inspectZip(file,n=>progress('正在回读本地 ZIP 并核验内容 · '+Math.round(n*100)+'%',n));
  await api('archive-verify',{job:j.id,ticket:j.ticket,...proof});
}
function chooseArchive(j){
  const el=$('archiveLocal');
  el.value='';el.onchange=()=>{const file=el.files[0];if(file)run(async()=>{
    setArchiveBusy(true);
    try{await verifyLocal(j,file);await loadJobs();toast('核验通过。云端原件仍保留。')}
    finally{setArchiveBusy(false)}
  })};
  el.click();
}
async function makeArchive(j){
  if(!j||j.cleared||(!j.closed&&j.end>Date.now()+offset))throw Error('请先截止当前作业。');
  const suggested=date(j.start).slice(0,10)+'_'+safeTitle(j.title)+'_'+j.id+'.zip';
  let disk,handle,prepared=false;
  setArchiveBusy(true);
  const parts=[];
  try{
    if(window.showSaveFilePicker&&window.isSecureContext){
      handle=await window.showSaveFilePicker({suggestedName:suggested,types:[{description:'ZIP 压缩包',accept:{'application/zip':['.zip']}}]});
      if(!/\.zip$/i.test(handle.name))throw Error('请选择 .zip 文件名。');
    }
    progress('正在核对截止后的提交清单…',0);
    const fresh=await listEntries(j.id);
    const data=archiveRows(j,fresh);
    if(!handle&&data.bytes>500*1024*1024)throw Error('大于 500 MiB 的完整归档请在电脑上用 Chrome 或 Edge 保存。');
    if(handle)disk=await handle.createWritable();
    const writer=await checkedWriter(chunk=>disk?disk.write(chunk):parts.push(chunk));
    let index=0;
    await browserZip(data.rows,writer.write,async row=>{
      if(row.blob)return row.blob.stream();
      progress('正在写入 ZIP · '+(++index)+' / '+data.count+'　'+row.name,index/data.count);
      return (await api('file',{id:row.id},null,true)).body;
    });
    const proof=await writer.finish();
    const filename=handle?.name||data.filename;
    if(disk){await disk.close();disk=null}
    const {ticket}=await api('archive-prepare',{job:j.id,count:data.count,people:data.people,bytes:data.bytes,filename,...proof});
    prepared=true;
    if(handle){
      await verifyLocal({...j,ticket,draftBytes:proof.zipBytes},await handle.getFile());
      await loadJobs();toast('ZIP 已保存并核验。云端文件尚未删除。');
    }else{
      const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(parts,{type:'application/zip'}));
      a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
      await loadJobs();toast('保存完成后请点「选择 ZIP 核验」。');
    }
  }catch(e){
    if(disk)await disk.abort().catch(()=>{});
    if(prepared&&session)await loadJobs().catch(()=>{});
    if(e.name!=='AbortError')throw e;
  }finally{setArchiveBusy(false)}
}
function askClear(j){
  show('清理《'+j.title+'》的云端原件？',`<p>已核验 <b>${E(j.savedName)}</b>，包含 ${j.savedCount} 个文件。请先解压抽查，并确认本地备份可用。</p>
    <div class="warn">将删除本次作业全部学生文件和教师附件，清理后无法从网站恢复。保留作业信息、提交时间和文件名。</div>
    <label for="clearPhrase">请输入「确认清理」</label><input id="clearPhrase" autocomplete="off">
    <div class="actions">${B('dismiss','取消','line')}<button id="clearNow" class="danger" disabled>确认删除云端原件</button></div>`);
  const field=$('clearPhrase'),go=$('clearNow');
  field.oninput=()=>{go.disabled=field.value!=='确认清理'};
  go.onclick=()=>{if(field.value!=='确认清理')return;modal.close();run(()=>purgeArchive(j,field.value))};
  field.focus();
}
async function purgeArchive(j,phrase){
  setArchiveBusy(true);
  try{
    if(!j.cleared)await api('archive-clear',{job:j.id,receipt:j.receipt,confirm:phrase});
    let remaining=j.savedCount;
    do{
      progress('正在释放云端空间，请勿关闭页面…',1-remaining/Math.max(1,j.savedCount));
      ({remaining}=await api('archive-step',{job:j.id}));
    }while(remaining>0);
    await loadJobs();toast('已清理云端原件，提交记录已保留。');
  }catch(err){
    if(session)await loadJobs().catch(()=>{});
    throw err;
  }finally{setArchiveBusy(false)}
}
