'use server';

import { prisma } from '@/lib/prisma';
import { ensureDatabaseSchemaSynced } from '@/lib/db-auto-migrate';
import { logSystemError } from '@/lib/error-logger';
import { auth } from '@/lib/auth';
import { createAuditLog, getChangedFields, formatUserIdentity } from '@/lib/audit-logger';
import { humanizeFieldName } from '@/lib/audit-utils';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { isDefaultTdsDesignation } from '@/lib/salary-calculator';
import type { ActionResult } from '@/types';
import { hasPermission } from '@/lib/permissions';
import { computeDailyOvertimeMinutes, hhmmToMinutes, minutesToHHMM } from '@/lib/attendance-processor';

// ============================================================
// Validation Schemas
// ============================================================

const employeeSchema = z.object({
  employeeId: z.string().min(1, 'Employee ID is required'),
  biometricId: z.string().min(1, 'Biometric ID is required'),
  name: z.string().min(1, 'Name is required'),
  dateOfBirth: z.string().optional(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional(),
  mobile: z.string().optional(),
  email: z.string().email().optional().or(z.literal('')),
  panNumber: z.string().optional(),
  address: z.string().optional(),
  designation: z.string().optional(),
  department: z.string().optional(),
  joiningDate: z.string().optional().nullable(),
  exitDate: z.string().optional().nullable(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'TERMINATED']).optional(),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN']).optional(),
  branch: z.string().optional(),
  reportingManager: z.string().optional(),
  bankName: z.string().optional(),
  accountNumber: z.string().optional(),
  ifscCode: z.string().optional(),
  accountHolderName: z.string().optional(),
  clinicalSkills: z.string().optional().nullable(),
  // Shift & Attendance (Per-employee)
  standardWorkingHours: z.number().min(1).max(24).default(9),
  halfDayThreshold: z.number().min(0).max(24).default(5),
  lateThresholdMinutes: z.number().min(0).max(1440).default(10),
  overtimeAfterHours: z.number().min(0).max(24).default(9),
  shiftStartTime: z.string().optional().default('09:00'),
  shiftEndTime: z.string().optional().default('18:00'),
  openingPaidLeavesUsed: z.number().min(0).max(6).default(0),
  // Salary structure
  basicSalary: z.number().min(0, 'Basic salary must be positive'),
  hra: z.number().min(0).default(0),
  conveyance: z.number().min(0).default(0),
  otherAllowance: z.number().min(0).default(0),
  incentiveEligible: z.boolean().default(false),
  overtimeEligible: z.boolean().default(true),
  otOnlyAfterShiftEnd: z.boolean().default(false),
  suddenLeavePenalty: z.boolean().default(true),
  holdSalaryOnJoining: z.boolean().default(false),
  strictLateRule: z.boolean().default(true),
  sandwichRule: z.boolean().default(false),
  missingPunchPenalty: z.boolean().default(true),
  ptApplicable: z.boolean().default(true),
  tdsEnabled: z.boolean().default(false),
  tdsPercentage: z.number().min(0).max(100).default(10),
  tdsMode: z.enum(['PERCENTAGE', 'FIXED']).default('PERCENTAGE'),
  tdsAmount: z.number().min(0).optional().nullable(),
  initialSalary: z.number().optional().nullable(),
});

// ============================================================
// Create Employee
// ============================================================

