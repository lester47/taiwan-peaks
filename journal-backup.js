/* All backup processing happens in this browser. */
window.mountPeakBackup = function ({ db, all, broadcast }) {
  const panel = document.getElementById('peak-backup');
  if (!panel) return;
  const el = id => document.getElementById(id);
  const picker = el('backup-file'), status = el('backup-status'), preview = el('backup-preview');
  const apply = el('backup-apply'), overwrite = el('backup-overwrite');
  const MiB = 1024 * 1024, fileLimit = 256 * MiB, photoLimit = 16 * MiB;
  const format = 'taiwan-peaks-journal';
  let pending = null, generation = 0;
  function requireValue(ok, message) { if (!ok) throw Error(message); }
  function reset() {
    generation++;
    pending = null;
    preview.hidden = true;
    overwrite.checked = false;
    picker.value = '';
  }
  const base = row => ({n:row.n, visited:row.visited ?? false, date:row.date ?? '', photos:row.photos ?? []});
  function read64(blob) {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(Error('無法讀取照片。'));
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.readAsDataURL(blob);
    });
  }
  async function serialize(rows) {
    const records = [];
    let bytes = 0;
    for (const raw of rows) {
      const row = base(raw), photos = [];
      for (const {id,blob} of row.photos) {
        bytes += blob.size;
        requireValue(blob.size <= photoLimit && bytes * 4 / 3 < fileLimit,'照片總量超過此版本可處理的上限。');
        photos.push({id,type:blob.type,data:await read64(blob)});
      }
      records.push({...row,photos});
    }
    return records;
  }
  function validDate(s) {
    if (s === '') return true;
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(s+'T00:00:00Z');
    return Number.isFinite(+d) && d.toISOString().slice(0,10)===s;
  }
  async function parseBackup(file) {
    requireValue(file.size>0 && file.size<=fileLimit,'備份檔須在 256 MB 以內。');
    const payload = JSON.parse(await file.text());
    requireValue(payload?.format===format && payload.version===1,'不支援的備份格式或版本。');
    requireValue(Array.isArray(payload.records) && payload.records.length<=100,'山峰紀錄數量有誤。');
    const seen = new Set(), rows = [];
    for (const r of payload.records) {
      requireValue(r && Number.isInteger(r.n) && r.n>=1 && r.n<=100 && !seen.has(r.n),'山號無效或重複。');
      seen.add(r.n);
      requireValue(typeof r.visited==='boolean' && validDate(r.date) && Array.isArray(r.photos) && r.photos.length<=3,'登頂狀態、日期或照片數量有誤。');
      const ids = new Set(), photos = [];
      for (const f of r.photos) {
        requireValue(f && typeof f.id==='string' && /^[\w-]{1,100}$/.test(f.id) && !ids.has(f.id),'照片識別碼無效或重複。');
        ids.add(f.id);
        requireValue(['image/jpeg','image/png','image/webp'].includes(f.type) && typeof f.data==='string' && f.data.length<=4*Math.ceil(photoLimit/3),'照片格式或大小有誤。');
        const binary=atob(f.data);
        requireValue(binary.length>0 && binary.length<=photoLimit && btoa(binary)===f.data,'照片編碼有誤。');
        const signature = f.type==='image/jpeg' ? binary.startsWith('\xff\xd8\xff') : f.type==='image/png' ? binary.startsWith('\x89PNG\r\n\x1a\n') : binary.startsWith('RIFF') && binary.slice(8,12)==='WEBP';
        requireValue(signature,'照片內容與聲明類型不符。');
        const blob=new Blob([Uint8Array.from(binary,c=>c.charCodeAt(0))],{type:f.type});
        const url=URL.createObjectURL(blob);
        try { const img=new Image(); img.src=url; await img.decode(); requireValue(img.naturalWidth>0 && img.naturalHeight>0,'無法解碼照片。'); }
        finally { URL.revokeObjectURL(url); }
        photos.push({id:f.id,blob});
      }
      rows.push({n:r.n,visited:r.visited,date:r.date,photos});
    }
    return rows;
  }
  function samePhoto(a,b) { return a?.type===b.type && a.data===b.data; }
  function plan(local,incoming,encodedLocal,encodedIncoming,replace) {
    const lookup=new Map(local.map(r=>[r.n,base(r)]));
    const snapshots=new Map(encodedLocal.map(r=>[r.n,r]));
    const writes=[], conflicts=[], added=[];
    let skipped=0;
    incoming.forEach((r,i)=>{
      const existing=lookup.get(r.n);
      if (!existing) {writes.push(r);added.push(r.n);return;}
      const old=snapshots.get(r.n), src=encodedIncoming[i];
      const different=existing.visited!==r.visited || Boolean(r.date && existing.date && existing.date!==r.date);
      let conflict=different;
      const photos=[...existing.photos];
      r.photos.forEach((p,j)=>{
        const at=photos.findIndex(other=>other.id===p.id);
        if(at>=0) {
          const oldPhoto=old.photos.find(f=>f.id===p.id);
          if (!samePhoto(oldPhoto,src.photos[j])) {conflict=true;if(replace)photos[at]=p;}
        } else if(photos.length<3) photos.push(p);
        else {conflict=true;skipped++;}
      });
      if(conflict)conflicts.push(r.n);
      const next={...existing,visited:replace?r.visited:existing.visited,date:(replace?r.date||existing.date:existing.date||r.date),photos};
      if(next.visited!==existing.visited || next.date!==existing.date || photos.length!==existing.photos.length || photos.some((p,j)=>p!==existing.photos[j]))writes.push(next);
    });
    return {writes,added,conflicts,skipped};
  }
  function show() {
    const p=pending, result=plan(p.local,p.incoming,p.old,p.source,overwrite.checked);
    el('backup-summary').textContent='備份 '+p.incoming.length+' 座；新增 '+result.added.length+' 座，將寫入 '+result.writes.length+' 座。衝突山號：'+(result.conflicts.join('、')||'無')+'。因每座三張上限略過 '+result.skipped+' 張新照片。';
  }
  // Keep the single transaction active while comparing actual Blob bytes. No write is
  // queued until every local record still matches the snapshot the user reviewed.
  async function commit(p,replace) {
    const database=await db();
    return new Promise((resolve,reject)=>{
      const tx=database.transaction('peaks','readwrite'), store=tx.objectStore('peaks');
      let checking=true, failure;
      function keepAlive() { if(checking)store.count().onsuccess=keepAlive; }
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(failure||tx.error||Error('寫入失敗。'));
      const request=store.getAll();
      request.onsuccess=async()=>{
        keepAlive();
        try {
          const fresh=await serialize(request.result);
          requireValue(JSON.stringify(fresh)===JSON.stringify(p.old),'本機資料已變動，請重新選檔預覽。');
          const result=plan(request.result,p.incoming,fresh,p.source,replace);
          // Put from an IndexedDB success callback, where the transaction is active.
          store.count().onsuccess=()=>{try{for(const row of result.writes)store.put(row);}catch(e){failure=e;tx.abort();}};
        } catch(e){failure=e;tx.abort();}
        finally{checking=false;}
      };
    });
  }
  el('backup-export').onclick=async()=>{
    try {
      const records=await serialize(await all());
      const file=new Blob([JSON.stringify({format,version:1,records})],{type:'application/json'});
      requireValue(file.size<=fileLimit,'備份超過 256 MB。');
      const url=URL.createObjectURL(file),a=document.createElement('a');
      a.href=url;a.download='台灣百岳-登頂備份-'+new Date().toISOString().slice(0,10)+'.json';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      status.textContent='已產生 '+records.length+' 座的備份，請自行保管。';
    } catch(e){status.textContent='匯出失敗：'+e.message;}
  };
  picker.onchange=async()=>{
    const file=picker.files[0];reset();const token=generation;
    if(!file)return;
    status.textContent='正在檢查備份…';
    try {
      const incoming=await parseBackup(file), local=await all();
      const old=await serialize(local), source=await serialize(incoming);
      if(token!==generation)return;
      pending={incoming,local,old,source};preview.hidden=false;show();status.textContent='已驗證，請檢視後確認。';
    }catch(e){if(token===generation)status.textContent='匯入失敗：'+e.message;}
  };
  overwrite.onchange=()=>{if(pending)show();};
  el('backup-cancel').onclick=()=>{reset();status.textContent='已取消，本機資料未變動。';};
  apply.onclick=async()=>{
    if(!pending||apply.disabled)return;
    const p=pending,replace=overwrite.checked;
    for(const control of [apply,picker,overwrite,el('backup-cancel')])control.disabled=true;
    try {await commit(p,replace);reset();broadcast(await all());status.textContent='匯入完成。';}
    catch(e){reset();status.textContent='匯入失敗：'+e.message;}
    finally{for(const control of [apply,picker,overwrite,el('backup-cancel')])control.disabled=false;}
  };
};
