'use server';
import { ensureDatabaseSchemaSynced } from '@/lib/db-auto-migrate';

import { prisma } from '@/lib/prisma';
import { auth } from '@/lib/auth';
import { createAuditLog } from '@/lib/audit-logger';
import { revalidatePath } from 'next/cache';
import * as XLSX from 'xlsx';
import {
  validateImportData,
  validateMultiSheetImportData,
  processDailyPunches,
  computeDailyOvertimeMinutes,
  hhmmToMinutes,
  minutesToHHMM,
  type RawPunch,
  type AttendanceSettings,
} from '@/lib/attendance-processor';
import { getPayrollSettings, calculateEmployeePayrollInternal } from '@/actions/payroll';
import { getActiveSalaryOtFlagsMap } from '@/actions/employees';
import type { ActionResult } from '@/types';
import { hasPermission } from '@/lib/permissions';

// ============================================================
// Import Attendance from Excel/CSV
// ============================================================

export async function importAttendance(formData: FormData): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'attendance.import')) {
    return { success: false, message: 'Permission denied: Biometric attendance import access required.' };
  }

  const file = formData.get('file') as File;
  if (!file) return { success: false, message: 'No file uploaded' };

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const workbook = XLSX.read(buffer, { type: 'buffer' });

    // Read ALL sheets in workbook (e.g. Sheet1, Sheet2, Sheet3...) so no employees are missed
    const sheetsData = workbook.SheetNames.map((sheetName) => {
      const ws = workbook.Sheets[sheetName];
      return {
        arrayRows: XLSX.utils.sheet_to_json(ws, { header: 1 }) as Record<string, unknown>[],
        objectRows: XLSX.utils.sheet_to_json(ws) as Record<string, unknown>[],
      };
    }).filter((s) => s.arrayRows.length > 0 || s.objectRows.length > 0);

    if (sheetsData.length === 0) {
      return { success: false, message: 'File is empty or has no data rows' };
    }

    await ensureDatabaseSchemaSynced();
    // Get all employee biometric IDs for validation
    const employees = await prisma.employee.findMany({
      select: { id: true, biometricId: true, employeeId: true },
    });

    const biometricMap = new Map<string, string>();
    const validIds = new Set<string>();

    for (const emp of employees) {
      const bioId = (emp.biometricId || '').trim();
      const empId = (emp.employeeId || '').trim();
      const strippedBio = bioId.replace(/^0+/, '') || bioId;
      const strippedEmp = empId.replace(/^0+/, '') || empId;

      biometricMap.set(emp.id, emp.id);
      if (bioId) {
        biometricMap.set(bioId, emp.id);
        biometricMap.set(bioId.padStart(8, '0'), emp.id);
        biometricMap.set(bioId.padStart(3, '0'), emp.id);
      }
      if (empId) biometricMap.set(empId, emp.id);
      if (strippedBio) {
        biometricMap.set(strippedBio, emp.id);
        biometricMap.set(strippedBio.padStart(8, '0'), emp.id);
        biometricMap.set(strippedBio.padStart(3, '0'), emp.id);
        biometricMap.set(`MPC-${strippedBio.padStart(3, '0')}`, emp.id);
        biometricMap.set(`MPC ${strippedBio}`, emp.id);
      }
      if (strippedEmp) {
        biometricMap.set(strippedEmp, emp.id);
        biometricMap.set(strippedEmp.padStart(8, '0'), emp.id);
        biometricMap.set(strippedEmp.padStart(3, '0'), emp.id);
        biometricMap.set(`MPC-${strippedEmp.padStart(3, '0')}`, emp.id);
      }

      if (bioId) {
        validIds.add(bioId);
        validIds.add(bioId.padStart(8, '0'));
        validIds.add(bioId.padStart(3, '0'));
      }
      if (empId) validIds.add(empId);
      if (strippedBio) {
        validIds.add(strippedBio);
        validIds.add(strippedBio.padStart(8, '0'));
        validIds.add(strippedBio.padStart(3, '0'));
        validIds.add(`MPC-${strippedBio.padStart(3, '0')}`);
      }
      if (strippedEmp) {
        validIds.add(strippedEmp);
        validIds.add(`MPC-${strippedEmp.padStart(3, '0')}`);
      }
    }

    // Build reverse map from employee DB ID to all known code representations
    const empIdToCodes = new Map<string, string[]>();
    for (const emp of employees) {
      const bioId = (emp.biometricId || '').trim();
      const empId = (emp.employeeId || '').trim();
      const strippedBio = bioId.replace(/^0+/, '') || bioId;
      const strippedEmp = empId.replace(/^0+/, '') || empId;
      const codes = [
        emp.id,
        bioId,
        bioId.padStart(8, '0'),
        empId,
        strippedBio,
        strippedBio.padStart(8, '0'),
        strippedEmp,
        `MPC-${strippedBio.padStart(3, '0')}`,
        `MPC-${strippedEmp.padStart(3, '0')}`,
      ];
      empIdToCodes.set(emp.id, codes.filter(Boolean));
    }

    // Get existing punches to detect duplicates
    const existingRaw = await prisma.attendanceRaw.findMany({
      select: { employeeId: true, date: true, time: true },
    });
    const existingPunches = new Set<string>();
    for (const raw of existingRaw) {
      const dateStr = raw.date.toISOString().split('T')[0];
      const timeStr = raw.time;
      const codes = empIdToCodes.get(raw.employeeId) || [raw.employeeId];
      for (const c of codes) {
        existingPunches.add(`${c}_${dateStr}_${timeStr}`);
      }
    }

    // Validate import data across ALL sheets in the workbook
    const result = validateMultiSheetImportData(sheetsData, validIds, existingPunches);

    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

    if (result.success.length === 0) {
      if (result.duplicates > 0) {
        let detectedMonth = new Date().getMonth() + 1;
        let detectedYear = new Date().getFullYear();

        if (result.presetDailyMap && result.presetDailyMap.size > 0) {
          const firstKey = Array.from(result.presetDailyMap.keys())[0];
          const parts = firstKey.split('_')[1]?.split('-');
          if (parts && parts.length >= 2) {
            detectedYear = parseInt(parts[0]);
            detectedMonth = parseInt(parts[1]);
          }

          for (const [key, preset] of Array.from(result.presetDailyMap.entries())) {
            const [empCode, dateStr] = key.split('_');
            const empDbId = biometricMap.get(empCode) || empCode;

            await prisma.attendanceDaily.updateMany({
              where: {
                employeeId: empDbId,
                date: new Date(dateStr),
              },
              data: {
                workingHours: preset.workingHours,
                overtimeHours: preset.overtimeHours,
              },
            });
          }
        }

        await processAttendanceInternal(detectedMonth, detectedYear);

        return {
          success: true,
          message: `All ${result.duplicates} attendance records in file were already imported. Daily attendance for ${monthNames[detectedMonth - 1]} ${detectedYear} was refreshed successfully!`,
        };
      }

      return {
        success: false,
        message: `No valid records to import. ${result.errors.length} errors found.`,
        data: result.errors as never,
      };
    }

    // Auto-register any missing employees from the import file
    const missingEmpMap = new Map<string, { bioId: string; name: string }>();
    for (const punch of result.success) {
      const dbId = biometricMap.get(punch.employeeId);
      if (!dbId) {
        missingEmpMap.set(punch.employeeId, {
          bioId: punch.biometricId || punch.employeeId,
          name: punch.employeeName || `Employee ${punch.employeeId}`,
        });
      }
    }

    for (const [code, info] of Array.from(missingEmpMap.entries())) {
      try {
        const newEmp = await prisma.employee.create({
          data: {
            employeeId: code,
            biometricId: info.bioId,
            name: info.name,
            standardWorkingHours: 9.00,
            status: 'ACTIVE',
          },
        });
        await prisma.employeeSalaryStructure.create({
          data: {
            employeeId: newEmp.id,
            basicSalary: 25000,
            hra: 0,
            conveyance: 0,
            otherAllowance: 0,
            effectiveDate: new Date(),
            isActive: true,
          },
        });
        biometricMap.set(code, newEmp.id);
        biometricMap.set(info.bioId, newEmp.id);
      } catch (err) {
        // If employee already exists (e.g. duplicate key), fetch existing
        const existingEmp = await prisma.employee.findFirst({
          where: { OR: [{ employeeId: code }, { biometricId: info.bioId }] },
        });
        if (existingEmp) {
          biometricMap.set(code, existingEmp.id);
          biometricMap.set(info.bioId, existingEmp.id);
        }
      }
    }

    // Create batch ID
    const batchId = `IMPORT_${Date.now()}`;

    // Save raw attendance records with FK validation
    const createData = result.success
      .map((punch: RawPunch) => {
        const empDbId = biometricMap.get(punch.employeeId) || biometricMap.get(punch.biometricId || '');
        if (!empDbId) return null;
        return {
          employeeId: empDbId,
          date: new Date(punch.date),
          time: punch.time,
          punchType: punch.punchType as 'IN' | 'OUT',
          source: 'IMPORT',
          importBatchId: batchId,
        };
      })
      .filter((d): d is NonNullable<typeof d> => d !== null);

    if (createData.length > 0) {
      await prisma.attendanceRaw.createMany({ data: createData });
    }

    // Auto-process attendance for detected month & year from the import sheet
    let processedMessage = '';
    let detectedMonth = 6;
    let detectedYear = 2026;
    if (result.success.length > 0) {
      const dateParts = result.success[0].date.split('-');
      detectedYear = parseInt(dateParts[0]);
      detectedMonth = parseInt(dateParts[1]);

      await processAttendanceInternal(detectedMonth, detectedYear);

      // If matrix import provided exact pre-calculated Working Hrs and O.Times Hrs directly from sheet rows, apply them
      if (result.presetDailyMap && result.presetDailyMap.size > 0) {
        const otFlagsMap = await getActiveSalaryOtFlagsMap();
        for (const [key, preset] of Array.from(result.presetDailyMap.entries())) {
          const [empCode, dateStr] = key.split('_');
          const empDbId = biometricMap.get(empCode) || empCode;
          const empOtFlags = otFlagsMap.get(empDbId);
          const isPostShiftOtOnly = Boolean(empOtFlags && empOtFlags.overtimeEligible && empOtFlags.otOnlyAfterShiftEnd);

          await prisma.attendanceDaily.updateMany({
            where: {
              employeeId: empDbId,
              date: new Date(dateStr),
            },
            data: {
              workingHours: preset.workingHours,
              ...(isPostShiftOtOnly ? {} : { overtimeHours: preset.overtimeHours }),
            },
          });
        }
      }

      const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      processedMessage = ` and automatically processed daily attendance for ${monthNames[detectedMonth - 1]} ${detectedYear}!`;
    }

    await createAuditLog({
      userId: session.user.id,
      userName: session.user.name,
      action: 'IMPORT',
      entity: 'Attendance',
      newValue: {
        batchId,
        totalRows: result.totalRows,
        imported: result.success.length,
        errors: result.errors.length,
        duplicates: result.duplicates,
      },
    });

    revalidatePath('/dashboard/attendance');
    revalidatePath('/portal');
    return {
      success: true,
      message: `Imported ${result.success.length} records${processedMessage}`,
      data: { month: detectedMonth, year: detectedYear } as never,
    };
  } catch (error) {
    console.error('Import attendance error:', error);
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Failed to import attendance file',
    };
  }
}

