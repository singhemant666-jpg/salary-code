// ============================================================
// Attendance Processor — Business Logic
// ============================================================
// Converts raw biometric punches into daily attendance records.

// ============================================================
// HH.MM Format Helpers
// ============================================================
// Working hours are stored in HH.MM format where the decimal part
// represents minutes (e.g., 9.22 = 9 hours 22 minutes), NOT a
// fractional hour. These helpers ensure correct arithmetic.

/** Convert HH.MM format (e.g., 9.22 = 9h 22m) to total minutes */
export function hhmmToMinutes(hhmm: number): number {
  if (!hhmm || hhmm <= 0) return 0;
  const hours = Math.floor(hhmm);
  const minutes = Math.round((hhmm - hours) * 100);
  return hours * 60 + minutes;
}

/** Convert total minutes back to HH.MM format (e.g., 562 min = 9.22) */
export function minutesToHHMM(totalMins: number): number {
  if (!totalMins || totalMins <= 0) return 0;
  const hours = Math.floor(totalMins / 60);
  const minutes = totalMins % 60;
  return Math.round((hours + minutes / 100) * 100) / 100;
}

/** Convert HH.MM format to true decimal hours (e.g., 9.22 → 9.3667) */
export function hhmmToDecimalHours(hhmm: number): number {
  if (!hhmm || hhmm <= 0) return 0;
  const hours = Math.floor(hhmm);
  const minutes = Math.round((hhmm - hours) * 100);
  return hours + minutes / 60;
}

/**
 * Safely parse a time string (e.g. "12:00", "12:15 PM", "10:05:00") into total minutes from midnight.
 */
export function parseTimeToMinutes(tStr: string | null | undefined): number | null {
  if (!tStr) return null;
  const match = tStr.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!match) return null;
  let h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const ampm = match[4]?.toUpperCase();
  if (ampm === 'PM' && h < 12) h += 12;
  if (ampm === 'AM' && h === 12) h = 0;
  return h * 60 + m;
}

export interface RawPunch {
  employeeId: string;
  biometricId?: string;
  employeeName?: string;
  date: string;      // YYYY-MM-DD
  time: string;      // HH:MM or HH:MM:SS
  punchType: 'IN' | 'OUT';
}

export interface AttendanceSettings {
  standardWorkingHours: number;     // e.g., 8
  halfDayThreshold: number;         // e.g., 4
  lateThresholdMinutes: number;     // e.g., 15
  overtimeAfterHours: number;       // e.g., 8
  shiftStartTime: string;           // e.g., "09:00"
  shiftEndTime: string;             // e.g., "18:00"
  weeklyOffDays: number[];          // e.g., [0] for Sunday (0=Sun, 6=Sat)
  otOnlyAfterShiftEnd?: boolean;    // If true (with overtimeEligible), ignore pre-shift early arrival for OT
}

/**
 * Calculate overtime minutes for a single day.
 * - Default (otOnlyAfterShiftEnd = false): any worked minutes beyond shiftMinsThreshold count as OT (including early arrival).
 * - Post-shift only (otOnlyAfterShiftEnd = true): OT starts from shiftStartTime (early arrival before shiftStartTime
 *   is excluded) and only minutes worked past the shift end threshold count as OT.
 * - On weekly off / holiday (isOffDay = true): all worked minutes count as OT.
 */
export function computeDailyOvertimeMinutes(params: {
  firstIn?: string | null;
  lastOut?: string | null;
  totalPhysicalMins: number;
  shiftStartTime?: string | null;
  shiftEndTime?: string | null;
  shiftMinsThreshold: number;
  otOnlyAfterShiftEnd: boolean;
  isOffDay?: boolean;
}): number {
  const {
    firstIn,
    lastOut,
    totalPhysicalMins,
    shiftStartTime,
    shiftEndTime,
    shiftMinsThreshold,
    otOnlyAfterShiftEnd,
    isOffDay = false,
  } = params;

  if (totalPhysicalMins <= 0) return 0;
  if (isOffDay) return totalPhysicalMins;

  if (!otOnlyAfterShiftEnd) {
    return totalPhysicalMins > shiftMinsThreshold ? totalPhysicalMins - shiftMinsThreshold : 0;
  }

  const inMins = parseTimeToMinutes(firstIn);
  const outMins = parseTimeToMinutes(lastOut);
  const shiftStartMins = parseTimeToMinutes(shiftStartTime);
  const shiftEndMins = parseTimeToMinutes(shiftEndTime);

  if (inMins !== null && outMins !== null && shiftStartMins !== null && outMins >= inMins) {
    const effectiveStart = Math.max(inMins, shiftStartMins);
    const fromShiftStartMins = Math.max(0, outMins - effectiveStart);
    const effectiveShiftEnd =
      shiftEndMins !== null && shiftEndMins > shiftStartMins + shiftMinsThreshold
        ? shiftEndMins
        : shiftStartMins + shiftMinsThreshold;
    const postShiftMins = Math.max(0, outMins - effectiveShiftEnd);
    return Math.max(0, Math.min(fromShiftStartMins - shiftMinsThreshold, postShiftMins));
  }

  return totalPhysicalMins > shiftMinsThreshold ? totalPhysicalMins - shiftMinsThreshold : 0;
}

