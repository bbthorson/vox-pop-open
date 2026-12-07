/**
 * The `/developers` section's table of contents, and the API routes its guides
 * are written against.
 *
 * The guides themselves are `.astro` pages under `pages/developers/`, since
 * they are mostly code samples. This module holds what more than one page
 * needs: the nav order and the endpoint paths. `developers.test.ts` checks
 * every path in `API_ROUTES` against `openapi.public.json`, so a renamed route
 * fails a test here instead of leaving a guide that points at nothing.
 */

export interface DevelopersPage {
  /** Path segment under `/developers`; `''` is the index. */
  slug: string;
  title: string;
  /** One line for the contents listing and the meta description. */
  summary: string;
}

/** The guides, in reading order. */
export const developerGuides: DevelopersPage[] = [
  {
    slug: 'authentication',
    title: 'Authentication',
    summary: 'Make an API key, swap it for a 15-minute access token, and send the token on each request.',
  },
  {
    slug: 'export',
    title: 'Export reply audio',
    summary: 'Page through every reply to your prompts and download each one as an MP3.',
  },
  {
    slug: 'inbound-webhooks',
    title: 'Send audio into your inbox',
    summary: 'Push voice recordings from your own phone number, PBX, or scripts using an inbound webhook or the API.',
  },
  {
    slug: 'oembed',
    title: 'oEmbed',
    summary: 'Turn a prompt link into an embeddable recorder, the way blog and CMS unfurlers do.',
  },
  {
    slug: 'embed',
    title: 'Embed widget',
    summary: 'Put a prompt and its record button on your own site with two lines of HTML.',
  },
  {
    slug: 'versioning',
    title: 'Versioning',
    summary: 'What the version number means, what counts as a breaking change, and how removals are announced.',
  },
];

export const developerReference: DevelopersPage = {
  slug: 'reference',
  title: 'API reference',
  summary: 'Every public endpoint, its parameters, responses and errors.',
};

export const developersIntro = {
  title: 'Build on Vox Pop',
  subtitle:
    'The Vox Pop API lets a script download the voice replies to your prompts or push audio into your inbox. ' +
    'You can also put a prompt on any web page, with the embed widget or through oEmbed, ' +
    'and read a prompt the way the widget does.',
};

/**
 * The API routes the guides name. Each `[method, path]` must exist in the
 * public spec; see the module comment.
 */
export const API_ROUTES = {
  token: ['post', '/api/v1/auth/token'],
  exportReplies: ['get', '/api/v1/exports/replies'],
  media: ['get', '/api/v1/media/{token}'],
  uploadAudio: ['post', '/api/v1/audio/upload'],
  createReply: ['post', '/api/v1/replies'],
  ingestWebhook: ['post', '/api/v1/ingest/{id}'],
  // The embed widget's three calls. None takes a credential.
  getPrompt: ['get', '/api/v1/prompts/{postId}'],
  getPublicProfile: ['get', '/api/v1/users/{handle}'],
  uploadPending: ['post', '/api/v1/audio/upload-pending'],
} as const satisfies Record<string, readonly [string, string]>;

/** The full URL for a route in `API_ROUTES`, on the given API origin. */
export function apiUrl(apiBaseUrl: string, route: keyof typeof API_ROUTES): string {
  return `${apiBaseUrl}${API_ROUTES[route][1]}`;
}
