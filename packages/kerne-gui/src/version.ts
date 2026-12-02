// The viewer's version, as vite.config.ts defines it: the repository's (its package.json's), and in a build the
// commit (0.1.0-4f89790).

declare const __KERNE_VERSION__: string | undefined;

/** The version, or '' where nothing defines it (under Node, in tests). */
export const VERSION = typeof __KERNE_VERSION__ === 'string' ? __KERNE_VERSION__ : '';
