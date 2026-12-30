import {describe,it,expect,vi} from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default,getPool:async()=>{throw Error('No DB for mapper test');}}));
vi.mock('@/lib/session',()=>({getSession:async()=>null}));
import {mapPartnersEmployeeRows} from '@/lib/services/partnersReportService';
const employee={empId:1,empName:'Fixture employee',salaryCredits:100,targetCredits:20,advanceDebits:120,payoutDebits:0,fundingCredits:0,settlementCredits:0,settlementDebits:0};
const proof={month:'2026-12',ordinaryAccruedMinor:10000,productNetMinor:2000,cashMinor:12000,retailCashPaidMinor:2000,retailSettlementCreditsMinor:0,retailSettlementDebitsMinor:0,attributionReview:false};
const input={year:2026,month:12,actualRevenueByEmployee:[],advanceRows:[],employeeJobs:new Map<number,string>(),employeeNames:new Map<number,string>(),
 ledgerSummaryEmployees:[employee],partnerOverrides:{},productEvidence:{employees:[{employeeId:1,allocatedAdvanceMinor:2000,allocatedPayoutMinor:0,reversedEarningAllocatedMinor:0}],cashSlices:[]},
 unifiedPartnerProof:new Map([[1,proof]]),numbersMode:'live' as const};
describe('actual partners mapper with draft proof',()=>{
 it('uses ordinary 100 not combined 120 and does not subtract the same retail payment twice',()=>{
  const {employeeSummary:[e]}=mapPartnersEmployeeRows(input);
  expect(e).toMatchObject({ledgerSalary:100,ledgerTarget:0,salaryAndTarget:100,paidSalaryAndAdvances:100,moneyTaken:100,advanceExcess:0});
 });
 it('preserves pre-December existing report and rejects ambiguous new-period evidence',()=>{
  const {employeeSummary:[e]}=mapPartnersEmployeeRows({...input,month:11});
  expect(e).toMatchObject({ledgerSalary:100,ledgerTarget:20,salaryAndTarget:120});
  expect(()=>mapPartnersEmployeeRows({...input,unifiedPartnerProof:new Map([[1,{...proof,attributionReview:true}]])})).toThrow('يحتاج مراجعة');
 });
});
