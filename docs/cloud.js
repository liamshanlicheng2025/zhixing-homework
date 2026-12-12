'use strict';
async function recoverPart(route,meta,identity){
  for(let attempt=0;;attempt++){
    if(session!==identity)throw Error('会话已结束。');
    try{return await api(route,meta)}
    catch(e){
      if(attempt>=2||(e.status&&e.status<500))throw e;
      await new Promise(resolve=>setTimeout(resolve,650*(attempt+1)));
    }
  }
}
async function encodeSlice(blob){
  const bytes=new Uint8Array(await blob.arrayBuffer());
  if(bytes.toBase64)return bytes.toBase64();
  let text='';
  for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(text);
}
async function readCloudFile(meta,identity){
  const read=part=>recoverPart('file',{...meta,part},identity);
  const first=await read(0),parts=[first];
  for(let i=1;i<first.count;i+=4){
    const batch=await Promise.all(Array.from({length:Math.min(4,first.count-i)},(_,j)=>read(i+j)));
    parts.push(...batch);
  }
  const data=parts.map(({data})=>Uint8Array.fromBase64?Uint8Array.fromBase64(data):Uint8Array.from(atob(data),c=>c.charCodeAt(0)));
  const blob=new Blob(data,{type:first.type});
  if(blob.size!==first.size)throw Error('文件传输不完整，请重试。');
  return new Response(blob,{headers:{'Content-Type':first.type}});
}
async function cloudCommit(route,meta,files,identity){
  const uploads=[];
  try{
    for(const [i,file] of files.entries()){
      if(session!==identity)throw Error('会话已结束。');
      const {id,partSize}=await api('begin',{name:file.name,size:file.size,job:meta.job||0});
      uploads.push(id);
      const button=main.querySelector(route==='probe'?'[data-action="probe"]':'#publish [type=submit],[data-action="submit"]');
      const count=Math.ceil(file.size/partSize);
      let completed=0;
      async function send(part){
        const data=await encodeSlice(file.slice(part*partSize,(part+1)*partSize));
        await recoverPart('part',{id,part,data},identity);
        if(button)button.textContent='上传中 '+(i+1)+' / '+files.length+' · '+Math.round(100*(++completed)/count)+'%';
      }
      for(let p=0;p<count;p+=3){
        const results=await Promise.allSettled(Array.from({length:Math.min(3,count-p)},(_,j)=>send(p+j)));
        const rejected=results.find(r=>r.status==='rejected');
        if(rejected)throw rejected.reason;
      }
      await recoverPart('finish',{id},identity);
    }
    if(session!==identity)throw Error('会话已结束。');
    if(route==='probe'){
      const btn=main.querySelector('[data-action="probe"]');
      if(btn)btn.textContent='正在回读并核对…';
      const result=await readCloudFile({id:uploads[0],probe:true},identity);
      const actual=new Uint8Array(await result.arrayBuffer()),input=new Uint8Array(await files[0].arrayBuffer());
      if(actual.length!==input.length||actual.some((x,i)=>x!==input[i]))throw Error('回读结果不一致，请稍后再试。');
      await api('discard',{ids:uploads});
      return true;
    }
    return await api(route,{...meta,uploads});
  }catch(err){
    if(uploads.length&&session===identity)await api('discard',{ids:uploads}).catch(()=>{});
    throw err;
  }
}

