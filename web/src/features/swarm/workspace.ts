import { lazy } from 'react';

// Navigation and memory are used by the shell before the workspace is opened.
export const SwarmWorkspace = lazy(() =>
  import('./SwarmWorkspace.tsx').then((module) => ({ default: module.SwarmWorkspace })),
);
