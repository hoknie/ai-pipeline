import { lazy } from 'react';

// Keep page imports behind the feature boundary while shell helpers stay synchronous.
export const NewTaskDialog = lazy(() => import('../NewTaskDialog.tsx'));
export const NewTaskPage = lazy(() => import('../NewTaskPage.tsx'));
export const QueuePage = lazy(() => import('../QueuePage.tsx'));
export const GlobalQueuePage = lazy(() => import('../global/GlobalQueuePage.tsx'));
export const AllQueuesPage = lazy(() => import('../overview/AllQueuesPage.tsx'));
