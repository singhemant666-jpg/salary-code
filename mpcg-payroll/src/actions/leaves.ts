'use server';
import { ensureDatabaseSchemaSynced } from '@/lib/db-auto-migrate';

import { prisma } from '@/lib/prisma';
import { auth } from '@/lib/auth';
import { getCachedPayrollSetting, invalidatePayrollSettingCache } from '@/lib/settings-cache';
import { sendOtpEmail, getSMTPSettings } from '@/lib/email';
import {
  getNotificationChannelConfig,
  channelUsesEmail,
  channelUsesWhatsApp,
  maskEmail,
  type NotificationChannel,
} from '@/lib/notification-channels';
import { revalidatePath } from 'next/cache';
import type { ActionResult } from '@/types';
import { calculateEmployeePayrollInternal } from '@/actions/payroll';
import { getSalaryStructureOtAfterShiftEnd } from '@/actions/employees';
import {
  processDailyPunches,
  type AttendanceSettings,
} from '@/lib/attendance-processor';
import {
  sendGupshupWhatsApp,
  sendGupshupTemplate,
  getWhatsAppSettings,
  sendLeaveWhatsAppNotification,
  formatLeaveWhatsAppMessage,
} from '@/lib/whatsapp';
import { otpMap } from '@/lib/otpStore';
import { hasPermission } from '@/lib/permissions';

/**
 * Send OTP for Employee Leave Verification (Email, WhatsApp, or Both per channel settings)
 */
export async function sendLeaveWhatsAppOTP(
  employeeId: string,
  mobileNumber: string
): Promise<ActionResult & { demoOtp?: string; channelUsed?: NotificationChannel; targetEmail?: string }> {
  if (!employeeId) {
    return { success: false, message: 'Employee profile is required.' };
  }

  const [channelConfig, settings, emp] = await Promise.all([
    getNotificationChannelConfig(),
    getWhatsAppSettings(),
    prisma.employee.findUnique({
      where: { id: employeeId },
      select: { name: true, mobile: true, email: true },
    }),
  ]);

  const useEmail = channelUsesEmail(channelConfig.otpChannel);
  const useWhatsApp = channelUsesWhatsApp(channelConfig.otpChannel);

  const cleanMobile = (mobileNumber || emp?.mobile || '').replace(/\D/g, '');
  const hasValidMobile = cleanMobile.length >= 10;
  const empEmail = emp?.email?.trim() || '';
  const hasValidEmail = empEmail.includes('@');

  if (channelConfig.otpChannel === 'EMAIL' && !hasValidEmail) {
    return { success: false, message: 'No email address found on your employee profile. Please ask Management to update it.' };
  }
  if (channelConfig.otpChannel === 'WHATSAPP' && !hasValidMobile) {
    return { success: false, message: 'Invalid mobile number format. 10 digits required.' };
  }
  if (!hasValidEmail && !hasValidMobile) {
    return { success: false, message: 'Neither email nor mobile number found on employee profile.' };
  }

  const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
  const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes valid

  if (hasValidMobile) otpMap.set(cleanMobile, { otp: otpCode, expiresAt });
  otpMap.set(employeeId, { otp: otpCode, expiresAt });

  const sentParts: string[] = [];
  const errParts: string[] = [];
  const tasks: Promise<void>[] = [];

  if (useEmail && hasValidEmail) {
    tasks.push(
      sendOtpEmail({
        to: empEmail,
        recipientName: emp?.name || 'Employee',
        otpCode,
        purpose: 'LEAVE_VERIFICATION',
      }).then((res) => {
        if (res.success) sentParts.push(`Email (${maskEmail(empEmail)})`);
        else errParts.push(`Email: ${res.message}`);
      })
    );
  }

  if (useWhatsApp && hasValidMobile) {
    const messageText = `MY PAIN CLINIC GLOBAL\n\nYour WhatsApp OTP for Employee Leave Verification is: ${otpCode}\n\nThis OTP is valid for 10 minutes. Do not share it with anyone.`;
    tasks.push(
      (async () => {
        const waRes = settings.useTemplate && settings.templateIdOtp
          ? await sendGupshupTemplate(cleanMobile, settings.templateIdOtp, [otpCode], undefined, settings)
          : await sendGupshupWhatsApp(cleanMobile, messageText, settings);
        if (waRes.success) sentParts.push(`WhatsApp (+91 ${cleanMobile.slice(-10)})`);
        else errParts.push(`WhatsApp: ${waRes.message}`);
      })()
    );
  }

  await Promise.all(tasks);

  if (sentParts.length > 0) {
    return {
      success: true,
      message: `OTP sent successfully via ${sentParts.join(' & ')}.`,
      channelUsed: channelConfig.otpChannel,
      targetEmail: hasValidEmail ? maskEmail(empEmail) : undefined,
    };
  }

  return {
    success: true,
    message: `Delivery notice: ${errParts.join(' | ')}. (For Testing, your OTP is: ${otpCode})`,
    demoOtp: otpCode,
    channelUsed: channelConfig.otpChannel,
    targetEmail: hasValidEmail ? maskEmail(empEmail) : undefined,
  };
}

/**
 * Verify WhatsApp OTP for Employee Verification
 */
