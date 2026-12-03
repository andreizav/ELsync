import type { Route } from '@angular/router';

/** Dev-only маршрут галереи компонентов `/lab` (отдельный lazy-chunk). */
export const LAB_ROUTE: Route = {
  path: 'lab',
  loadComponent: () => import('../lab/lab-page.component').then((m) => m.LabPageComponent),
};
