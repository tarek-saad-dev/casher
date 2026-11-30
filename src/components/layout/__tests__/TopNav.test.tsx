// @vitest-environment happy-dom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { LayoutGrid, Wallet, Users } from 'lucide-react';
import TopNav, { findActiveDestination, normalizeNavSearch } from '../TopNav';
import type { NavMainGroup } from '../nav-config';

vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams('tab=attendance')}));
vi.mock('next/link',()=>({default:({href,children,...props}:React.ComponentProps<'a'>)=> <a href={href} {...props}>{children}</a>}));
vi.mock('@/components/theme/SidebarThemeSwitch',()=>({default:()=> <span>Theme</span>}));
afterEach(cleanup);

const groups:NavMainGroup[]=[
  {title:'العمليات اليومية',description:'البيع',meta:{icon:LayoutGrid,rgb:'0,0,0',emoji:''},
    subs:[{title:'المدخلات',icon:LayoutGrid,items:[{href:'/income/pos',label:'نقطة البيع',icon:LayoutGrid}]}]},
  {title:'الإدارة والموارد',description:'الموظفون',meta:{icon:Users,rgb:'0,0,0',emoji:''},
    subs:[{title:'الموارد البشرية',icon:Users,items:[
      {href:'/admin/hr',label:'الموظفون',icon:Users},
      {href:'/admin/hr?tab=attendance',label:'متابعة الحضور',icon:Users,badge:'test'},
    ]}]},
];
function setup() {
  return render(<TopNav pathname="/admin/hr" groups={groups}
    shortcuts={[{href:'/operations',label:'لوحة التشغيل',Icon:Wallet}]}
    brand={<span>Brand</span>} brandTitle="CUT SALON"
    itemBadge={item=>item.badge?<span>3</span>:null}/>);
}

describe('desktop top navigation',()=>{
  it('opens one section, highlights query-tab destination, retains badge and closes on Escape',()=>{
    setup();
    const trigger=screen.getByRole('button',{name:'الإدارة والموارد'});
    fireEvent.click(trigger);
    const attendance=screen.getByRole('link',{name:/متابعة الحضور/});
    expect(attendance.getAttribute('aria-current')).toBe('page');
    expect(within(attendance).getByText('3')).toBeTruthy();
    expect(screen.getByRole('link',{name:'الموظفون'}).hasAttribute('aria-current')).toBe(false);
    fireEvent.keyDown(document,{key:'Escape'});
    expect(screen.queryByRole('link',{name:/متابعة الحضور/})).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });
  it('searches only supplied permitted destinations and includes shortcuts',()=>{
    setup();
    fireEvent.click(screen.getByRole('button',{name:'بحث في الصفحات'}));
    const input=screen.getByRole('textbox',{name:'ابحث عن صفحة أو قسم'});
    fireEvent.change(input,{target:{value:'اداره الحضور'}});
    expect(screen.getByRole('link',{name:/متابعة الحضور/})).toBeTruthy();
    expect(screen.queryByRole('link',{name:/نقطة البيع/})).toBeNull();
    fireEvent.change(input,{target:{value:'لوحة التشغيل'}});
    expect(screen.getByRole('link',{name:/لوحة التشغيل/})).toBeTruthy();
    fireEvent.change(input,{target:{value:'صلاحيات المستخدمين'}});
    expect(screen.getByText('مفيش صفحات مطابقة للبحث.')).toBeTruthy();
  });
  it('switches sections and closes on navigation',()=>{
    setup();
    fireEvent.click(screen.getByRole('button',{name:'الإدارة والموارد'}));
    fireEvent.click(screen.getByRole('button',{name:'العمليات اليومية'}));
    expect(screen.queryByRole('link',{name:'الموظفون'})).toBeNull();
    fireEvent.click(screen.getByRole('link',{name:'نقطة البيع'}));
    expect(screen.queryByRole('link',{name:'نقطة البيع'})).toBeNull();
  });
  it('prefers exact query tabs and longest matching route',()=>{
    const destinations=[{href:'/admin/hr'},{href:'/admin/hr?tab=attendance'},{href:'/admin/hr/branch-transfer'}];
    expect(findActiveDestination(destinations,'/admin/hr','tab=attendance&month=11')?.href).toBe('/admin/hr?tab=attendance');
    expect(findActiveDestination(destinations,'/admin/hr/branch-transfer','')?.href).toBe('/admin/hr/branch-transfer');
    expect(findActiveDestination(destinations,'/admin/hr-other','')).toBeUndefined();
    expect(normalizeNavSearch('إِدارة')).toBe('اداره');
  });
});
