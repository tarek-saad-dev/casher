'use client';

import {useCallback,useLayoutEffect,useRef,useState} from 'react';

type PreviewInput={key:string;eligible:boolean;clientId?:number;code:string;serviceId?:number;originalPrice?:number};
type Quote={key:string;serviceId:number;originalPrice:number};
type PreviewError={key:string;message:string};

/** Read-only preview is tied to one uninterrupted cashier/cart context.
 * Abort is only a resource optimization: generation checks also reject a
 * response already buffered by the browser, including A → B → A changes.
 */
export function useCutClubVoucherPreview(input:PreviewInput){
  const [quote,setQuote]=useState<Quote|null>(null);
  const [error,setError]=useState<PreviewError|null>(null);
  const [busy,setBusy]=useState(false);
  const pending=useRef<AbortController|null>(null);
  const generation=useRef(0);
  const invalidate=useCallback(()=>{
    ++generation.current;
    pending.current?.abort();
    pending.current=null;
  },[]);
  const cancel=useCallback(()=>{
    invalidate();setQuote(null);setError(null);setBusy(false);
  },[invalidate]);
  const {key,eligible,clientId,code,serviceId,originalPrice}=input;
  useLayoutEffect(()=>{
    cancel();
    return invalidate;
  },[key,eligible,clientId,code,serviceId,originalPrice,cancel,invalidate]);
  const preview=useCallback(async():Promise<boolean>=>{
    if(!eligible||pending.current||clientId==null||serviceId==null||originalPrice==null)return false;
    const controller=new AbortController();
    const token=++generation.current;
    pending.current=controller;
    setBusy(true);setQuote(null);setError(null);
    const current=()=>generation.current===token&&!controller.signal.aborted;
    try{
      const response=await fetch('/api/pos/cut-club/staging-mode',{method:'POST',headers:{'Content-Type':'application/json'},
        credentials:'same-origin',cache:'no-store',signal:controller.signal,body:JSON.stringify({clientId,code})});
      if(!current())return false;
      const data=await response.json();
      if(!current())return false;
      if(!response.ok||data?.serviceId!==serviceId||data?.originalPrice!==originalPrice)
        throw Error(response.ok?'اختار الخدمة المستحقة بالسعر الحالي فقط':typeof data?.error==='string'?data.error:'تعذر التحقق من القسيمة');
      setQuote({key,serviceId,originalPrice});
      return true;
    }catch(e){
      if(current())setError({key,message:e instanceof Error?e.message:'تعذر التحقق من القسيمة'});
      return false;
    }finally{
      if(current()){pending.current=null;setBusy(false);}
    }
  },[key,eligible,clientId,code,serviceId,originalPrice]);
  return {quote:eligible&&quote?.key===key?quote:null,error:eligible&&error?.key===key?error:null,busy,preview,cancel};
}