/**
 * Calculate OT-eligible working minutes for a single day when accumulating monthly net overtime
 * (totalOtEligibleMinutes - expectedPresentMinutes).
 * - Default (isPostShiftOtOnly = false): returns physical worked minutes (recMinutes).
 * - Post-shift only (isPostShiftOtOnly = true): early pre-shift arrival minutes do not count toward excess OT
 *   above standard daily shift minutes (stdMins), while shortfalls (<= stdMins) and off-days remain unchanged.
 */
export function computeOtEligibleDayMinutes(params: {
  recMinutes: number;
  firstIn?: string | null;
  lastOut?: string | null;
  shiftStartTime?: string | null;
  shiftEndTime?: string | null;
  stdMins: number;
  isPostShiftOtOnly: boolean;
  isOffDay?: boolean;
}): number {
  const {
    recMinutes,
    firstIn,
    lastOut,
    shiftStartTime,
    shiftEndTime,
    stdMins,
    isPostShiftOtOnly,
    isOffDay = false,
  } = params;

  if (!isPostShiftOtOnly || isOffDay || recMinutes <= stdMins) {
    return recMinutes;
  }

  const extraOtMins = computeDailyOvertimeMinutes({
    firstIn,
    lastOut,
    totalPhysicalMins: recMinutes,
    shiftStartTime,
    shiftEndTime,
    shiftMinsThreshold: stdMins,
    otOnlyAfterShiftEnd: true,
    isOffDay: false,
  });

  return stdMins + extraOtMins;
}

export type LateRuleMode = 'WITH_THRESHOLD' | 'COUNT_ONLY';

export interface LateEvalResult {
  isPenalized: boolean;
  isGrace: boolean;
  nextGraceUsed: number;
  graceNumber?: number;
  reason: 'grace' | 'exceededWindow' | 'graceExhausted';
}

/**
 * Evaluates a single late arrival (lateMins > 0) under the configured payroll late policy:
 * - WITH_THRESHOLD (default): Only arrivals <= thresholdMins can consume one of graceLimit free passes.
 *   Arrivals > thresholdMins are immediately penalized (0.5d LOP); once grace passes run out, all late arrivals are penalized.
 * - COUNT_ONLY: No minute threshold at all. First graceLimit late arrivals of any duration are allowed;
 *   every late arrival after graceLimit is penalized (0.5d LOP).
 */
export function evaluateLateArrival(params: {
  lateMins: number;
  graceUsed: number;
  graceLimit: number;
  thresholdMins: number;
  mode: LateRuleMode;
}): LateEvalResult {
  const { lateMins, graceUsed, graceLimit, thresholdMins, mode } = params;

  if (mode === 'COUNT_ONLY') {
    if (graceUsed < graceLimit) {
      const nextGraceUsed = graceUsed + 1;
      return {
        isPenalized: false,
        isGrace: true,
        nextGraceUsed,
        graceNumber: nextGraceUsed,
        reason: 'grace',
      };
    }
    return {
      isPenalized: true,
      isGrace: false,
      nextGraceUsed: graceUsed,
      reason: 'graceExhausted',
    };
  }

  if (lateMins <= thresholdMins) {
    if (graceUsed < graceLimit) {
      const nextGraceUsed = graceUsed + 1;
      return {
        isPenalized: false,
        isGrace: true,
        nextGraceUsed,
        graceNumber: nextGraceUsed,
        reason: 'grace',
      };
    }
    return {
      isPenalized: true,
      isGrace: false,
      nextGraceUsed: graceUsed,
      reason: 'graceExhausted',
    };
  }

  return {
    isPenalized: true,
    isGrace: false,
    nextGraceUsed: graceUsed,
    reason: 'exceededWindow',
  };
}

export interface DailyAttendanceResult {
  employeeId: string;
  date: string;
  firstIn: string | null;
  lastOut: string | null;
  workingHours: number;
  status: AttendanceStatusType;
  lateMinutes: number;
  earlyDeparture: number;
  overtimeHours: number;
  remarks: string;
}

export type AttendanceStatusType = 
  | 'PRESENT'
  | 'ABSENT'
  | 'HALF_DAY'
  | 'PAID_LEAVE'
  | 'UNPAID_LEAVE'
  | 'WEEKLY_OFF'
  | 'HOLIDAY'
  | 'WORK_FROM_HOME'
  | 'ON_DUTY'
  | 'MISSING_PUNCH';

// ============================================================
// Core Processing Functions
// ============================================================

/**
 * Group raw punches by employee and date
 */
export function groupPunchesByEmployeeDate(
  punches: RawPunch[]
): Map<string, Map<string, RawPunch[]>> {
  const grouped = new Map<string, Map<string, RawPunch[]>>();

  for (const punch of punches) {
    if (!grouped.has(punch.employeeId)) {
      grouped.set(punch.employeeId, new Map());
    }
    const empMap = grouped.get(punch.employeeId)!;
    if (!empMap.has(punch.date)) {
      empMap.set(punch.date, []);
    }
    empMap.get(punch.date)!.push(punch);
  }

  return grouped;
}

/**
 * Process raw punches for a single employee on a single day
 */
