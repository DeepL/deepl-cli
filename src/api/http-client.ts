import axios, { AxiosInstance, AxiosError } from 'axios';
import * as http from 'http';
import * as https from 'https';
import { Language } from '../types/index.js';
import {
  AuthError,
  RateLimitError,
  QuotaError,
  NetworkError,
  ConfigError,
  DeepLCLIError,
  ValidationError,
  WrongEndpointError,
} from '../utils/errors.js';
import { isStandardDeepLUrl } from '../utils/resolve-endpoint.js';
import { Logger } from '../utils/logger.js';
import { errorMessage } from '../utils/error-message.js';
import { sanitizeForTerminal } from '../utils/control-chars.js';
import { sanitizeUrl } from '../utils/sanitize-url.js';
import { VERSION } from '../version.js';
import { FREE_API_URL, PRO_API_URL } from './endpoints.js';

export { FREE_API_URL, PRO_API_URL };

export const USER_AGENT = `deepl-cli/${VERSION} node/${process.versions.node}`;

export interface ProxyConfig {
  protocol?: 'http' | 'https';
  host: string;
  port: number;
  auth?: {
    username: string;
    password: string;
  };
}

export interface DeepLClientOptions {
  usePro?: boolean;
  timeout?: number;
  maxRetries?: number;
  /** Wall-clock budget for all attempts of one request, excluding backoff
   *  sleeps. Defaults to `timeout * 2`. */
  totalTimeout?: number;
  baseUrl?: string;
  proxy?: ProxyConfig;
}

export { sanitizeUrl };

/**
 * The base URL a client built from these options will actually send to.
 *
 * Exported so that anything which must reflect the endpoint — notably the
 * translation and write cache keys, since two endpoints return different text
 * for the same request — derives it from the same expression the transport
 * uses, rather than a copy that can drift out of step with it.
 */
export function resolveClientBaseUrl(options: DeepLClientOptions): string {
  return options.baseUrl ?? (options.usePro ? PRO_API_URL : FREE_API_URL);
}

const DEFAULT_TIMEOUT = 30000;
const DEFAULT_MAX_RETRIES = 3;
const MAX_SOCKETS = 10;
const MAX_FREE_SOCKETS = 10;
const KEEP_ALIVE_MSECS = 1000;
const RETRY_INITIAL_DELAY_MS = 1000;
const RETRY_MAX_DELAY_MS = 10000;
const RETRY_AFTER_MAX_SECONDS = 60;
const TOTAL_TIMEOUT_FACTOR = 2;

/**
 * Methods a failed attempt may be replayed on. A POST is excluded because a
 * client-side abort (timeout, mid-flight reset) says nothing about whether
 * the server already accepted — and billed — the request; replaying it
 * duplicates the work (a second translation, a second uploaded document, a
 * second API key whose secret is only returned once).
 */
const IDEMPOTENT_METHODS = new Set([
  'GET',
  'HEAD',
  'PUT',
  'DELETE',
  'OPTIONS',
  'TRACE',
]);

/** Transport errors that prove the request never reached the server, so even
 *  a non-idempotent request is safe to replay. */
const UNSENT_REQUEST_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

/** Axios codes for a request the client itself gave up on. */
const CLIENT_ABORT_CODES = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ERR_CANCELED',
]);

/**
 * Ceiling on a buffered response body. Every DeepL endpoint except the
 * document result returns JSON small enough to fit many times over; the cap
 * exists so a hostile or malfunctioning endpoint cannot stream bytes into this
 * process until it dies.
 */
export const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

/**
 * Ceiling on a whole-file transfer. DeepL accepts documents up to 30MB and a
 * translated result may exceed its source — notably when `output_format`
 * converts between types — so the file paths need headroom the JSON paths do
 * not. Applied as the request-body cap for every client and, per request, as
 * the response cap for the document download.
 */
export const MAX_TRANSFER_BYTES = 128 * 1024 * 1024;

/** Per-request overrides for the retry policy, timeouts and transfer caps. */
export interface RequestPolicy {
  maxRetries?: number;
  timeout?: number;
  maxContentLength?: number;
}

/**
 * Whether axios refused a response for exceeding `maxContentLength`. The
 * verdict is deterministic — the same endpoint returns the same oversized body
 * — so a replay only re-downloads bytes that will be discarded again.
 */
