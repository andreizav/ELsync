import type { Routes } from '@angular/router';
import { DEV_ROUTES } from './dev/dev-tools';

export const routes: Routes = [
  {
    // V3-11a: главный экран — «Обзор»; чат и пульт — в «телефоне» справа (общий контекст).
    path: '',
    pathMatch: 'full',
    loadComponent: () =>
      import('./features/overview/overview-page.component').then((m) => m.OverviewPageComponent),
  },
  {
    path: 'workflows',
    loadComponent: () =>
      import('./features/workflows/workflow-workspace.component').then(
        (m) => m.WorkflowWorkspaceComponent,
      ),
  },
  {
    path: 'workflows/:id',
    loadComponent: () =>
      import('./features/workflows/workflow-workspace.component').then(
        (m) => m.WorkflowWorkspaceComponent,
      ),
  },
  {
    path: 'routines',
    pathMatch: 'full',
    redirectTo: 'workflows',
  },
  {
    path: 'routines/:id',
    redirectTo: 'workflows/:id',
  },
  {
    path: 'jobs/:id',
    loadComponent: () =>
      import('./features/agent-job/agent-job-page.component').then((m) => m.AgentJobPageComponent),
  },
  {
    path: 'alerts',
    loadComponent: () =>
      import('./features/alerts/alerts-page.component').then((m) => m.AlertsPageComponent),
  },
  {
    path: 'devices',
    loadComponent: () =>
      import('./features/devices/devices-page.component').then((m) => m.DevicesPageComponent),
  },
  {
    path: 'chat',
    pathMatch: 'full',
    redirectTo: '',
  },
  {
    path: 'archive',
    loadComponent: () =>
      import('./features/archive/archive-page.component').then((m) => m.ArchivePageComponent),
  },
  {
    path: 'publications',
    loadComponent: () =>
      import('./features/publications/publications-page.component').then(
        (m) => m.PublicationsPageComponent,
      ),
  },
  {
    path: 'settings',
    loadComponent: () =>
      import('./features/settings/settings-page.component').then((m) => m.SettingsPageComponent),
  },
  ...DEV_ROUTES,
  {
    path: '**',
    redirectTo: '',
  },
];