export function processDailyPunches(
  employeeId: string,
  date: string,
  punches: RawPunch[],
  settings: AttendanceSettings,
  isHoliday: boolean,
  isWeeklyOff: boolean
): DailyAttendanceResult {
  // Deduplicate punches by time
  const uniqueTimes = new Map<string, RawPunch>();
  for (const p of punches) {
    if (!uniqueTimes.has(p.time)) {
      uniqueTimes.set(p.time, p);
    }
  }
  const uniquePunches = Array.from(uniqueTimes.values());
  const sorted = [...uniquePunches].sort((a, b) => a.time.localeCompare(b.time));

  // Find IN and OUT punches
  const inPunches = sorted.filter(p => p.punchType === 'IN');
  const outPunches = sorted.filter(p => p.punchType === 'OUT');

  let effectiveIn: string | null = inPunches.length > 0 ? inPunches[0].time : null;
  let effectiveOut: string | null = outPunches.length > 0 ? outPunches[outPunches.length - 1].time : null;

  // Handle single and multiple punch assignment correctly
  if (sorted.length === 1) {
    const singlePunch = sorted[0];
    const [h] = singlePunch.time.split(':').map(Number);
    // If single punch is at or after 13:00 (1:00 PM), it is a DEPARTURE / OUT punch (forgot to punch in morning, punched upon leaving)
    if (h >= 13) {
      effectiveIn = null;
      effectiveOut = singlePunch.time;
    } else {
      effectiveIn = singlePunch.time;
      effectiveOut = null;
    }
  } else if (sorted.length > 1) {
    const firstTime = sorted[0].time;
    const lastTime = sorted[sorted.length - 1].time;
    const diffMins = calculateTimeDiffMinutes(firstTime, lastTime);

    // If all punches are within 15 minutes of each other (e.g. employee double-tapped on entry or exit),
    // treat as a single punch event rather than arrival and departure across a shift
    if (diffMins < 15) {
      const [h] = firstTime.split(':').map(Number);
      if (h >= 13) {
        effectiveIn = null;
        effectiveOut = lastTime;
      } else {
        effectiveIn = firstTime;
        effectiveOut = null;
      }
    } else {
      // Earliest punch of the day is First IN and latest punch of the day is Last OUT
      // (biometric devices often tag break/evening punches with IN status)
      effectiveIn = firstTime;
      effectiveOut = lastTime;
    }
  }

  // Safety check: if effectiveIn and effectiveOut ended up being identical (same time),
  // they cannot represent both arrival and departure!
  if (effectiveIn && effectiveOut && effectiveIn === effectiveOut) {
    const [h] = effectiveIn.split(':').map(Number);
    if (h >= 13) {
      effectiveIn = null;
    } else {
      effectiveOut = null;
    }
  }

  // Calculate working hours in HH.MM raw decimal format (e.g. 9h 22m -> 9.22)
  let workingHours = 0;
  let totalMins = 0;
  if (effectiveIn && effectiveOut && effectiveIn !== effectiveOut) {
    const [sh, sm] = effectiveIn.split(':').map(Number);
    const [eh, em] = effectiveOut.split(':').map(Number);
    totalMins = (eh * 60 + em) - (sh * 60 + sm);
    if (totalMins > 0) {
      const hrs = Math.floor(totalMins / 60);
      const mins = totalMins % 60;
      workingHours = Math.round((hrs + mins / 100) * 100) / 100;
    }
  }

  // Calculate late minutes (ONLY if there is a valid IN punch)
  let lateMinutes = 0;
  if (effectiveIn) {
    const diffMinutes = calculateTimeDiffMinutes(settings.shiftStartTime, effectiveIn);
    if (diffMinutes > 0) {
      lateMinutes = diffMinutes;
    }
  }

  // Calculate early departure
  let earlyDeparture = 0;
  if (effectiveOut) {
    const diffMinutes = calculateTimeDiffMinutes(effectiveOut, settings.shiftEndTime);
    if (diffMinutes > 0) {
      earlyDeparture = diffMinutes;
    }
  }

  // Calculate overtime (ONLY extra time worked OVER standard shift hours e.g. 9.0h;
  // when otOnlyAfterShiftEnd is active, early morning arrival before shiftStartTime is ignored)
  const shiftHoursThreshold = settings.standardWorkingHours || settings.overtimeAfterHours || 9;
  const shiftMinsThreshold = Math.round(shiftHoursThreshold * 60);
  const otTotalMins = computeDailyOvertimeMinutes({
    firstIn: effectiveIn,
    lastOut: effectiveOut,
    totalPhysicalMins: totalMins,
    shiftStartTime: settings.shiftStartTime,
    shiftEndTime: settings.shiftEndTime,
    shiftMinsThreshold,
    otOnlyAfterShiftEnd: Boolean(settings.otOnlyAfterShiftEnd),
    isOffDay: false,
  });
  let overtimeHours = minutesToHHMM(otTotalMins);

  // Determine status
  let status: AttendanceStatusType;
  let remarks = '';

  if (isHoliday && punches.length === 0) {
    status = 'HOLIDAY';
    remarks = 'Public holiday';
  } else if (isWeeklyOff && punches.length === 0) {
    status = 'WEEKLY_OFF';
    remarks = 'Weekly off';
  } else if (punches.length === 0) {
    status = 'ABSENT';
    remarks = 'No punch recorded';
  } else if (!effectiveIn || !effectiveOut) {
    status = 'MISSING_PUNCH';
    remarks = !effectiveIn
      ? `IN punch missing (Logged out at ${effectiveOut})`
      : `OUT punch missing (Logged in at ${effectiveIn})`;
  } else if (workingHours > settings.halfDayThreshold) {
    status = 'PRESENT';
    if (lateMinutes > settings.lateThresholdMinutes) {
      remarks = `Late by ${lateMinutes} minutes`;
    }
  } else if (workingHours > 0) {
    status = 'HALF_DAY';
    remarks = `Worked ${workingHours.toFixed(2)} hours (<= ${settings.halfDayThreshold}h half-day threshold)`;
  } else {
    // Punches recorded on this day but working hours is 0
    status = 'MISSING_PUNCH';
    remarks = 'Missing punch / single punch recorded';
  }

  // Holiday/Weekly off with attendance — mark as present (working on off day)
  if ((isHoliday || isWeeklyOff) && punches.length > 0 && workingHours > 0) {
    status = 'PRESENT';
    remarks = isHoliday
      ? 'Worked on holiday'
      : 'Worked on weekly off';
    // All hours on off day count as overtime
    overtimeHours = workingHours;
  }

  return {
    employeeId,
    date,
    firstIn: effectiveIn,
    lastOut: effectiveOut,
    workingHours: Math.round(workingHours * 100) / 100,
    status,
    lateMinutes,
    earlyDeparture,
    overtimeHours,
    remarks,
  };
}

