export const APP_NAME = 'DBDraft';
export const APP_NAME_CN = '库稿';
export const APP_TITLE = `${APP_NAME} ${APP_NAME_CN}`;
export const APP_VERSION =
    typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';

export const PROJECT_EXT = 'dbm';
/** Project files created by ChartDB-based builds before the rename */
export const LEGACY_PROJECT_EXT = 'chartdb';

/** Fill in after the repository is published; empty hides the source link. */
export const SOURCE_URL = '';

export const UPSTREAM = {
    name: 'ChartDB',
    version: '1.21.0',
    url: 'https://github.com/chartdb/chartdb',
    copyright: 'Copyright (C) ChartDB contributors',
};

export const LICENSE_NAME = 'GNU Affero General Public License v3.0';
export const LICENSE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';
