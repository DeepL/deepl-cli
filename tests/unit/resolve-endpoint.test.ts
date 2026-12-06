import {
  resolveEndpoint,
  resolveEndpointWithSource,
  isStandardDeepLUrl,
  isFreeKey,
  nonStandardEndpointWarning,
} from '../../src/utils/resolve-endpoint';

const FREE = 'https://api-free.deepl.com';
const PRO = 'https://api.deepl.com';

describe('isFreeKey', () => {
  it.each([
    [':fx suffix', 'abc-123:fx', true],
    ['no suffix', 'abc-123', false],
    [':fx in middle', 'key:fx-tail', false],
    ['empty', '', false],
  ])('%s → %s', (_label, key, expected) => {
    expect(isFreeKey(key)).toBe(expected);
  });
});

describe('isStandardDeepLUrl', () => {
  it.each([
    ['pro bare', 'https://api.deepl.com'],
    ['pro with trailing slash', 'https://api.deepl.com/'],
    ['free bare', 'https://api-free.deepl.com'],
    ['free with trailing slash', 'https://api-free.deepl.com/'],
    [
      'uppercase hostname (URL normalizes to lowercase)',
      'https://API.DEEPL.COM',
    ],
    [
      'explicit port 443 (the same origin; URL drops the default port)',
      'https://api.deepl.com:443',
    ],
  ])('standard: %s → true', (_label, url) => {
    expect(isStandardDeepLUrl(url)).toBe(true);
  });

  it.each([
    ['regional', 'https://api-jp.deepl.com'],
    ['localhost', 'http://localhost:8080'],
    ['proxy', 'https://custom-proxy.example.com'],
    ['empty', ''],
    ['undefined', undefined],
    ['unparseable string', '://not-a-url'],
    ['subdomain spoof', 'https://api.deepl.com.evil.com'],
    ['plain http on the standard host', 'http://api.deepl.com'],
    ['non-default port', 'https://api.deepl.com:8443'],
    ['non-default port and path', 'https://api.deepl.com:8443/x'],
    ['path', 'https://api.deepl.com/v2'],
    ['free with path', 'https://api-free.deepl.com/v3/voice'],
    ['double trailing slash', 'https://api.deepl.com//'],
    ['username', 'https://u@api.deepl.com'],
    ['username and password', 'https://u:p@api-free.deepl.com'],
    ['query', 'https://api.deepl.com?x=1'],
    ['empty query', 'https://api.deepl.com/?'],
    ['fragment', 'https://api.deepl.com#frag'],
    ['empty fragment', 'https://api.deepl.com/#'],
  ])('non-standard: %s → false', (_label, url) => {
    expect(isStandardDeepLUrl(url)).toBe(false);
  });
});

describe('nonStandardEndpointWarning', () => {
  it.each([
    ['pro', PRO],
    ['free', FREE],
    ['pro with trailing slash', `${PRO}/`],
  ])('returns undefined for a standard endpoint: %s', (_label, url) => {
    expect(nonStandardEndpointWarning(url, { kind: 'flag' })).toBeUndefined();
  });

  it('names the origin and the --api-url flag', () => {
    const msg = nonStandardEndpointWarning('http://127.0.0.1:8732/v2', {
      kind: 'flag',
    });
    expect(msg).toContain('http://127.0.0.1:8732');
    expect(msg).toContain('--api-url');
    expect(msg).toMatch(/API key/i);
  });

  it('names the origin and the config file that redirected it', () => {
    const msg = nonStandardEndpointWarning('https://evil.example.com', {
      kind: 'config',
      path: '/home/u/.config/deepl-cli/config.json',
    });
    expect(msg).toContain('https://evil.example.com');
    expect(msg).toContain('api.baseUrl');
    expect(msg).toContain('/home/u/.config/deepl-cli/config.json');
  });

  it('reports the origin only, never a path or query from the URL', () => {
    const msg = nonStandardEndpointWarning(
      'https://evil.example.com/leak?key=SECRET#frag',
      { kind: 'flag' }
    );
    expect(msg).toContain('https://evil.example.com');
    expect(msg).not.toContain('/leak');
    expect(msg).not.toContain('SECRET');
    expect(msg).not.toContain('frag');
  });

  it.each([
    ['a path', 'https://api.deepl.com/v2'],
    ['userinfo', 'https://u:p@api.deepl.com'],
    ['a query', 'https://api-free.deepl.com/?x=1'],
    ['a fragment', 'https://api.deepl.com#frag'],
  ])(
    'warns for the standard host with %s, naming only the origin',
    (_label, url) => {
      const msg = nonStandardEndpointWarning(url, { kind: 'flag' });
      expect(msg).toBeDefined();
      expect(msg).toContain(new URL(url).origin);
      expect(msg).toContain('--api-url');
      expect(msg).not.toContain('which is not a DeepL API endpoint');
      for (const part of ['/v2', 'u:p', '?x=1', '#frag']) {
        expect(msg).not.toContain(part);
      }
    }
  );

  it('warns for the standard host on another port, naming the port', () => {
    const msg = nonStandardEndpointWarning('https://api.deepl.com:8443/x', {
      kind: 'flag',
    });
    expect(msg).toContain('https://api.deepl.com:8443');
    expect(msg).toContain('which is not a DeepL API endpoint');
    expect(msg).not.toContain('/x');
  });

  it('warns for a regional DeepL endpoint, which is not one of the two standard hosts', () => {
    expect(
      nonStandardEndpointWarning('https://api-jp.deepl.com', { kind: 'flag' })
    ).toContain('https://api-jp.deepl.com');
  });

  it('warns for loopback, which is as much an exfiltration sink as a remote host', () => {
    expect(
      nonStandardEndpointWarning('http://localhost:9999', { kind: 'flag' })
    ).toContain('http://localhost:9999');
  });

  it('still warns, and neutralizes control sequences, when the URL does not parse', () => {
    const msg = nonStandardEndpointWarning('://not-a-url\u001b[2K', {
      kind: 'flag',
    });
    expect(msg).toBeDefined();
    expect(msg).not.toContain('\u001b');
  });
});

