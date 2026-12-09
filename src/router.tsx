import React from 'react';
import type { RouteObject } from 'react-router-dom';
import { createBrowserRouter } from 'react-router-dom';

// The desktop app is organised around project files; the web build keeps
// ChartDB's original "last opened diagram" entry point.
const projectMode =
    typeof window !== 'undefined' && !!window.chartdbDesktop?.projects;

const routes: RouteObject[] = [
    ...(projectMode
        ? [
              {
                  path: '',
                  async lazy() {
                      const { ProjectsPage } =
                          await import('./pages/projects-page/projects-page');
                      return { element: <ProjectsPage /> };
                  },
              },
          ]
        : []),
    ...(projectMode
        ? ['diagrams/:diagramId']
        : ['', 'diagrams/:diagramId']
    ).map((path) => ({
        path,
        async lazy() {
            const { EditorPage } =
                await import('./pages/editor-page/editor-page');

            return {
                element: <EditorPage />,
            };
        },
    })),
    {
        path: 'examples',
        async lazy() {
            const { ExamplesPage } =
                await import('./pages/examples-page/examples-page');
            return {
                element: <ExamplesPage />,
            };
        },
    },
    {
        path: '*',
        async lazy() {
            const { NotFoundPage } =
                await import('./pages/not-found-page/not-found-page');
            return {
                element: <NotFoundPage />,
            };
        },
    },
];

export const router = createBrowserRouter(routes);