// ============================================================
// Excel/CSV Import Validation
// ============================================================

export interface ImportValidationError {
  row: number;
  employeeId?: string;
  field: string;
  message: string;
}

export interface ImportResult {
  success: RawPunch[];
  errors: ImportValidationError[];
  duplicates: number;
  totalRows: number;
  presetDailyMap?: Map<string, { workingHours: number; overtimeHours: number }>;
}

/**
 * Validate imported attendance data (supports both Flat Tabular and Realtime RS 70 Matrix Report formats)
 */
export function validateImportData(
  rows: Record<string, unknown>[],
  validEmployeeIds: Set<string>,
  existingPunches: Set<string> // "employeeId_date_time" format
): ImportResult {
  // Check if this is a Realtime RS 70 Monthly Performance Matrix report (like MnPerformance.xls)
  const isRS70Matrix = isRealtimeRS70Matrix(rows);

  if (isRS70Matrix) {
    return parseRS70MatrixData(rows, validEmployeeIds, existingPunches);
  }

  const success: RawPunch[] = [];
  const errors: ImportValidationError[] = [];
  let duplicates = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 2; // +2 for header row and 0-index

    // Extract employee ID (try common column names)
    const empId = extractField(row, ['EmployeeID', 'Employee ID', 'EmpID', 'Emp ID', 'ID', 'BiometricID', 'Biometric ID', 'empid', 'employee_id']);
    if (!empId) {
      errors.push({ row: rowNum, field: 'EmployeeID', message: 'Employee ID is missing' });
      continue;
    }

    // Validate employee exists
    if (!validEmployeeIds.has(String(empId))) {
      errors.push({ row: rowNum, employeeId: String(empId), field: 'EmployeeID', message: `Employee not found: ${empId}` });
      continue;
    }

    // Extract date
    const dateVal = extractField(row, ['Date', 'AttendanceDate', 'Attendance Date', 'PunchDate', 'date']);
    if (!dateVal) {
      errors.push({ row: rowNum, employeeId: String(empId), field: 'Date', message: 'Date is missing' });
      continue;
    }

    const parsedDate = parseDate(String(dateVal));
    if (!parsedDate) {
      errors.push({ row: rowNum, employeeId: String(empId), field: 'Date', message: `Invalid date: ${dateVal}` });
      continue;
    }

    // Extract time
    const timeVal = extractField(row, ['Time', 'PunchTime', 'Punch Time', 'CheckTime', 'time']);
    if (!timeVal) {
      errors.push({ row: rowNum, employeeId: String(empId), field: 'Time', message: 'Time is missing' });
      continue;
    }

    const parsedTime = parseTime(String(timeVal));
    if (!parsedTime) {
      errors.push({ row: rowNum, employeeId: String(empId), field: 'Time', message: `Invalid time: ${timeVal}` });
      continue;
    }

    // Extract punch type (default to auto-detect)
    const typeVal = extractField(row, ['Type', 'PunchType', 'Punch Type', 'Direction', 'Status', 'InOut', 'type']);
    const punchType = parsePunchType(typeVal ? String(typeVal) : '');

    // Check duplicates
    const key = `${empId}_${parsedDate}_${parsedTime}`;
    if (existingPunches.has(key)) {
      duplicates++;
      continue;
    }

    existingPunches.add(key);

    success.push({
      employeeId: String(empId),
      date: parsedDate,
      time: parsedTime,
      punchType,
    });
  }

  return {
    success,
    errors,
    duplicates,
    totalRows: rows.length,
  };
}

// ============================================================
// Helper Functions
// ============================================================

function extractField(row: Record<string, unknown>, possibleKeys: string[]): unknown {
  for (const key of possibleKeys) {
    if (row[key] !== undefined && row[key] !== null && row[key] !== '') {
      return row[key];
    }
    // Case-insensitive search
    const lowerKey = key.toLowerCase();
    for (const rowKey of Object.keys(row)) {
      if (rowKey.toLowerCase() === lowerKey) {
        if (row[rowKey] !== undefined && row[rowKey] !== null && row[rowKey] !== '') {
          return row[rowKey];
        }
      }
    }
  }
  return null;
}

function calculateTimeDiffHours(startTime: string, endTime: string): number {
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  const startMinutes = sh * 60 + sm;
  const endMinutes = eh * 60 + em;
  return (endMinutes - startMinutes) / 60;
}

