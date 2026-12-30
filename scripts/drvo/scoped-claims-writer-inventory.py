#!/usr/bin/env python3
"""Static candidate inventory, not proof of complete dynamic SQL/route coverage."""
from pathlib import Path
import re,json
roots=[Path("src/app"),Path("src/lib"),Path("src/apps"),Path("src/shared"),Path("src/platform")]
table=r"(?:\[?dbo\]?\s*\.\s*)?\[?(Bookings|BookingServices|TblBookingHold|TblBookingSlotClaim|QueueTickets|TblBookingCashierHandoff|TblBookingAddonTransferRequest)\]?(?!\w)"
dml=re.compile(r"\b(INSERT\s+(?:INTO\s+)?|UPDATE\s+|DELETE\s+(?:FROM\s+)?|MERGE\s+(?:INTO\s+)?)"+table,re.I)
helper=re.compile(r"\b(enforceClaimOrConvertBookingInTx|enforceClaimHoldInTx|enforceAtomicRescheduleInTx|enforceReleaseBookingInTx|txClaimBookingInterval|txClaimHoldInterval|txAtomicRescheduleClaims|txReleaseBookingClaims|consumeBookingHold|releaseBookingHold|compareAndSetStaffBookingStatus|createStrictScopedClaimHoldInTx|consumeStrictScopedClaimHoldInTx|releaseStrictScopedClaimHoldInTx|resolveCutScopedClaimModeInTx)\s*\(")
items=[];count=0
for root in roots:
 for p in sorted(root.rglob("*")):
  if p.suffix not in (".ts",".tsx",".js",".jsx") or any(x in p.parts for x in ("__tests__","__fixtures__","__mocks__")) or re.search(r"\.(test|spec)\.",p.name):continue
  count+=1;s=p.read_text(encoding="utf-8",errors="replace")
  d=sorted(set((m.group(1).strip().split()[0].upper(),m.group(2).lower()) for m in dml.finditer(s)))
  h=sorted(set(m.group(1) for m in helper.finditer(s)))
  if d or h:items.append({"path":p.as_posix(),"sql":d,"calls":h})
print("CASHER_SCOPED_WRITER_STATIC_INVENTORY "+json.dumps({"filesScanned":count,"matches":len(items),"proofComplete":False,"items":items},separators=(",",":")))

# Separate actual caller candidates. Never emit source snippets or runtime data;
# dynamic URLs composed in helper libraries still require review.
caller_roots=[Path("src/app"),Path("src/components"),Path("src/hooks"),Path("src/features"),Path("src/modules"),Path("src/apps"),Path("src/lib")]
caller_pattern=re.compile(r"/api/(?:operations/(?:bookings|queue|affected-bookings)|bookings|queue|public/booking|public/cut-club/booking)(?=[/`'\"?]|$)")
verb=re.compile(r"\b(confirm|arrive|queue|start_service|complete|cancel|no_show|reschedule|restore|bulk-move|announce|transfer|convert|create|skip)\b")
caller=[]
for p in sorted(set(p for root in caller_roots for p in root.rglob("*"))):
 if p.suffix not in (".ts",".tsx",".js",".jsx") or any(x in p.parts for x in ("__tests__","__fixtures__","__mocks__")) or re.search(r"\.(test|spec)\.",p.name) or p.name=="route.ts":continue
 s=p.read_text(encoding="utf-8",errors="replace")
 found=[]
 for m in caller_pattern.finditer(s):
  vicinity=s[max(0,m.start()-300):min(len(s),m.end()+500)]
  found.append({"line":s.count("\n",0,m.start())+1,"family":m.group(0),"actionCandidates":sorted(set(verb.findall(vicinity)))})
 if found:caller.append({"path":p.as_posix(),"references":found[:30],"truncated":len(found)>30})
print("CASHER_SCOPED_UI_CALLER_CANDIDATES "+json.dumps({"proofComplete":False,"files":len(caller),"truncated":len(caller)>150,"items":caller[:150]},separators=(",",":")))