export async function createEmployee(formData: FormData): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'employees.create')) {
    return { success: false, message: 'Permission denied: You do not have permission to create employees.' };
  }

  await ensureDatabaseSchemaSynced();

  const canSalary = hasPermission(session.user, 'employees.salary');
  const canTax = hasPermission(session.user, 'employees.tax') || canSalary;
  const canPolicies = hasPermission(session.user, 'employees.policies') || hasPermission(session.user, 'settings.payroll');

  const raw = Object.fromEntries(formData.entries());
  
  const parsed = employeeSchema.safeParse({
    ...raw,
    standardWorkingHours: parseFloat(raw.standardWorkingHours as string) || 9,
    halfDayThreshold: parseFloat(raw.halfDayThreshold as string) || 5,
    lateThresholdMinutes: parseInt(raw.lateThresholdMinutes as string, 10) || 10,
    overtimeAfterHours: parseFloat(raw.overtimeAfterHours as string) || 9,
    shiftStartTime: (raw.shiftStartTime as string) || '09:00',
    shiftEndTime: (raw.shiftEndTime as string) || '18:00',
    clinicalSkills: (raw.clinicalSkills as string) || null,
    openingPaidLeavesUsed: raw.openingPaidLeavesUsed !== undefined && raw.openingPaidLeavesUsed !== '' ? Math.min(6, Math.max(0, parseInt(raw.openingPaidLeavesUsed as string, 10) || 0)) : 0,
    basicSalary: canSalary ? (parseFloat(raw.basicSalary as string) || 0) : 0,
    hra: canSalary ? (parseFloat(raw.hra as string) || 0) : 0,
    conveyance: canSalary ? (parseFloat(raw.conveyance as string) || 0) : 0,
    otherAllowance: canSalary ? (parseFloat(raw.otherAllowance as string) || 0) : 0,
    initialSalary: canSalary ? (raw.initialSalary && raw.initialSalary !== '' ? parseFloat(raw.initialSalary as string) : null) : null,
    incentiveEligible: canSalary ? (raw.incentiveEligible === 'true') : false,
    overtimeEligible: canSalary ? (raw.overtimeEligible === 'true') : true,
    otOnlyAfterShiftEnd: canSalary ? (raw.otOnlyAfterShiftEnd === 'true' || raw.otOnlyAfterShiftEnd === 'on') : false,
    suddenLeavePenalty: canPolicies ? (raw.suddenLeavePenalty !== undefined ? (raw.suddenLeavePenalty === 'true' || raw.suddenLeavePenalty === 'on') : true) : true,
    holdSalaryOnJoining: canSalary ? (raw.holdSalaryOnJoining === 'true' || raw.holdSalaryOnJoining === 'on') : false,
    strictLateRule: canPolicies ? (raw.strictLateRule !== undefined ? (raw.strictLateRule === 'true' || raw.strictLateRule === 'on') : true) : true,
    sandwichRule: canPolicies ? (raw.sandwichRule === 'true' || raw.sandwichRule === 'on') : false,
    missingPunchPenalty: canPolicies ? (raw.missingPunchPenalty !== undefined ? (raw.missingPunchPenalty === 'true' || raw.missingPunchPenalty === 'on') : true) : true,
    ptApplicable: canTax
      ? (raw.ptApplicable !== undefined ? (raw.ptApplicable === 'true' || raw.ptApplicable === 'on') : true)
      : !(isDefaultTdsDesignation(raw.designation as string)),
    tdsEnabled: canTax
      ? (raw.tdsEnabled !== undefined ? (raw.tdsEnabled === 'true' || raw.tdsEnabled === 'on') : isDefaultTdsDesignation(raw.designation as string))
      : isDefaultTdsDesignation(raw.designation as string),
    tdsPercentage: canTax && raw.tdsPercentage !== undefined && raw.tdsPercentage !== '' ? parseFloat(raw.tdsPercentage as string) : 10,
    tdsMode: canTax && (raw.tdsMode as 'PERCENTAGE' | 'FIXED') ? (raw.tdsMode as 'PERCENTAGE' | 'FIXED') : 'PERCENTAGE',
    tdsAmount: canTax && raw.tdsAmount && raw.tdsAmount !== '' ? parseFloat(raw.tdsAmount as string) : null,
    bankName: canSalary ? ((raw.bankName as string) || null) : null,
    accountNumber: canSalary ? ((raw.accountNumber as string) || null) : null,
    ifscCode: canSalary ? ((raw.ifscCode as string) || null) : null,
    accountHolderName: canSalary ? ((raw.accountHolderName as string) || null) : null,
  });

  if (!parsed.success) {
    const errors: Record<string, string[]> = {};
    parsed.error.issues.forEach(issue => {
      const path = issue.path.join('.');
      if (!errors[path]) errors[path] = [];
      errors[path].push(issue.message);
    });
    return { success: false, message: 'Validation failed', errors };
  }

  const data = parsed.data;

  // Check unique employee ID
  const existingEmpId = await prisma.employee.findUnique({
    where: { employeeId: data.employeeId },
  });
  if (existingEmpId) {
    return { success: false, message: `Employee ID "${data.employeeId}" already exists` };
  }

  // Check unique biometric ID
  const existingBioId = await prisma.employee.findUnique({
    where: { biometricId: data.biometricId },
  });
  if (existingBioId) {
    return { success: false, message: `Biometric ID "${data.biometricId}" is already assigned to ${existingBioId.name}` };
  }

  try {
    const employee = await prisma.$transaction(async (tx: Record<string, any>) => {
      const emp = await tx.employee.create({
        data: {
          employeeId: data.employeeId,
          biometricId: data.biometricId,
          name: data.name,
          dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : null,
          gender: data.gender || null,
          mobile: data.mobile || null,
          email: data.email || null,
          panNumber: data.panNumber || null,
          address: data.address || null,
          designation: data.designation || null,
          department: data.department || null,
          joiningDate: data.joiningDate ? new Date(data.joiningDate) : null,
          exitDate: data.exitDate ? new Date(data.exitDate) : null,
          status: data.status || 'ACTIVE',
          employmentType: data.employmentType || 'FULL_TIME',
          branch: data.branch || null,
          reportingManager: data.reportingManager || null,
          standardWorkingHours: data.standardWorkingHours,
          halfDayThreshold: data.halfDayThreshold,
          lateThresholdMinutes: data.lateThresholdMinutes,
          overtimeAfterHours: data.overtimeAfterHours,
          shiftStartTime: data.shiftStartTime || '09:00',
          shiftEndTime: data.shiftEndTime || '18:00',
          suddenLeavePenalty: data.suddenLeavePenalty,
          holdSalaryOnJoining: data.holdSalaryOnJoining,
          strictLateRule: data.strictLateRule,
          ptApplicable: data.ptApplicable,
          tdsEnabled: data.tdsEnabled,
          tdsPercentage: data.tdsPercentage,
          tdsMode: data.tdsMode,
          tdsAmount: data.tdsAmount,
          bankName: data.bankName || null,
          accountNumber: data.accountNumber || null,
          ifscCode: data.ifscCode || null,
          accountHolderName: data.accountHolderName || null,
        },
      });

      if (data.sandwichRule !== undefined) {
        await tx.$executeRawUnsafe(
          'UPDATE employees SET sandwichRule = ? WHERE id = ?',
          data.sandwichRule ? 1 : 0,
          emp.id
        );
      }

      if (data.missingPunchPenalty !== undefined) {
        await tx.$executeRawUnsafe(
          'UPDATE employees SET missingPunchPenalty = ? WHERE id = ?',
          data.missingPunchPenalty ? 1 : 0,
          emp.id
        );
      }

      if (data.suddenLeavePenalty !== undefined) {
        await tx.$executeRawUnsafe(
          'UPDATE employees SET suddenLeavePenalty = ? WHERE id = ?',
          data.suddenLeavePenalty ? 1 : 0,
          emp.id
        );
      }

      if (data.openingPaidLeavesUsed !== undefined) {
        await tx.$executeRawUnsafe(
          'UPDATE employees SET openingPaidLeavesUsed = ? WHERE id = ?',
          data.openingPaidLeavesUsed ?? 0,
          emp.id
        );
      }

      if (data.clinicalSkills !== undefined && data.clinicalSkills !== null) {
        await tx.$executeRawUnsafe(
          'UPDATE employees SET clinicalSkills = ? WHERE id = ?',
          String(data.clinicalSkills),
          emp.id
        );
      }

      const createdSalary = await tx.employeeSalaryStructure.create({
        data: {
          employeeId: emp.id,
          basicSalary: data.basicSalary,
          hra: data.hra,
          conveyance: data.conveyance,
          otherAllowance: data.otherAllowance,
          initialSalary: data.initialSalary,
          incentiveEligible: data.incentiveEligible,
          overtimeEligible: data.overtimeEligible,
          effectiveDate: new Date(),
          isActive: true,
        },
      });

      if (data.otOnlyAfterShiftEnd) {
        try {
          await tx.$executeRawUnsafe(
            'UPDATE employee_salary_structures SET otOnlyAfterShiftEnd = ? WHERE id = ?',
            1,
            createdSalary.id
          );
        } catch {}
      }

      return emp;
    });

    if (employee.joiningDate) {
      await syncJoiningDateAttendance(employee.id, employee.joiningDate);
    }

    await createAuditLog({
      userId: session.user.id,
      userName: formatUserIdentity(session.user),
      action: 'CREATE',
      entity: 'Employee',
      entityId: employee.id,
      newValue: {
        employeeId: data.employeeId,
        name: data.name,
        email: data.email,
        department: data.department,
        designation: data.designation,
        salaryType: (data as any).salaryType,
        basicSalary: data.basicSalary,
        joiningDate: data.joiningDate,
        shiftStartTime: data.shiftStartTime,
        shiftEndTime: data.shiftEndTime,
        openingPaidLeavesUsed: data.openingPaidLeavesUsed,
        overtimeEligible: data.overtimeEligible,
        otOnlyAfterShiftEnd: data.otOnlyAfterShiftEnd,
        strictLateRule: data.strictLateRule,
        sandwichRule: data.sandwichRule,
        tdsEnabled: data.tdsEnabled,
        tdsPercentage: data.tdsPercentage,
        tdsMode: data.tdsMode,
        tdsAmount: data.tdsAmount,
      },
      reason: `Created new employee profile: ${data.name} (${data.employeeId}) · ${data.designation || 'No designation'} · Basic: ₹${Number(data.basicSalary || 0).toLocaleString('en-IN')}`,
    });

    invalidateDepartmentsCache();
    revalidatePath('/dashboard/employees');
    return { success: true, message: `Employee "${data.name}" created successfully` };
  } catch (error) {
    console.error('Create employee error:', error);
    return { success: false, message: 'Failed to create employee' };
  }
}

// ============================================================
// Get Employees
// ============================================================

