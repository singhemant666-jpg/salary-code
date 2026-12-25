'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { signOut } from 'next-auth/react';
import {
  LayoutDashboard,
  Users,
  CalendarClock,
  Wallet,
  FileText,
  BarChart3,
  Settings,
  ClipboardList,
  LogOut,
  Calendar,
  ChevronDown,
  ChevronRight,
  Sun,
  Moon,
} from 'lucide-react';
import { useState, useEffect } from 'react';
import MpcgLogo from '@/components/brand/MpcgLogo';

interface NavItem {
  label: string;
  href: string;
  icon: React.ReactNode;
  permission?: string;
  children?: { label: string; href: string; permission?: string }[];
}

const navItems: NavItem[] = [
  {
    label: 'Dashboard',
    href: '/dashboard',
    icon: <LayoutDashboard size={18} />,
    permission: 'dashboard.view',
  },
  {
    label: 'Employees',
    href: '/dashboard/employees',
    icon: <Users size={18} />,
    permission: 'employees.view',
  },
  {
    label: 'Attendance',
    href: '/dashboard/attendance',
    icon: <CalendarClock size={18} />,
    permission: 'attendance.view',
    children: [
      { label: 'Daily View', href: '/dashboard/attendance', permission: 'attendance.view' },
      { label: 'Import Data', href: '/dashboard/attendance/import', permission: 'attendance.import' },
      { label: 'Leave Management', href: '/dashboard/attendance/leaves', permission: 'attendance.leaves' },
      { label: 'Shift Timing Overrides', href: '/dashboard/attendance/shifts', permission: 'attendance.shifts' },
      { label: 'Apply Leave (Portal)', href: '/apply-leave' },
      { label: 'Employee Portal', href: '/portal' },
    ],
  },
  {
    label: 'Payroll',
    href: '/dashboard/payroll',
    icon: <Wallet size={18} />,
    permission: 'payroll.view',
  },
  {
    label: 'Salary Slips',
    href: '/dashboard/salary-slips',
    icon: <FileText size={18} />,
    permission: 'salary_slips.view',
  },
  {
    label: 'Reports',
    href: '/dashboard/reports',
    icon: <BarChart3 size={18} />,
    permission: 'reports.view',
  },
  {
    label: 'Audit Log',
    href: '/dashboard/audit-log',
    icon: <ClipboardList size={18} />,
    permission: 'audit.view',
  },
  {
    label: 'Settings',
    href: '/dashboard/settings',
    icon: <Settings size={18} />,
    children: [
      { label: 'Payroll Settings', href: '/dashboard/settings', permission: 'settings.payroll' },
      { label: 'Salary Slip Template', href: '/dashboard/settings/salary-slip-layout', permission: 'settings.salary_slip_layout' },
      { label: 'Email & WhatsApp Alerts', href: '/dashboard/settings/whatsapp', permission: 'settings.notifications' },
      { label: 'Email / SMTP Settings', href: '/dashboard/settings/email', permission: 'settings.notifications' },
      { label: 'Holidays', href: '/dashboard/settings/holidays', permission: 'settings.holidays' },
      { label: 'Portal Notices & Warnings', href: '/dashboard/settings/notices', permission: 'settings.payroll' },
      { label: 'Users & Permissions', href: '/dashboard/settings/users', permission: 'users.manage' },
      { label: 'System Error Logs', href: '/dashboard/settings/error-logs', permission: 'users.manage' },
    ],
  },
];

