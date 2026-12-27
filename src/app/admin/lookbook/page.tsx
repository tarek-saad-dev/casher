'use client';
import { useEffect,useState,type FormEvent } from 'react';
import type { LookbookCopy,LookbookEntry,LookbookState } from '@/lib/lookbook/contract';
const blank:LookbookCopy={titleAr:'',titleEn:'',descriptionAr:'',descriptionEn:'',styleTag:'',lengthTag:'',sortOrder:0,state:'draft'};
const statuses:Record<LookbookState,string>={draft:'?????',published:'?????',archived:'?????'};
const fieldClass='w-full rounded-lg border border-border bg-background px-3 py-2 text-sm';
export default function LookbookPage(){
  const [entries,setEntries]=useState<LookbookEntry[]>([]);
  const [copy,setCopy]=useState<LookbookCopy>(blank);
  const [selected,setSelected]=useState<LookbookEntry|null>(null);
  const [file,setFile]=useState<File|null>(null);
  const [approved,setApproved]=useState(false);
  const [busy,setBusy]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [message,setMessage]=useState('');
  async function refresh(){
    setLoaded(false);setMessage('');
    try{const r=await fetch('/api/admin/lookbook',{cache:'no-store'});if(!r.ok)throw new Error();const data=await r.json();setEntries(data.entries);setLoaded(true);}
    catch{setMessage('???? ????? ???? ??????. ???? ?? ????? ?????? ??????? ??????.');}
  }
  useEffect(()=>{void refresh();},[]);
  function select(entry:LookbookEntry){const {id: _id,revision:_revision,imageUrl:_imageUrl,...values}=entry;setSelected(entry);setCopy(values);setFile(null);setApproved(false);setMessage('');}
  function reset(){setSelected(null);setCopy(blank);setFile(null);setApproved(false);}
  async function save(e:FormEvent){e.preventDefault();if(busy||!loaded)return;setBusy(true);setMessage('');
    try{
      let r:Response;
      if(selected)r=await fetch('/api/admin/lookbook',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:selected.id,expectedRevision:selected.revision,copy})});
      else{if(!file||!approved)throw new Error('???? ???? ?????? ?????');const form=new FormData();form.set('image',file);form.set('approved','true');form.set('copy',JSON.stringify({...copy,state:'draft'}));r=await fetch('/api/admin/lookbook',{method:'POST',body:form});}
      if(!r.ok)throw new Error(r.status===409?'??????? ?????? ???? ??????? ??? ?????':'???? ?????? ???? ???????? ????? ???????');
      const data=await r.json() as {entry:LookbookEntry};setEntries(prev=>[...prev.filter(item=>item.id!==data.entry.id),data.entry].sort((a,b)=>a.sortOrder-b.sortOrder||a.id.localeCompare(b.id)));reset();setMessage('?? ?????');
    }catch(error){setMessage(error instanceof Error?error.message:'???? ?????');}finally{setBusy(false);}
  }
  const textFields=[['titleAr','??? ????? (??????)',128],['titleEn','??? ????? (English)',128],['descriptionAr','????? ???????',600],['descriptionEn','????? ??????????',600],['styleTag','??? ?????',64],['lengthTag','??? ?????',32]] as const;
  return <main dir="rtl" className="mx-auto w-full max-w-6xl space-y-5 p-2 md:p-4">
    <header className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-bold">CUT Lookbook</h1><p className="text-sm text-muted-foreground">????? ??? ?????? ????? ?????? ??? ??????</p></div><button type="button" className="rounded-lg border px-4 py-2" disabled={busy} onClick={()=>{reset();void refresh();}}>?????</button></header>
    {message&&<p role="status" className="rounded-lg border border-border p-3 text-sm">{message}</p>}
    <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
      <section className="space-y-3 rounded-xl border border-border p-4"><h2 className="font-bold">??????</h2>{loaded&&entries.length===0&&<p className="text-sm text-muted-foreground">?? ???? ???? ??? ????. ??? ??? ????.</p>}
        {entries.map(entry=><button type="button" key={entry.id} onClick={()=>select(entry)} disabled={busy} className="flex w-full items-center gap-3 rounded-lg border border-border p-2 text-right">
          {/* eslint-disable-next-line @next/next/no-img-element */}<img src={entry.imageUrl} alt="" loading="lazy" className="h-16 w-16 rounded object-cover"/><span className="flex-1"><span className="block font-bold">{entry.titleAr}</span><span className="text-xs text-muted-foreground">{statuses[entry.state]} � {entry.sortOrder}</span></span></button>)}
      </section>
      <form onSubmit={save} className="space-y-4 rounded-xl border border-border p-4"><div className="flex items-center justify-between"><h2 className="font-bold">{selected?'????? ?????':'????? ???'}</h2>{selected&&<button type="button" onClick={reset} disabled={busy}>????? ?????</button>}</div>
        {selected?(<img src={selected.imageUrl} alt={selected.titleAr} className="h-40 w-full rounded-lg object-contain"/>):<><label className="block text-sm">???? ?????<input type="file" accept="image/jpeg,image/png,image/webp" className={fieldClass} onChange={e=>setFile(e.target.files?.[0]??null)} required/></label><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={approved} onChange={e=>setApproved(e.target.checked)} required/>???? ?? CUT ?? ??? ??? ?????? ??? ?? ????? ??????</label></>}
        <div className="grid gap-3 sm:grid-cols-2">{textFields.map(([key,label,max])=><label className="block text-sm" key={key}>{label}<input value={copy[key]} maxLength={max} required={key==='titleAr'||key==='titleEn'} className={fieldClass} onChange={e=>setCopy(prev=>({...prev,[key]:e.target.value}))}/></label>)}</div>
        <label className="block text-sm">????? ?????<input type="number" min={0} max={100000} required value={copy.sortOrder} className={fieldClass} onChange={e=>setCopy(prev=>({...prev,sortOrder:Number(e.target.value)}))}/></label>
        {selected&&<label className="block text-sm">??????<select value={copy.state} className={fieldClass} onChange={e=>setCopy(prev=>({...prev,state:e.target.value as LookbookState}))}>{Object.entries(statuses).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>}
        <button type="submit" disabled={busy||!loaded} className="w-full rounded-lg bg-primary px-5 py-3 font-bold text-primary-foreground disabled:opacity-50">{busy?'???? ?????.':selected?'??? ?????????':'??? ??????'}</button>
      </form>
    </div>
  </main>;
}