// ============================================================
// Process Raw Attendance into Daily Records
// ============================================================

export async function processAttendance(month: number, year: number): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  return processAttendanceInternal(month, year);
}

export async function processAttendanceInternal(month: number, year: number): Promise<ActionResult> {
  try {
    const settings = await getPayrollSettings();
    const salaryOtFlagsMap = await getActiveSalaryOtFlagsMap();
    const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
    const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59));

    // Get all raw punches for the month
    const rawPunches = await prisma.attendanceRaw.findMany({
      where: {
        date: { gte: startDate, lte: endDate },
      },
      include: { employee: { select: { id: true, biometricId: true } } },
    });

    // Get holidays for the month
    const holidays = await prisma.holiday.findMany({
      where: { date: { gte: startDate, lte: endDate } },
    });
    const holidayDates = new Set(holidays.map((h: { date: Date }) => h.date.toISOString().split('T')[0]));
    const holidayMap = new Map<string, string>();
    for (const h of holidays) {
      holidayMap.set(h.date.toISOString().split('T')[0], h.name);
    }

    // Get all active employees with their per-employee shift timings and mobile numbers
    const activeEmployees = await prisma.employee.findMany({
      where: { status: 'ACTIVE' },
      select: {
        id: true,
        employeeId: true,
        name: true,
        mobile: true,
        standardWorkingHours: true,
        halfDayThreshold: true,
        lateThresholdMinutes: true,
        overtimeAfterHours: true,
        shiftStartTime: true,
        shiftEndTime: true,
        joiningDate: true,
      },
    });

    // Get approved leaves for the month
    const leaves = await prisma.leave.findMany({
      where: {
        status: 'APPROVED',
        fromDate: { lte: endDate },
        toDate: { gte: startDate },
      },
    });

    // Build leave map: employeeId -> { date -> leave }
    const leaveMap = new Map<string, Map<string, typeof leaves[0]>>();
    for (const leave of leaves) {
      if (!leaveMap.has(leave.employeeId)) {
        leaveMap.set(leave.employeeId, new Map());
      }
      const empLeaves = leaveMap.get(leave.employeeId)!;
      const from = new Date(Math.max(leave.fromDate.getTime(), startDate.getTime()));
      const to = new Date(Math.min(leave.toDate.getTime(), endDate.getTime()));
      for (let d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) {
        empLeaves.set(d.toISOString().split('T')[0], leave);
      }
    }

    // Get existing daily records for the month to preserve previously recorded punches & manual edits
    const existingDailyRecords = await prisma.attendanceDaily.findMany({
      where: {
        date: { gte: startDate, lte: endDate },
      },
    });
    const existingDailyMap = new Map<string, typeof existingDailyRecords[0]>();
    for (const rec of existingDailyRecords) {
      const recDate = new Date(rec.date);
      const dStr = `${recDate.getUTCFullYear()}-${String(recDate.getUTCMonth() + 1).padStart(2, '0')}-${String(recDate.getUTCDate()).padStart(2, '0')}`;
      existingDailyMap.set(`${rec.employeeId}_${dStr}`, rec);
    }

    // Group raw punches by employee and date
    const punchMap = new Map<string, Map<string, typeof rawPunches>>();
    for (const punch of rawPunches) {
      const empId = punch.employeeId;
      if (!punchMap.has(empId)) punchMap.set(empId, new Map());
      const pDate = new Date(punch.date);
      const dateStr = `${pDate.getUTCFullYear()}-${String(pDate.getUTCMonth() + 1).padStart(2, '0')}-${String(pDate.getUTCDate()).padStart(2, '0')}`;
      if (!punchMap.get(empId)!.has(dateStr)) punchMap.get(empId)!.set(dateStr, []);
      punchMap.get(empId)!.get(dateStr)!.push(punch);
    }

    // Get shift overrides for the month
    let shiftOverrides: any[] = [];
    try {
      shiftOverrides = await (prisma as any).shiftOverride.findMany({
        where: {
          status: { in: ['APPROVED', 'approved'] },
          fromDate: { lte: endDate },
          toDate: { gte: startDate },
        },
      });
    } catch (err) {
      try {
        shiftOverrides = await prisma.$queryRaw`
          SELECT * FROM shift_overrides 
          WHERE (status = 'APPROVED' OR status IS NULL)
            AND fromDate <= ${endDate} AND toDate >= ${startDate}
        `;
      } catch (e) { }
    }

    // Build shift override map: employeeId -> Map<dateStr, { shiftStartTime, shiftEndTime }>
    const shiftOverrideMap = new Map<string, Map<string, { shiftStartTime: string; shiftEndTime: string }>>();
    for (const override of shiftOverrides) {
      if (!shiftOverrideMap.has(override.employeeId)) {
        shiftOverrideMap.set(override.employeeId, new Map());
      }
      const empMap = shiftOverrideMap.get(override.employeeId)!;
      const fromStr = new Date(Math.max(new Date(override.fromDate).getTime(), startDate.getTime())).toISOString().split('T')[0];
      const toStr = new Date(Math.min(new Date(override.toDate).getTime(), endDate.getTime())).toISOString().split('T')[0];
      const from = new Date(`${fromStr}T00:00:00.000Z`);
      const to = new Date(`${toStr}T00:00:00.000Z`);

      for (let d = new Date(from); d <= to; d.setUTCDate(d.getUTCDate() + 1)) {
        const dStr = d.toISOString().split('T')[0];
        empMap.set(dStr, {
          shiftStartTime: override.shiftStartTime,
          shiftEndTime: override.shiftEndTime,
        });
      }
    }

    let processed = 0;

    // Process each day for each employee
    for (const employee of activeEmployees) {
      const empStandardHours = Number(employee.standardWorkingHours) || 9;
      const empHalfDayThreshold = Number((employee as any).halfDayThreshold) || 5;
      const empLateThreshold = (employee as any).lateThresholdMinutes !== undefined && (employee as any).lateThresholdMinutes !== null
        ? Number((employee as any).lateThresholdMinutes)
        : 10;
      const empOvertimeAfter = Number((employee as any).overtimeAfterHours) || empStandardHours;

      const daysInMonth = new Date(year, month, 0).getDate();
      for (let day = 1; day <= daysInMonth; day++) {
        const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const dayDate = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
        const dayOfWeek = dayDate.getUTCDay();
        const isHoliday = holidayDates.has(dateStr);
        const isWeeklyOff = settings.weekly_off_days.includes(dayOfWeek);

        // Resolve date-wise shift timing override if present
        const dayShiftOverride = shiftOverrideMap.get(employee.id)?.get(dateStr) || (employee.employeeId ? shiftOverrideMap.get(employee.employeeId)?.get(dateStr) : undefined);
        const dayShiftStart = dayShiftOverride ? dayShiftOverride.shiftStartTime : ((employee as any).shiftStartTime || '09:00');
        const dayShiftEnd = dayShiftOverride ? dayShiftOverride.shiftEndTime : ((employee as any).shiftEndTime || '18:00');

        const empOtFlags = salaryOtFlagsMap.get(employee.id);
        const isPostShiftOtOnly = Boolean(empOtFlags && empOtFlags.overtimeEligible && empOtFlags.otOnlyAfterShiftEnd);

        const attendanceSettings: AttendanceSettings = {
          standardWorkingHours: empStandardHours,
          halfDayThreshold: empHalfDayThreshold,
          lateThresholdMinutes: empLateThreshold,
          overtimeAfterHours: empOvertimeAfter,
          shiftStartTime: dayShiftStart,
          shiftEndTime: dayShiftEnd,
          weeklyOffDays: settings.weekly_off_days,
          otOnlyAfterShiftEnd: isPostShiftOtOnly,
        };

        // Check if leave exists
        const empLeaves = leaveMap.get(employee.id);
        const leave = empLeaves?.get(dateStr);
        const leaveType = leave?.leaveType;

        // Get punches for this employee and date
        const dayPunches = punchMap.get(employee.id)?.get(dateStr) || [];
        const existingDaily = existingDailyMap.get(`${employee.id}_${dateStr}`);

        let status: string;
        let firstIn: string | null = null;
        let lastOut: string | null = null;
        let workingHours = 0;
        let lateMinutes = 0;
        let earlyDeparture = 0;
        let overtimeHours = 0;
        let punchRemarks: string | null = null;

        const empJoiningDate = (employee as any).joiningDate ? new Date((employee as any).joiningDate) : null;
        const empJoiningDateStr = empJoiningDate ? empJoiningDate.toISOString().split('T')[0] : null;
        const isBeforeJoining = empJoiningDateStr ? dateStr < empJoiningDateStr : false;

        const empExitDate = (employee as any).exitDate ? new Date((employee as any).exitDate) : null;
        const empExitDateStr = empExitDate ? empExitDate.toISOString().split('T')[0] : null;
        const isAfterExit = empExitDateStr ? dateStr > empExitDateStr : false;

        const isSudden = Boolean(leave?.isSuddenLeave || leave?.reason?.includes('[SUDDEN LEAVE]'));
        const isPaidLeave = !isSudden && !!(leave && (leaveType === 'PAID_LEAVE' || leaveType === 'SICK_LEAVE' || leaveType === 'CASUAL_LEAVE'));

        if (isBeforeJoining) {
          status = 'ABSENT';
          punchRemarks = 'Not joined yet';
        } else if (isAfterExit) {
          status = 'ABSENT';
          punchRemarks = 'Exited company';
        } else if (dayPunches.length > 0) {
          // Process physical punches (physical work done takes precedence so employee hours are preserved)
          const punchData = dayPunches.map((p: { employeeId: string; time: string; punchType: string }) => ({
            employeeId: p.employeeId,
            date: dateStr,
            time: p.time,
            punchType: p.punchType as 'IN' | 'OUT',
          }));

          const result = processDailyPunches(
            employee.id,
            dateStr,
            punchData,
            attendanceSettings,
            isHoliday,
            isWeeklyOff
          );

          status = result.status;
          firstIn = result.firstIn || null;
          lastOut = result.lastOut || null;
          workingHours = result.workingHours;
          lateMinutes = result.lateMinutes;
          earlyDeparture = result.earlyDeparture;
          overtimeHours = result.overtimeHours;
          punchRemarks = result.remarks;
        } else if (
          existingDaily &&
          (existingDaily.firstIn !== null ||
            existingDaily.lastOut !== null ||
            (existingDaily.workingHours !== null && Number(existingDaily.workingHours) > 0) ||
            existingDaily.status === 'PRESENT' ||
            existingDaily.status === 'HALF_DAY' ||
            existingDaily.status === 'MISSING_PUNCH')
        ) {
          // Preserve previously recorded attendance/punches
          status = existingDaily.status;
          firstIn = existingDaily.firstIn;
          lastOut = existingDaily.lastOut;
          workingHours = Number(existingDaily.workingHours) || 0;
          lateMinutes = existingDaily.lateMinutes || 0;
          earlyDeparture = existingDaily.earlyDeparture || 0;
          overtimeHours =
            existingDaily.firstIn && existingDaily.lastOut && !existingDaily.isManuallyEdited
              ? minutesToHHMM(
                  computeDailyOvertimeMinutes({
                    firstIn: existingDaily.firstIn,
                    lastOut: existingDaily.lastOut,
                    totalPhysicalMins: hhmmToMinutes(workingHours),
                    shiftStartTime: dayShiftStart,
                    shiftEndTime: dayShiftEnd,
                    shiftMinsThreshold: Math.round(empStandardHours * 60),
                    otOnlyAfterShiftEnd: isPostShiftOtOnly,
                    isOffDay: isHoliday || isWeeklyOff,
                  })
                )
              : (Number(existingDaily.overtimeHours) || 0);
          punchRemarks = existingDaily.remarks;
        } else if (isSudden) {
          // Sudden Leave with NO punches is strictly ABSENT
          status = 'ABSENT';
          workingHours = 0;
          lateMinutes = 0;
          earlyDeparture = 0;
          overtimeHours = 0;
        } else if (isPaidLeave) {
          // If approved Paid Leave is present with no punches:
          status = leave.isHalfDay ? 'HALF_DAY' : 'PAID_LEAVE';
          workingHours = 0;
          lateMinutes = 0;
          earlyDeparture = 0;
          overtimeHours = 0;
        } else if (isHoliday) {
          // Non-working Company Holiday (never deducted as unpaid leave)
          status = 'HOLIDAY';
          punchRemarks = `Holiday: ${holidayMap.get(dateStr) || 'Official Holiday'}`;
        } else if (isWeeklyOff) {
          // Non-working Weekly Off (never deducted as unpaid leave)
          status = 'WEEKLY_OFF';
          punchRemarks = 'Weekly Off';
        } else if (leaveType) {
          // Leave applies strictly to regular working days
          status = leaveType === 'PAID_LEAVE' || leaveType === 'SICK_LEAVE' || leaveType === 'CASUAL_LEAVE'
            ? 'PAID_LEAVE'
            : 'UNPAID_LEAVE';
        } else {
          status = 'ABSENT';
        }

        // If admin manually edited this record previously and no formal leave was applied, preserve the manual correction
        if (existingDaily?.isManuallyEdited && !leaveType) {
          status = existingDaily.status as string;
        }

        // Determine remarks: not joined, active leave, holiday, manual edit reason, or punch processor remarks
        let dayRemarks: string | null = null;
        if (isBeforeJoining) {
          dayRemarks = 'Not joined yet';
        } else if (leave) {
          const isSudden = Boolean(leave.isSuddenLeave || leave.reason?.includes('[SUDDEN LEAVE]'));
          const timeInfo = leave.isHalfDay && leave.halfDayTime ? ` (${leave.halfDayTime})` : '';
          const cleanReason = (leave.reason || '').replace('[SUDDEN LEAVE]', '').trim();
          const hasWorked = workingHours > 0 || firstIn !== null;
          dayRemarks = isSudden
            ? hasWorked
              ? `Sudden Leave${timeInfo}${cleanReason ? `: ${cleanReason}` : ''}`
              : `Sudden Leave (Absent)${timeInfo}${cleanReason ? `: ${cleanReason}` : ''}`
            : `Approved ${leave.leaveType.replace('_', ' ')}${timeInfo}: ${leave.reason || ''}`.trim();
        } else if (isHoliday) {
          dayRemarks = holidayMap.get(dateStr) || 'Holiday';
        } else if (existingDaily?.isManuallyEdited && existingDaily?.editReason) {
          dayRemarks = existingDaily.editReason;
        } else if (punchRemarks) {
          dayRemarks = punchRemarks;
        } else {
          dayRemarks = null;
        }

        // Upsert daily attendance
        await prisma.attendanceDaily.upsert({
          where: {
            employeeId_date: {
              employeeId: employee.id,
              date: dayDate,
            },
          },
          update: {
            firstIn,
            lastOut,
            workingHours,
            status: status as never,
            lateMinutes,
            earlyDeparture,
            overtimeHours,
            remarks: dayRemarks,
            ...(existingDaily?.isManuallyEdited ? {
              isManuallyEdited: true,
              editReason: existingDaily.editReason,
              editedBy: existingDaily.editedBy,
            } : {}),
          },
          create: {
            employeeId: employee.id,
            date: dayDate,
            firstIn,
            lastOut,
            workingHours,
            status: status as never,
            lateMinutes,
            earlyDeparture,
            overtimeHours,
            remarks: dayRemarks,
          },
        });

        processed++;
      }
    }

    // Auto-calculate payroll records for this month
    try {
      const { calculateAllPayrollsInternal } = await import('@/actions/payroll');
      await calculateAllPayrollsInternal(month, year);
    } catch (calcErr) {
      console.error('Auto payroll calculation warning:', calcErr);
    }

    try {
      revalidatePath('/dashboard/attendance');
      revalidatePath('/dashboard/payroll');
      revalidatePath('/portal');
    } catch { }
    return { success: true, message: `Processed ${processed} attendance records` };
  } catch (error) {
    console.error('Process attendance error:', error);
    return { success: false, message: 'Failed to process attendance' };
  }
}