export default function Sidebar({
  userName,
  userRole,
  permissions = [],
}: {
  userName: string;
  userRole: string;
  permissions?: string[];
}) {
  const pathname = usePathname();
  const router = useRouter();

  const handleNavClick = (e: React.MouseEvent, href: string) => {
    try {
      if (href === '/dashboard/employees') {
        const saved = sessionStorage.getItem('mpcg_last_employees_url');
        if (saved && saved.startsWith('/dashboard/employees?') && saved !== '/dashboard/employees') {
          e.preventDefault();
          router.push(saved);
        }
      } else if (href === '/dashboard/payroll') {
        const saved = sessionStorage.getItem('mpcg_last_payroll_url');
        if (saved && saved.startsWith('/dashboard/payroll?') && saved !== '/dashboard/payroll') {
          e.preventDefault();
          router.push(saved);
        }
      }
    } catch {}
  };

  const handleSubnavClick = (e: React.MouseEvent, href: string) => {
    try {
      if (href === '/dashboard/attendance') {
        const saved = sessionStorage.getItem('mpcg_last_attendance_url') || localStorage.getItem('mpcg_last_attendance_url');
        if (saved && saved.startsWith('/dashboard/attendance?') && saved !== '/dashboard/attendance') {
          e.preventDefault();
          router.push(saved);
        }
      }
    } catch {}
  };
  const [expandedItems, setExpandedItems] = useState<string[]>(['Attendance', 'Settings']);

  const canAccess = (perm?: string) => {
    if (!perm) return true;
    if (userRole === 'SUPER_ADMIN') return true;
    if (userRole === 'EMPLOYEE' && perm === 'dashboard.view') return true;
    return permissions.includes(perm) || permissions.includes('*');
  };

  const visibleNavItems = navItems
    .map(item => {
      if (userRole === 'SUPER_ADMIN') return item;

      // Filter children
      let visibleChildren = item.children;
      if (item.children) {
        visibleChildren = item.children.filter(child => canAccess(child.permission));
      }

      const hasItemPermission = canAccess(item.permission);

      if (item.children) {
        if (visibleChildren && visibleChildren.length > 0) {
          return { ...item, children: visibleChildren };
        }
        return null;
      }

      return hasItemPermission ? item : null;
    })
    .filter(Boolean) as NavItem[];

  const toggleExpand = (label: string) => {
    setExpandedItems(prev =>
      prev.includes(label) ? prev.filter(i => i !== label) : [...prev, label]
    );
  };

  const isActive = (href: string) => {
    if (href === '/dashboard') return pathname === '/dashboard';
    return pathname.startsWith(href);
  };

  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  useEffect(() => {
    const savedTheme = localStorage.getItem('mpcg_theme') as 'dark' | 'light' | null;
    if (savedTheme) {
      setTheme(savedTheme);
      document.documentElement.setAttribute('data-theme', savedTheme);
    }
  }, []);

  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    localStorage.setItem('mpcg_theme', nextTheme);
    document.documentElement.setAttribute('data-theme', nextTheme);
  };

  const initials = userName?.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() || 'A';

  return (
    <>
      <style>{`
        .sidebar-nav-item {
          display: flex;
          align-items: center;
          padding: 0.55rem 0.75rem;
          border-radius: 9px;
          font-size: 0.845rem;
          font-weight: 500;
          color: var(--text-secondary);
          cursor: pointer;
          transition: all 180ms cubic-bezier(0.4, 0, 0.2, 1);
          border: none;
          background: transparent;
          font-family: inherit;
          width: 100%;
          text-decoration: none;
          letter-spacing: -0.01em;
          position: relative;
        }
        .sidebar-nav-item:hover {
          background: var(--sidebar-hover-bg);
          color: var(--text-primary);
        }
        .sidebar-nav-item.active {
          background: linear-gradient(135deg, rgba(6, 182, 212, 0.15) 0%, rgba(8, 145, 178, 0.08) 100%);
          color: #22d3ee;
          font-weight: 600;
          box-shadow: inset 0 0 0 1px rgba(6, 182, 212, 0.18);
        }
        .sidebar-nav-item.active::before {
          content: '';
          position: absolute;
          left: 0;
          top: 20%;
          bottom: 20%;
          width: 3px;
          border-radius: 0 3px 3px 0;
          background: linear-gradient(180deg, #06b6d4, #0891b2);
          box-shadow: 0 0 8px rgba(6, 182, 212, 0.6);
        }
        .sidebar-subnav-item {
          display: flex;
          align-items: center;
          padding: 0.42rem 0.75rem;
          border-radius: 7px;
          font-size: 0.8rem;
          color: var(--text-tertiary);
          transition: all 150ms ease;
          text-decoration: none;
          letter-spacing: -0.01em;
          position: relative;
        }
        .sidebar-subnav-item::before {
          content: '';
          position: absolute;
          left: -12px;
          top: 50%;
          width: 6px;
          height: 1px;
          background: var(--text-tertiary);
          opacity: 0.4;
        }
        .sidebar-subnav-item:hover {
          color: var(--text-primary);
          background: var(--sidebar-hover-bg);
        }
        .sidebar-subnav-item.active {
          color: #06b6d4;
          background: rgba(6, 182, 212, 0.09);
          font-weight: 600;
        }
        .sidebar-subnav-item.active::before {
          background: #06b6d4;
          opacity: 1;
        }
        .sidebar-brand-link {
          transition: background 180ms ease, opacity 180ms ease;
        }
        .sidebar-brand-link:hover {
          background: rgba(6, 182, 212, 0.08) !important;
        }
        .sidebar-action-btn {
          padding: 0.45rem;
          border-radius: 8px;
          background: transparent;
          border: 1px solid transparent;
          color: var(--text-tertiary);
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: all 150ms ease;
        }
        .sidebar-action-btn:hover {
          color: var(--text-primary);
          background: rgba(255, 255, 255, 0.07);
          border-color: rgba(255, 255, 255, 0.1);
        }
        
        /* Light Theme Overrides */
        [data-theme="light"] .sidebar-nav-item {
          color: #334155;
          font-weight: 500;
        }
        [data-theme="light"] .sidebar-nav-item:hover {
          color: #0f172a;
          background: rgba(0, 0, 0, 0.04);
        }
        [data-theme="light"] .sidebar-nav-item.active {
          color: #0284c7;
          background: rgba(2, 132, 199, 0.08);
          font-weight: 700;
        }
        [data-theme="light"] .sidebar-subnav-item {
          color: #475569;
          font-weight: 500;
        }
        [data-theme="light"] .sidebar-subnav-item:hover {
          color: #0f172a;
          background: rgba(0, 0, 0, 0.04);
        }
        [data-theme="light"] .sidebar-subnav-item.active {
          color: #0284c7;
          background: rgba(2, 132, 199, 0.1);
          font-weight: 700;
        }
        [data-theme="light"] .sidebar-subnav-item::before {
          background: #94a3b8;
          opacity: 0.7;
        }
        [data-theme="light"] .sidebar-subnav-item.active::before {
          background: #0284c7;
          opacity: 1;
        }
        [data-theme="light"] .sidebar-user-role {
          color: #475569 !important;
          font-weight: 600 !important;
        }
        [data-theme="light"] .sidebar-action-btn {
          color: #475569;
        }
        [data-theme="light"] .sidebar-action-btn:hover {
          color: #0f172a;
          background: rgba(0, 0, 0, 0.06);
        }

        .sidebar-action-btn.danger:hover {
          color: #f87171;
          background: rgba(239, 68, 68, 0.1);
          border-color: rgba(239, 68, 68, 0.2);
        }
      `}</style>

      <aside
        style={{
          width: '264px',
          minWidth: '264px',
          height: '100vh',
          background: 'var(--sidebar-bg)',
          borderRight: '1px solid var(--sidebar-border)',
          display: 'flex',
          flexDirection: 'column',
          position: 'sticky',
          top: 0,
          boxShadow: '4px 0 24px rgba(0, 0, 0, 0.15)',
        }}
      >
        {/* Brand */}
        <Link
          href="/dashboard"
          className="sidebar-brand-link"
          style={{
            display: 'flex',
            alignItems: 'center',
            padding: '1.2rem 1.15rem',
            borderBottom: '1px solid var(--sidebar-border)',
            background: 'var(--sidebar-brand-bg)',
            textDecoration: 'none',
          }}
        >
          <MpcgLogo size={38} subtext="My Pain Clinic Global" />
        </Link>

        {/* Navigation */}
        <nav
          style={{
            flex: 1,
            padding: '0.875rem 0.75rem',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '1px',
          }}
        >
          {visibleNavItems.map((item, idx) => {
            const active = isActive(item.href);
            const expanded = expandedItems.includes(item.label);
            const hasChildren = item.children && item.children.length > 0;

            return (
              <div key={item.label}>
                {hasChildren ? (
                  <button
                    onClick={() => toggleExpand(item.label)}
                    className={`sidebar-nav-item${active ? ' active' : ''}`}
                    style={{ justifyContent: 'space-between' }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
                      <span
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          color: active ? '#22d3ee' : 'inherit',
                          transition: 'color 180ms ease',
                        }}
                      >
                        {item.icon}
                      </span>
                      {item.label}
                    </span>
                    <span
                      style={{
                        color: active ? '#22d3ee' : 'var(--text-tertiary)',
                        transition: 'transform 200ms ease',
                        transform: expanded ? 'rotate(0deg)' : 'rotate(-90deg)',
                        display: 'flex',
                      }}
                    >
                      <ChevronDown size={14} />
                    </span>
                  </button>
                ) : (
                  <Link
                    href={item.href}
                    onClick={(e) => handleNavClick(e, item.href)}
                    className={`sidebar-nav-item${active ? ' active' : ''}`}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
                      <span
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          color: active ? '#22d3ee' : 'inherit',
                          transition: 'color 180ms ease',
                        }}
                      >
                        {item.icon}
                      </span>
                      {item.label}
                    </span>
                  </Link>
                )}

                {/* Children */}
                {hasChildren && expanded && (
                  <div
                    style={{
                      paddingLeft: '2.55rem',
                      paddingTop: '3px',
                      paddingBottom: '4px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '1px',
                      borderLeft: '1px solid var(--sidebar-subnav-border)',
                      marginLeft: '1.4rem',
                      marginTop: '2px',
                    }}
                  >
                    {item.children!.map((child) => {
                      const childActive = pathname === child.href;
                      return (
                        <Link
                          key={child.href}
                          href={child.href}
                          onClick={(e) => handleSubnavClick(e, child.href)}
                          className={`sidebar-subnav-item${childActive ? ' active' : ''}`}
                        >
                          {child.label}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* User & Actions Footer */}
        <div
          style={{
            padding: '1rem 1rem',
            borderTop: '1px solid var(--sidebar-border)',
            background: 'var(--sidebar-footer-bg)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', minWidth: 0 }}>
            <div
              style={{
                width: '36px',
                height: '36px',
                minWidth: '36px',
                borderRadius: '10px',
                background: 'var(--sidebar-avatar-bg)',
                border: '1px solid rgba(6, 182, 212, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#38bdf8',
                fontSize: '0.78rem',
                fontWeight: 700,
                letterSpacing: '0.04em',
                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.25)',
                position: 'relative',
              }}
            >
              {initials}
              <span
                style={{
                  position: 'absolute',
                  bottom: '-1px',
                  right: '-1px',
                  width: '9px',
                  height: '9px',
                  borderRadius: '50%',
                  background: '#22c55e',
                  border: '2px solid #07101e',
                  boxShadow: '0 0 6px rgba(34, 197, 94, 0.8)',
                }}
              />
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: '0.8125rem',
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  maxWidth: '120px',
                }}
              >
                {userName}
              </div>
              <div
                className="sidebar-user-role"
                style={{
                  fontSize: '0.6875rem',
                  color: 'var(--text-tertiary)',
                  textTransform: 'capitalize',
                  fontWeight: 500,
                }}
              >
                {userName.trim().toLowerCase() === userRole.replace(/_/g, ' ').trim().toLowerCase()
                  ? 'Administrator'
                  : userRole.replace(/_/g, ' ').toLowerCase()}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.25rem' }}>
            <button
              onClick={toggleTheme}
              className="sidebar-action-btn"
              title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Theme`}
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button
              onClick={() => signOut({ callbackUrl: '/login' })}
              className="sidebar-action-btn danger"
              title="Sign Out"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