export async function getEmployees(params?: {
  search?: string;
  status?: string;
  department?: string;
  page?: number;
  pageSize?: number;
}) {
  await ensureDatabaseSchemaSynced();
  const { search = '', status = '', department = '', page = 1, pageSize = 20 } = params || {};

  const where: Record<string, unknown> = {};
  
  if (search) {
    where.OR = [
      { name: { contains: search } },
      { employeeId: { contains: search } },
      { biometricId: { contains: search } },
      { designation: { contains: search } },
    ];
  }

  if (status) {
    where.status = status;
  }

  if (department) {
    where.department = department;
  }

  const employeeListSelect = {
    id: true,
    employeeId: true,
    biometricId: true,
    name: true,
    designation: true,
    department: true,
    status: true,
    exitDate: true,
    heldSalaryBalance: true,
    salaryStructures: {
      where: { isActive: true },
      orderBy: { effectiveDate: 'desc' as const },
      take: 1,
      select: {
        basicSalary: true,
      },
    },
  };

  try {
    const [employees, total] = await Promise.all([
      prisma.employee.findMany({
        where: where as never,
        select: employeeListSelect,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.employee.count({ where: where as never }),
    ]);

    return {
      data: employees,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  } catch (err: any) {
    logSystemError('employees/getEmployees', err, { search, status, department, page });
    // If missing column error occurred, try emergency ALTER and retry once
    if (err?.message?.includes('clinicalSkills')) {
      try {
        await prisma.$executeRawUnsafe('ALTER TABLE employees ADD COLUMN clinicalSkills TEXT NULL');
        const [employees, total] = await Promise.all([
          prisma.employee.findMany({
            where: where as never,
            select: employeeListSelect,
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
          prisma.employee.count({ where: where as never }),
        ]);
        return {
          data: employees,
          total,
          page,
          pageSize,
          totalPages: Math.ceil(total / pageSize),
        };
      } catch (retryErr) {
        console.error('getEmployees retry failed:', retryErr);
      }
    }
    throw err;
  }
}

// ============================================================
// Get Single Employee
// ============================================================

export async function getEmployeeById(id: string) {
  await ensureDatabaseSchemaSynced();
  return prisma.employee.findUnique({
    where: { id },
    include: {
      salaryStructures: {
        orderBy: [{ effectiveDate: 'desc' }, { isActive: 'desc' }, { createdAt: 'desc' }],
      },
      monthlyPayrolls: {
        orderBy: [{ year: 'desc' }, { month: 'desc' }],
        take: 12,
      },
    },
  });
}

// ============================================================
// Update Employee
// ============================================================

export async function updateEmployee(id: string, formData: FormData): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'employees.edit')) {
    return { success: false, message: 'Permission denied: You do not have permission to edit employees.' };
  }

  await ensureDatabaseSchemaSynced();

  const canSalary = hasPermission(session.user, 'employees.salary');
  const canTax = hasPermission(session.user, 'employees.tax') || canSalary;
  const canPolicies = hasPermission(session.user, 'employees.policies') || hasPermission(session.user, 'settings.payroll');

  const raw = Object.fromEntries(formData.entries());

  try {
    const [existing, existingSalary] = await Promise.all([
      prisma.employee.findUnique({ where: { id } }),
      prisma.employeeSalaryStructure.findFirst({
        where: { employeeId: id, isActive: true },
        orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }],
      }),
    ]);
    if (!existing) return { success: false, message: 'Employee not found' };
    const oldOtOnlyAfterShiftEnd = existingSalary
      ? Boolean((existingSalary as any).otOnlyAfterShiftEnd ?? await getSalaryStructureOtAfterShiftEnd(existingSalary.id))
      : false;

    // Check biometric ID uniqueness (exclude current employee)
    if (raw.biometricId && raw.biometricId !== existing.biometricId) {
      const dupBio = await prisma.employee.findUnique({
        where: { biometricId: raw.biometricId as string },
      });
      if (dupBio) {
        return { success: false, message: `Biometric ID "${raw.biometricId}" is already assigned to ${dupBio.name}` };
      }
    }

    const employee = await (prisma.employee.update as any)({
      where: { id },
      data: {
        name: raw.name as string || existing.name,
        biometricId: raw.biometricId as string || existing.biometricId,
        dateOfBirth: raw.dateOfBirth && typeof raw.dateOfBirth === 'string' && raw.dateOfBirth.trim() !== '' ? new Date(raw.dateOfBirth) : null,
        gender: (raw.gender as 'MALE' | 'FEMALE' | 'OTHER') || null,
        mobile: (raw.mobile as string) || null,
        email: (raw.email as string) || null,
        panNumber: (raw.panNumber as string) || null,
        address: (raw.address as string) || null,
        designation: (raw.designation as string) || null,
        department: (raw.department as string) || null,
        joiningDate: raw.joiningDate && typeof raw.joiningDate === 'string' && raw.joiningDate.trim() !== '' ? new Date(raw.joiningDate) : (raw.joiningDate === '' ? null : existing.joiningDate),
        exitDate: raw.exitDate && typeof raw.exitDate === 'string' && raw.exitDate.trim() !== '' ? new Date(raw.exitDate) : (raw.exitDate === '' ? null : existing.exitDate),
        status: (raw.status as 'ACTIVE' | 'INACTIVE' | 'TERMINATED') || existing.status,
        employmentType: (raw.employmentType as 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERN') || 'FULL_TIME',
        branch: (raw.branch as string) || null,
        reportingManager: (raw.reportingManager as string) || null,
        standardWorkingHours: raw.standardWorkingHours ? parseFloat(raw.standardWorkingHours as string) : existing.standardWorkingHours,
        halfDayThreshold: raw.halfDayThreshold ? parseFloat(raw.halfDayThreshold as string) : (existing as any).halfDayThreshold || 5,
        lateThresholdMinutes: raw.lateThresholdMinutes !== undefined && raw.lateThresholdMinutes !== '' ? parseInt(raw.lateThresholdMinutes as string, 10) : (existing as any).lateThresholdMinutes ?? 10,
        overtimeAfterHours: raw.overtimeAfterHours ? parseFloat(raw.overtimeAfterHours as string) : (existing as any).overtimeAfterHours || 9,
        shiftStartTime: (raw.shiftStartTime as string) || existing.shiftStartTime || '09:00',
        shiftEndTime: (raw.shiftEndTime as string) || existing.shiftEndTime || '18:00',
        suddenLeavePenalty: canPolicies
          ? (raw.suddenLeavePenalty !== undefined ? (raw.suddenLeavePenalty === 'true' || raw.suddenLeavePenalty === 'on') : false)
          : (existing.suddenLeavePenalty ?? true),
        holdSalaryOnJoining: canSalary ? (raw.holdSalaryOnJoining === 'true' || raw.holdSalaryOnJoining === 'on') : (existing.holdSalaryOnJoining ?? false),
        strictLateRule: canPolicies
          ? (raw.strictLateRule !== undefined ? (raw.strictLateRule === 'true' || raw.strictLateRule === 'on') : false)
          : ((existing as any).strictLateRule ?? true),
        ptApplicable: canTax
          ? (raw.ptApplicable !== undefined ? (raw.ptApplicable === 'true' || raw.ptApplicable === 'on') : false)
          : ((existing as any).ptApplicable ?? true),
        tdsEnabled: canTax
          ? (raw.tdsEnabled === 'true' || raw.tdsEnabled === 'on')
          : (existing.tdsEnabled ?? false),
        tdsPercentage: canTax
          ? (raw.tdsPercentage !== undefined && raw.tdsPercentage !== '' ? parseFloat(raw.tdsPercentage as string) : ((existing as any).tdsPercentage ?? 10))
          : ((existing as any).tdsPercentage ?? 10),
        tdsMode: canTax
          ? ((raw.tdsMode as string) || (existing as any).tdsMode || 'PERCENTAGE')
          : ((existing as any).tdsMode || 'PERCENTAGE'),
        tdsAmount: canTax
          ? (raw.tdsAmount && raw.tdsAmount !== '' ? parseFloat(raw.tdsAmount as string) : null)
          : (existing as any).tdsAmount,
        bankName: canSalary ? ((raw.bankName as string) || null) : existing.bankName,
        accountNumber: canSalary ? ((raw.accountNumber as string) || null) : existing.accountNumber,
        ifscCode: canSalary ? ((raw.ifscCode as string) || null) : existing.ifscCode,
        accountHolderName: canSalary ? ((raw.accountHolderName as string) || null) : existing.accountHolderName,
      },
    });

    if (canPolicies) {
      if (raw.sandwichRule !== undefined) {
        const isSandwich = raw.sandwichRule === 'true' || raw.sandwichRule === 'on';
        await prisma.$executeRawUnsafe(
          'UPDATE employees SET sandwichRule = ? WHERE id = ?',
          isSandwich ? 1 : 0,
          id
        );
      } else {
        await prisma.$executeRawUnsafe(
          'UPDATE employees SET sandwichRule = 0 WHERE id = ?',
          id
        );
      }

      if (raw.missingPunchPenalty !== undefined) {
        const isMissingPunch = raw.missingPunchPenalty === 'true' || raw.missingPunchPenalty === 'on';
        await prisma.$executeRawUnsafe(
          'UPDATE employees SET missingPunchPenalty = ? WHERE id = ?',
          isMissingPunch ? 1 : 0,
          id
        );
      } else {
        await prisma.$executeRawUnsafe(
          'UPDATE employees SET missingPunchPenalty = 0 WHERE id = ?',
          id
        );
      }

      if (raw.suddenLeavePenalty !== undefined) {
        const isSudden = raw.suddenLeavePenalty === 'true' || raw.suddenLeavePenalty === 'on';
        await prisma.$executeRawUnsafe(
          'UPDATE employees SET suddenLeavePenalty = ? WHERE id = ?',
          isSudden ? 1 : 0,
          id
        );
      } else {
        await prisma.$executeRawUnsafe(
          'UPDATE employees SET suddenLeavePenalty = 0 WHERE id = ?',
          id
        );
      }
    }

    if (raw.openingPaidLeavesUsed !== undefined && raw.openingPaidLeavesUsed !== '') {
      const val = Math.min(6, Math.max(0, parseInt(raw.openingPaidLeavesUsed as string, 10) || 0));
      await prisma.$executeRawUnsafe(
        'UPDATE employees SET openingPaidLeavesUsed = ? WHERE id = ?',
        val,
        id
      );
    }

    if (raw.clinicalSkills !== undefined) {
      await prisma.$executeRawUnsafe(
        'UPDATE employees SET clinicalSkills = ? WHERE id = ?',
        raw.clinicalSkills ? String(raw.clinicalSkills) : null,
        id
      );
    }

    // Update salary structure if changed or if a new salary revision is entered
    const basicSalary = canSalary && raw.basicSalary !== undefined ? parseFloat(raw.basicSalary as string) : NaN;
    let finalOtEligible = existingSalary ? existingSalary.overtimeEligible !== false : true;
    let finalOtAfterShiftEnd = oldOtOnlyAfterShiftEnd;
    let shouldRecalculatePayrollForOtChange = false;
    let salaryAmountChangedFlag = false;

    if (canSalary) {
      if (!isNaN(basicSalary)) {
        const initialSalaryVal = raw.initialSalary && raw.initialSalary !== '' ? parseFloat(raw.initialSalary as string) : null;
        const hraVal = parseFloat(raw.hra as string) || 0;
        const conveyanceVal = parseFloat(raw.conveyance as string) || 0;
        const otherAllowanceVal = parseFloat(raw.otherAllowance as string) || 0;
        const incEligible = raw.incentiveEligible === 'true';
        const otEligible = raw.overtimeEligible === 'true';
        const otAfterShiftEnd = raw.otOnlyAfterShiftEnd === 'true' || raw.otOnlyAfterShiftEnd === 'on';
        finalOtEligible = otEligible;
        finalOtAfterShiftEnd = otAfterShiftEnd;

        const effectiveDateStr = raw.salaryEffectiveDate as string;
        const effectiveDate = effectiveDateStr && effectiveDateStr.trim() !== ''
          ? new Date(`${effectiveDateStr.trim()}T00:00:00.000Z`)
          : (existingSalary?.effectiveDate ? new Date(existingSalary.effectiveDate) : (existing.joiningDate ? new Date(existing.joiningDate) : new Date()));

        let targetSalaryId: string;
        if (!existingSalary) {
          // No previous salary structure exists, create initial
          const createdSalary = await prisma.employeeSalaryStructure.create({
            data: {
              employeeId: id,
              basicSalary,
              hra: hraVal,
              conveyance: conveyanceVal,
              otherAllowance: otherAllowanceVal,
              initialSalary: initialSalaryVal,
              incentiveEligible: incEligible,
              overtimeEligible: otEligible,
              effectiveDate,
              isActive: true,
            },
          });
          targetSalaryId = createdSalary.id;
        } else {
          const salaryAmountChanged = Number(existingSalary.basicSalary) !== basicSalary;
          salaryAmountChangedFlag = salaryAmountChanged;
          if ((existingSalary.overtimeEligible !== otEligible) || (oldOtOnlyAfterShiftEnd !== otAfterShiftEnd)) {
            shouldRecalculatePayrollForOtChange = true;
          }

          if (salaryAmountChanged) {
            // Actual salary hike/revision entered
            await prisma.employeeSalaryStructure.updateMany({
              where: { employeeId: id, isActive: true },
              data: { isActive: false },
            });

            const createdSalary = await prisma.employeeSalaryStructure.create({
              data: {
                employeeId: id,
                basicSalary,
                hra: hraVal,
                conveyance: conveyanceVal,
                otherAllowance: otherAllowanceVal,
                initialSalary: initialSalaryVal,
                incentiveEligible: incEligible,
                overtimeEligible: otEligible,
                effectiveDate,
                isActive: true,
              },
            });
            targetSalaryId = createdSalary.id;
          } else {
            // Salary amount did not change. Update existing active structure in place (including effectiveDate)
            await prisma.employeeSalaryStructure.update({
              where: { id: existingSalary.id },
              data: {
                hra: hraVal,
                conveyance: conveyanceVal,
                otherAllowance: otherAllowanceVal,
                initialSalary: initialSalaryVal,
                incentiveEligible: incEligible,
                overtimeEligible: otEligible,
                effectiveDate: effectiveDate,
                isActive: true,
              },
            });
            targetSalaryId = existingSalary.id;
          }

          if (initialSalaryVal !== null && initialSalaryVal > 0) {
            await prisma.employeeSalaryStructure.updateMany({
              where: { employeeId: id, initialSalary: null },
              data: { initialSalary: initialSalaryVal },
            });
          }
        }

        try {
          await prisma.$executeRawUnsafe(
            'UPDATE employee_salary_structures SET otOnlyAfterShiftEnd = ? WHERE id = ?',
            otAfterShiftEnd ? 1 : 0,
            targetSalaryId
          );
        } catch (otErr: any) {
          if (otErr?.message?.includes('otOnlyAfterShiftEnd')) {
            try {
              await prisma.$executeRawUnsafe('ALTER TABLE employee_salary_structures ADD COLUMN otOnlyAfterShiftEnd TINYINT(1) NOT NULL DEFAULT 0');
              await prisma.$executeRawUnsafe(
                'UPDATE employee_salary_structures SET otOnlyAfterShiftEnd = ? WHERE id = ?',
                otAfterShiftEnd ? 1 : 0,
                targetSalaryId
              );
            } catch {}
          }
        }
      }
    }

    // Automatically recalculate lateMinutes & earlyDeparture across all daily attendance records for this employee
    // (Crucial: Respect date-wise Shift Overrides so profile saves do not overwrite shift overrides!)
    const effectiveShiftStart = (raw.shiftStartTime as string) || existing.shiftStartTime || '09:00';
    const effectiveShiftEnd = (raw.shiftEndTime as string) || existing.shiftEndTime || '18:00';

    let empOverrides: any[] = [];
    try {
      empOverrides = await prisma.shiftOverride.findMany({
        where: {
          employeeId: id,
          status: { in: ['APPROVED', 'approved'] },
        },
      });
    } catch (e) {}

    const overrideDateMap = new Map<string, { shiftStartTime: string; shiftEndTime: string }>();
    for (const ov of empOverrides) {
      const from = new Date(ov.fromDate);
      const to = new Date(ov.toDate);
      for (let d = new Date(from); d <= to; d.setUTCDate(d.getUTCDate() + 1)) {
        overrideDateMap.set(d.toISOString().split('T')[0], {
          shiftStartTime: ov.shiftStartTime,
          shiftEndTime: ov.shiftEndTime,
        });
      }
    }

    const dailyRecords = await prisma.attendanceDaily.findMany({
      where: { employeeId: id },
      select: { id: true, date: true, firstIn: true, lastOut: true, workingHours: true, status: true, isManuallyEdited: true, remarks: true }
    });

    const empStdMins = Math.round(Number(employee.standardWorkingHours || 9) * 60);
    const isPostShiftOtOnly = finalOtEligible && finalOtAfterShiftEnd;

    const parseTimeMins = (tStr: string): number | null => {
      if (!tStr) return null;
      const match = tStr.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
      if (!match) return null;
      let h = parseInt(match[1], 10);
      const m = parseInt(match[2], 10);
      const ampm = match[4]?.toUpperCase();
      if (ampm === 'PM' && h < 12) h += 12;
      if (ampm === 'AM' && h === 12) h = 0;
      return h * 60 + m;
    };

    for (const rec of dailyRecords) {
      let lateMinutes = 0;
      let earlyDeparture = 0;

      const dStr = rec.date ? rec.date.toISOString().split('T')[0] : '';
      const activeOverride = overrideDateMap.get(dStr);
      const currentShiftStart = activeOverride ? activeOverride.shiftStartTime : effectiveShiftStart;
      const currentShiftEnd = activeOverride ? activeOverride.shiftEndTime : effectiveShiftEnd;

      const shiftStartMins = parseTimeMins(currentShiftStart);
      const shiftEndMins = parseTimeMins(currentShiftEnd);

      if (rec.firstIn && shiftStartMins !== null) {
        const inMins = parseTimeMins(rec.firstIn);
        if (inMins !== null && inMins > shiftStartMins) {
          lateMinutes = inMins - shiftStartMins;
        }
      }

      if (rec.lastOut && shiftEndMins !== null) {
        const outMins = parseTimeMins(rec.lastOut);
        if (outMins !== null && outMins < shiftEndMins) {
          earlyDeparture = shiftEndMins - outMins;
        }
      }

      let newRemarks = rec.remarks;
      if (rec.remarks && rec.remarks.includes('Late by')) {
        newRemarks = lateMinutes > 0
          ? rec.remarks.replace(/Late by \d+ minutes/, `Late by ${lateMinutes} minutes`)
          : (rec.remarks.replace(/Late by \d+ minutes/, '').trim() || null);
      }

      let recalculatedOvertimeHours: number | undefined;
      if (rec.firstIn && rec.lastOut && !rec.isManuallyEdited) {
        const physicalMins = hhmmToMinutes(Number(rec.workingHours || 0));
        const isOffDay = Boolean(
          rec.status === 'WEEKLY_OFF' ||
          rec.status === 'HOLIDAY' ||
          rec.remarks?.includes('Worked on holiday') ||
          rec.remarks?.includes('Worked on weekly off')
        );
        const otMins = computeDailyOvertimeMinutes({
          firstIn: rec.firstIn,
          lastOut: rec.lastOut,
          totalPhysicalMins: physicalMins,
          shiftStartTime: currentShiftStart,
          shiftEndTime: currentShiftEnd,
          shiftMinsThreshold: empStdMins,
          otOnlyAfterShiftEnd: isPostShiftOtOnly,
          isOffDay,
        });
        recalculatedOvertimeHours = minutesToHHMM(otMins);
      }

      await prisma.attendanceDaily.update({
        where: { id: rec.id },
        data: {
          lateMinutes,
          earlyDeparture,
          ...(recalculatedOvertimeHours !== undefined ? { overtimeHours: recalculatedOvertimeHours } : {}),
          ...(newRemarks !== rec.remarks ? { remarks: newRemarks } : {})
        }
      });
    }

    // Automatically recalculate any unfinalized or open payroll if salary, shift, or OT mode changed
    if (
      salaryAmountChangedFlag ||
      shouldRecalculatePayrollForOtChange ||
      existing.shiftStartTime !== employee.shiftStartTime ||
      existing.shiftEndTime !== employee.shiftEndTime
    ) {
      await recalculatePendingPayrollsForEmployee(id);
    }

    // Sync joining date attendance so all days before joiningDate become NOT_JOINED
    if (employee.joiningDate) {
      await syncJoiningDateAttendance(id, employee.joiningDate);
    }

    // Sync exit date attendance so all days after exitDate become EXITED
    if (raw.exitDate !== undefined) {
      await syncExitDateAttendance(id, employee.exitDate);
    }

    // Calculate exact changed fields for audit log
    const oldValuesToCompare: Record<string, any> = {
      name: existing.name,
      biometricId: existing.biometricId,
      department: existing.department,
      designation: existing.designation,
      status: existing.status,
      mobile: existing.mobile,
      email: existing.email,
      panNumber: existing.panNumber,
      shiftStartTime: existing.shiftStartTime,
      shiftEndTime: existing.shiftEndTime,
      openingPaidLeavesUsed: Number((existing as any).openingPaidLeavesUsed ?? 0),
      lateThresholdMinutes: (existing as any).lateThresholdMinutes ?? 10,
      strictLateRule: (existing as any).strictLateRule ?? true,
      suddenLeavePenalty: existing.suddenLeavePenalty ?? true,
      holdSalaryOnJoining: existing.holdSalaryOnJoining ?? false,
      tdsEnabled: (existing as any).tdsEnabled ?? false,
      tdsPercentage: Number((existing as any).tdsPercentage ?? 10),
      tdsMode: (existing as any).tdsMode ?? 'PERCENTAGE',
      tdsAmount: (employee as any).tdsAmount ? Number((employee as any).tdsAmount) : null,
      basicSalary: existingSalary ? Number(existingSalary.basicSalary) : null,
      overtimeEligible: existingSalary ? existingSalary.overtimeEligible !== false : true,
      otOnlyAfterShiftEnd: oldOtOnlyAfterShiftEnd,
    };

    const newValuesToCompare: Record<string, any> = {
      name: employee.name,
      biometricId: employee.biometricId,
      department: employee.department,
      designation: employee.designation,
      status: employee.status,
      mobile: employee.mobile,
      email: employee.email,
      panNumber: employee.panNumber,
      shiftStartTime: employee.shiftStartTime,
      shiftEndTime: employee.shiftEndTime,
      openingPaidLeavesUsed: Number((employee as any).openingPaidLeavesUsed ?? 0),
      lateThresholdMinutes: (employee as any).lateThresholdMinutes ?? 10,
      strictLateRule: (employee as any).strictLateRule ?? true,
      suddenLeavePenalty: employee.suddenLeavePenalty ?? true,
      holdSalaryOnJoining: employee.holdSalaryOnJoining ?? false,
      tdsEnabled: (employee as any).tdsEnabled ?? false,
      tdsPercentage: Number((employee as any).tdsPercentage ?? 10),
      tdsMode: (employee as any).tdsMode ?? 'PERCENTAGE',
      tdsAmount: (existing as any).tdsAmount ? Number((employee as any).tdsAmount) : null,
      basicSalary: !isNaN(basicSalary) ? basicSalary : oldValuesToCompare.basicSalary,
      overtimeEligible: finalOtEligible,
      otOnlyAfterShiftEnd: finalOtAfterShiftEnd,
    };

    const { oldValue, newValue, changedKeys } = getChangedFields(oldValuesToCompare, newValuesToCompare);

    const readableKeys = changedKeys.map(humanizeFieldName);
    const userDisplay = formatUserIdentity(session.user);
    const reasonText = readableKeys.length > 0
      ? `Updated ${employee.name} (${employee.employeeId}): ${readableKeys.slice(0, 5).join(', ')}${readableKeys.length > 5 ? ` +${readableKeys.length - 5} more` : ''}`
      : `Profile re-saved for ${employee.name} (${employee.employeeId})`;

    await createAuditLog({
      userId: session.user.id,
      userName: userDisplay,
      action: 'UPDATE',
      entity: 'Employee',
      entityId: id,
      oldValue: Object.keys(oldValue).length > 0 ? oldValue : { employee: existing.name },
      newValue: Object.keys(newValue).length > 0 ? newValue : { employee: employee.name },
      reason: reasonText,
    });

    invalidateDepartmentsCache();
    revalidatePath('/dashboard/employees');
    revalidatePath(`/dashboard/employees/${id}`);
    revalidatePath('/dashboard/attendance');
    revalidatePath('/dashboard/payroll');
    revalidatePath('/dashboard/salary-slips');
    return { success: true, message: `Employee "${employee.name}" updated successfully (attendance recalculations applied)` };
  } catch (error: any) {
    console.error('Update employee error:', error);
    return { success: false, message: error?.message || 'Failed to update employee' };
  }
}

// ============================================================
// Toggle Employee Status
// ============================================================

export async function toggleEmployeeStatus(id: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  const employee = await prisma.employee.findUnique({ where: { id } });
  if (!employee) return { success: false, message: 'Employee not found' };

  const newStatus = employee.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';

  await prisma.employee.update({
    where: { id },
    data: { status: newStatus },
  });

  await createAuditLog({
    userId: session.user.id,
    userName: formatUserIdentity(session.user),
    action: 'UPDATE',
    entity: 'Employee',
    entityId: id,
    oldValue: { employee: employee.name, employeeId: employee.employeeId, status: employee.status },
    newValue: { employee: employee.name, employeeId: employee.employeeId, status: newStatus },
    reason: `Changed status of ${employee.name} (${employee.employeeId}) from ${employee.status} to ${newStatus}`,
  });

  revalidatePath('/dashboard/employees');
  return { success: true, message: `Employee status changed to ${newStatus}` };
}

export async function toggleEmployeeOvertime(id: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  const employee = await prisma.employee.findUnique({
    where: { id },
    include: {
      salaryStructures: {
        where: { isActive: true },
        take: 1,
      },
    },
  });
  if (!employee) return { success: false, message: 'Employee not found' };

  const activeSalary = employee.salaryStructures[0];
  if (!activeSalary) return { success: false, message: 'No active salary structure found' };

  const newOvertimeEligible = !activeSalary.overtimeEligible;

  await prisma.employeeSalaryStructure.update({
    where: { id: activeSalary.id },
    data: { overtimeEligible: newOvertimeEligible },
  });

  // Sync daily attendance OT if post-shift mode is configured on this salary structure
  const otAfterShift = Boolean(
    (activeSalary as any).otOnlyAfterShiftEnd ?? await getSalaryStructureOtAfterShiftEnd(activeSalary.id)
  );
  if (otAfterShift) {
    const isPostShiftOtOnly = newOvertimeEligible && otAfterShift;
    const empStdMins = Math.round(Number(employee.standardWorkingHours || 9) * 60);
    const effShiftStart = employee.shiftStartTime || '09:00';
    const effShiftEnd = employee.shiftEndTime || '18:00';
    let empOverrides: any[] = [];
    try {
      empOverrides = await prisma.shiftOverride.findMany({
        where: { employeeId: id, status: { in: ['APPROVED', 'approved'] } },
      });
    } catch {}
    const ovMap = new Map<string, { shiftStartTime: string; shiftEndTime: string }>();
    for (const ov of empOverrides) {
      const from = new Date(ov.fromDate);
      const to = new Date(ov.toDate);
      for (let d = new Date(from); d <= to; d.setUTCDate(d.getUTCDate() + 1)) {
        ovMap.set(d.toISOString().split('T')[0], {
          shiftStartTime: ov.shiftStartTime,
          shiftEndTime: ov.shiftEndTime,
        });
      }
    }
    const recs = await prisma.attendanceDaily.findMany({
      where: { employeeId: id, isManuallyEdited: false },
      select: { id: true, date: true, firstIn: true, lastOut: true, workingHours: true, status: true, remarks: true },
    });
    for (const rec of recs) {
      if (!rec.firstIn || !rec.lastOut) continue;
      const dStr = rec.date.toISOString().split('T')[0];
      const ov = ovMap.get(dStr);
      const isOffDay = Boolean(
        rec.status === 'WEEKLY_OFF' ||
        rec.status === 'HOLIDAY' ||
        rec.remarks?.includes('Worked on holiday') ||
        rec.remarks?.includes('Worked on weekly off')
      );
      const otMins = computeDailyOvertimeMinutes({
        firstIn: rec.firstIn,
        lastOut: rec.lastOut,
        totalPhysicalMins: hhmmToMinutes(Number(rec.workingHours || 0)),
        shiftStartTime: ov ? ov.shiftStartTime : effShiftStart,
        shiftEndTime: ov ? ov.shiftEndTime : effShiftEnd,
        shiftMinsThreshold: empStdMins,
        otOnlyAfterShiftEnd: isPostShiftOtOnly,
        isOffDay,
      });
      await prisma.attendanceDaily.update({
        where: { id: rec.id },
        data: { overtimeHours: minutesToHHMM(otMins) },
      });
    }
  }

  await recalculatePendingPayrollsForEmployee(id);

  await createAuditLog({
    userId: session.user.id,
    userName: formatUserIdentity(session.user),
    action: 'UPDATE',
    entity: 'EmployeeSalaryStructure',
    entityId: activeSalary.id,
    oldValue: { employee: employee.name, employeeId: employee.employeeId, overtimeEligible: activeSalary.overtimeEligible },
    newValue: { employee: employee.name, employeeId: employee.employeeId, overtimeEligible: newOvertimeEligible },
    reason: `Overtime eligibility toggled to ${newOvertimeEligible ? 'Enabled' : 'Disabled'} for ${employee.name} (${employee.employeeId})`,
  });

  revalidatePath('/dashboard/employees');
  revalidatePath(`/dashboard/employees/${id}`);
  revalidatePath('/dashboard/attendance');
  revalidatePath('/dashboard/payroll');
  return { 
    success: true, 
    message: `Overtime ${newOvertimeEligible ? 'enabled' : 'disabled'} for ${employee.name}` 
  };
}

// ============================================================
// Get Departments (for filter dropdown)
// ============================================================

let cachedDepartments: { value: string[]; expiresAt: number } | null = null;
const DEPARTMENTS_CACHE_TTL_MS = 30_000;

function invalidateDepartmentsCache(): void {
  cachedDepartments = null;
}

export async function getDepartments(): Promise<string[]> {
  const now = Date.now();
  if (cachedDepartments && cachedDepartments.expiresAt > now) {
    return cachedDepartments.value;
  }
  const departments = await prisma.employee.findMany({
    select: { department: true },
    distinct: ['department'],
    where: { department: { not: null } },
  });
  const list = departments.map((d: { department: string | null }) => d.department).filter(Boolean) as string[];
  cachedDepartments = { value: list, expiresAt: now + DEPARTMENTS_CACHE_TTL_MS };
  return list;
}

// ============================================================
// Delete Employee
// ============================================================

export async function deleteEmployee(id: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'employees.delete')) {
    return { success: false, message: 'Permission denied: You do not have permission to delete employees.' };
  }

  try {
    const employee = await prisma.employee.findUnique({
      where: { id },
      include: {
        salaryStructures: { where: { isActive: true }, take: 1 },
      },
    });
    if (!employee) return { success: false, message: 'Employee not found' };

    await prisma.employee.delete({ where: { id } });

    await createAuditLog({
      userId: session.user.id,
      userName: formatUserIdentity(session.user),
      action: 'DELETE',
      entity: 'Employee',
      entityId: id,
      oldValue: {
        name: employee.name,
        employeeId: employee.employeeId,
        department: employee.department,
        designation: employee.designation,
        status: employee.status,
        basicSalary: employee.salaryStructures?.[0] ? Number(employee.salaryStructures[0].basicSalary) : null,
      },
      reason: `Permanently deleted employee: ${employee.name} (${employee.employeeId})`,
    });

    invalidateDepartmentsCache();
    revalidatePath('/dashboard/employees');
    return { success: true, message: `Employee "${employee.name}" deleted` };
  } catch (error) {
    console.error('Delete employee error:', error);
    return { success: false, message: 'Failed to delete employee' };
  }
}