export async function verifyLeaveWhatsAppOTP(
  mobileOrEmpId: string,
  enteredOtp: string
): Promise<ActionResult> {
  if (!mobileOrEmpId || !enteredOtp) {
    return { success: false, message: 'Please enter the 6-digit OTP code.' };
  }

  const cleanKey = mobileOrEmpId.replace(/\D/g, '') || mobileOrEmpId.trim();
  const record = otpMap.get(cleanKey) || otpMap.get(mobileOrEmpId.trim());

  if (!record) {
    return { success: false, message: 'No OTP requested for this profile or number. Please request an OTP first.' };
  }

  if (Date.now() > record.expiresAt) {
    otpMap.delete(cleanKey);
    otpMap.delete(mobileOrEmpId.trim());
    return { success: false, message: 'OTP has expired. Please request a new OTP.' };
  }

  if (record.otp !== enteredOtp.trim()) {
    return { success: false, message: 'Invalid OTP code. Please check and try again.' };
  }

  otpMap.delete(cleanKey);
  otpMap.delete(mobileOrEmpId.trim());

  return {
    success: true,
    message: 'OTP verified successfully!',
  };
}


/**
 * Public / Employee Leave Application (No Admin Login Required)
 * Employees can submit their leave application with name, mobile, dates, half day time, and written letter/reason.
 * Defaults status to PENDING so HR/Admin can approve or reject in the Leave Management panel.
 */
export async function applyEmployeeLeave(formData: FormData): Promise<ActionResult> {
  const employeeId = formData.get('employeeId') as string;
  const mobileNumber = (formData.get('mobileNumber') as string) || null;
  const fromDateStr = formData.get('fromDate') as string;
  const toDateStr = formData.get('toDate') as string;
  const rawLeaveType = (formData.get('leaveType') as string)?.trim();
  const validTypes = ['PAID_LEAVE', 'UNPAID_LEAVE', 'SICK_LEAVE', 'CASUAL_LEAVE'];
  const leaveType = (validTypes.includes(rawLeaveType || '') ? rawLeaveType : 'CASUAL_LEAVE') as any;
  const isHalfDay = formData.get('isHalfDay') === 'true';
  const halfDayType = (formData.get('halfDayType') as string) || null;
  const halfDayTime = (formData.get('halfDayTime') as string) || null;
  const isSuddenLeave = formData.get('isSuddenLeave') === 'true' || formData.get('isSudden') === 'true';
  const rawReason = (formData.get('reason') as string) || '';
  const reason = isSuddenLeave && rawReason && !rawReason.includes('[SUDDEN LEAVE]')
    ? `[SUDDEN LEAVE] ${rawReason}`
    : (rawReason || (isSuddenLeave ? '[SUDDEN LEAVE] On-the-spot emergency absence' : ''));

  if (!employeeId || !fromDateStr || !toDateStr) {
    return { success: false, message: 'Please fill in all required fields (Employee, From Date, To Date)' };
  }

  const fromDate = new Date(`${fromDateStr}T00:00:00.000Z`);
  const toDate = new Date(`${toDateStr}T00:00:00.000Z`);

  if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
    return { success: false, message: 'Invalid dates provided' };
  }

  if (toDate < fromDate) {
    return { success: false, message: 'To date cannot be earlier than From date' };
  }

  try {
    await ensureDatabaseSchemaSynced();

    // Sudden leaves are not approved or rejected: they are logged directly as an absent notice
    const status = isSuddenLeave ? 'APPROVED' : 'PENDING';
    const approvedBy = null;
    const approvedAt = null;

    const leave = await prisma.leave.create({
      data: {
        employeeId,
        fromDate,
        toDate,
        leaveType,
        isHalfDay,
        halfDayType,
        halfDayTime,
        mobileNumber,
        status,
        reason,
        approvedBy,
        approvedAt,
        ...(isSuddenLeave ? { isSuddenLeave: true } : {}),
      } as any,
    });

    if (isSuddenLeave) {
      try {
        await prisma.$executeRawUnsafe(
          'UPDATE leaves SET isSuddenLeave = 1, status = "APPROVED", approvedBy = NULL, approvedAt = NULL WHERE id = ?',
          leave.id
        );
      } catch (colErr) {
        console.warn('Could not update isSuddenLeave directly:', colErr);
      }

      // Sync directly to daily attendance with ABSENT status
      await syncLeaveToAttendance(leave);
      await recalculatePayrollsForEmployeeRange(leave.employeeId, leave.fromDate, leave.toDate);
    }

    revalidateLeavePaths(leave.employeeId);

    return {
      success: true,
      message: isSuddenLeave
        ? 'Sudden Leave logged successfully as Absent for today.'
        : 'Leave application submitted successfully! Your application is now PENDING for Admin approval.',
    };
  } catch (error: any) {
    console.error('Apply employee leave error:', error);
    return { success: false, message: error.message || 'Failed to submit leave application' };
  }
}

/**
 * HR / Admin Create Leave Action
 */