// Non-compressed ZIP. Streaming keeps large batches off the Workers CPU budget.
const crcTable=Uint32Array.from({length:256},(_,i)=>{
  for(let k=0;k<8;k++)i=i&1?0xedb88320^(i>>>1):i>>>1;
  return i>>>0;
});
function packFields(...values){
  const a=new Uint8Array(values.reduce((sum,[n])=>sum+n,0)),v=new DataView(a.buffer);
  let offset=0;
  for(const [n,value] of values){
    if(n===2)v.setUint16(offset,value,true);
    else if(n===4)v.setUint32(offset,value,true);
    else v.setBigUint64(offset,BigInt(value),true);
    offset+=n;
  }
  return a;
}
async function browserZip(rows,write,read){
  const enc=new TextEncoder(),central=[],max=0xffffffff;
  let position=0;
  async function put(chunk){await write(chunk);position+=chunk.byteLength}
  for(const row of rows){
    const path=enc.encode(row.path),start=position;
    const date=new Date(row.stamp+28800000);
    const common=packFields([2,start>=max?45:20],[2,0x808],[2,0],
      [2,date.getUTCHours()*2048+date.getUTCMinutes()*32+(date.getUTCSeconds()>>1)],
      [2,(date.getUTCFullYear()-1980)*512+(date.getUTCMonth()+1)*32+date.getUTCDate()]);
    await put(packFields([4,0x04034b50]));await put(common);
    await put(packFields([4,0],[4,0],[4,0],[2,path.length],[2,0]));await put(path);
    const stream=await read(row),reader=stream.getReader();
    let crc=-1,size=0;
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      for(let i=0;i<value.length;i++)crc=crcTable[(crc^value[i])&255]^(crc>>>8);
      size+=value.length;await put(value);
    }
    if(size!==row.size)throw Error('文件传输不完整，请重新下载。');
    const counts=packFields([4,(crc^-1)>>>0],[4,size],[4,size]);
    await put(packFields([4,0x08074b50]));await put(counts);
    const extra=start>=max?packFields([2,1],[2,8],[8,start]):new Uint8Array();
    central.push(packFields([4,0x02014b50],[2,45]),common,counts,
      packFields([2,path.length],[2,extra.length],[2,0],[2,0],[2,0],[4,0],[4,Math.min(start,max)]),path,extra);
  }
  const begin=position,n=rows.length;
  await put(new Uint8Array(await new Blob(central).arrayBuffer()));
  const bytes=position-begin;
  if(begin>=max||n>=65535||bytes>=max){
    const here=position;
    await put(packFields([4,0x06064b50],[8,44],[2,45],[2,45],[4,0],[4,0],[8,n],[8,n],[8,bytes],[8,begin],
      [4,0x07064b50],[4,0],[8,here],[4,1]));
  }
  await put(packFields([4,0x06054b50],[2,0],[2,0],[2,Math.min(n,65535)],[2,Math.min(n,65535)],[4,Math.min(bytes,max)],[4,Math.min(begin,max)],[2,0]));
}
async function cloudZip(ids,name){
  const selected=new Set(ids),rows=[];
  for(const e of entries)for(const f of e.files)if(selected.has(f.id)){
    rows.push({...f,path:'初'+e.grade+'/'+e.room+'班/'+e.name+'/'+f.name,stamp:e.stamp});
  }
  const parts=[];let disk,n=0;
  try{
    if(window.showSaveFilePicker&&window.isSecureContext){
      const handle=await window.showSaveFilePicker({suggestedName:name,types:[{description:'ZIP 压缩包',accept:{'application/zip':['.zip']}}]});
      disk=await handle.createWritable();
    }else if(rows.reduce((a,b)=>a+b.size,0)>500*1024*1024){
      throw Error('当前浏览器请分批下载，每批至多 500 MB，或用电脑版 Chrome / Edge。');
    }
    await browserZip(rows,b=>disk?disk.write(b):parts.push(b),async row=>{
      main.querySelector('[data-action="zip"] span').textContent='打包中 '+(++n)+' / '+rows.length;
      return (await api('file',{id:row.id},null,true)).body;
    });
    if(disk)await disk.close();
    else{
      const a=document.createElement('a');a.download=name;
      a.href=URL.createObjectURL(new Blob(parts,{type:'application/zip'}));a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    }
  }catch(e){
    if(disk)await disk.abort().catch(()=>{});
    if(e.name!=='AbortError')throw e;
  }
}
