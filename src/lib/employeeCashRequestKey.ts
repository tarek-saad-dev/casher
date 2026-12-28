/** Stable logical operation identity; generated once per open modal, retained on network retry. */
export function createEmployeeCashRequestKey():string {
  if(typeof globalThis.crypto?.randomUUID==='function')return globalThis.crypto.randomUUID();
  if(!globalThis.crypto?.getRandomValues) throw new Error('تعذر إنشاء مفتاح العملية الآمن');
  const data=globalThis.crypto.getRandomValues(new Uint8Array(16));
  data[6]=(data[6]&15)|64;data[8]=(data[8]&63)|128;
  const h=Array.from(data,x=>x.toString(16).padStart(2,'0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