export async function createLeave(formData: FormData): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'attendance.leaves')) {
    return { success: false, message: 'Permission denied: Leave management access required.' };
  }

  const employeeId = formData.get('employeeId') as string;
  const mobileNumber = (formData.get('mobileNumber') as string) || null;
  const fromDateStr = formData.get('fromDate') as string;
  const toDateStr = formData.get('toDate') as string;
  const rawLeaveType = (formData.get('leaveType') as string)?.trim();
  const validTypes = ['PAID_LEAVE', 'UNPAID_LEAVE', 'SICK_LEAVE', 'CASUAL_LEAVE'];
  const leaveType = (validTypes.includes(rawLeaveType || '') ? rawLeaveType : 'CASUAL_LEAVE') as any;
  const isHalfDay = formData.get('isHalfDay') === 'true';
  const halfDayType = (formData.get('halfDayType') as string) || null;
  const halfDayTime = (formData.get('halfDayTime') as string) || null;
  const isSuddenLeave = formData.get('isSuddenLeave') === 'true' || formData.get('isSudden') === 'true';
  const rawReason = (formData.get('reason') as string) || '';
  const reason = isSuddenLeave && rawReason && !rawReason.includes('[SUDDEN LEAVE]')
    ? `[SUDDEN LEAVE] ${rawReason}`
    : (rawReason || (isSuddenLeave ? '[SUDDEN LEAVE] On-the-spot emergency absence' : ''));
  const autoApprove = formData.get('autoApprove') === 'true';

  if (!employeeId || !fromDateStr || !toDateStr || !rawLeaveType) {
    return { success: false, message: 'Please fill in all required fields' };
  }

  const fromDate = new Date(`${fromDateStr}T00:00:00.000Z`);
  const toDate = new Date(`${toDateStr}T00:00:00.000Z`);

  if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
    return { success: false, message: 'Invalid dates provided' };
  }

  if (toDate < fromDate) {
    return { success: false, message: 'To date cannot be earlier than From date' };
  }

  try {
    await ensureDatabaseSchemaSynced();

    const status = (autoApprove || isSuddenLeave) ? 'APPROVED' : 'PENDING';
    const approvedBy = isSuddenLeave ? null : autoApprove ? (session.user.name || 'Management') : null;
    const approvedAt = isSuddenLeave ? null : autoApprove ? new Date() : null;

    const leave = await prisma.leave.create({
      data: {
        employeeId,
        fromDate,
        toDate,
        leaveType,
        isHalfDay,
        halfDayType,
        halfDayTime,
        mobileNumber,
        status,
        reason,
        approvedBy,
        approvedAt,
        ...(isSuddenLeave ? { isSuddenLeave: true } : {}),
      } as any,
    });

    if (isSuddenLeave) {
      try {
        await prisma.$executeRawUnsafe(
          'UPDATE leaves SET isSuddenLeave = 1, status = "APPROVED", approvedBy = NULL, approvedAt = NULL WHERE id = ?',
          leave.id
        );
      } catch (colErr) {
        console.warn('Could not update isSuddenLeave directly:', colErr);
      }
    }

    // If auto-approved or sudden leave, update AttendanceDaily records for those dates and recalculate payroll
    if (autoApprove || isSuddenLeave) {
      await syncLeaveToAttendance(leave);
      await recalculatePayrollsForEmployeeRange(leave.employeeId, leave.fromDate, leave.toDate);
    }

    revalidateLeavePaths(leave.employeeId);

    return { success: true, message: 'Leave record created successfully!' };
  } catch (error: any) {
    console.error('Create leave error:', error);
    return { success: false, message: error.message || 'Failed to create leave record' };
  }
}

/**
 * Get phone number configured for leave approval OTP verification
 * Defaults to 9967904923 if not set
 */
export async function getLeaveApprovalOtpPhone(): Promise<string> {
  try {
    const val = await getCachedPayrollSetting('leave_approval_otp_phone');
    return val?.trim() || '9967904923';
  } catch {
    return '9967904923';
  }
}

export async function getLeaveApprovalOtpConfig(): Promise<{
  otpChannel: NotificationChannel;
  phone: string;
  email: string;
}> {
  const [phone, channelConfig, smtpSettings] = await Promise.all([
    getLeaveApprovalOtpPhone(),
    getNotificationChannelConfig(),
    getSMTPSettings(),
  ]);
  const email = (
    channelConfig.leaveApprovalOtpEmail ||
    smtpSettings.fromEmail ||
    smtpSettings.user ||
    ''
  ).trim();
  return {
    otpChannel: channelConfig.otpChannel,
    phone,
    email,
  };
}

/**
 * Update phone number configured for leave approval OTP verification
 */
export async function updateLeaveApprovalOtpPhone(newPhone: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  const clean = newPhone.replace(/\D/g, '').slice(-10);
  if (clean.length < 10) return { success: false, message: 'Please enter a valid 10-digit mobile number.' };

  try {
    await prisma.payrollSetting.upsert({
      where: { key: 'leave_approval_otp_phone' },
      update: { value: clean },
      create: {
        key: 'leave_approval_otp_phone',
        value: clean,
        category: 'attendance',
        description: 'Mobile number for leave approval OTP verification',
      },
    });
    invalidatePayrollSettingCache('leave_approval_otp_phone');
    return { success: true, message: `Leave approval OTP number updated to +91 ${clean}` };
  } catch (e: any) {
    return { success: false, message: e.message || 'Failed to update phone number' };
  }
}

/**
 * Send Leave Approval OTP to approver (Email, WhatsApp, or Both per channel settings)
 */
