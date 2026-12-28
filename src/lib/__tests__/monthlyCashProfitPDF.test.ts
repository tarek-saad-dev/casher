// @vitest-environment happy-dom
import { beforeEach,describe,it,expect,vi } from 'vitest';
import { generateMonthlyReportPDF } from '@/lib/services/MonthlyReportPDFService';
const state=vi.hoisted(()=>({html:''}));
vi.mock('html2canvas-pro',()=>({default:vi.fn(async(element:HTMLElement)=>{
 state.html=element.innerHTML;
 return {width:794,height:1123,toDataURL:()=>''};
})}));
vi.mock('jspdf',()=>({jsPDF:class {addImage(){} addPage(){} output(){return new Blob()}}}));
vi.mock('@/lib/tenant/tenantBrandClient',()=>({getPrintBrandHtml:()=>({name:'QA'} )}));
beforeEach(()=>{state.html='';Object.defineProperty(document,'fonts',{configurable:true,value:{ready:Promise.resolve()}})});
const legacy={totalRevenue:0,totalExpenses:-100,netProfit:100,totalInvoices:1,partners:[{name:'QA Owner',percentage:100}]};
const cashMovement={incoming:100,outgoing:0,net:100};
describe('monthly PDF accounting basis',()=>{
 it('cash-only fixture clearly labels cash and does not generate partner shares',async()=>{
  await generateMonthlyReportPDF({year:2026,month:12,report:{...legacy,reportMetrics:{legacyBasis:'cash-derived',cashMovement,classifiedProfit:null}}});
  expect(state.html).toContain('صافي حركة الخزنة (ليس ربحًا)');
  expect(state.html).toContain('لا يجوز توزيع رصيد الخزنة كأرباح');
  expect(state.html).not.toContain('QA Owner');
 });
 it('shows classified estimate but never calculates partner distribution',async()=>{
  await generateMonthlyReportPDF({year:2026,month:12,report:{...legacy,reportMetrics:{legacyBasis:'cash-derived',cashMovement,classifiedProfit:{revenue:0,expenses:0,net:0}}}});
  expect(state.html).toContain('صافي الربح التشغيلي التقديري');
  expect(state.html).not.toContain('QA Owner');
  expect(state.html).toContain('تقرير الشركاء المخصص');
 });
});
