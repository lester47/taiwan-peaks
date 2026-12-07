(() => {
  'use strict';
  const DB='taiwan-peaks-journal-v1', STORE='peaks', MAX=3;
  let dbRequest, urls=[], installed=false;
  const $=(s,p=document)=>p.querySelector(s);
  const valid=n=>Number.isInteger(n)&&n>=1&&n<=100;
  const model=n=>({n,visited:false,date:'',photos:[]});
  function db(){
    if(dbRequest)return dbRequest;
    dbRequest=new Promise((ok,no)=>{
      let r;
      try{r=indexedDB.open(DB,1)}catch(e){no(e);return}
      r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains(STORE))r.result.createObjectStore(STORE,{keyPath:'n'})};
      r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);r.onblocked=()=>no(new Error('storage blocked'));
    }).catch(e=>{dbRequest=null;throw e});
    return dbRequest;
  }
  async function all(){
    const d=await db();
    return new Promise((ok,no)=>{let r=d.transaction(STORE).objectStore(STORE).getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
  }
  async function change(n,fn){
    if(!valid(n))throw Error('invalid peak');
    const d=await db();
    return new Promise((ok,no)=>{
      const tx=d.transaction(STORE,'readwrite'),s=tx.objectStore(STORE),r=s.get(n);
      let next,err;
      tx.oncomplete=()=>ok(next);tx.onabort=()=>no(err||tx.error||Error('transaction aborted'));
      r.onsuccess=()=>{try{next=fn(r.result||model(n));s.put(next)}catch(e){err=e;tx.abort()}};
    });
  }
  const make=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt)e.textContent=txt;return e};
  function broadcast(data){
    const ids=data.filter(p=>p.visited).map(p=>p.n);
    const out=$('#my-peaks-total');if(out)out.textContent='本機已標記 '+ids.length+' 座';
    window.dispatchEvent(new CustomEvent('my-peaks:changed',{detail:ids}));
    return ids;
  }
  async function encode(f){
    if(!['image/jpeg','image/png','image/webp'].includes(f.type)||!f.size||f.size>16*1024*1024)throw Error('請選 JPEG、PNG 或 WebP，單張不超過 16 MB。');
    let source, clean=()=>{};
    try{
      const bitmap=await createImageBitmap(f,{imageOrientation:'from-image'});source=bitmap;clean=()=>bitmap.close();
    }catch{
      const url=URL.createObjectURL(f);
      try{const im=new Image();im.src=url;await im.decode();source=im;clean=()=>URL.revokeObjectURL(url)}catch(e){URL.revokeObjectURL(url);throw Error('這張照片無法讀取。')}
    }
    try{
      const ratio=Math.min(1,1280/Math.max(source.width,source.height));
      const c=make('canvas');c.width=Math.max(1,Math.round(source.width*ratio));c.height=Math.max(1,Math.round(source.height*ratio));
      const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(source,0,0,c.width,c.height);
      const blob=await new Promise(resolve=>c.toBlob(resolve,'image/jpeg',.83));
      if(!blob)throw Error('照片無法儲存。');
      return {id:crypto.randomUUID(),blob};
    }finally{clean()}
  }
  function mount(article,n,initial,available){
    let data=initial||model(n),busy=false,thumbURLs=[];
    const title=$('h2',article)?.textContent||'這座山';
    const panel=make('section','journal');
    const heading=make('h3','', '我的百岳紀錄');
    const note=make('p','journal-note','只存在這個瀏覽器，不上傳、不公開。每座可留 3 張照片。');
    const bar=make('div','journal-bar'),check=make('input');check.id='visited-'+n;check.type='checkbox';
    const checkLabel=make('label','');checkLabel.append(check,document.createTextNode(' 我爬過'));
    const date=make('input');date.id='date-'+n;date.type='date';
    const dateLabel=make('label','','登頂日期（選填）');dateLabel.append(date);
    bar.append(checkLabel,dateLabel);
    const drop=make('div','journal-add');drop.tabIndex=0;drop.setAttribute('aria-label','此處可貼上 '+title+' 的照片');
    const file=make('input');file.id='photo-file-'+n;file.type='file';file.accept='image/jpeg,image/png,image/webp';file.multiple=true;file.className='journal-file';
    const open=make('label','journal-photo-label','＋ 選擇照片');open.htmlFor=file.id;
    drop.append(file,open,make('span','','或點這裡後按 Ctrl＋V 貼上照片'));
    const gallery=make('div','journal-photos'),status=make('p','journal-status');status.setAttribute('role','status');
    panel.append(heading,note,bar,drop,gallery,status);article.append(panel);
    const sync=()=>{
      check.checked=data.visited;check.disabled=busy||!available;
      date.value=data.date;date.disabled=busy||!available||!data.visited;
      file.disabled=busy||!available||data.photos.length>=MAX;
      open.classList.toggle('is-disabled',file.disabled);
      open.textContent=data.photos.length>=MAX?'照片已達 3 張':'＋ 選擇照片';
    };
    function display(){
      thumbURLs.forEach(URL.revokeObjectURL);thumbURLs=[];gallery.replaceChildren();
      data.photos.forEach((f,i)=>{
        const fig=make('figure','journal-thumb'),link=make('a'),img=make('img');
        const url=URL.createObjectURL(f.blob);thumbURLs.push(url);urls.push(url);
        img.src=url;img.alt=title+' 的個人登山照 '+(i+1);img.loading='lazy';link.href=url;link.target='_blank';link.rel='noopener';link.append(img);
        const remove=make('button','','移除照片 '+(i+1));remove.type='button';
        remove.onclick=()=>save(r=>({...r,photos:r.photos.filter(p=>p.id!==f.id)}),'照片已移除。');
        fig.append(link,remove);gallery.append(fig);
      });sync();
    }
    async function save(fn,saved){
      if(busy||!available)return;
      busy=true;sync();
      try{data=await change(n,fn);status.textContent=saved;display();broadcast(await all())}
      catch(e){status.textContent='沒有儲存：'+(e.name==='QuotaExceededError'?'本機空間不足。':String(e.message||'瀏覽器無法儲存。'));display()}
      finally{busy=false;sync()}
    }
    async function add(files){
      if(!files.length||busy||!available)return;
      if(data.photos.length>=MAX){status.textContent='每座最多 3 張，先移除一張再加。';return}
      const subset=files.slice(0,MAX-data.photos.length);let photos;
      busy=true;sync();status.textContent='正在準備照片…';
      try{photos=await Promise.all(subset.map(encode))}
      catch(e){status.textContent=e.message||'這張照片無法處理。'}
      finally{busy=false;sync()}
      if(photos)await save(r=>({...r,photos:[...r.photos,...photos].slice(0,MAX)}),files.length>subset.length?'已儲存可容納的照片，其餘未加。':'照片已儲存在這個瀏覽器。');
    }
    check.onchange=()=>{const visited=check.checked;save(r=>({...r,visited}),visited?'已標記為爬過。':'已取消標記，照片仍保留。')};
    date.onchange=()=>{const value=date.value;save(r=>({...r,date:value}),'日期已儲存。')};
    file.onchange=()=>{const files=[...file.files];file.value='';add(files)};
    drop.onclick=e=>{if(e.target===drop||e.target.tagName==='SPAN')drop.focus()};
    drop.addEventListener('paste',e=>{const files=[...(e.clipboardData?.items||[])].filter(x=>x.kind==='file'&&x.type.startsWith('image/')).map(x=>x.getAsFile()).filter(Boolean);if(files.length){e.preventDefault();add(files)}});
    if(!available)status.textContent='這個瀏覽器目前無法儲存紀錄。請使用可保留網站資料的瀏覽器視窗。';
    display();
  }
  async function init(){
    if(installed)return;
    installed=true;
    let rows=[],available=true;
    try{rows=await all()}catch{available=false;}
    if(available)broadcast(rows);else window.dispatchEvent(new CustomEvent('my-peaks:changed',{detail:null}));
    if(!available&&$('#my-peaks-total'))$('#my-peaks-total').textContent='此瀏覽器無法儲存個人紀錄';
    const lookup=new Map(rows.map(r=>[r.n,r]));
    for(const el of document.querySelectorAll('article[id^="item-"]')){let n=Number(el.id.slice(5));if(valid(n))mount(el,n,lookup.get(n),available)}
  }
  window.addEventListener('pagehide',e=>{if(!e.persisted){urls.forEach(URL.revokeObjectURL);urls=[]}});
  window.addEventListener('pageshow',async e=>{if(e.persisted){location.reload()}});
  // An article may have updated the shared journal in another tab.
  window.addEventListener('focus',async()=>{
    if(!document.getElementById('atlas'))return;
    try{broadcast(await all())}catch{window.dispatchEvent(new CustomEvent('my-peaks:changed',{detail:null}))}
  });
  if (document.querySelector('article[id^="item-"]')) {
    const notes = document.createElement('script');
    notes.src = 'field-notes.js';
    document.head.append(notes);
  }
  if(window.mountPeakBackup)window.mountPeakBackup({db,all,broadcast});
  init();
})();