// ============================================================
// Get Daily Attendance
// ============================================================

export async function getDailyAttendance(params: {
  date?: string;
  month?: number;
  year?: number;
  employeeId?: string;
  search?: string;
}) {
  const where: Record<string, unknown> = {};

  if (params.date) {
    where.date = new Date(params.date);
  } else if (params.month && params.year) {
    const startDate = new Date(Date.UTC(params.year, params.month - 1, 1, 0, 0, 0));
    const endDate = new Date(Date.UTC(params.year, params.month, 0, 23, 59, 59));
    where.date = { gte: startDate, lte: endDate };
  } else {
    // Default to the latest month containing attendance records
    const latest = await prisma.attendanceDaily.findFirst({
      orderBy: { date: 'desc' },
      select: { date: true },
    });
    if (latest) {
      const lMonth = latest.date.getUTCMonth() + 1;
      const lYear = latest.date.getUTCFullYear();
      const startDate = new Date(Date.UTC(lYear, lMonth - 1, 1, 0, 0, 0));
      const endDate = new Date(Date.UTC(lYear, lMonth, 0, 23, 59, 59));
      where.date = { gte: startDate, lte: endDate };
    }
  }

  if (params.employeeId) {
    where.employeeId = params.employeeId;
  } else if (params.search?.trim()) {
    const q = params.search.trim();
    where.employee = {
      status: 'ACTIVE',
      OR: [
        { name: { contains: q } },
        { employeeId: { contains: q } },
      ],
    };
  } else {
    where.employee = {
      status: 'ACTIVE',
    };
  }

  const records = await prisma.attendanceDaily.findMany({
    where: where as never,
    include: {
      employee: {
        select: {
          id: true,
          employeeId: true,
          name: true,
          designation: true,
          department: true,
          standardWorkingHours: true,
          shiftStartTime: true,
          shiftEndTime: true,
          lateThresholdMinutes: true,
          strictLateRule: true,
          joiningDate: true,
          exitDate: true,
        },
      },
    },
    orderBy: [{ date: 'asc' }, { employee: { name: 'asc' } }],
  });

  return records.map((rec) => {
    const isPreJoining = Boolean(
      (rec.employee?.joiningDate && rec.date.toISOString().split('T')[0] < new Date(rec.employee.joiningDate).toISOString().split('T')[0]) ||
      rec.remarks === 'Not joined yet'
    );
    if (isPreJoining) {
      return {
        ...rec,
        status: 'NOT_JOINED' as any,
        remarks: (!rec.remarks || rec.remarks === 'No punch recorded') ? 'Not joined yet' : rec.remarks,
        workingHours: 0 as any,
        lateMinutes: 0,
        earlyDeparture: 0,
        overtimeHours: 0 as any,
      };
    }

    const isPostExit = Boolean(
      (rec.employee?.exitDate && rec.date.toISOString().split('T')[0] > new Date(rec.employee.exitDate).toISOString().split('T')[0]) ||
      rec.remarks === 'Exited company'
    );
    if (isPostExit) {
      return {
        ...rec,
        status: 'EXITED' as any,
        remarks: (!rec.remarks || rec.remarks === 'No punch recorded') ? 'Exited company' : rec.remarks,
        workingHours: 0 as any,
        lateMinutes: 0,
        earlyDeparture: 0,
        overtimeHours: 0 as any,
      };
    }

    const isApprovedPaidLeave = Boolean(
      rec.status === 'PAID_LEAVE' ||
      (rec.remarks && rec.remarks.toLowerCase().includes('approved paid leave'))
    );
    if (isApprovedPaidLeave) {
      const isHalf = Boolean(rec.remarks && rec.remarks.toLowerCase().includes('half'));
      return {
        ...rec,
        status: (isHalf ? 'HALF_DAY' : 'PAID_LEAVE') as any,
        workingHours: 0 as any,
        lateMinutes: 0,
        earlyDeparture: 0,
        overtimeHours: 0 as any,
      };
    }

    return rec;
  });
}

