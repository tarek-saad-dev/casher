// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps, ReactNode } from 'react';
import Page from '../page';

vi.mock('@/components/cut-club/PageHeader',()=>({default:({title,actions}:{title:string;actions:ReactNode})=><header>{title}{actions}</header>}));
vi.mock('@/components/cut-club/PremiumCard',()=>({default:({children}:{children:ReactNode})=><div>{children}</div>}));
vi.mock('@/components/cut-club/EmptyState',()=>({default:({title}:{title:string})=><p>{title}</p>}));
vi.mock('@/components/cut-club/LoadingSkeleton',()=>({CardSkeleton:()=> <p>Loading</p>}));
vi.mock('@/components/ui/button',()=>({Button:({children,...p}:ComponentProps<'button'>)=><button {...p}>{children}</button>}));
vi.mock('@/components/ui/input',()=>({Input:(p:ComponentProps<'input'>)=><input {...p}/>}));
vi.mock('@/components/ui/label',()=>({Label:(p:ComponentProps<'label'>)=><label {...p}/>}));
vi.mock('@/components/ui/badge',()=>({Badge:({children}:{children:ReactNode})=><span>{children}</span>}));
vi.mock('@/components/ui/switch',()=>({Switch:({checked,onCheckedChange,...p}:ComponentProps<'input'>&{onCheckedChange:(v:boolean)=>void})=>
  <input {...p} type="checkbox" checked={checked} onChange={e=>onCheckedChange(e.target.checked)}/>}));
vi.mock('@/components/ui/dialog',()=>{
  const Box=({children}:{children:ReactNode})=><div>{children}</div>;
  return {Dialog:({open,children}:{open:boolean;children:ReactNode})=>open?<div role="dialog">{children}</div>:null,
    DialogContent:Box,DialogHeader:Box,DialogTitle:Box,DialogDescription:Box};
});
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});
const empty=()=>response({ok:true,boxes:[]});
const newBox=()=>screen.getByRole('button',{name:'صندوق جديد'}) as HTMLButtonElement;
const save=()=>within(screen.getByRole('dialog')).getByRole('button',{name:'إنشاء الصندوق'}) as HTMLButtonElement;
const fill=(placeholder:string,value:string)=>fireEvent.change(within(screen.getByRole('dialog')).getByPlaceholderText(placeholder),{target:{value}});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('mystery box admin read and activation UI',()=>{
  it('never presents a failed read as an empty list and requires refresh before create',async()=>{
    const fetcher=vi.fn().mockResolvedValueOnce(response({ok:false},503)).mockResolvedValueOnce(empty());
    vi.stubGlobal('fetch',fetcher);render(<Page/>);
    await screen.findByRole('alert');
    expect(newBox().disabled).toBe(true);
    expect(screen.queryByText('لا توجد صناديق')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'تحديث الصناديق'}));
    await screen.findByText('لا توجد صناديق');
    expect(newBox().disabled).toBe(false);
  });
  it('starts inactive and refuses active limited zero stock, allows explicit positive quantity',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(empty()));render(<Page/>);
    await screen.findByText('لا توجد صناديق');fireEvent.click(newBox());
    const active=screen.getByRole('checkbox',{name:'تفعيل الصندوق الجديد'}) as HTMLInputElement;
    expect(active.checked).toBe(false);
    expect(save().disabled).toBe(true);
    fill('BOX-001','BOX-TEST');fill('صندوق المبتدئين','صندوق تجريبي');fill('Starter Box','Test box');
    expect(save().disabled).toBe(false);
    fireEvent.click(active);
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('الكمية المتاحة'),{target:{value:'5'}});
    expect(save().disabled).toBe(false);
  });
  it('does not submit twice and requires a fresh read after an uncertain create',async()=>{
    let resolve!:(value:Response)=>void;
    const pending=new Promise<Response>(done=>{resolve=done});
    const fetcher=vi.fn().mockResolvedValueOnce(empty()).mockReturnValueOnce(pending);
    vi.stubGlobal('fetch',fetcher);render(<Page/>);
    await screen.findByText('لا توجد صناديق');fireEvent.click(newBox());
    fill('BOX-001','BOX-TEST');fill('صندوق المبتدئين','صندوق تجريبي');fill('Starter Box','Test box');
    const button=save();
    await act(async()=>{fireEvent.click(button);fireEvent.click(button);});
    expect(fetcher.mock.calls.filter(([,p])=>p?.method==='POST')).toHaveLength(1);
    await act(async()=>resolve(response({ok:true},200)));
    await screen.findByText(/لم يتم تأكيد حفظ الصندوق/);
    expect(save().disabled).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
