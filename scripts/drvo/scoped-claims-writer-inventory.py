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
