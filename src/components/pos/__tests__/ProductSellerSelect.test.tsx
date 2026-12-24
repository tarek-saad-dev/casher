// @vitest-environment happy-dom
import React from 'react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ProductSellerSelect,{isKnownRetailOnly,productSellerOptions} from '@/components/pos/ProductSellerSelect';
import {PRODUCT_TARGET_CAPTURE_AVAILABLE} from '@/lib/sales/productTargetReleasePolicy';
const employees=[{EmpID:1,EmpName:'أحمد'},{EmpID:2,EmpName:'يوسف'},{EmpID:1,EmpName:'أحمد'}];
afterEach(cleanup);
describe('explicit seller for new retail invoice',()=>{
  it('fixed-off policy and mixed or unknown basket never show selector',()=>{
    expect(PRODUCT_TARGET_CAPTURE_AVAILABLE).toBe(false);
    const props={available:PRODUCT_TARGET_CAPTURE_AVAILABLE,productOnly:true,loading:false,disabled:false,employees,value:null,onChange:vi.fn()};
    const {rerender}=render(<ProductSellerSelect {...props}/>);
    expect(screen.queryByRole('combobox')).toBeNull();
    rerender(<ProductSellerSelect {...props} available productOnly={false}/>);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(isKnownRetailOnly([], [10])).toBe(false);
    expect(isKnownRetailOnly([{ProID:10,EmpID:0},{ProID:11,EmpID:4}],[10,11])).toBe(false);
    expect(isKnownRetailOnly([{ProID:11,EmpID:0}],[10])).toBe(false);
    expect(isKnownRetailOnly([{ProID:10,EmpID:0},{ProID:10,EmpID:0}],[10])).toBe(true);
  });
  it('no default seller; explicit valid choice and no duplicate staff IDs',()=>{
    const onChange=vi.fn();
    render(<ProductSellerSelect available productOnly loading={false} disabled={false} employees={employees} value={null} onChange={onChange}/>);
    const select=screen.getByRole('combobox',{name:'بائع المنتجات (إلزامي)'});
    expect(select).toHaveValue('');expect(select).toBeRequired();
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(productSellerOptions([...employees,{EmpID:-1,EmpName:'x'}])).toHaveLength(2);
    fireEvent.change(select,{target:{value:'2'}});
    expect(onChange).toHaveBeenCalledWith(2);
  });
  it('unresolved requests lock the existing seller; branch change clears unlisted option',()=>{
    const onChange=vi.fn();
    const {rerender}=render(<ProductSellerSelect available productOnly loading={false} disabled employees={employees} value={2} onChange={onChange}/>);
    expect(screen.getByRole('combobox')).toBeDisabled();expect(screen.getByRole('combobox')).toHaveValue('2');
    rerender(<ProductSellerSelect available productOnly loading={false} disabled={false} employees={[employees[0]]} value={2} onChange={onChange}/>);
    expect(screen.getByRole('combobox')).toHaveValue('');
  });
});
