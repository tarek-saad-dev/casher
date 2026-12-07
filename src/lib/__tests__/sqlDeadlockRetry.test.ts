import {describe,expect,it,vi} from 'vitest';
import {isSqlDeadlockVictim,retrySqlDeadlock} from '../sales/sqlDeadlockRetry';
const victim=()=>Object.assign(Error('SQL victim'),{code:'EREQUEST',number:1205});
describe('confirmed SQL deadlock retry',()=>{
  it('retries only confirmed pre-commit rollback and returns once',async()=>{
    const delay=vi.fn(async()=>{});
    let committed=0;
    const work=vi.fn().mockRejectedValueOnce(victim()).mockImplementationOnce(async(mark:()=>void)=>{mark();committed++;return 7;});
    expect(await retrySqlDeadlock(work,{enabled:true,delay})).toBe(7);
    expect(work).toHaveBeenCalledTimes(2);expect(delay).toHaveBeenCalledTimes(1);expect(committed).toBe(1);
  });
  it('bounded attempts, no retries for unknown commit or disabled flag',async()=>{
    const delay=vi.fn(async()=>{});
    const work=vi.fn(async()=>{throw victim();});
    await expect(retrySqlDeadlock(work,{enabled:true,delay})).rejects.toMatchObject({number:1205});
    expect(work).toHaveBeenCalledTimes(3);
    const committed=vi.fn(async(mark:()=>void)=>{mark();throw victim();});
    await expect(retrySqlDeadlock(committed,{enabled:true,delay})).rejects.toMatchObject({number:1205});
    expect(committed).toHaveBeenCalledTimes(1);
    work.mockClear();await expect(retrySqlDeadlock(work)).rejects.toThrow();expect(work).toHaveBeenCalledTimes(1);
  });
  it('does not mistake timeouts, text, or foreign errors for deadlocks',async()=>{
    for(const error of [new Error('deadlocked 1205'),{code:'ETIMEOUT',number:1205},{code:'EREQUEST',number:2627},{code:'EREQUEST',number:1222}]){
      expect(isSqlDeadlockVictim(error)).toBe(false);
      const work=vi.fn(async()=>{throw error;});
      await expect(retrySqlDeadlock(work,{enabled:true})).rejects.toEqual(error);expect(work).toHaveBeenCalledTimes(1);
    }
    expect(isSqlDeadlockVictim({code:'EREQUEST',originalError:{info:{number:1205}}})).toBe(true);
  });
});