// ============================================================
// Clear Sample Employees (MPC-001 to MPC-005)
// ============================================================

export async function clearSampleEmployees(): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    const sampleIds = ['MPC-001', 'MPC-002', 'MPC-003', 'MPC-004', 'MPC-005'];
    const result = await prisma.employee.deleteMany({
      where: { employeeId: { in: sampleIds } },
    });

    invalidateDepartmentsCache();
    revalidatePath('/dashboard/employees');
    return { success: true, message: `Removed ${result.count} sample employees` };
  } catch (error) {
    console.error('Clear sample employees error:', error);
    return { success: false, message: 'Failed to remove sample employees' };
  }
}

// ============================================================
// Delete ALL Employees & Attendance Data
// ============================================================

export async function deleteAllEmployees(): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    await prisma.salarySlip.deleteMany();
    await prisma.monthlyPayroll.deleteMany();
    await prisma.attendanceDaily.deleteMany();
    await prisma.attendanceRaw.deleteMany();
    await prisma.leave.deleteMany();
    await prisma.employeeAdvance.deleteMany();
    await prisma.employeeSalaryStructure.deleteMany();
    const result = await prisma.employee.deleteMany();

    await createAuditLog({
      userId: session.user.id,
      userName: session.user.name,
      action: 'DELETE',
      entity: 'AllEmployees',
      reason: 'User wiped all employee database records',
    });

    invalidateDepartmentsCache();
    revalidatePath('/dashboard/employees');
    revalidatePath('/dashboard/attendance');
    revalidatePath('/dashboard/payroll');
    revalidatePath('/dashboard');
    return { success: true, message: `Successfully wiped ${result.count} employees and all attendance data` };
  } catch (error) {
    console.error('Delete all employees error:', error);
    return { success: false, message: 'Failed to clear database' };
  }
}