function isResponseTooLarge(error: AxiosError): boolean {
  return (
    error.code === 'ERR_BAD_RESPONSE' &&
    !error.response &&
    /^maxContentLength size of \d+ exceeded$/.test(error.message ?? '')
  );
}

/**
 * Compute a retry delay for attempt `n` with full jitter: a uniform
 * random value in `[0, min(INIT * 2^n, MAX)]`. Full jitter is the AWS-
 * recommended variant for retry-storm dampening: it removes the fixed
 * lower bound of "equal jitter" entirely, so concurrent clients that
 * all 429 simultaneously see maximum decorrelation on the next attempt.
 */
export function computeBackoffWithJitter(attempt: number): number {
  const cap = Math.min(
    RETRY_INITIAL_DELAY_MS * 2 ** attempt,
    RETRY_MAX_DELAY_MS
  );
  return Math.floor(Math.random() * cap);
}

/** Prefixes a transport failure without stuttering when the underlying
 *  message already carries the label. */
function prefixNetwork(detail: string, label: string): string {
  return /^network (error|timeout)\b/i.test(detail)
    ? detail
    : `${label}: ${detail}`;
}

export class HttpClient {
  protected client: AxiosInstance;
  protected maxRetries: number;
  protected requestTimeout: number;
  protected totalTimeout: number;
  protected _lastTraceId?: string;
  /** Origin of `baseURL`, so a verbose request line says where it went. */
  private readonly baseOrigin: string;

