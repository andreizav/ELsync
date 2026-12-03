import type { Routes } from '@angular/router';
import { DEV_ROUTES } from './dev/dev-tools';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    redirectTo: 'workflows',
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
    loadComponent: () =>
      import('./features/chat/chat-page.component').then((m) => m.ChatPageComponent),
  },
  {
    path: 'settings',
    loadComponent: () =>
      import('./features/settings/settings-page.component').then((m) => m.SettingsPageComponent),
  },
  ...DEV_ROUTES,
  {
    path: '**',
    redirectTo: 'workflows',
  },
];