// ============================================================
// Sync Attendance for Employee Joining Date
// ============================================================

export async function syncJoiningDateAttendance(employeeId: string, joiningDate?: Date | null) {
  if (!joiningDate) return;
  try {
    const joinDateStr = new Date(joiningDate).toISOString().split('T')[0];
    const jDate = new Date(`${joinDateStr}T00:00:00.000Z`);

    // Mark daily attendance strictly before joiningDate as 'Not joined yet'
    await prisma.attendanceDaily.updateMany({
      where: {
        employeeId,
        date: { lt: jDate },
        firstIn: null,
      },
      data: {
        status: 'ABSENT',
        remarks: 'Not joined yet',
        workingHours: 0,
        lateMinutes: 0,
        earlyDeparture: 0,
        overtimeHours: 0,
      },
    });

    // If joiningDate was updated earlier, revert any records on or after joiningDate that had 'Not joined yet'
    const recordsToRevert = await prisma.attendanceDaily.findMany({
      where: {
        employeeId,
        date: { gte: jDate },
        remarks: 'Not joined yet',
      },
    });

    for (const rec of recordsToRevert) {
      if (rec.firstIn && rec.lastOut) {
        const [inH, inM] = rec.firstIn.split(':').map(Number);
        const [outH, outM] = rec.lastOut.split(':').map(Number);
        const diffMinutes = Math.max(0, (outH * 60 + outM) - (inH * 60 + inM));
        const hours = Math.floor(diffMinutes / 60);
        const mins = diffMinutes % 60;
        const workedHours = Number(`${hours}.${String(mins).padStart(2, '0')}`);
        const isHalfDay = diffMinutes < 5 * 60;
        const status = isHalfDay ? 'HALF_DAY' : 'PRESENT';
        const lateMins = rec.lateMinutes || 0;
        const remarks = lateMins > 0 ? `Late by ${lateMins} minutes` : '';

        await prisma.attendanceDaily.update({
          where: { id: rec.id },
          data: {
            workingHours: workedHours,
            status,
            remarks,
          },
        });
      } else {
        await prisma.attendanceDaily.update({
          where: { id: rec.id },
          data: {
            status: 'ABSENT',
            remarks: 'No punch recorded',
            workingHours: 0,
          },
        });
      }
    }
  } catch (err) {
    console.error('Error syncing joining date attendance:', err);
  }
}

