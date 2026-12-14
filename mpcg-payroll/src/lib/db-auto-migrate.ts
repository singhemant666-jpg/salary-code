import { prisma } from './prisma';

let syncPromise: Promise<void> | null = null;
let hasSynced = false;

interface ColumnCheck {
  table: string;
  column: string;
  sql: string;
}

const REQUIRED_COLUMNS: ColumnCheck[] = [
  { table: 'employees', column: 'clinicalSkills', sql: 'ALTER TABLE employees ADD COLUMN clinicalSkills TEXT NULL' },
  { table: 'employees', column: 'ptApplicable', sql: 'ALTER TABLE employees ADD COLUMN ptApplicable TINYINT(1) NOT NULL DEFAULT 1' },
  { table: 'employees', column: 'openingPaidLeavesUsed', sql: 'ALTER TABLE employees ADD COLUMN openingPaidLeavesUsed INT NOT NULL DEFAULT 0' },
  { table: 'employees', column: 'missingPunchPenalty', sql: 'ALTER TABLE employees ADD COLUMN missingPunchPenalty TINYINT(1) NOT NULL DEFAULT 1' },
  { table: 'employees', column: 'strictLateRule', sql: 'ALTER TABLE employees ADD COLUMN strictLateRule TINYINT(1) NOT NULL DEFAULT 1' },
  { table: 'employees', column: 'sandwichRule', sql: 'ALTER TABLE employees ADD COLUMN sandwichRule TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'employees', column: 'tdsEnabled', sql: 'ALTER TABLE employees ADD COLUMN tdsEnabled TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'employees', column: 'tdsPercentage', sql: 'ALTER TABLE employees ADD COLUMN tdsPercentage DECIMAL(5,2) NOT NULL DEFAULT 10.00' },
  { table: 'employees', column: 'tdsMode', sql: 'ALTER TABLE employees ADD COLUMN tdsMode VARCHAR(191) NOT NULL DEFAULT "PERCENTAGE"' },
  { table: 'employees', column: 'tdsAmount', sql: 'ALTER TABLE employees ADD COLUMN tdsAmount DECIMAL(12,2) NULL' },
  { table: 'employee_salary_structures', column: 'otOnlyAfterShiftEnd', sql: 'ALTER TABLE employee_salary_structures ADD COLUMN otOnlyAfterShiftEnd TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'users', column: 'permissions', sql: 'ALTER TABLE users ADD COLUMN permissions TEXT NULL' },
  { table: 'monthly_payroll', column: 'waiveLopDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveLopDeduction TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'waiveLatePenaltyDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveLatePenaltyDeduction TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'waiveSuddenLeaveDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveSuddenLeaveDeduction TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'waivePtDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waivePtDeduction TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'waiveMissingPunchDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveMissingPunchDeduction TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'ptDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN ptDeduction DECIMAL(12,2) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'shortHoursDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN shortHoursDeduction DECIMAL(12,2) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'waiveShortHoursDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveShortHoursDeduction TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'isShortHoursCustomized', sql: 'ALTER TABLE monthly_payroll ADD COLUMN isShortHoursCustomized TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'isHoldSalaryCustomized', sql: 'ALTER TABLE monthly_payroll ADD COLUMN isHoldSalaryCustomized TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'holdSalaryDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN holdSalaryDeduction DECIMAL(12,2) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'holdSalaryReleaseAmount', sql: 'ALTER TABLE monthly_payroll ADD COLUMN holdSalaryReleaseAmount DECIMAL(12,2) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'holdSalaryReleaseReason', sql: 'ALTER TABLE monthly_payroll ADD COLUMN holdSalaryReleaseReason TEXT NULL' },
  { table: 'monthly_payroll', column: 'isTdsCustomized', sql: 'ALTER TABLE monthly_payroll ADD COLUMN isTdsCustomized TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'tdsDeduction', sql: 'ALTER TABLE monthly_payroll ADD COLUMN tdsDeduction DECIMAL(12,2) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'isLopCustomized', sql: 'ALTER TABLE monthly_payroll ADD COLUMN isLopCustomized TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'manualLopDays', sql: 'ALTER TABLE monthly_payroll ADD COLUMN manualLopDays DECIMAL(5,2) NULL' },
  { table: 'monthly_payroll', column: 'manualLopAmount', sql: 'ALTER TABLE monthly_payroll ADD COLUMN manualLopAmount DECIMAL(12,2) NULL' },
  { table: 'monthly_payroll', column: 'additionalEarningAmount', sql: 'ALTER TABLE monthly_payroll ADD COLUMN additionalEarningAmount DECIMAL(12,2) NOT NULL DEFAULT 0' },
  { table: 'monthly_payroll', column: 'additionalEarningName', sql: 'ALTER TABLE monthly_payroll ADD COLUMN additionalEarningName TEXT NULL' },
  { table: 'monthly_payroll', column: 'waiveMissingPunchReason', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveMissingPunchReason TEXT NULL' },
  { table: 'monthly_payroll', column: 'waiveLatePenaltyReason', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveLatePenaltyReason TEXT NULL' },
  { table: 'monthly_payroll', column: 'waiveSuddenLeaveReason', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveSuddenLeaveReason TEXT NULL' },
  { table: 'monthly_payroll', column: 'waiveShortHoursReason', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveShortHoursReason TEXT NULL' },
  { table: 'monthly_payroll', column: 'waiveLopReason', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waiveLopReason TEXT NULL' },
  { table: 'monthly_payroll', column: 'waivePtReason', sql: 'ALTER TABLE monthly_payroll ADD COLUMN waivePtReason TEXT NULL' },
  { table: 'monthly_payroll', column: 'isPublishedToPortal', sql: 'ALTER TABLE monthly_payroll ADD COLUMN isPublishedToPortal TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'shift_overrides', column: 'deletedBy', sql: 'ALTER TABLE shift_overrides ADD COLUMN deletedBy VARCHAR(191) NULL' },
  { table: 'shift_overrides', column: 'deletedAt', sql: 'ALTER TABLE shift_overrides ADD COLUMN deletedAt DATETIME(3) NULL' },
  { table: 'salary_slips', column: 'emailSentAt', sql: 'ALTER TABLE salary_slips ADD COLUMN emailSentAt DATETIME(3) NULL' },
  { table: 'salary_slips', column: 'emailSentTo', sql: 'ALTER TABLE salary_slips ADD COLUMN emailSentTo VARCHAR(191) NULL' },
  { table: 'salary_slips', column: 'emailSendCount', sql: 'ALTER TABLE salary_slips ADD COLUMN emailSendCount INT NOT NULL DEFAULT 0' },
  { table: 'salary_slips', column: 'whatsappSentAt', sql: 'ALTER TABLE salary_slips ADD COLUMN whatsappSentAt DATETIME(3) NULL' },
  { table: 'salary_slips', column: 'whatsappSentTo', sql: 'ALTER TABLE salary_slips ADD COLUMN whatsappSentTo VARCHAR(191) NULL' },
  { table: 'salary_slips', column: 'whatsappSendCount', sql: 'ALTER TABLE salary_slips ADD COLUMN whatsappSendCount INT NOT NULL DEFAULT 0' },
  { table: 'leaves', column: 'isSuddenLeave', sql: 'ALTER TABLE leaves ADD COLUMN isSuddenLeave TINYINT(1) NOT NULL DEFAULT 0' },
];

export async function ensureDatabaseSchemaSynced(): Promise<void> {
  if (hasSynced) return;
  if (syncPromise) return syncPromise;

  syncPromise = (async () => {
    try {
      // 1 single batch query to check all columns at once (prevents 57 separate roundtrips and high DB CPU load)
      const existingCols: any[] = await prisma.$queryRawUnsafe(`
        SELECT TABLE_NAME, COLUMN_NAME
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
      `);
      const existingSet = new Set(
        (existingCols || []).map((r: any) => `${String(r.TABLE_NAME || r.table_name)}.${String(r.COLUMN_NAME || r.column_name)}`.toLowerCase())
      );

      for (const item of REQUIRED_COLUMNS) {
        const key = `${item.table}.${item.column}`.toLowerCase();
        if (!existingSet.has(key)) {
          try {
            console.log(`[AutoMigrate] Adding missing column ${item.table}.${item.column}...`);
            await prisma.$executeRawUnsafe(item.sql);
            console.log(`[AutoMigrate] Successfully added ${item.table}.${item.column}`);
            existingSet.add(key);
          } catch (colErr: any) {
            console.warn(`[AutoMigrate] Column check error on ${item.table}.${item.column}:`, colErr?.message || colErr);
          }
        }
      }

      // Backfill previously published October 2026 slips
      try {
        await prisma.$executeRawUnsafe(`
          UPDATE monthly_payroll
          SET isPublishedToPortal = 1
          WHERE month = 10 AND year = 2026 AND status = 'SALARY_SLIP_GENERATED' AND isPublishedToPortal = 0
        `);
      } catch {}

      // Check table employee_documents
      try {
        const tableCheck: any[] = await prisma.$queryRawUnsafe(`
          SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_documents'
        `);
        if (!tableCheck || tableCheck.length === 0) {
          console.log('[AutoMigrate] Creating table employee_documents...');
          await prisma.$executeRawUnsafe(`
            CREATE TABLE employee_documents (
              id VARCHAR(191) NOT NULL,
              employeeId VARCHAR(191) NOT NULL,
              docType VARCHAR(191) NOT NULL,
              label VARCHAR(191) NOT NULL,
              fileName VARCHAR(191) NOT NULL,
              filePath VARCHAR(191) NOT NULL,
              fileSize INT NOT NULL,
              mimeType VARCHAR(191) NOT NULL,
              uploadedBy VARCHAR(191) NULL,
              uploadedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
              notes TEXT NULL,
              PRIMARY KEY (id),
              INDEX employee_documents_employeeId_idx (employeeId),
              CONSTRAINT employee_documents_employeeId_fkey FOREIGN KEY (employeeId) REFERENCES employees(id) ON DELETE CASCADE ON UPDATE CASCADE
            ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
          `);
          console.log('[AutoMigrate] Created employee_documents table successfully');
        }
      } catch (tblErr) {
        console.warn('[AutoMigrate] Table check error on employee_documents:', tblErr);
      }

      hasSynced = true;
    } catch (err) {
      console.error('[AutoMigrate] Unexpected schema sync error:', err);
    } finally {
      syncPromise = null;
    }
  })();

  return syncPromise;
}