export async function sendLeaveApprovalOTP(
  leaveId: string
): Promise<ActionResult & { demoOtp?: string; targetPhone?: string; targetEmail?: string; channelUsed?: NotificationChannel }> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'attendance.leaves')) {
    return { success: false, message: 'Permission denied: Leave approval access required.' };
  }

  const [leave, phone, channelConfig, smtpSettings, waSettings] = await Promise.all([
    prisma.leave.findUnique({
      where: { id: leaveId },
      include: { employee: true },
    }),
    getLeaveApprovalOtpPhone(),
    getNotificationChannelConfig(),
    getSMTPSettings(),
    getWhatsAppSettings(),
  ]);
  if (!leave) return { success: false, message: 'Leave record not found' };

  const cleanMobile = phone.replace(/\D/g, '').slice(-10);
  const approverEmail = (
    channelConfig.leaveApprovalOtpEmail ||
    smtpSettings.fromEmail ||
    smtpSettings.user ||
    ''
  ).trim();

  const useEmail = channelUsesEmail(channelConfig.otpChannel);
  const useWhatsApp = channelUsesWhatsApp(channelConfig.otpChannel);

  const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
  const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes valid

  otpMap.set(`leave_approval_${leaveId}`, { otp: otpCode, expiresAt });
  if (cleanMobile) otpMap.set(`leave_approval_${cleanMobile}`, { otp: otpCode, expiresAt });

  const fromDateStr = leave.fromDate.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const toDateStr = leave.toDate.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

  const dateSpan = fromDateStr !== toDateStr ? ` to ${toDateStr}` : '';
  const detailsText = `Approving leave for ${leave.employee.name} (${leave.employee.employeeId}) · Dates: ${fromDateStr}${dateSpan}`;
  const messageText = `MY PAIN CLINIC GLOBAL - LEAVE APPROVAL VERIFICATION\n\nYour OTP to approve leave for ${leave.employee.name} (${leave.employee.employeeId})\nDates: ${fromDateStr}${dateSpan}\n\nOTP Code: ${otpCode}\n\nValid for 10 minutes. Do not share with anyone.`;

  const sentParts: string[] = [];
  const errParts: string[] = [];
  const tasks: Promise<void>[] = [];

  if (useEmail && approverEmail.includes('@')) {
    tasks.push(
      sendOtpEmail({
        to: approverEmail,
        recipientName: 'Management',
        otpCode,
        purpose: 'LEAVE_APPROVAL',
        details: detailsText,
      }).then((res) => {
        if (res.success) sentParts.push(`Email (${approverEmail})`);
        else errParts.push(`Email: ${res.message}`);
      })
    );
  } else if (useEmail) {
    errParts.push('Approver email not configured');
  }

  if (useWhatsApp && cleanMobile.length >= 10) {
    tasks.push(
      (async () => {
        try {
          const waRes = waSettings.useTemplate && waSettings.templateIdOtp
            ? await sendGupshupTemplate(cleanMobile, waSettings.templateIdOtp, [otpCode], undefined, waSettings)
            : await sendGupshupWhatsApp(cleanMobile, messageText, waSettings);
          if (waRes.success) sentParts.push(`WhatsApp (+91 ${cleanMobile})`);
          else errParts.push(`WhatsApp: ${waRes.message}`);
        } catch (err: any) {
          errParts.push(`WhatsApp: ${err.message}`);
        }
      })()
    );
  }

  await Promise.all(tasks);

  if (sentParts.length > 0) {
    return {
      success: true,
      message: `Approval OTP sent successfully via ${sentParts.join(' & ')}.`,
      targetPhone: cleanMobile,
      targetEmail: approverEmail || undefined,
      channelUsed: channelConfig.otpChannel,
    };
  }

  return {
    success: true,
    message: `Delivery status: ${errParts.join(' | ')}. (For Testing, OTP is: ${otpCode})`,
    demoOtp: otpCode,
    targetPhone: cleanMobile,
    targetEmail: approverEmail || undefined,
    channelUsed: channelConfig.otpChannel,
  };
}

/**
 * Check if other employees have overlapping approved or pending leaves on same dates
 */
export async function checkLeaveClashes(
  leaveId: string,
  fromDateStr: string,
  toDateStr: string
) {
  try {
    const fromDate = new Date(`${fromDateStr}T00:00:00.000Z`);
    const toDate = new Date(`${toDateStr}T23:59:59.999Z`);

    const currentLeave = await prisma.leave.findUnique({
      where: { id: leaveId },
      include: { employee: true },
    });

    const clashingLeaves = await prisma.leave.findMany({
      where: {
        id: { not: leaveId },
        employeeId: { not: currentLeave?.employeeId || '' },
        status: { in: ['PENDING', 'APPROVED'] },
        fromDate: { lte: toDate },
        toDate: { gte: fromDate },
      },
      include: {
        employee: { select: { name: true, employeeId: true, department: true } },
      },
      orderBy: { fromDate: 'asc' },
    });

    return clashingLeaves.map((l) => ({
      id: l.id,
      employeeName: l.employee.name,
      employeeId: l.employee.employeeId,
      department: l.employee.department,
      status: l.status,
      fromDateStr: l.fromDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      toDateStr: l.toDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      isSameDepartment: Boolean(currentLeave?.employee.department && currentLeave.employee.department === l.employee.department),
    }));
  } catch (err) {
    console.warn('Failed to check leave clashes:', err);
    return [];
  }
}

/**
 * HR / Admin Approve or Reject Leave Application
 */