// ============================================================
// Sync Attendance for Employee Exit Date
// ============================================================

export async function syncExitDateAttendance(employeeId: string, exitDate?: Date | null) {
  try {
    if (exitDate) {
      const exitDateStr = new Date(exitDate).toISOString().split('T')[0];
      const eDate = new Date(`${exitDateStr}T23:59:59.999Z`);

      // Mark daily attendance strictly after exitDate as 'Exited company'
      await prisma.attendanceDaily.updateMany({
        where: {
          employeeId,
          date: { gt: eDate },
          firstIn: null,
        },
        data: {
          status: 'ABSENT',
          remarks: 'Exited company',
          workingHours: 0,
          lateMinutes: 0,
          earlyDeparture: 0,
          overtimeHours: 0,
        },
      });

      // If exitDate was extended or shifted, revert any records on or before exitDate that had 'Exited company'
      await prisma.attendanceDaily.updateMany({
        where: {
          employeeId,
          date: { lte: eDate },
          remarks: 'Exited company',
        },
        data: {
          remarks: 'No punch recorded',
        },
      });
    } else {
      // Exit date was cleared/removed: revert all 'Exited company' records
      await prisma.attendanceDaily.updateMany({
        where: {
          employeeId,
          remarks: 'Exited company',
        },
        data: {
          remarks: 'No punch recorded',
        },
      });
    }
  } catch (err) {
    console.error('Error syncing exit date attendance:', err);
  }
}

