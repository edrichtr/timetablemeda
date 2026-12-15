'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
import { EmployeeShell } from '@/components/employee/employee-shell';
import { Skeleton } from '@/components/ui/skeleton';

const AdminShell = dynamic(
  () => import('@/components/admin/admin-shell').then(m => m.AdminShell),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto max-w-5xl p-6 space-y-4">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    ),
  },
);

export function RootApp() {
  const [isAdminView, setIsAdminView] = React.useState(false);

  React.useEffect(() => {
    const sync = () => {
      const params = new URLSearchParams(window.location.search);
      setIsAdminView(params.get('view') === 'admin');
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  return isAdminView ? <AdminShell /> : <EmployeeShell />;
}