export async function updateLeaveStatus(
  leaveId: string,
  newStatus: 'APPROVED' | 'REJECTED' | 'CANCELLED',
  approvedFromDate?: string | Date,
  approvedToDate?: string | Date,
  rejectionReason?: string,
  otpCode?: string
): Promise<ActionResult & { whatsappSent?: boolean; whatsappUrl?: string }> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'attendance.leaves')) {
    return { success: false, message: 'Permission denied: Leave approval access required.' };
  }

  // OTP Verification required for APPROVED status
  if (newStatus === 'APPROVED') {
    if (!otpCode || !otpCode.trim()) {
      return { success: false, message: 'OTP verification is required to approve this leave application.' };
    }

    const phone = await getLeaveApprovalOtpPhone();
    const cleanMobile = phone.replace(/\D/g, '').slice(-10);

    const record =
      otpMap.get(`leave_approval_${leaveId}`) ||
      otpMap.get(`leave_approval_${cleanMobile}`);

    if (!record) {
      return {
        success: false,
        message: 'No active approval OTP found. Please click "Send Approval OTP" first.',
      };
    }

    if (Date.now() > record.expiresAt) {
      otpMap.delete(`leave_approval_${leaveId}`);
      otpMap.delete(`leave_approval_${cleanMobile}`);
      return {
        success: false,
        message: 'The approval OTP has expired. Please request a new OTP code.',
      };
    }

    if (record.otp !== otpCode.trim()) {
      return {
        success: false,
        message: `Invalid OTP code. Please enter the correct 6-digit code sent to +91 ${cleanMobile}.`,
      };
    }

    // OTP verified successfully! Delete it
    otpMap.delete(`leave_approval_${leaveId}`);
    otpMap.delete(`leave_approval_${cleanMobile}`);
  }

  try {
    await ensureDatabaseSchemaSynced();
    const leave = await prisma.leave.findUnique({
      where: { id: leaveId },
      include: { employee: true },
    });

    if (!leave) return { success: false, message: 'Leave record not found' };

    const approvedBy = newStatus === 'APPROVED' ? (session.user.name || 'HR Admin') : null;
    const approvedAt = newStatus === 'APPROVED' ? new Date() : null;

    const updateData: any = {
      status: newStatus,
      approvedBy,
      approvedAt,
    };

    if (newStatus === 'APPROVED' && approvedFromDate && approvedToDate) {
      const fromStr = typeof approvedFromDate === 'string' ? approvedFromDate.split('T')[0] : approvedFromDate.toISOString().split('T')[0];
      const toStr = typeof approvedToDate === 'string' ? approvedToDate.split('T')[0] : approvedToDate.toISOString().split('T')[0];
      updateData.fromDate = new Date(`${fromStr}T00:00:00.000Z`);
      updateData.toDate = new Date(`${toStr}T00:00:00.000Z`);
    }

    const updatedLeave = await prisma.leave.update({
      where: { id: leaveId },
      data: updateData,
    });

    // If approved, update daily attendance and recalculate active payroll for that month
    if (newStatus === 'APPROVED') {
      await syncLeaveToAttendance(updatedLeave);
    } else {
      await cleanupLeaveFromAttendance(updatedLeave);
    }

    // Recalculate payroll for the affected months
    await recalculatePayrollsForEmployeeRange(
      updatedLeave.employeeId,
      leave.fromDate < updatedLeave.fromDate ? leave.fromDate : updatedLeave.fromDate,
      leave.toDate > updatedLeave.toDate ? leave.toDate : updatedLeave.toDate
    );

    revalidateLeavePaths(updatedLeave.employeeId);

    // Send WhatsApp notification to employee if mobile is registered
    const targetMobile = updatedLeave.mobileNumber || leave.employee.mobile;
    let waSent = false;
    let waUrl: string | undefined;

    if (targetMobile || leave.employee.email) {
      try {
        const fromDateStr = updatedLeave.fromDate.toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        });
        const toDateStr = updatedLeave.toDate.toLocaleDateString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        });

        const waRes = await sendLeaveWhatsAppNotification({
          employeeName: leave.employee.name,
          mobile: targetMobile || '',
          email: leave.employee.email,
          status: newStatus,
          leaveType: updatedLeave.leaveType,
          fromDateStr,
          toDateStr,
          isHalfDay: updatedLeave.isHalfDay,
          halfDayTime: updatedLeave.halfDayTime,
          isSuddenLeave: Boolean((updatedLeave as any).isSuddenLeave || updatedLeave.reason?.includes('[SUDDEN LEAVE]')),
          approvedBy: 'Management',
          remarks: rejectionReason?.trim() || undefined,
        });

        waSent = Boolean(waRes.success);
        waUrl = waRes.whatsappUrl;
      } catch (waErr) {
        console.warn('Failed to send leave status notification:', waErr);
      }
    }

    const waSuffix = waSent
      ? ' (Alert sent!)'
      : waUrl
        ? ' (WhatsApp link ready)'
        : '';

    return {
      success: true,
      message: `Leave application ${newStatus.toLowerCase()} successfully!${waSuffix}`,
      whatsappSent: waSent,
      whatsappUrl: waUrl,
    };
  } catch (error: any) {
    console.error('Update leave status error:', error);
    return { success: false, message: error.message || 'Failed to update leave status' };
  }
}

/**
 * Manually send or generate WhatsApp share URL for a leave application
 */
export async function sendLeaveWhatsAppNotificationManually(
  leaveId: string
): Promise<ActionResult & { whatsappUrl?: string; whatsappSent?: boolean }> {
  try {
    const leave = await prisma.leave.findUnique({
      where: { id: leaveId },
      include: { employee: true },
    });

    if (!leave) return { success: false, message: 'Leave record not found' };

    const targetMobile = leave.mobileNumber || leave.employee.mobile || '';
    if (!targetMobile && !leave.employee.email) {
      return { success: false, message: 'Employee has no registered mobile number or email address' };
    }

    const fromDateStr = leave.fromDate.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
    const toDateStr = leave.toDate.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });

    const waRes = await sendLeaveWhatsAppNotification({
      employeeName: leave.employee.name,
      mobile: targetMobile,
      email: leave.employee.email,
      status: leave.status as any,
      leaveType: leave.leaveType,
      fromDateStr,
      toDateStr,
      isHalfDay: leave.isHalfDay,
      halfDayTime: leave.halfDayTime,
      isSuddenLeave: Boolean((leave as any).isSuddenLeave || leave.reason?.includes('[SUDDEN LEAVE]')),
      approvedBy: 'Management',
      remarks: undefined,
    });

    if (waRes.success) {
      return {
        success: true,
        message: waRes.message || 'Leave notification sent successfully!',
        whatsappSent: true,
        whatsappUrl: waRes.whatsappUrl,
      };
    } else {
      return {
        success: true,
        message: waRes.message || 'Notification link generated.',
        whatsappSent: false,
        whatsappUrl: waRes.whatsappUrl,
      };
    }
  } catch (error: any) {
    console.error('Manual leave WhatsApp notification error:', error);
    return { success: false, message: error.message || 'Failed to send WhatsApp message' };
  }
}

/**
 * Helper to sync approved leave dates directly into AttendanceDaily table
 * Weekly Offs (Sundays) and Company Holidays are non-working days and must NEVER be overwritten as leave/LOP!
 */