function calculateTimeDiffMinutes(startTime: string, endTime: string): number {
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  const startMinutes = sh * 60 + sm;
  const endMinutes = eh * 60 + em;
  return endMinutes - startMinutes;
}

/**
 * Parse various date formats into YYYY-MM-DD
 */
function parseDate(value: string): string | null {
  // Handle Excel serial number dates
  if (/^\d{5}$/.test(value)) {
    const serial = parseInt(value);
    const date = new Date((serial - 25569) * 86400 * 1000);
    if (!isNaN(date.getTime())) {
      return date.toISOString().split('T')[0];
    }
  }

  // Try common formats
  // DD-MM-YYYY or DD/MM/YYYY
  const ddmmyyyy = value.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (ddmmyyyy) {
    const [, d, m, y] = ddmmyyyy;
    const date = new Date(parseInt(y), parseInt(m) - 1, parseInt(d));
    if (!isNaN(date.getTime())) {
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
  }

  // YYYY-MM-DD
  const yyyymmdd = value.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (yyyymmdd) {
    const [, y, m, d] = yyyymmdd;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // Try native Date parse as fallback
  const date = new Date(value);
  if (!isNaN(date.getTime())) {
    return date.toISOString().split('T')[0];
  }

  return null;
}

/**
 * Parse various time formats into HH:MM
 */
function parseTime(value: string): string | null {
  // HH:MM:SS or HH:MM
  const timeMatch = value.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (timeMatch) {
    const [, h, m, s] = timeMatch;
    if (s !== undefined) {
      return `${h.padStart(2, '0')}:${m}:${s.padStart(2, '0')}`;
    }
    return `${h.padStart(2, '0')}:${m}`;
  }

  // Try extracting time from datetime string
  const datetimeMatch = value.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (datetimeMatch) {
    const [, h, m, s] = datetimeMatch;
    if (s !== undefined) {
      return `${h.padStart(2, '0')}:${m}:${s.padStart(2, '0')}`;
    }
    return `${h.padStart(2, '0')}:${m}`;
  }

  return null;
}

/**
 * Parse punch type from various formats
 */
function parsePunchType(value: string): 'IN' | 'OUT' {
  const upper = value.toUpperCase().trim();
  if (['OUT', 'O', 'EXIT', 'CHECKOUT', 'CHECK-OUT', 'CHECK OUT', '1'].includes(upper)) {
    return 'OUT';
  }
  // Default to IN
  return 'IN';
}

/**
 * Calculate monthly attendance summary
 */
export function calculateMonthlyAttendanceSummary(
  dailyRecords: DailyAttendanceResult[]
): {
  totalDays: number;
  presentDays: number;
  absentDays: number;
  halfDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  weeklyOffs: number;
  holidays: number;
  missingPunchDays: number;
  totalWorkingHours: number;
  totalOvertimeHours: number;
  totalLateMinutes: number;
} {
  const summary = {
    totalDays: dailyRecords.length,
    presentDays: 0,
    absentDays: 0,
    halfDays: 0,
    paidLeaveDays: 0,
    unpaidLeaveDays: 0,
    weeklyOffs: 0,
    holidays: 0,
    missingPunchDays: 0,
    totalWorkingHours: 0,
    totalOvertimeHours: 0,
    totalLateMinutes: 0,
    totalWorkingHoursMinutes: 0,
    totalOvertimeHoursMinutes: 0,
  };

  for (const record of dailyRecords) {
    switch (record.status) {
      case 'PRESENT':
      case 'WORK_FROM_HOME':
      case 'ON_DUTY':
        summary.presentDays++;
        break;
      case 'ABSENT':
        summary.absentDays++;
        break;
      case 'HALF_DAY':
        summary.halfDays++;
        summary.presentDays += 0.5;
        break;
      case 'PAID_LEAVE':
        summary.paidLeaveDays++;
        break;
      case 'UNPAID_LEAVE':
        summary.unpaidLeaveDays++;
        break;
      case 'WEEKLY_OFF':
        summary.weeklyOffs++;
        break;
      case 'HOLIDAY':
        summary.holidays++;
        break;
      case 'MISSING_PUNCH':
        summary.missingPunchDays++;
        break;
    }

    // FIX: Convert HH.MM to minutes first, then sum (correct base-60 math)
    summary.totalWorkingHoursMinutes += hhmmToMinutes(Number(record.workingHours || 0));
    summary.totalOvertimeHoursMinutes += hhmmToMinutes(Number(record.overtimeHours || 0));
    summary.totalLateMinutes += record.lateMinutes;
  }

  // Convert total minutes to true decimal hours for display
  summary.totalWorkingHours = Math.round((summary.totalWorkingHoursMinutes / 60) * 100) / 100;
  summary.totalOvertimeHours = Math.round((summary.totalOvertimeHoursMinutes / 60) * 100) / 100;

  return summary;
}

// ============================================================
// Realtime RS 70 Monthly Performance Matrix Parser
// ============================================================

function isRealtimeRS70Matrix(rows: Record<string, unknown>[]): boolean {
  if (!rows || rows.length === 0) return false;

  for (let r = 0; r < Math.min(20, rows.length); r++) {
    const rowObj = rows[r];
    const rowValues = Object.values(rowObj || {}).map(String);
    const rowText = rowValues.join(' ');

    if (rowText.includes('Report from') || rowText.includes('Monthly Performance Report') || rowText.includes('Arrived TIme') || rowText.includes('EmpCode')) {
      return true;
    }
  }
  return false;
}

function parseRS70MatrixData(
  rows: Record<string, unknown>[],
  validEmployeeIds: Set<string>,
  existingPunches: Set<string>
): ImportResult {
  const success: RawPunch[] = [];
  const errors: ImportValidationError[] = [];
  let duplicates = 0;
  const presetDailyMap = new Map<string, { workingHours: number; overtimeHours: number }>();

  // Convert array of objects to array of arrays for matrix navigation
  const grid: unknown[][] = rows.map(r => {
    if (Array.isArray(r)) return r;
    return Object.values(r);
  });

  let month: number | null = null;
  let year: number | null = null;

  // Extract report period from header
  for (let r = 0; r < Math.min(10, grid.length); r++) {
    const row = grid[r] || [];
    for (let c = 0; c < row.length; c++) {
      const val = String(row[c] || '');
      if (val.includes('Report from')) {
        const match = val.match(/Report from\s*:\s*(\d{2})[-/](\d{2})[-/](\d{4})/i);
        if (match) {
          month = parseInt(match[2], 10);
          year = parseInt(match[3], 10);
        }
      } else if (val.match(/From\s*:\s*(\d{4})[/-](\d{2})[/-](\d{2})/i)) {
        const match = val.match(/From\s*:\s*(\d{4})[/-](\d{2})[/-](\d{2})/i);
        if (match) {
          year = parseInt(match[1], 10);
          month = parseInt(match[2], 10);
        }
      } else if (val.match(/From\s*:\s*(\d{2})[/-](\d{2})[/-](\d{4})/i)) {
        const match = val.match(/From\s*:\s*(\d{2})[/-](\d{2})[/-](\d{4})/i);
        if (match) {
          month = parseInt(match[2], 10);
          year = parseInt(match[3], 10);
        }
      } else if (val.match(/Attendn?ace Month Of\s*:-\s*([A-Za-z]+)\s*(\d{4})/i)) {
        const match = val.match(/Attendn?ace Month Of\s*:-\s*([A-Za-z]+)\s*(\d{4})/i);
        if (match) {
          const mStr = match[1].toLowerCase().slice(0, 3);
          const mNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
          const mIdx = mNames.indexOf(mStr);
          if (mIdx !== -1) {
            month = mIdx + 1;
            year = parseInt(match[2], 10);
          }
        }
      }
    }
  }

  // Track active dayMap for multi-department/table reports (e.g. Monthly.aspx)
  let activeDayMap = new Map<number, string>();

  // Iterate over grid to find employee sections (supports both Style 1: EmpCode col and Style 2: Name/E.Code rows)
  for (let i = 0; i < grid.length; i++) {
    const row = grid[i] || [];
    const col0 = String(row[0] || '').trim();
    const col2 = String(row[2] || '').trim();

    // Track day numbers row: e.g. "Dep : Hbot" followed by 1, 2, 3 ... 31
    if (col0.startsWith('Dep :') || col0.startsWith('Dept :') || col0.startsWith('Department :')) {
      activeDayMap = new Map<number, string>();
      for (let c = 1; c < row.length; c++) {
        const val = String(row[c] || '').trim();
        const num = parseInt(val, 10);
        if (!isNaN(num) && num >= 1 && num <= 31) {
          activeDayMap.set(c, String(num).padStart(2, '0'));
        }
      }
    }

    // STYLE 2: Monthly.aspx format (Row i: "Name : <name>", "IN" | Row i+1: "E.Code : <empCode>", "OUT")
    if (col0.startsWith('Name :') && (col2 === 'IN' || String(row[1] || '').trim() === 'IN')) {
      const empName = col0.replace(/^Name\s*:\s*/i, '').trim();
      const inRow = row;
      const nextRow = grid[i + 1] || [];
      const nextCol0 = String(nextRow[0] || '').trim();
      const nextCol2 = String(nextRow[2] || '').trim();

      let rawEmpCode = '';
      let outRow: unknown[] | null = null;
      let workingHrsRow: unknown[] | null = null;
      let otHrsRow: unknown[] | null = null;

      if (nextCol0.startsWith('E.Code :') || nextCol0.startsWith('EmpCode :') || nextCol0.startsWith('Emp.Code :')) {
        rawEmpCode = nextCol0.replace(/^E\.?Code\s*:\s*/i, '').trim();
        if (nextCol2 === 'OUT' || String(nextRow[1] || '').trim() === 'OUT') {
          outRow = nextRow;
        }
      }

      // Look ahead for W.Hrs and OT rows
      for (let offset = 2; offset <= 8; offset++) {
        const checkRow = grid[i + offset] || [];
        const checkCol2 = String(checkRow[2] || checkRow[1] || '').trim();
        if (checkCol2 === 'W.Hrs' || checkCol2 === 'Working Hrs.') {
          workingHrsRow = checkRow;
        } else if (checkCol2 === 'OT' || checkCol2 === 'O.Time') {
          otHrsRow = checkRow;
        }
      }

      if (rawEmpCode && month && year && activeDayMap.size > 0) {
        const strippedCode = rawEmpCode.replace(/^0+/, '') || rawEmpCode;
        const mpcFormattedCode = `MPC-${strippedCode.padStart(3, '0')}`;
        const mpcSpaceFormattedCode = `MPC ${strippedCode}`;

        let matchedEmpId: string | null = null;
        if (validEmployeeIds.has(rawEmpCode)) matchedEmpId = rawEmpCode;
        else if (validEmployeeIds.has(strippedCode)) matchedEmpId = strippedCode;
        else if (validEmployeeIds.has(mpcFormattedCode)) matchedEmpId = mpcFormattedCode;
        else if (validEmployeeIds.has(mpcSpaceFormattedCode)) matchedEmpId = mpcSpaceFormattedCode;
        else {
          for (const validId of Array.from(validEmployeeIds)) {
            const strippedValid = validId.replace(/^MPC-?0*/i, '').replace(/^0+/, '');
            if (strippedValid && strippedValid === strippedCode) {
              matchedEmpId = validId;
              break;
            }
          }
        }
        if (!matchedEmpId) matchedEmpId = mpcFormattedCode;

        activeDayMap.forEach((dayNum, col) => {
          const inTime = String(inRow[col] || '').trim();
          const outTime = outRow ? String(outRow[col] || '').trim() : '';
          const dateStr = `${year}-${String(month).padStart(2, '0')}-${dayNum}`;

          if (workingHrsRow) {
            const rawWh = String(workingHrsRow[col] || '').trim();
            const rawOt = otHrsRow ? String(otHrsRow[col] || '').trim() : '';

            const parseTimeToDecimal = (tStr: string) => {
              if (!tStr || tStr === '00:00' || tStr === '0' || tStr === '—') return 0;
              if (tStr.includes(':')) {
                const parts = tStr.split(':').map(Number);
                const h = parts[0] || 0;
                const m = parts[1] || 0;
                return Math.round((h + m / 100) * 100) / 100;
              }
              const num = Number(tStr);
              return isNaN(num) ? 0 : num;
            };

            const whVal = parseTimeToDecimal(rawWh);
            const otVal = parseTimeToDecimal(rawOt);

            if (whVal > 0 || otVal > 0) {
              presetDailyMap.set(`${matchedEmpId}_${dateStr}`, { workingHours: whVal, overtimeHours: otVal });
              presetDailyMap.set(`${rawEmpCode}_${dateStr}`, { workingHours: whVal, overtimeHours: otVal });
              presetDailyMap.set(`${strippedCode}_${dateStr}`, { workingHours: whVal, overtimeHours: otVal });
            }
          }

          if (inTime && inTime.includes(':')) {
            const parsedTime = parseTime(inTime);
            if (parsedTime) {
              const key = `${matchedEmpId}_${dateStr}_${parsedTime}`;
              if (!existingPunches.has(key)) {
                existingPunches.add(key);
                success.push({
                  employeeId: matchedEmpId!,
                  biometricId: rawEmpCode,
                  employeeName: empName,
                  date: dateStr,
                  time: parsedTime,
                  punchType: 'IN',
                });
              } else {
                duplicates++;
              }
            }
          }

          if (outTime && outTime.includes(':')) {
            const parsedTime = parseTime(outTime);
            if (parsedTime) {
              const key = `${matchedEmpId}_${dateStr}_${parsedTime}`;
              if (!existingPunches.has(key)) {
                existingPunches.add(key);
                success.push({
                  employeeId: matchedEmpId!,
                  biometricId: rawEmpCode,
                  employeeName: empName,
                  date: dateStr,
                  time: parsedTime,
                  punchType: 'OUT',
                });
              } else {
                duplicates++;
              }
            }
          }
        });
      }
      continue;
    }

    // STYLE 1: Classic EmpCode column format
    const empCodeCol = row.findIndex(cell => String(cell).trim() === 'EmpCode');

    if (empCodeCol !== -1) {
      const infoRow = grid[i + 1] || [];
      const rawEmpCode = String(infoRow[empCodeCol] || '').trim();
      const empName = String(infoRow[empCodeCol + 2] || '').trim();
      const strippedCode = rawEmpCode.replace(/^0+/, '') || rawEmpCode;
      const mpcFormattedCode = `MPC-${strippedCode.padStart(3, '0')}`;
      const mpcSpaceFormattedCode = `MPC ${strippedCode}`;

      // Match against valid IDs in system
      let matchedEmpId: string | null = null;
      if (validEmployeeIds.has(rawEmpCode)) matchedEmpId = rawEmpCode;
      else if (validEmployeeIds.has(strippedCode)) matchedEmpId = strippedCode;
      else if (validEmployeeIds.has(mpcFormattedCode)) matchedEmpId = mpcFormattedCode;
      else if (validEmployeeIds.has(mpcSpaceFormattedCode)) matchedEmpId = mpcSpaceFormattedCode;
      else {
        // Find exact stripped match
        for (const validId of Array.from(validEmployeeIds)) {
          const strippedValid = validId.replace(/^MPC-?0*/i, '').replace(/^0+/, '');
          if (strippedValid && strippedValid === strippedCode) {
            matchedEmpId = validId;
            break;
          }
        }
      }

      if (!matchedEmpId) {
        // Fallback to mpcFormattedCode for auto-registration during import
        matchedEmpId = mpcFormattedCode;
      }

      // Build dynamic dayMap (colIndex -> dayNum) and find Arrived Time / Dept.Time rows
      const dayMap = new Map<number, string>();
      let arrivedRow: unknown[] | null = null;
      let deptRow: unknown[] | null = null;
      let workingHrsRow: unknown[] | null = null;
      let otHrsRow: unknown[] | null = null;

      for (let offset = 2; offset <= 10; offset++) {
        const checkRow = grid[i + offset] || [];
        const labelCell = String(checkRow[1] || checkRow[0] || '').trim();

        if (!arrivedRow && labelCell.includes('Arrived')) {
          arrivedRow = checkRow;
        } else if (!deptRow && labelCell.includes('Dept.Time')) {
          deptRow = checkRow;
        } else if (!workingHrsRow && (labelCell.includes('Working') || labelCell.includes('WorkHrs'))) {
          workingHrsRow = checkRow;
        } else if (!otHrsRow && (labelCell.includes('O.Time') || labelCell.includes('OvTim'))) {
          otHrsRow = checkRow;
        } else if (dayMap.size === 0) {
          checkRow.forEach((cell, c) => {
            const val = String(cell || '').trim();
            if (/^\d{1,2}$/.test(val) && parseInt(val) >= 1 && parseInt(val) <= 31) {
              dayMap.set(c, val.padStart(2, '0'));
            }
          });
        }
      }

      if (arrivedRow && deptRow && month && year && dayMap.size > 0) {
        dayMap.forEach((dayNum, col) => {
          const arrTime = String(arrivedRow![col] || '').trim();
          const depTime = String(deptRow![col] || '').trim();
          const dateStr = `${year}-${String(month).padStart(2, '0')}-${dayNum}`;

          // Extract pre-calculated Working Hrs and O.Times Hrs directly from sheet row
          if (workingHrsRow) {
            const rawWh = String(workingHrsRow[col] || '').trim();
            const rawOt = otHrsRow ? String(otHrsRow[col] || '').trim() : '';

            const parseTimeToDecimal = (tStr: string) => {
              if (!tStr || tStr === '00:00' || tStr === '0' || tStr === '—') return 0;
              if (tStr.includes(':')) {
                const parts = tStr.split(':').map(Number);
                const h = parts[0] || 0;
                const m = parts[1] || 0;
                return Math.round((h + m / 100) * 100) / 100;
              }
              const num = Number(tStr);
              return isNaN(num) ? 0 : num;
            };

            const whVal = parseTimeToDecimal(rawWh);
            const otVal = parseTimeToDecimal(rawOt);

            if (whVal > 0 || otVal > 0) {
              presetDailyMap.set(`${matchedEmpId}_${dateStr}`, {
                workingHours: whVal,
                overtimeHours: otVal,
              });
            }
          }

          // Parse IN Punch
          if (arrTime && arrTime.includes(':')) {
            const parsedTime = parseTime(arrTime);
            if (parsedTime) {
              const key = `${matchedEmpId}_${dateStr}_${parsedTime}`;
              if (!existingPunches.has(key)) {
                existingPunches.add(key);
                success.push({
                  employeeId: matchedEmpId,
                  biometricId: rawEmpCode,
                  employeeName: empName,
                  date: dateStr,
                  time: parsedTime,
                  punchType: 'IN',
                });
              } else {
                duplicates++;
              }
            }
          }

          // Parse OUT Punch
          if (depTime && depTime.includes(':')) {
            const parsedTime = parseTime(depTime);
            if (parsedTime) {
              const key = `${matchedEmpId}_${dateStr}_${parsedTime}`;
              if (!existingPunches.has(key)) {
                existingPunches.add(key);
                success.push({
                  employeeId: matchedEmpId,
                  biometricId: rawEmpCode,
                  employeeName: empName,
                  date: dateStr,
                  time: parsedTime,
                  punchType: 'OUT',
                });
              } else {
                duplicates++;
              }
            }
          }
        });
      }
    }
  }

  return {
    success,
    errors,
    duplicates,
    totalRows: grid.length,
    presetDailyMap,
  };
}

/**
 * Validate and merge attendance data across ALL sheets of an Excel/CSV workbook
 * (supports multi-sheet Realsoft Cloud/Desktop exports like Sheet1, Sheet2, Sheet3...)
 */
export function validateMultiSheetImportData(
  sheets: Array<{
    arrayRows: Record<string, unknown>[];
    objectRows?: Record<string, unknown>[];
  }>,
  validEmployeeIds: Set<string>,
  existingPunches: Set<string>
): ImportResult {
  const mergedSuccess: RawPunch[] = [];
  const mergedErrors: ImportValidationError[] = [];
  let mergedDuplicates = 0;
  let mergedTotalRows = 0;
  const mergedPresetMap = new Map<string, { workingHours: number; overtimeHours: number }>();

  for (const sheet of sheets) {
    const arr = sheet.arrayRows || [];
    const obj = sheet.objectRows || [];
    if (arr.length === 0 && obj.length === 0) continue;

    const isMatrix = isRealtimeRS70Matrix(arr);
    const res = isMatrix
      ? parseRS70MatrixData(arr, validEmployeeIds, existingPunches)
      : validateImportData(obj.length > 0 ? obj : arr, validEmployeeIds, existingPunches);

    if (res.success.length > 0) mergedSuccess.push(...res.success);
    if (res.errors.length > 0) mergedErrors.push(...res.errors);
    mergedDuplicates += res.duplicates;
    mergedTotalRows += res.totalRows;

    if (res.presetDailyMap) {
      for (const [k, v] of res.presetDailyMap.entries()) {
        mergedPresetMap.set(k, v);
      }
    }
  }

  return {
    success: mergedSuccess,
    errors: mergedErrors,
    duplicates: mergedDuplicates,
    totalRows: mergedTotalRows,
    presetDailyMap: mergedPresetMap.size > 0 ? mergedPresetMap : undefined,
  };
}
