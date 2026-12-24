'use client';
import React,{useId} from 'react';

export type SellerOption={EmpID:number;EmpName:string};
export function isKnownRetailOnly(lines:readonly {ProID:number;EmpID:number}[], productIds:readonly number[]):boolean{
  const ids=new Set(productIds.filter(id=>Number.isSafeInteger(id)&&id>0));
  return lines.length>0&&lines.every(line=>line.EmpID===0&&ids.has(line.ProID));
}
export function productSellerOptions(staff:readonly SellerOption[]):SellerOption[]{
  const byID=new Map<number,SellerOption>();
  for(const employee of staff){
    if(Number.isSafeInteger(employee.EmpID)&&employee.EmpID>0&&employee.EmpID<=2147483647&&employee.EmpName.trim()&&!byID.has(employee.EmpID))
      byID.set(employee.EmpID,employee);
  }
  return Array.from(byID.values());
}
export default function ProductSellerSelect({available,productOnly,loading,disabled,employees,value,onChange}:{
  available:boolean;productOnly:boolean;loading:boolean;disabled:boolean;employees:readonly SellerOption[];
  value:number|null;onChange:(id:number|null)=>void;
}){
  const id=useId();
  if(!available||!productOnly)return null;
  const options=productSellerOptions(employees);
  const selected=options.some(option=>option.EmpID===value)?String(value):'';
  return <div className="rounded-lg border border-border bg-card p-3" dir="rtl">
    <label htmlFor={id} className="block text-sm font-semibold">بائع المنتجات (إلزامي)</label>
    <select id={id} value={selected} disabled={disabled||loading||!options.length} required
      onChange={e=>{const value=Number(e.target.value);onChange(options.some(option=>option.EmpID===value)?value:null);}}
      className="mt-2 min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm">
      <option value="">اختار الموظف البائع</option>
      {options.map(option=><option key={option.EmpID} value={option.EmpID}>{option.EmpName}</option>)}
    </select>
    <p className="mt-1 text-xs text-muted-foreground">تارجت المنتجات ٢٠٪ من صافي الفاتورة بعد الخصومات.</p>
    {!loading&&!options.length&&<p role="status" className="text-xs text-destructive">لا يوجد موظف متاح في الفرع.</p>}
  </div>;
}