export async function syncLeaveToAttendance(leave: any) {
  const isSudden = Boolean(leave.isSuddenLeave || leave.reason?.includes('[SUDDEN LEAVE]'));
  const isPaidLeave = leave.leaveType === 'PAID_LEAVE' || leave.leaveType === 'SICK_LEAVE' || leave.leaveType === 'CASUAL_LEAVE';
  const dayStatus = isSudden
    ? 'ABSENT'
    : leave.isHalfDay
      ? 'HALF_DAY'
      : isPaidLeave
        ? 'PAID_LEAVE'
        : 'UNPAID_LEAVE';

  const timeInfo = leave.isHalfDay && leave.halfDayTime ? ` (${leave.halfDayTime})` : '';
  const cleanReason = (leave.reason || '').replace('[SUDDEN LEAVE]', '').trim();
  const remarksText = isSudden
    ? `Sudden Leave (Absent)${timeInfo}${cleanReason ? `: ${cleanReason}` : ''}`
    : `Approved ${leave.leaveType.replace('_', ' ')}${timeInfo}: ${leave.reason || ''}`.trim();

  const employee = await prisma.employee.findUnique({
    where: { id: leave.employeeId },
    select: { standardWorkingHours: true },
  });
  const leaveWorkingHours = 0;

  // Get holidays
  const holidays = await prisma.holiday.findMany({ select: { date: true, name: true } });
  const holidayMap = new Map<string, string>();
  for (const h of holidays) {
    holidayMap.set(new Date(h.date).toISOString().split('T')[0], h.name);
  }

  // Get weekly off settings
  const settingsRecords = await prisma.payrollSetting.findMany({
    where: { key: 'weekly_off_days' },
  });
  let weeklyOffDays = new Set<number>([0]); // Default Sunday
  try {
    if (settingsRecords[0]?.value) {
      const parsed = JSON.parse(settingsRecords[0].value);
      if (Array.isArray(parsed)) weeklyOffDays = new Set(parsed);
    }
  } catch { }

  for (let d = new Date(leave.fromDate); d <= leave.toDate; d.setDate(d.getDate() + 1)) {
    const dayDate = new Date(d);
    const dateStr = dayDate.toISOString().split('T')[0];
    const dayOfWeek = dayDate.getUTCDay();

    // 1. If date is a Company Holiday, it remains a paid Holiday!
    if (holidayMap.has(dateStr)) {
      const holidayName = holidayMap.get(dateStr);
      await prisma.attendanceDaily.upsert({
        where: {
          employeeId_date: {
            employeeId: leave.employeeId,
            date: dayDate,
          },
        },
        update: {
          status: 'HOLIDAY',
          remarks: `Holiday: ${holidayName || 'Official Holiday'}`,
        },
        create: {
          employeeId: leave.employeeId,
          date: dayDate,
          status: 'HOLIDAY',
          remarks: `Holiday: ${holidayName || 'Official Holiday'}`,
        },
      });
      continue;
    }

    // 2. If date is a Weekly Off (e.g. Sunday), it remains a Weekly Off!
    if (weeklyOffDays.has(dayOfWeek)) {
      await prisma.attendanceDaily.upsert({
        where: {
          employeeId_date: {
            employeeId: leave.employeeId,
            date: dayDate,
          },
        },
        update: {
          status: 'WEEKLY_OFF',
          remarks: 'Weekly Off',
        },
        create: {
          employeeId: leave.employeeId,
          date: dayDate,
          status: 'WEEKLY_OFF',
          remarks: 'Weekly Off',
        },
      });
      continue;
    }

    // 3. Regular working day: Apply leave
    // If the employee already has punches/work recorded on this date, protect their hours and presence!
    const existingRec = await prisma.attendanceDaily.findUnique({
      where: {
        employeeId_date: {
          employeeId: leave.employeeId,
          date: dayDate,
        },
      },
    });

    const hasPunches = existingRec && (
      (existingRec.workingHours !== null && Number(existingRec.workingHours) > 0) ||
      existingRec.firstIn !== null ||
      existingRec.lastOut !== null
    );

    if (hasPunches) {
      await prisma.attendanceDaily.update({
        where: {
          employeeId_date: {
            employeeId: leave.employeeId,
            date: dayDate,
          },
        },
        data: {
          remarks: isSudden
            ? `Sudden Leave${timeInfo}${cleanReason ? `: ${cleanReason}` : ''}`
            : remarksText,
        },
      });
      continue;
    }

    await prisma.attendanceDaily.upsert({
      where: {
        employeeId_date: {
          employeeId: leave.employeeId,
          date: dayDate,
        },
      },
      update: {
        status: dayStatus,
        workingHours: leaveWorkingHours,
        lateMinutes: 0,
        earlyDeparture: 0,
        overtimeHours: 0,
        remarks: remarksText,
      },
      create: {
        employeeId: leave.employeeId,
        date: dayDate,
        status: dayStatus,
        workingHours: leaveWorkingHours,
        lateMinutes: 0,
        earlyDeparture: 0,
        overtimeHours: 0,
        remarks: remarksText,
      },
    });
  }
}

/**
 * Helper to cleanup attendance daily when leave is deleted or rejected/cancelled.
 * Reconstructs accurate daily attendance based on raw punches, shift settings, holidays, and weekly offs.
 */