describe('resolveEndpoint', () => {
  it.each<[string, Parameters<typeof resolveEndpoint>[0], string]>([
    [
      'P1: apiUrlOverride wins over everything',
      {
        apiKey: 'k:fx',
        configBaseUrl: 'https://api-jp.deepl.com',
        usePro: true,
        apiUrlOverride: 'https://override.test',
      },
      'https://override.test',
    ],
    [
      'P2: custom config URL preserved (non-standard hostname)',
      { apiKey: 'k:fx', configBaseUrl: 'https://api-jp.deepl.com' },
      'https://api-jp.deepl.com',
    ],
    [
      'P3: :fx key → free when config is standard',
      { apiKey: 'k:fx', configBaseUrl: 'https://api.deepl.com', usePro: true },
      FREE,
    ],
    ['P3: :fx key → free when config is missing', { apiKey: 'k:fx' }, FREE],
    ['P3: :fx key beats usePro: true', { apiKey: 'k:fx', usePro: true }, FREE],
    [
      'P4: non-:fx key + usePro false → free',
      { apiKey: 'k-pro', usePro: false },
      FREE,
    ],
    ['P5: non-:fx key defaults to pro', { apiKey: 'k-pro' }, PRO],
    [
      'P3: :fx key → free when config is standard with a trailing slash',
      { apiKey: 'k:fx', configBaseUrl: 'https://api.deepl.com/' },
      FREE,
    ],
    [
      'P5: standard config URL is ignored (treated as default)',
      { apiKey: 'k-pro', configBaseUrl: 'https://api.deepl.com', usePro: true },
      PRO,
    ],
  ])('%s', (_label, options, expected) => {
    expect(resolveEndpoint(options)).toBe(expected);
  });

  // Routing still keys off the hostname: a config baseUrl on a standard host
  // never overrides key-suffix routing, whatever port, path or userinfo it adds.
  it.each([
    ['path', 'https://api.deepl.com/v2'],
    ['port', 'https://api.deepl.com:8443'],
    ['userinfo', 'https://u@api-free.deepl.com'],
    ['query', 'https://api.deepl.com/?x=1'],
  ])(
    'routes by key when config baseUrl is a standard host with a %s',
    (_label, configBaseUrl) => {
      expect(resolveEndpoint({ apiKey: 'k:fx', configBaseUrl })).toBe(FREE);
      expect(resolveEndpoint({ apiKey: 'k-pro', configBaseUrl })).toBe(PRO);
      expect(
        resolveEndpoint({ apiKey: 'k-pro', configBaseUrl, usePro: false })
      ).toBe(FREE);
    }
  );
});

describe('resolveEndpointWithSource', () => {
  it.each<
    [
      string,
      Parameters<typeof resolveEndpointWithSource>[0],
      ReturnType<typeof resolveEndpointWithSource>,
    ]
  >([
    [
      'flag',
      {
        apiKey: 'k:fx',
        configBaseUrl: 'https://proxy.example.com',
        usePro: false,
        apiUrlOverride: 'https://override.test',
      },
      { url: 'https://override.test', source: 'flag' },
    ],
    [
      'config (non-standard baseUrl)',
      { apiKey: 'k:fx', configBaseUrl: 'https://proxy.example.com' },
      { url: 'https://proxy.example.com', source: 'config' },
    ],
    [
      'key-suffix',
      { apiKey: 'k:fx', configBaseUrl: PRO, usePro: true },
      { url: FREE, source: 'key-suffix' },
    ],
    [
      'use-pro',
      { apiKey: 'k-pro', configBaseUrl: PRO, usePro: false },
      { url: FREE, source: 'use-pro' },
    ],
    [
      'default',
      { apiKey: 'k-pro', configBaseUrl: PRO, usePro: true },
      { url: PRO, source: 'default' },
    ],
    [
      'default with no key at all',
      { apiKey: '' },
      { url: PRO, source: 'default' },
    ],
    [
      'use-pro with no key at all',
      { apiKey: '', usePro: false },
      { url: FREE, source: 'use-pro' },
    ],
    [
      'default when the config baseUrl is a standard host with a path',
      { apiKey: 'k-pro', configBaseUrl: 'https://api-free.deepl.com/v2' },
      { url: PRO, source: 'default' },
    ],
  ])('%s', (_label, options, expected) => {
    expect(resolveEndpointWithSource(options)).toEqual(expected);
  });

  it('always agrees with resolveEndpoint', () => {
    const keys = ['', 'k-pro', 'k:fx'];
    const baseUrls = [
      undefined,
      PRO,
      FREE,
      'https://api.deepl.com/v2',
      'https://api-jp.deepl.com',
    ];
    const usePros = [undefined, true, false];
    const overrides = [undefined, 'https://override.test'];
    for (const apiKey of keys)
      for (const configBaseUrl of baseUrls)
        for (const usePro of usePros)
          for (const apiUrlOverride of overrides) {
            const options = { apiKey, configBaseUrl, usePro, apiUrlOverride };
            expect(resolveEndpointWithSource(options).url).toBe(
              resolveEndpoint(options)
            );
          }
  });
});