  /**
   * Standard NO_PROXY matching: `*` bypasses everything, a leading dot or `*.`
   * matches subdomains, and an entry may carry a port.
   */
  private static isProxyBypassed(targetUrl: string): boolean {
    const noProxy = process.env['NO_PROXY'] ?? process.env['no_proxy'];
    if (!noProxy) return false;

    let target: URL;
    try {
      target = new URL(targetUrl);
    } catch {
      return false;
    }

    const host = target.hostname.toLowerCase();
    const port = target.port || (target.protocol === 'https:' ? '443' : '80');

    return noProxy
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0)
      .some((entry) => {
        if (entry === '*') return true;

        const [entryHost, entryPort] = entry.split(':');
        if (entryPort !== undefined && entryPort !== port) return false;

        const pattern = (entryHost ?? '').replace(/^\*\./, '.');
        if (pattern.startsWith('.')) {
          return host === pattern.slice(1) || host.endsWith(pattern);
        }
        return host === pattern;
      });
  }

  private static parseProxyFromEnv(
    targetUrl?: string
  ): ProxyConfig | undefined {
    if (targetUrl !== undefined && HttpClient.isProxyBypassed(targetUrl)) {
      return undefined;
    }

    const httpProxy = process.env['HTTP_PROXY'] ?? process.env['http_proxy'];
    const httpsProxy = process.env['HTTPS_PROXY'] ?? process.env['https_proxy'];
    const proxyUrl = httpsProxy ?? httpProxy;

    if (!proxyUrl) return undefined;

    try {
      const url = new URL(proxyUrl);
      const config: ProxyConfig = {
        protocol: url.protocol.replace(':', '') as 'http' | 'https',
        host: url.hostname,
        port: parseInt(
          url.port || (url.protocol === 'https:' ? '443' : '80'),
          10
        ),
      };

      if (url.username && url.password) {
        config.auth = {
          username: url.username,
          password: url.password,
        };
      }

      return config;
    } catch (error) {
      throw new ConfigError(
        `Invalid proxy URL "${sanitizeUrl(proxyUrl)}": ${errorMessage(error)}`
      );
    }
  }

  static validateConfig(
    apiKey: string,
    options: DeepLClientOptions = {}
  ): void {
    if (!apiKey || apiKey.trim() === '') {
      throw new AuthError('API key is required');
    }

    if (!options.proxy) {
      HttpClient.parseProxyFromEnv();
    }
  }

  constructor(apiKey: string, options: DeepLClientOptions = {}) {
    if (!apiKey || apiKey.trim() === '') {
      throw new AuthError('API key is required');
    }

    // The key is attached to every request below, so this is the one place that
    // sees whichever key won precedence — including a config-file key, which
    // the redactor cannot discover from the environment.
    Logger.registerSecret(apiKey);

    const baseURL = resolveClientBaseUrl(options);
    this.baseOrigin = (() => {
      try {
        return new URL(baseURL).origin;
      } catch {
        return baseURL;
      }
    })();

    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.requestTimeout = options.timeout ?? DEFAULT_TIMEOUT;
    this.totalTimeout =
      options.totalTimeout ?? this.requestTimeout * TOTAL_TIMEOUT_FACTOR;

    const axiosConfig: Record<string, unknown> = {
      baseURL,
      timeout: options.timeout ?? DEFAULT_TIMEOUT,
      // Axios defaults both of these to -1, meaning unbounded, so a server that
      // streams without end is buffered until the process dies. The response
      // cap is deliberately the tighter of the two; the document download
      // raises it per request.
      maxContentLength: MAX_RESPONSE_BYTES,
      maxBodyLength: MAX_TRANSFER_BYTES,
      headers: {
        Authorization: `DeepL-Auth-Key ${apiKey}`,
        'User-Agent': USER_AGENT,
      },
      httpAgent: new http.Agent({
        keepAlive: true,
        keepAliveMsecs: KEEP_ALIVE_MSECS,
        maxSockets: MAX_SOCKETS,
        maxFreeSockets: MAX_FREE_SOCKETS,
        timeout: options.timeout ?? DEFAULT_TIMEOUT,
      }),
      httpsAgent: new https.Agent({
        keepAlive: true,
        keepAliveMsecs: KEEP_ALIVE_MSECS,
        maxSockets: MAX_SOCKETS,
        maxFreeSockets: MAX_FREE_SOCKETS,
        timeout: options.timeout ?? DEFAULT_TIMEOUT,
      }),
    };

    const proxyConfig = options.proxy ?? HttpClient.parseProxyFromEnv(baseURL);

    if (proxyConfig) {
      // SECURITY: axios tunnels via CONNECT so TLS is nominally end-to-end,
      // but a plain-http proxy in front of an https: endpoint is a MITM
      // footgun — a compromised one that terminates TLS sees every DeepL call,
      // Authorization header included. Warn rather than refuse: users with
      // legitimate corporate http-only proxies need the escape hatch.
      if (proxyConfig.protocol === 'http' && baseURL.startsWith('https:')) {
        Logger.warn(
          `Warning: routing HTTPS traffic to ${baseURL} via HTTP proxy ${proxyConfig.host}:${proxyConfig.port}. ` +
            `TLS is tunneled end-to-end via CONNECT, but a malicious proxy that terminates TLS would see the Authorization header. ` +
            `Set HTTPS_PROXY to an https:// URL if possible, or unset it if the proxy isn't required.`
        );
      }
      axiosConfig['proxy'] = {
        protocol: proxyConfig.protocol,
        host: proxyConfig.host,
        port: proxyConfig.port,
        ...(proxyConfig.auth && { auth: proxyConfig.auth }),
      };
    }

    this.client = axios.create(axiosConfig);
  }

  destroy(): void {
    const httpAgent = this.client.defaults?.httpAgent as http.Agent | undefined;
    const httpsAgent = this.client.defaults?.httpsAgent as
      https.Agent | undefined;
    httpAgent?.destroy();
    httpsAgent?.destroy();
  }

  get lastTraceId(): string | undefined {
    return this._lastTraceId;
  }

  protected async makeRequest<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    data?: Record<string, unknown>
  ): Promise<T> {
    const buildConfig = (): Record<string, unknown> => {
      if (method === 'GET') {
        return { params: data };
      } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
        const formData = new URLSearchParams();
        if (data) {
          for (const [key, value] of Object.entries(data)) {
            if (Array.isArray(value)) {
              value.forEach((v) => formData.append(key, String(v)));
            } else {
              formData.append(key, String(value));
            }
          }
        }
        return {
          data: formData.toString(),
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        };
      }
      return {};
    };

    return this.executeWithRetry<T>(method, path, buildConfig);
  }

  protected async makeJsonRequest<T, D = Record<string, unknown>>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    data?: D,
    params?: Record<string, string | number | boolean>
  ): Promise<T> {
    const buildConfig = (): Record<string, unknown> => {
      const config: Record<string, unknown> = {};

      if (params) {
        config['params'] = params;
      }

      if (method === 'GET') {
        if (data) {
          config['params'] = {
            ...(params as Record<string, unknown>),
            ...(data as Record<string, unknown>),
          };
        }
      } else if (data !== undefined) {
        config['data'] = data;
        config['headers'] = {
          'Content-Type': 'application/json',
        };
      }

      return config;
    };

    return this.executeWithRetry<T>(method, path, buildConfig);
  }

  protected async makeRawRequest<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    buildConfig: () => Record<string, unknown>,
    policy?: RequestPolicy
  ): Promise<T> {
    return this.executeWithRetry<T>(method, path, buildConfig, policy);
  }

  protected async executeWithRetry<T>(
    method: string,
    path: string,
    buildConfig: () => Record<string, unknown>,
    policy?: RequestPolicy
  ): Promise<T> {
    const maxRetries = policy?.maxRetries ?? this.maxRetries;
    const requestTimeout = policy?.timeout ?? this.requestTimeout;
    // The budget covers time spent inside attempts only; backoff and
    // Retry-After sleeps are excluded, so an honest rate-limit wait is not
    // charged against the deadline.
    let remainingBudget = Math.max(this.totalTimeout, requestTimeout);
    let lastError: Error | undefined;
    let traceId: string | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const attemptTimeout = Math.min(requestTimeout, remainingBudget);
      // The axios `timeout` reaches the socket as an inactivity timeout, so a
      // response body that trickles indefinitely resets it on every chunk and
      // it never fires. This deadline is wall-clock and cannot be reset by the
      // peer.
      const controller = new AbortController();
      let deadlineExpired = false;
      const deadline =
        attemptTimeout > 0
          ? setTimeout(() => {
              deadlineExpired = true;
              controller.abort();
            }, attemptTimeout)
          : undefined;
      const requestStart = Date.now();
      try {
        const config = buildConfig();

        const response = await this.client.request<T>({
          method,
          url: path,
          ...config,
          timeout: attemptTimeout,
          signal: controller.signal,
          ...(policy?.maxContentLength !== undefined && {
            maxContentLength: policy.maxContentLength,
          }),
        });
        const requestElapsed = Date.now() - requestStart;
        Logger.verbose(
          `[verbose] HTTP ${method} ${this.baseOrigin}${path} completed in ${requestElapsed}ms (status ${response.status})`
        );

        const responseTraceId = response.headers?.['x-trace-id'] as
          string | undefined;
        if (responseTraceId) {
          this._lastTraceId = responseTraceId;
        }

        return response.data;
      } catch (error) {
        // An abort the deadline caused surfaces as a CanceledError that still
        // carries the 200 response, which classification would report as an
        // "API error". Restate it as the socket timeout it stands in for so
        // every downstream decision — replay eligibility, classification,
        // message — matches what a non-trickling timeout produces.
        const failure = deadlineExpired
          ? new AxiosError(
              `timeout of ${attemptTimeout}ms exceeded`,
              AxiosError.ETIMEDOUT
            )
          : error;
        remainingBudget -= Date.now() - requestStart;
        lastError = failure as Error;

        if (this.isAxiosError(failure)) {
          const responseTraceId = failure.response?.headers?.['x-trace-id'] as
            string | undefined;
          if (responseTraceId) {
            traceId = responseTraceId;
            this._lastTraceId = responseTraceId;
          }

          const status = failure.response?.status;
          if (status === 429 && attempt < maxRetries) {
            const retryAfterDelay = this.parseRetryAfter(
              failure.response?.headers?.['retry-after'] as string | undefined
            );
            // Respect Retry-After verbatim when present; otherwise use
            // backoff with full jitter. Jitter prevents concurrent sync
            // buckets that all 429 at the same moment from forming a
            // thundering herd on the next attempt.
            const delay = retryAfterDelay ?? computeBackoffWithJitter(attempt);
            Logger.verbose(
              `[verbose] HTTP ${method} ${path} retry ${attempt + 1}/${maxRetries} in ${delay}ms (status 429${retryAfterDelay !== null && retryAfterDelay !== undefined ? ', Retry-After' : ', jitter backoff'})`
            );
            await this.sleep(delay);
            continue;
          }
          if (status && status >= 400 && status < 500) {
            throw this.handleError(failure, undefined, traceId);
          }
        }

        if (
          attempt < maxRetries &&
          remainingBudget > 0 &&
          this.isReplayable(method, failure)
        ) {
          const delay = computeBackoffWithJitter(attempt);
          const status = this.isAxiosError(failure)
            ? failure.response?.status
            : undefined;
          Logger.verbose(
            `[verbose] HTTP ${method} ${path} retry ${attempt + 1}/${maxRetries} in ${delay}ms (${status ? `status ${status}` : 'network error'}, jitter backoff)`
          );
          await this.sleep(delay);
          continue;
        }

        break;
      } finally {
        clearTimeout(deadline);
      }
    }

    throw lastError
      ? this.handleError(lastError, undefined, traceId)
      : new NetworkError('Request failed after retries');
  }

  /**
   * Whether a failed attempt may be sent again. 4xx responses never reach
   * here (they throw immediately) and 429 is handled above, so the cases
   * left are 5xx responses and transport failures.
   */
  private isReplayable(method: string, error: unknown): boolean {
    if (!this.isAxiosError(error)) {
      return false;
    }
    if (isResponseTooLarge(error)) {
      return false;
    }
    if (!error.response && error.code && UNSENT_REQUEST_CODES.has(error.code)) {
      return true;
    }
    return IDEMPOTENT_METHODS.has(method.toUpperCase());
  }

  /**
   * The API answers a bad key with 403 and one of several bodies ("Forbidden.",
   * "Authentication failed, provided API key is invalid.", or none at all, as on
   * /v2/admin/*). A 403 whose body says "Wrong endpoint" means the key is valid
   * but belongs to the other plan's host. Any other JSON message is shown as-is;
   * a body without one (a proxy's HTML page, say) is reported as a bad key.
   *
   * The host the API names is repeated only when it is a standard DeepL host:
   * the response may come from whatever server --api-url points at, and a
   * suggestion must not tell the user to send their key somewhere else.
   */
  private forbiddenError(message: string, traceIdSuffix: string): AuthError {
    const text = message.trim();
    const endpointHelp =
      'Check --api-url, api.baseUrl in the config and --use-pro; run: deepl config get --resolved-endpoint (with the same --api-url, if you passed one) to see which one chose this endpoint.';

    if (/^wrong endpoint\b/i.test(text)) {
      const named = /\bUse (https?:\/\/\S+?)\.?(?:\s|$)/i.exec(text)?.[1];
      const target =
        named && isStandardDeepLUrl(named) ? new URL(named).origin : undefined;
      return new WrongEndpointError(
        `Wrong endpoint: this API key is not valid on ${this.baseOrigin}${traceIdSuffix}`,
        target ? `This key belongs to ${target}. ${endpointHelp}` : endpointHelp
      );
    }

    const withoutDocsPointer = text.replace(
      /\s*You can find more info in our docs:\s*\S+$/i,
      ''
    );
    if (
      withoutDocsPointer === '' ||
      /^(forbidden|authentication failed|authorization failed)[.!]?$/i.test(
        withoutDocsPointer
      ) ||
      /\binvalid\b.*\bkey\b|\bkey\b.*\binvalid\b/i.test(withoutDocsPointer)
    ) {
      return new AuthError(
        `Authentication failed: Invalid API key${traceIdSuffix}`
      );
    }

    return new AuthError(`Access denied: ${text}${traceIdSuffix}`);
  }

  protected handleError(
    error: unknown,
    context?: string,
    traceId?: string
  ): Error {
    const result = this.classifyError(error, traceId);
    if (context) {
      result.message = `${result.message} [${context}]`;
    }
    return result;
  }

  private classifyError(error: unknown, traceId?: string): Error {
    // Classification is idempotent: callers that wrap their own catch in
    // handleError (write-client, document-client) hand back errors this
    // method already produced, and re-deriving a class from them would
    // discard the specific one.
    if (error instanceof DeepLCLIError) {
      return error;
    }

    const requestTraceId = traceId ?? this._lastTraceId;
    const traceIdSuffix = requestTraceId
      ? ` (Trace ID: ${requestTraceId})`
      : '';

    if (this.isAxiosError(error)) {
      const status = error.response?.status;
      const responseData = error.response?.data as
        { message?: string } | undefined;
      // Sanitize the server-returned message before any interpolation into
      // user-facing error strings. Defense-in-depth against a malicious or
      // buggy server scribbling ANSI escape codes / control chars on the
      // user's terminal, matching the sanitization in tms-client.ts.
      const message = sanitizeForTerminal(
        responseData?.message ?? error.message ?? ''
      );

      switch (status) {
        case 401:
          return new AuthError(
            `Authentication failed: Invalid or missing API key${traceIdSuffix}`
          );
        case 403:
          return this.forbiddenError(
            typeof responseData?.message === 'string'
              ? sanitizeForTerminal(responseData.message)
              : '',
            traceIdSuffix
          );
        case 456:
          return new QuotaError(
            `Quota exceeded: Character limit reached${traceIdSuffix}`
          );
        case 429:
          return new RateLimitError(
            `Rate limit exceeded: Too many requests${traceIdSuffix}`
          );
        case 503:
          return new NetworkError(
            `Service temporarily unavailable: Please try again later${traceIdSuffix}`
          );
        default:
          if (status && status >= 500) {
            return new NetworkError(
              `Server error (${status}): ${message}${traceIdSuffix}`
            );
          }
          // No response at all means the request never completed a round
          // trip: a refused connection, a DNS failure, a reset socket, or a
          // client-side abort. All of those are network conditions, and the
          // axios `code` is the reliable signal — the message is not (a
          // timeout reads "timeout of 30000ms exceeded" and matches no
          // substring list).
          if (!error.response) {
            return this.transportError(error);
          }
          // A response whose status the server chose to signal success, on an
          // error, means the exchange was accepted and then failed while its
          // body was read — cut off mid-body, or a body the transport could
          // not decode. The status is what decides it: the axios code varies
          // with how the peer failed (ERR_BAD_RESPONSE for an aborted stream,
          // a socket or zlib code otherwise). Deadline aborts are restated
          // before classification (see `makeRequest`), so what arrives here is
          // the peer's doing.
          if (status !== undefined && status >= 200 && status < 300) {
            return new NetworkError(
              `Network error: the API answered HTTP ${status} but its response body did not arrive intact: ${message}${traceIdSuffix}`
            );
          }
          return new ValidationError(`API error: ${message}${traceIdSuffix}`);
      }
    }

    if (error instanceof Error) {
      if (this.isNetworkLevelError(error)) {
        return new NetworkError(prefixNetwork(error.message, 'Network error'));
      }
      return error;
    }

    return new NetworkError('Unknown error occurred');
  }

  private transportError(error: AxiosError): NetworkError {
    if (isResponseTooLarge(error)) {
      const cap = error.config?.maxContentLength;
      const limit =
        typeof cap === 'number' && cap > 0
          ? `${Math.round(cap / (1024 * 1024))}MiB`
          : 'configured';
      return new NetworkError(
        `Network error: response body exceeded the ${limit} size limit`
      );
    }

    const detail = sanitizeForTerminal(error.message ?? '');
    const label =
      error.code && CLIENT_ABORT_CODES.has(error.code)
        ? 'Network timeout'
        : 'Network error';
    return new NetworkError(prefixNetwork(detail, label));
  }

  private isNetworkLevelError(error: Error): boolean {
    const msg = error.message.toLowerCase();
    return (
      msg.includes('econnrefused') ||
      msg.includes('enotfound') ||
      msg.includes('econnreset') ||
      msg.includes('etimedout') ||
      msg.includes('socket hang up')
    );
  }

  protected normalizeLanguage(lang: string): Language {
    return lang.toLowerCase() as Language;
  }

  protected isAxiosError(error: unknown): error is AxiosError {
    return axios.isAxiosError(error);
  }

  protected parseRetryAfter(
    headerValue: string | undefined
  ): number | undefined {
    if (headerValue === undefined || headerValue === null) {
      return undefined;
    }
    // Number('') and Number('   ') are 0, which passes the finite check below
    // and returns a 0 ms delay — collapsing 429 backoff into a tight retry
    // loop against an endpoint that is already rate-limiting us.
    if (headerValue.trim() === '') {
      return undefined;
    }

    const seconds = Number(headerValue);
    if (!isNaN(seconds) && isFinite(seconds)) {
      const clamped = Math.max(0, Math.min(seconds, RETRY_AFTER_MAX_SECONDS));
      return clamped * 1000;
    }

    const date = new Date(headerValue);
    if (!isNaN(date.getTime())) {
      const delayMs = date.getTime() - Date.now();
      const delaySec = Math.max(0, delayMs / 1000);
      const clamped = Math.min(delaySec, RETRY_AFTER_MAX_SECONDS);
      return clamped * 1000;
    }

    return undefined;
  }

  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