// ============================================================
// Sandwich Rule Helpers (Direct SQL)
// ============================================================

export async function getSandwichRuleEmployeeIds(): Promise<Set<string>> {
  try {
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM employees WHERE sandwichRule = 1`;
    return new Set(rows.map(r => r.id));
  } catch {
    return new Set();
  }
}

export async function isEmployeeSandwichRuleEnabled(employeeId: string): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<Array<{ sandwichRule: number }>>`SELECT sandwichRule FROM employees WHERE id = ${employeeId} LIMIT 1`;
    return Boolean(rows[0]?.sandwichRule);
  } catch {
    return false;
  }
}

export async function isEmployeeMissingPunchPenaltyEnabled(employeeId: string): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<Array<{ missingPunchPenalty: number | boolean }>>`SELECT missingPunchPenalty FROM employees WHERE id = ${employeeId} LIMIT 1`;
    if (!rows || rows.length === 0) return true;
    return Boolean(rows[0].missingPunchPenalty);
  } catch {
    return true;
  }
}

export async function isEmployeeSuddenLeavePenaltyEnabled(employeeId: string): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<Array<{ suddenLeavePenalty: number | boolean }>>`SELECT suddenLeavePenalty FROM employees WHERE id = ${employeeId} LIMIT 1`;
    if (!rows || rows.length === 0) return true;
    return Boolean(rows[0].suddenLeavePenalty);
  } catch {
    return true;
  }
}

export async function getEmployeeOpeningPaidLeavesUsed(employeeId: string): Promise<number> {
  try {
    const rows = await prisma.$queryRaw<Array<{ openingPaidLeavesUsed: number }>>`SELECT openingPaidLeavesUsed FROM employees WHERE id = ${employeeId} LIMIT 1`;
    return Math.min(6, Math.max(0, Number(rows[0]?.openingPaidLeavesUsed ?? 0)));
  } catch {
    return 0;
  }
}

export async function getEmployeeClinicalSkills(employeeId: string): Promise<string | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ clinicalSkills: string | null }>>`SELECT clinicalSkills FROM employees WHERE id = ${employeeId} LIMIT 1`;
    return rows[0]?.clinicalSkills ?? null;
  } catch {
    return null;
  }
}

async function recalculatePendingPayrollsForEmployee(employeeId: string): Promise<void> {
  try {
    const { calculateEmployeePayrollInternal } = await import('./payroll');
    const pendingPayrolls = await prisma.monthlyPayroll.findMany({
      where: {
        employeeId,
        status: { not: 'FINALIZED' },
      },
      select: { id: true },
    });
    for (const p of pendingPayrolls) {
      await calculateEmployeePayrollInternal(p.id, { allowInactive: true });
    }
  } catch (pErr) {
    console.warn('Auto-recalculation of payroll on salary/OT update skipped/failed:', pErr);
  }
}

export async function getSalaryStructureOtAfterShiftEnd(salaryId: string): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<Array<{ otOnlyAfterShiftEnd: number | boolean }>>`
      SELECT otOnlyAfterShiftEnd FROM employee_salary_structures WHERE id = ${salaryId} LIMIT 1
    `;
    if (!rows || rows.length === 0) return false;
    return Boolean(rows[0].otOnlyAfterShiftEnd);
  } catch {
    return false;
  }
}

export async function getActiveSalaryOtFlagsMap(): Promise<Map<string, { overtimeEligible: boolean; otOnlyAfterShiftEnd: boolean }>> {
  const map = new Map<string, { overtimeEligible: boolean; otOnlyAfterShiftEnd: boolean }>();
  try {
    const rows = await prisma.$queryRaw<Array<{ employeeId: string; overtimeEligible: number | boolean; otOnlyAfterShiftEnd: number | boolean }>>`
      SELECT employeeId, overtimeEligible, otOnlyAfterShiftEnd
      FROM employee_salary_structures
      WHERE isActive = 1
    `;
    for (const r of rows) {
      map.set(r.employeeId, {
        overtimeEligible: r.overtimeEligible !== false && r.overtimeEligible !== 0,
        otOnlyAfterShiftEnd: Boolean(r.otOnlyAfterShiftEnd),
      });
    }
  } catch {
    // Fallback if otOnlyAfterShiftEnd column does not exist yet
    try {
      const rows = await prisma.employeeSalaryStructure.findMany({
        where: { isActive: true },
        select: { employeeId: true, overtimeEligible: true },
      });
      for (const r of rows) {
        map.set(r.employeeId, {
          overtimeEligible: r.overtimeEligible !== false,
          otOnlyAfterShiftEnd: false,
        });
      }
    } catch {}
  }
  return map;
}
