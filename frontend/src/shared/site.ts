/**
 * The static build for forkframe.app (vite build --mode site): no Forkframe server behind the pages.
 * Workflows run in the browser (src/local); steps that need server tools are marked and explained.
 */
export const SITE = import.meta.env.MODE === 'site';

/** Where people get the steps the site cannot run. */
export const LINKS = {
  computer: 'https://github.com/CYBEROUT-me/forkframe#run-it-with-docker',
  business: 'https://buy.forkframe.app/',
  source: 'https://github.com/CYBEROUT-me/forkframe',
};

/** Page addresses: on the site the home page is the front door; the server opens the editor at /. */
/** Forkframe Cloud: accounts, projects and the server steps of the site. Empty on a Forkframe server (same origin). */
export const CLOUD = SITE ? (import.meta.env.VITE_CLOUD_ORIGIN as string | undefined) || 'https://cloud.forkframe.app' : '';
/** A path on Forkframe Cloud (the site) or on this server. */
export const cloudUrl = (path: string) => CLOUD + path;
/** Calls to Cloud carry its sign-in cookie; same-origin calls do anyway. */
export const CREDENTIALS: RequestCredentials = SITE ? 'include' : 'same-origin';
export const PATHS = SITE ? { home: '/', editor: '/editor' } : { home: '/start', editor: '/' };
