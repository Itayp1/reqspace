declare const __BUILD_ID__: string;
declare const __APP_VERSION__: string;
/** CHANGELOG.md, parsed at build time (see vite.config.ts and utils/changelog.ts). */
declare const __CHANGELOG__: { version: string; date?: string; items: string[] }[];
