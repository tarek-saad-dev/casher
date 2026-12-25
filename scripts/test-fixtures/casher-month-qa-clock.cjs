// Test-only simulated business clock. Only loaded in isolated QA Next child.
// SQL server system timestamps remain real; business ownership is simulated.
'use strict';
const fs=require('node:fs');
const NativeDate=global.Date;
const filename=process.env.CASHER_QA_CLOCK_FILE;
if(process.env.CASHER_SIGNED_NETWORK_NONE!=='1'||!filename)throw Error('synthetic QA clock requires isolated fixture');
function now(){const data=JSON.parse(fs.readFileSync(filename,'utf8'));const t=NativeDate.parse(data.date);if(!Number.isFinite(t)||!Number.isFinite(data.anchor))throw Error('invalid synthetic QA clock');return t+(NativeDate.now()-data.anchor);}
function ClockDate(...args){if(!new.target)return new NativeDate(now()).toString();return Reflect.construct(NativeDate,args.length?args:[now()],new.target);}
Object.setPrototypeOf(ClockDate,NativeDate);ClockDate.prototype=NativeDate.prototype;ClockDate.now=now;ClockDate.UTC=NativeDate.UTC;ClockDate.parse=NativeDate.parse;
global.Date=ClockDate;
