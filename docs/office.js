'use strict';
// Read only text and embedded raster images. Never follow external links or execute document content.
async function officePreview(file,kind,container,makeURL){
  const error=()=>{throw Error('无法提取预览，可能是文档加密、损坏或过大。请下载原件。')};
  const data=await file.arrayBuffer(),view=new DataView(data),decoder=new TextDecoder();
  const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true),index=new Map();
  let end=data.byteLength-22,remaining=32*1024*1024;
  while(end>=Math.max(0,data.byteLength-65558)&&u32(end)!==0x06054b50)end--;
  if(end<0||u32(end)!==0x06054b50||u16(end+10)>10000)error();
  let p=u32(end+16);
  for(let n=u16(end+10);n>0;n--){
    if(u32(p)!==0x02014b50)error();
    const len=u16(p+28),name=decoder.decode(data.slice(p+46,p+46+len));
    index.set(name,{method:u16(p+10),bytes:u32(p+20),size:u32(p+24),at:u32(p+42)});
    p+=46+len+u16(p+30)+u16(p+32);
  }
  async function read(name){
    const e=index.get(name);
    if(!e||e.size>remaining||![0,8].includes(e.method)||!container.isConnected)error();
    const pos=e.at+30+u16(e.at+26)+u16(e.at+28);
    let stream=new Blob([data.slice(pos,pos+e.bytes)]).stream();
    if(e.method===8)stream=stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const result=new Uint8Array(e.size),reader=stream.getReader();let offset=0;
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      if(value.length+offset>e.size){await reader.cancel();error()}
      result.set(value,offset);offset+=value.length;
    }
    remaining-=offset;return result;
  }
  const xml=async name=>{
    const s=decoder.decode(await read(name));
    if(/<!DOCTYPE/i.test(s))error();
    const root=new DOMParser().parseFromString(s,'application/xml');
    if(root.querySelector('parsererror'))error();
    return root;
  };
  const nodes=(root,name)=>Array.from(root.getElementsByTagNameNS('*',name));
  const line=el=>nodes(el,'t').map(t=>t.textContent).join('');
  const put=(parent,tag,value)=>{const el=document.createElement(tag);el.textContent=value;parent.appendChild(el);return el};
  const fragment=document.createDocumentFragment();
  put(fragment,'p','内容预览 · 版式、公式和动画请下载原件查看');
  const names=[...index.keys()].sort(new Intl.Collator('en',{numeric:true}).compare);
  const pages=kind==='docx'?['word/document.xml']:names.filter(n=>kind==='pptx'?/^ppt\/slides\/slide\d+\.xml$/.test(n):/^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  if(!pages.length)error();
  const table=kind==='xlsx'&&index.has('xl/sharedStrings.xml')?nodes(await xml('xl/sharedStrings.xml'),'si').map(line):[];
  const images=names.filter(n=>/^(ppt|xl|word)\/media\/[^/]+\.(png|jpe?g|gif|webp)$/i.test(n));
  let imgCount=0;
  for(const [i,path] of pages.slice(0,150).entries()){
    const article=put(fragment,'article',''),root=await xml(path);
    if(kind!=='docx')put(article,'h3',(kind==='pptx'?'幻灯片 ':'工作表 ')+(i+1));
    if(kind==='xlsx'){
      const rows=nodes(root,'row').slice(0,500).map(row=>nodes(row,'c').map(cell=>{
        const val=nodes(cell,'v')[0]?.textContent||'';
        return cell.getAttribute('t')==='s'?table[Number(val)]:val||line(cell);
      }).join('\t'));
      put(article,'pre',rows.join('\n'));
    }else{
      put(article,'p',nodes(root,'p').map(line).join('\n'));
    }
    const rels=path.replace(/([^/]+)$/, '_rels/$1.rels');
    let list=images;
    if(kind==='pptx'){
      list=index.has(rels)?nodes(await xml(rels),'Relationship').map(r=>'ppt/'+(r.getAttribute('Target')||'').replace(/^\.\.\//,'')).filter(n=>images.includes(n)):[];
    }
    for(const name of list){
      if(imgCount>=32||index.get(name).size>remaining)continue;
      const img=put(article,'img','');
      img.src=makeURL(new Blob([await read(name)],{type:'image/'+name.split('.').pop().toLowerCase().replace('jpg','jpeg')}));
      img.alt='文档配图';imgCount++;
    }
    if(kind==='xlsx')images.length=0;
  }
  if(pages.length>150)put(fragment,'p','已显示前 150 页');
  container.replaceChildren(fragment);
}
