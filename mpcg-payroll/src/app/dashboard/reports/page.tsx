export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { prisma } from '@/lib/prisma';
import { getPayrollData } from '@/actions/payroll';
import { formatINR, getMonthName } from '@/lib/currency-utils';
import { BarChart3, Users, DollarSign, ArrowDownRight, Wallet, AlertTriangle } from 'lucide-react';
import ReportsControls from './ReportsControls';
import ReportsRegisterTable from './ReportsRegisterTable';

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams;
  const now = new Date();

  const explicitMonth = params.month ? parseInt(params.month, 10) : 0;
  const explicitYear = params.year ? parseInt(params.year, 10) : 0;
  const hasValidExplicit = explicitMonth >= 1 && explicitMonth <= 12 && explicitYear > 0;

  const fetchPeriodGroups = () =>
    prisma.monthlyPayroll.groupBy({
      by: ['year', 'month'],
      where: { employee: { status: 'ACTIVE' } },
      _count: { id: true },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });

  let month = explicitMonth;
  let year = explicitYear;
  let availablePeriodsRaw: Awaited<ReturnType<typeof fetchPeriodGroups>>;
  let payrollResult: Awaited<ReturnType<typeof getPayrollData>>;

  if (hasValidExplicit) {
    [availablePeriodsRaw, payrollResult] = await Promise.all([
      fetchPeriodGroups(),
      getPayrollData(month, year),
    ]);
  } else {
    availablePeriodsRaw = await fetchPeriodGroups();

    if (availablePeriodsRaw.length > 0) {
      month = availablePeriodsRaw[0].month;
      year = availablePeriodsRaw[0].year;
    } else {
      month = now.getMonth() + 1;
      year = now.getFullYear();
    }
    payrollResult = await getPayrollData(month, year);
  }

  const availablePeriods = availablePeriodsRaw.map((p) => ({
    year: p.year,
    month: p.month,
    count: p._count.id,
  }));

  const { payrolls, stats } = payrollResult;
  const plainPayrolls = JSON.parse(JSON.stringify(payrolls));
  const monthName = getMonthName(month);

  return (
    <div className="animate-fade-in">
      <div className="page-header" style={{ marginBottom: '1.25rem' }}>
        <div>
          <h1 className="page-title">Payroll Reports</h1>
          <p className="page-subtitle">
            {monthName} {year} · Comprehensive Salary Register &amp; Detailed Employee Breakdown
          </p>
        </div>
      </div>

      {/* Month Selection Bar & Excel Export Trigger */}
      <ReportsControls
        currentMonth={month}
        currentYear={year}
        availablePeriods={availablePeriods}
      />

      {/* Summary KPI Cards */}
      <div className="grid-5 stagger" style={{ marginBottom: '1.5rem' }}>
        <div className="stat-card animate-fade-in">
          <div className="stat-label">Processed Employees</div>
          <div className="stat-value">{stats.totalEmployees}</div>
        </div>
        <div className="stat-card animate-fade-in">
          <div className="stat-label">Gross Salary</div>
          <div className="stat-value" style={{ fontSize: '1.25rem', color: '#38bdf8' }}>
            {formatINR(stats.grossSalary)}
          </div>
        </div>
        <div className="stat-card animate-fade-in">
          <div className="stat-label">Total Deductions</div>
          <div className="stat-value" style={{ fontSize: '1.25rem', color: '#ef4444' }}>
            {formatINR(stats.totalDeductions)}
          </div>
        </div>
        <div className="stat-card animate-fade-in">
          <div className="stat-label">Net Salary Disbursed</div>
          <div className="stat-value" style={{ fontSize: '1.25rem', color: '#34d399', fontWeight: 800 }}>
            {formatINR(stats.netSalary)}
          </div>
        </div>
        <div className="stat-card animate-fade-in">
          <div className="stat-label">Total LOP Deductions</div>
          <div className="stat-value" style={{ fontSize: '1.25rem', color: '#f59e0b' }}>
            {formatINR(stats.totalLOP)}
          </div>
        </div>
      </div>

      {/* Detailed Salary Register Table with Search & Filtering */}
      <ReportsRegisterTable
        payrolls={plainPayrolls}
        monthName={monthName}
        year={year}
        month={month}
      />
    </div>
  );
}