async function cleanupLeaveFromAttendance(leave: any) {
  const holidays = await prisma.holiday.findMany({ select: { date: true, name: true } });
  const holidayMap = new Map<string, string>();
  for (const h of holidays) {
    holidayMap.set(new Date(h.date).toISOString().split('T')[0], h.name);
  }

  const settingsRecords = await prisma.payrollSetting.findMany({
    where: { key: 'weekly_off_days' },
  });
  let weeklyOffDays = new Set<number>([0]);
  try {
    if (settingsRecords[0]?.value) {
      const parsed = JSON.parse(settingsRecords[0].value);
      if (Array.isArray(parsed)) weeklyOffDays = new Set(parsed);
    }
  } catch { }

  const employee = await prisma.employee.findUnique({
    where: { id: leave.employeeId },
    select: {
      id: true,
      standardWorkingHours: true,
      halfDayThreshold: true,
      lateThresholdMinutes: true,
      overtimeAfterHours: true,
      shiftStartTime: true,
      shiftEndTime: true,
      joiningDate: true,
    },
  });

  const empStandardHours = Number(employee?.standardWorkingHours) || 9;
  const empHalfDayThreshold = Number((employee as any)?.halfDayThreshold) || 5;
  const empLateThreshold = (employee as any)?.lateThresholdMinutes !== undefined && (employee as any)?.lateThresholdMinutes !== null
    ? Number((employee as any)?.lateThresholdMinutes)
    : 10;
  const empOvertimeAfter = Number((employee as any)?.overtimeAfterHours) || empStandardHours;

  const empJoiningDate = employee?.joiningDate ? new Date(employee.joiningDate) : null;
  const empJoiningDateStr = empJoiningDate ? empJoiningDate.toISOString().split('T')[0] : null;

  const activeSalary = await prisma.employeeSalaryStructure.findFirst({
    where: { employeeId: leave.employeeId, isActive: true },
    orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }],
  });
  const isPostShiftOtOnly = activeSalary
    ? activeSalary.overtimeEligible !== false &&
    Boolean((activeSalary as any).otOnlyAfterShiftEnd ?? await getSalaryStructureOtAfterShiftEnd(activeSalary.id))
    : false;

  for (let d = new Date(leave.fromDate); d <= leave.toDate; d.setDate(d.getDate() + 1)) {
    const dayDate = new Date(d);
    const dateStr = dayDate.toISOString().split('T')[0];
    const dayOfWeek = dayDate.getUTCDay();

    // Check if employee has another APPROVED leave covering this date
    const otherLeave = await prisma.leave.findFirst({
      where: {
        id: { not: leave.id },
        employeeId: leave.employeeId,
        status: 'APPROVED',
        fromDate: { lte: dayDate },
        toDate: { gte: dayDate },
      },
    });

    if (otherLeave) {
      const isOtherSudden = Boolean(otherLeave.isSuddenLeave || otherLeave.reason?.includes('[SUDDEN LEAVE]'));
      const dayStatus = isOtherSudden
        ? 'ABSENT'
        : otherLeave.isHalfDay
          ? 'HALF_DAY'
          : (otherLeave.leaveType === 'PAID_LEAVE' || otherLeave.leaveType === 'SICK_LEAVE' || otherLeave.leaveType === 'CASUAL_LEAVE')
            ? 'PAID_LEAVE'
            : 'UNPAID_LEAVE';
      const timeInfo = otherLeave.isHalfDay && otherLeave.halfDayTime ? ` (${otherLeave.halfDayTime})` : '';
      const cleanReason = (otherLeave.reason || '').replace('[SUDDEN LEAVE]', '').trim();
      const otherRemarks = isOtherSudden
        ? `Sudden Leave (Absent)${timeInfo}${cleanReason ? `: ${cleanReason}` : ''}`
        : `Approved ${otherLeave.leaveType.replace('_', ' ')}${timeInfo}: ${otherLeave.reason || ''}`.trim();

      if (holidayMap.has(dateStr)) {
        await prisma.attendanceDaily.upsert({
          where: { employeeId_date: { employeeId: leave.employeeId, date: dayDate } },
          update: { status: 'HOLIDAY', remarks: `Holiday: ${holidayMap.get(dateStr) || 'Official Holiday'}` },
          create: { employeeId: leave.employeeId, date: dayDate, status: 'HOLIDAY', remarks: `Holiday: ${holidayMap.get(dateStr) || 'Official Holiday'}` },
        });
      } else if (weeklyOffDays.has(dayOfWeek)) {
        await prisma.attendanceDaily.upsert({
          where: { employeeId_date: { employeeId: leave.employeeId, date: dayDate } },
          update: { status: 'WEEKLY_OFF', remarks: 'Weekly Off' },
          create: { employeeId: leave.employeeId, date: dayDate, status: 'WEEKLY_OFF', remarks: 'Weekly Off' },
        });
      } else {
        await prisma.attendanceDaily.upsert({
          where: { employeeId_date: { employeeId: leave.employeeId, date: dayDate } },
          update: { status: dayStatus, remarks: otherRemarks },
          create: { employeeId: leave.employeeId, date: dayDate, status: dayStatus, remarks: otherRemarks },
        });
      }
      continue;
    }

    // Check shift overrides
    let shiftOverride: any = null;
    try {
      shiftOverride = await (prisma as any).shiftOverride.findFirst({
        where: {
          employeeId: leave.employeeId,
          fromDate: { lte: dayDate },
          toDate: { gte: dayDate },
        },
      });
    } catch {
      try {
        const rows: any[] = await prisma.$queryRaw`
          SELECT * FROM shift_overrides 
          WHERE employeeId = ${leave.employeeId} AND fromDate <= ${dayDate} AND toDate >= ${dayDate}
          LIMIT 1
        `;
        shiftOverride = rows[0] || null;
      } catch { }
    }

    const dayShiftStart = shiftOverride ? shiftOverride.shiftStartTime : ((employee as any)?.shiftStartTime || '09:00');
    const dayShiftEnd = shiftOverride ? shiftOverride.shiftEndTime : ((employee as any)?.shiftEndTime || '18:00');

    const attendanceSettings: AttendanceSettings = {
      standardWorkingHours: empStandardHours,
      halfDayThreshold: empHalfDayThreshold,
      lateThresholdMinutes: empLateThreshold,
      overtimeAfterHours: empOvertimeAfter,
      shiftStartTime: dayShiftStart,
      shiftEndTime: dayShiftEnd,
      weeklyOffDays: Array.from(weeklyOffDays),
      otOnlyAfterShiftEnd: isPostShiftOtOnly,
    };

    const isHoliday = holidayMap.has(dateStr);
    const isWeeklyOff = weeklyOffDays.has(dayOfWeek);
    const isBeforeJoining = empJoiningDateStr ? dateStr < empJoiningDateStr : false;

    // Fetch punches
    const punches = await prisma.attendanceRaw.findMany({
      where: { employeeId: leave.employeeId, date: dayDate },
      orderBy: { time: 'asc' },
    });

    if (isBeforeJoining) {
      await prisma.attendanceDaily.upsert({
        where: { employeeId_date: { employeeId: leave.employeeId, date: dayDate } },
        update: {
          firstIn: null,
          lastOut: null,
          workingHours: 0,
          lateMinutes: 0,
          earlyDeparture: 0,
          overtimeHours: 0,
          status: 'ABSENT',
          remarks: 'Not joined yet',
        },
        create: {
          employeeId: leave.employeeId,
          date: dayDate,
          status: 'ABSENT',
          remarks: 'Not joined yet',
        },
      });
    } else if (punches.length > 0) {
      const punchData = punches.map(p => ({
        employeeId: p.employeeId,
        date: dateStr,
        time: p.time,
        punchType: p.punchType as 'IN' | 'OUT',
      }));

      const result = processDailyPunches(
        leave.employeeId,
        dateStr,
        punchData,
        attendanceSettings,
        isHoliday,
        isWeeklyOff
      );

      await prisma.attendanceDaily.upsert({
        where: { employeeId_date: { employeeId: leave.employeeId, date: dayDate } },
        update: {
          firstIn: result.firstIn || null,
          lastOut: result.lastOut || null,
          workingHours: result.workingHours,
          status: result.status,
          lateMinutes: result.lateMinutes,
          earlyDeparture: result.earlyDeparture,
          overtimeHours: result.overtimeHours,
          remarks: result.remarks,
        },
        create: {
          employeeId: leave.employeeId,
          date: dayDate,
          firstIn: result.firstIn || null,
          lastOut: result.lastOut || null,
          workingHours: result.workingHours,
          status: result.status,
          lateMinutes: result.lateMinutes,
          earlyDeparture: result.earlyDeparture,
          overtimeHours: result.overtimeHours,
          remarks: result.remarks,
        },
      });
    } else {
      let status = 'ABSENT';
      let remarks: string | null = 'No punch recorded';
      if (isHoliday) {
        status = 'HOLIDAY';
        remarks = `Holiday: ${holidayMap.get(dateStr) || 'Official Holiday'}`;
      } else if (isWeeklyOff) {
        status = 'WEEKLY_OFF';
        remarks = 'Weekly Off';
      }

      await prisma.attendanceDaily.upsert({
        where: { employeeId_date: { employeeId: leave.employeeId, date: dayDate } },
        update: {
          firstIn: null,
          lastOut: null,
          workingHours: 0,
          lateMinutes: 0,
          earlyDeparture: 0,
          overtimeHours: 0,
          status: status as any,
          remarks,
        },
        create: {
          employeeId: leave.employeeId,
          date: dayDate,
          status: status as any,
          remarks,
        },
      });
    }
  }
}

