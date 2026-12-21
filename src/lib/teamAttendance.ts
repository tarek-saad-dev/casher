import { formatTime12h } from '@/lib/timeUtils';

/** Same calendar-date logic as /admin/attendance page */
export function getAttendanceDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface TeamAttendanceMember {
  employeeId: number;
  employeeName: string;
  jobTitle: string | null;
  scheduledStartTime: string | null;
  scheduledEndTime: string | null;
  attendanceStatus: string;
  checkInTime: string | null;
  checkOutTime: string | null;
  isCheckedIn: boolean;
  isCheckedOut: boolean;
  lateMinutes: number;
  notes: string;
}

export type AttendanceDisplayKind =
  | 'present'
  | 'not_checked_in'
  | 'checked_out'
  | 'absent'
  | 'day_off'
  | 'excused';

export interface AttendanceDisplay {
  kind: AttendanceDisplayKind;
  chipLabel: string;
  badgeLabel: string;
  statusLabel: string;
  chipClassName: string;
  badgeClassName: string;
}

export function deriveAttendanceDisplay(member: TeamAttendanceMember): AttendanceDisplay {
  const { attendanceStatus, checkInTime, checkOutTime } = member;
  const inFmt = checkInTime ? formatTime12h(checkInTime) : null;
  const outFmt = checkOutTime ? formatTime12h(checkOutTime) : null;

  if (attendanceStatus === 'DayOff') {
    return {
      kind: 'day_off',
      chipLabel: 'إجازة',
      badgeLabel: 'إجازة',
      statusLabel: 'إجازة',
      chipClassName: 'bg-info-soft text-info border-info/30',
      badgeClassName: 'bg-info-soft text-info border-info/25',
    };
  }

  if (attendanceStatus === 'Absent') {
    return {
      kind: 'absent',
      chipLabel: 'غائب',
      badgeLabel: 'غائب',
      statusLabel: 'غائب',
      chipClassName: 'bg-destructive-soft text-destructive border-destructive/30',
      badgeClassName: 'bg-destructive-soft text-destructive border-destructive/25',
    };
  }

  if (attendanceStatus === 'Excused') {
    return {
      kind: 'excused',
      chipLabel: 'إذن',
      badgeLabel: 'إذن',
      statusLabel: 'إذن / بعذر',
      chipClassName: 'bg-brand-soft text-brand-deep border-brand/30',
      badgeClassName: 'bg-brand-soft text-brand-deep border-brand/25',
    };
  }

  if (checkInTime && checkOutTime && outFmt) {
    return {
      kind: 'checked_out',
      chipLabel: `انصرف ${outFmt}`,
      badgeLabel: 'انصرف',
      statusLabel: 'انصرف',
      chipClassName: 'bg-primary-soft text-primary-active border-primary/30',
      badgeClassName: 'bg-primary-soft text-primary-active border-primary/25',
    };
  }

  if (checkInTime && inFmt) {
    return {
      kind: 'present',
      chipLabel: `حاضر منذ ${inFmt}`,
      badgeLabel: 'حاضر',
      statusLabel: 'حاضر الآن',
      chipClassName: 'bg-success-soft text-success border-success/30',
      badgeClassName: 'bg-success-soft text-success border-success/25',
    };
  }

  return {
    kind: 'not_checked_in',
    chipLabel: 'لم يحضر',
    badgeLabel: 'لم يحضر',
    statusLabel: attendanceStatus === 'Pending' ? 'لم يسجل' : 'لم يحضر',
    chipClassName: 'bg-warning-soft text-warning border-warning/25',
    badgeClassName: 'bg-muted text-muted-foreground border-border',
  };
}

export function teamAttendanceToMap(team: TeamAttendanceMember[]): Map<number, TeamAttendanceMember> {
  return new Map(team.map(m => [m.employeeId, m]));
}