// ============================================================
// Update Attendance Status (Manual Correction)
// ============================================================

export async function updateAttendanceStatus(
  id: string,
  newStatus: string,
  reason: string
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!reason) return { success: false, message: 'Reason is required for manual correction' };

  try {
    const existing = await prisma.attendanceDaily.findUnique({ where: { id } });
    if (!existing) return { success: false, message: 'Attendance record not found' };

    await prisma.attendanceDaily.update({
      where: { id },
      data: {
        status: newStatus as never,
        isManuallyEdited: true,
        editedBy: session.user.name,
        editReason: reason,
      },
    });

    await createAuditLog({
      userId: session.user.id,
      userName: session.user.name,
      action: 'UPDATE',
      entity: 'Attendance',
      entityId: id,
      oldValue: { status: existing.status },
      newValue: { status: newStatus },
      reason,
    });

    // Recalculate payroll for the affected month if payroll exists
    const month = existing.date.getUTCMonth() + 1;
    const year = existing.date.getUTCFullYear();
    const existingPayroll = await prisma.monthlyPayroll.findUnique({
      where: {
        employeeId_month_year: {
          employeeId: existing.employeeId,
          month,
          year,
        },
      },
    });

    if (existingPayroll) {
      await calculateEmployeePayrollInternal(existingPayroll.id);
    }

    try {
      revalidatePath('/dashboard/attendance');
      revalidatePath('/dashboard/payroll');
      revalidatePath('/portal');
      revalidatePath('/dashboard/employees');
      revalidatePath(`/dashboard/employees/${existing.employeeId}`);
      revalidatePath('/dashboard');
    } catch (e) { }

    return { success: true, message: 'Attendance updated' };
  } catch (error) {
    console.error('Update attendance error:', error);
    return { success: false, message: 'Failed to update attendance' };
  }
}
