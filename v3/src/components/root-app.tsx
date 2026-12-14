'use client';

import * as React from 'react';
import { EmployeeShell } from '@/components/employee/employee-shell';
import { AdminShell } from '@/components/admin/admin-shell';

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
