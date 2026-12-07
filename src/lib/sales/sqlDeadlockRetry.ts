/**
 * SQL Server error 1205 means the server chose this transaction as victim and
 * rolled it back. Retry only that exact driver error, with a fresh transaction.
 * Never infer from error text, retry a timeout/network failure, or retry after
 * commit has been attempted. No timers or workers survive the request.
 */
export function isSqlDeadlockVictim(error:unknown):boolean{
  if(!error||typeof error!=='object')return false;
  const e=error as {number?:unknown;code?:unknown;originalError?:{info?:{number?:unknown}}};
  return e.code==='EREQUEST'&&(e.number===1205||e.originalError?.info?.number===1205);
}
export async function retrySqlDeadlock<T>(
  work:(markCommitStarted:()=>void)=>Promise<T>,
  options:{enabled?:boolean;delay?:(ms:number)=>Promise<void>}={},
):Promise<T>{
  const delay=options.delay??((ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms)));
  for(let attempt=0;;attempt++){
    let commitStarted=false;
    try{return await work(()=>{commitStarted=true;});}
    catch(error){
      if(options.enabled!==true||commitStarted||attempt>=2||!isSqlDeadlockVictim(error))throw error;
      // bounded jitter to avoid synchronized retries, no retry on ambiguous commit
      await delay(40*(attempt+1)+Math.floor(Math.random()*41));
    }
  }
}