/**
 * Helper to recalculate payroll for an employee across all months spanned by fromDate to toDate
 */
export async function recalculatePayrollsForEmployeeRange(employeeId: string, fromDate: Date, toDate: Date) {
  const monthsToUpdate = new Set<string>();
  const cur = new Date(fromDate);
  const end = new Date(toDate);
  while (cur <= end) {
    const m = cur.getUTCMonth() + 1;
    const y = cur.getUTCFullYear();
    monthsToUpdate.add(`${m}_${y}`);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }

  for (const my of monthsToUpdate) {
    const [monthStr, yearStr] = my.split('_');
    const month = parseInt(monthStr, 10);
    const year = parseInt(yearStr, 10);

    const existingPayroll = await prisma.monthlyPayroll.findUnique({
      where: {
        employeeId_month_year: {
          employeeId,
          month,
          year,
        },
      },
    });

    if (existingPayroll) {
      await calculateEmployeePayrollInternal(existingPayroll.id);
    }
  }
}

/**
 * Revalidate all related cache paths for attendance, leaves, payroll, and employee profile
 */
function revalidateLeavePaths(employeeId?: string) {
  try {
    revalidatePath('/dashboard/attendance/leaves');
    revalidatePath('/dashboard/attendance');
    revalidatePath('/dashboard/payroll');
    revalidatePath('/dashboard/employees');
    if (employeeId) {
      revalidatePath(`/dashboard/employees/${employeeId}`);
    }
    revalidatePath('/dashboard');
    revalidatePath('/apply-leave');
  } catch (e) {
    // Ignore in non-request contexts
  }
}

/**
 * Delete Leave Record
 */
export async function deleteLeave(leaveId: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    const leave = await prisma.leave.findUnique({ where: { id: leaveId } });
    if (!leave) return { success: false, message: 'Leave not found' };

    await prisma.leave.update({
      where: { id: leaveId },
      data: { status: 'CANCELLED' },
    });

    await cleanupLeaveFromAttendance(leave);
    await recalculatePayrollsForEmployeeRange(leave.employeeId, leave.fromDate, leave.toDate);

    revalidateLeavePaths(leave.employeeId);

    return { success: true, message: 'Leave record deleted successfully!' };
  } catch (error: any) {
    console.error('Delete leave error:', error);
    return { success: false, message: error.message || 'Failed to delete leave' };
  }
}
