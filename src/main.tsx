// Polyfills must be imported first for Safari compatibility
import './polyfills';

import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import './palettes.css';
import './globals.css';
import { applyStoredPalette } from './lib/palette';

applyStoredPalette();
import { App } from './app';
import './i18n/i18n';
import { migrateLegacyConnectionSecrets } from './lib/desktop/connection-profiles';

migrateLegacyConnectionSecrets().catch(() => undefined);

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>
);
