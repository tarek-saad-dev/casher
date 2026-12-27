// @vitest-environment happy-dom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ServiceCatalog from '@/components/pos/luxury/ServiceCatalog';
import type {Barber,Service} from '@/lib/types';

afterEach(cleanup);
const services:Service[]=[{ProID:1,ProName:'Hair Cut',ProNameAr:'حلاقة شعر',SPrice1:200,Bonus:0,CatID:1,CatName:'Hair',SalesCount:9,ImageUrl:null}];
const barber={EmpID:7,EmpName:'كريم'} as Barber;

describe('a service can be pressed before the barber',()=>{
  it('waits for the barber, then adds itself once with that barber',()=>{
    const onAddItem=vi.fn();
    const {rerender}=render(<ServiceCatalog services={services} selectedBarber={null} onAddItem={onAddItem}/>);
    expect(screen.getByTestId('pos-need-barber')).toHaveTextContent('اختار الحلاق');
    fireEvent.click(screen.getByRole('button',{name:/إضافة/}));
    expect(onAddItem).not.toHaveBeenCalled();
    expect(screen.getByTestId('pos-need-barber')).toHaveTextContent('حلاقة شعر');
    rerender(<ServiceCatalog services={services} selectedBarber={barber} onAddItem={onAddItem}/>);
    expect(onAddItem).toHaveBeenCalledTimes(1);
    expect(onAddItem.mock.calls[0][0]).toMatchObject({ProID:1,EmpID:7,EmpName:'كريم',SPrice:200});
    rerender(<ServiceCatalog services={services} selectedBarber={barber} onAddItem={onAddItem}/>);
    expect(onAddItem).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('pos-need-barber')).not.toBeInTheDocument();
  });

  it('lets the cashier cancel a waiting service',()=>{
    const onAddItem=vi.fn();
    const {rerender}=render(<ServiceCatalog services={services} selectedBarber={null} onAddItem={onAddItem}/>);
    fireEvent.click(screen.getByRole('button',{name:/إضافة/}));
    fireEvent.click(screen.getByRole('button',{name:'إلغاء'}));
    rerender(<ServiceCatalog services={services} selectedBarber={barber} onAddItem={onAddItem}/>);
    expect(onAddItem).not.toHaveBeenCalled();
  });
  it('keeps shortcuts first and orders categories by the admin rank with Arabic labels',()=>{
    const ranked=[{...services[0],ProID:8,CatID:2,CatName:'Hair Protein',CatNameAr:'بروتين الشعر',CategorySortOrder:60},
      {...services[0],ProID:9,CatID:99,CatName:'Hair Cut',CatNameAr:'قص الشعر',CategorySortOrder:10},
      {...services[0],ProID:10,CatID:3,CatName:'Skincare',CatNameAr:'العناية بالبشرة',CategorySortOrder:80}];
    render(<ServiceCatalog services={ranked} selectedBarber={barber} onAddItem={vi.fn()}/>);
    const tabs=screen.getAllByRole('button').map(b=>b.textContent??'');
    const positions=['الأكثر طلباً','الكل','قص الشعر','بروتين الشعر','العناية بالبشرة'].map(label=>tabs.findIndex(x=>x.includes(label)));
    expect(positions.every(i=>i>=0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a,b)=>a-b));
  });
});
