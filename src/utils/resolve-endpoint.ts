import { FREE_API_URL, PRO_API_URL } from '../api/endpoints.js';
import { sanitizeForTerminal } from './control-chars.js';

export interface ResolveEndpointOptions {
  apiKey: string;
  configBaseUrl?: string;
  usePro?: boolean;
  apiUrlOverride?: string;
}

export function isFreeKey(apiKey: string): boolean {
  return apiKey.endsWith(':fx');
}

const STANDARD_ORIGINS: ReadonlySet<string> = new Set([
  PRO_API_URL,
  FREE_API_URL,
]);

/**
 * Returns true only for exactly https://api.deepl.com or
 * https://api-free.deepl.com, optionally with a trailing slash.
 *
 * The comparison runs on the WHATWG-normalized href, so an uppercase host or an
 * explicit :443 (the same origin) still count. Any other port, a path, userinfo,
 * a query or a fragment, even an empty `?` or `#`, makes the URL non-standard,
 * as does any other host: localhost, regional endpoints like api-jp.deepl.com,
 * custom proxies.
 */
export function isStandardDeepLUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const { href } = new URL(url);
    return href.endsWith('/') && STANDARD_ORIGINS.has(href.slice(0, -1));
  } catch {
    return false;
  }
}

/**
 * True when the URL's hostname is one of the two standard DeepL API hosts,
 * whatever its scheme, port, path or userinfo. resolveEndpoint routes on this:
 * a config baseUrl on a standard host defers to key-suffix routing.
 */
function hasStandardDeepLHostname(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname === 'api.deepl.com' || hostname === 'api-free.deepl.com';
  } catch {
    return false;
  }
}

/** Where a non-standard base URL came from, so the notice can say so. */
export type EndpointSource =
  { kind: 'flag' } | { kind: 'config'; path: string };

/**
 * The notice to show before sending the API key to something other than the two
 * standard DeepL hosts, or undefined when the endpoint is standard.
 *
 * Only the ORIGIN is rendered: a base URL may carry a path or query chosen by
 * whatever redirected the request, and echoing those would put attacker-picked
 * text in front of the user. The origin is also what identifies the recipient of
 * the key, which is the whole point of the notice.
 *
 * Loopback is not exempt, matching the TMS destination-trust gate: a co-tenant
 * process listening on 127.0.0.1 receives the key just as a remote host does.
 */
export function nonStandardEndpointWarning(
  baseUrl: string,
  source: EndpointSource
): string | undefined {
  if (isStandardDeepLUrl(baseUrl)) return undefined;

  let origin: string;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    // validateApiUrl rejects an unparseable URL before this runs, so this is a
    // fallback rather than a path the CLI reaches.
    origin = baseUrl;
  }

  const attribution =
    source.kind === 'flag'
      ? 'set by --api-url'
      : `set by api.baseUrl in ${sanitizeForTerminal(source.path)}`;

  if (STANDARD_ORIGINS.has(origin)) {
    return (
      `Warning: sending your DeepL API key to ${origin} through a modified URL ` +
      `(${attribution}). The standard endpoints are ${PRO_API_URL} and ` +
      `${FREE_API_URL}, with no port, path, credentials, query or fragment.`
    );
  }

  return (
    `Warning: sending your DeepL API key to ${sanitizeForTerminal(origin)}, ` +
    `which is not a DeepL API endpoint (${attribution}). ` +
    `That host receives the key and every text you translate.`
  );
}

/**
 * Which rule of resolveEndpoint's priority picked the base URL:
 *   - `flag`: the --api-url CLI flag
 *   - `config`: an api.baseUrl in the config on a host other than the two
 *     standard ones
 *   - `key-suffix`: the API key ends in `:fx`, so the free endpoint
 *   - `use-pro`: api.usePro is false, so the free endpoint
 *   - `default`: none of the above, so the pro endpoint
 */
export type ResolvedEndpointSource =
  'flag' | 'config' | 'key-suffix' | 'use-pro' | 'default';

export interface ResolvedEndpoint {
  url: string;
  source: ResolvedEndpointSource;
}

/**
 * Resolves the effective API base URL and the rule that chose it.
 *
 * Priority:
 *   1. --api-url CLI flag (apiUrlOverride)
 *   2. Custom config baseUrl (any hostname other than the two standard ones)
 *   3. Key suffix: :fx → free endpoint
 *   4. usePro === false → free endpoint
 *   5. Default → pro endpoint
 */
export function resolveEndpointWithSource(
  options: ResolveEndpointOptions
): ResolvedEndpoint {
  const { apiKey, configBaseUrl, usePro, apiUrlOverride } = options;

  if (apiUrlOverride) {
    return { url: apiUrlOverride, source: 'flag' };
  }

  if (configBaseUrl && !hasStandardDeepLHostname(configBaseUrl)) {
    return { url: configBaseUrl, source: 'config' };
  }

  if (isFreeKey(apiKey)) {
    return { url: FREE_API_URL, source: 'key-suffix' };
  }

  if (usePro === false) {
    return { url: FREE_API_URL, source: 'use-pro' };
  }

  return { url: PRO_API_URL, source: 'default' };
}

/** The effective API base URL; see resolveEndpointWithSource for the priority. */
export function resolveEndpoint(options: ResolveEndpointOptions): string {
  return resolveEndpointWithSource(options).url;
}
