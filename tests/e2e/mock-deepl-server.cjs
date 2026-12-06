/**
 * Mock DeepL API server for E2E testing.
 * Simulates key DeepL API endpoints so the CLI can be tested end-to-end
 * without a real API key.
 *
 * Also provides a mock TMS endpoint suite (push/pull) and inspection
 * hooks used by the sync-tms E2E tests:
 *   PUT  /api/projects/:projectId/keys/:key         -> push a translation
 *   GET  /api/projects/:projectId/keys/export       -> pull translations
 *   GET  /api/projects/:projectId                   -> project status
 *   POST /__reset                                    -> clear recorded state
 *   GET  /__inspect                                  -> return captured requests + pushed store
 *   POST /__configure                                -> set response overrides for TMS routes
 *
 * Usage: node tests/e2e/mock-deepl-server.cjs [--reject-auth]
 * Prints PORT=<number> to stdout on startup.
 *
 * With --reject-auth, every DeepL API route answers 403 with the body the live
 * API returns for an invalid key; the control plane and TMS routes are unaffected.
 */

/* eslint-disable @typescript-eslint/no-var-requires */
const http = require('http');

var rejectAuth = process.argv.includes('--reject-auth');

// TMS state captured for tests to inspect
var tmsState = {
  // array of { method, url, authHeader, body }
  requests: [],
  // { [locale]: { [key]: value } } populated by PUT /keys/:key
  pushed: {},
  // { [locale]: { [key]: value } } returned by GET /keys/export
  pullResponses: {},
  // when non-null, TMS routes reply with this status/body
  forceStatus: null,
  forceBody: null,
  // counters for DeepL API endpoints (exposed via /__inspect)
  translateCalls: 0,
  // { texts, context } per POST /v2/translate
  translateRequests: [],
};

function resetTmsState() {
  tmsState = {
    requests: [],
    pushed: {},
    pullResponses: {},
    forceStatus: null,
    forceBody: null,
    translateCalls: 0,
    translateRequests: [],
  };
}

function handleRequest(req, res, body) {
  const url = req.url || '';
  const method = req.method || '';

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Connection', 'close');
  res.setHeader('X-Trace-ID', 'mock-trace-id-12345');

  // ---- Control plane (test harness) ----

  if (method === 'POST' && url === '/__reset') {
    resetTmsState();
    res.writeHead(200);
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (method === 'GET' && url === '/__inspect') {
    res.writeHead(200);
    res.end(JSON.stringify(tmsState));
    return;
  }

  if (method === 'POST' && url === '/__configure') {
    try {
      const cfg = body ? JSON.parse(body) : {};
      if (cfg.pullResponses) tmsState.pullResponses = cfg.pullResponses;
      if (cfg.forceStatus !== undefined) tmsState.forceStatus = cfg.forceStatus;
      if (cfg.forceBody !== undefined) tmsState.forceBody = cfg.forceBody;
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'bad __configure body: ' + err.message }));
    }
    return;
  }

  // ---- TMS routes ----

  var tmsMatch = url.match(/^\/api\/projects\/([^/]+)(\/.*)?$/);
  if (tmsMatch) {
    var projectId = decodeURIComponent(tmsMatch[1]);
    var rest = tmsMatch[2] || '';

    tmsState.requests.push({
      method: method,
      url: url,
      projectId: projectId,
      authHeader: req.headers['authorization'] || null,
      body: body || null,
    });

    if (tmsState.forceStatus !== null) {
      res.writeHead(tmsState.forceStatus);
      res.end(JSON.stringify(tmsState.forceBody || { error: 'forced failure' }));
      return;
    }

    // PUT /keys/:key  -> push a single translation
    var pushMatch = rest.match(/^\/keys\/([^?]+)$/);
    if (method === 'PUT' && pushMatch && !/^\/keys\/export/.test(rest)) {
      var key = decodeURIComponent(pushMatch[1]);
      if (key !== 'export') {
        var parsed = body ? JSON.parse(body) : {};
        var locale = parsed.locale || 'unknown';
        var value = parsed.value;
        if (!tmsState.pushed[locale]) tmsState.pushed[locale] = {};
        tmsState.pushed[locale][key] = value;
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
    }

    // GET /keys/export?format=json&locale=XX  -> pull translations
    if (method === 'GET' && /^\/keys\/export/.test(rest)) {
      var parsedUrl = new URL(url, 'http://127.0.0.1');
      var localeParam = parsedUrl.searchParams.get('locale') || '';
      var canned = tmsState.pullResponses[localeParam] || {};
      res.writeHead(200);
      res.end(JSON.stringify(canned));
      return;
    }

    // GET /api/projects/:projectId  -> project status (not currently consumed by the CLI)
    if (method === 'GET' && rest === '') {
      res.writeHead(200);
      res.end(JSON.stringify({ project_id: projectId, status: 'ok' }));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'tms route not found', url: url }));
    return;
  }

  if (rejectAuth) {
    res.writeHead(403);
    res.end(
      JSON.stringify({
        message: 'Authentication failed, provided API key is invalid.',
      })
    );
    return;
  }

  // ---- DeepL translate/write/usage/languages endpoints (existing) ----

  if (method === 'POST' && url === '/v2/translate') {
    tmsState.translateCalls += 1;
    const params = new URLSearchParams(body);
    const targetLang = params.get('target_lang') || 'ES';
    const texts = params.getAll('text');
    tmsState.translateRequests.push({
      texts: texts,
      context: params.get('context'),
    });

    const translations = {
      'Hello': 'Hola',
      'Hello world': 'Hola mundo',
      'Good morning': 'Buenos dias',
      'Translate me': 'Traduceme',
    };

    const responseBody = {
      translations: texts.map(function(t) {
        return {
          detected_source_language: 'EN',
          text: translations[t] || ('[' + targetLang + '] ' + t),
          model_type_used: 'quality_optimized',
        };
      }),
    };

    res.writeHead(200);
    res.end(JSON.stringify(responseBody));
    return;
  }

  if (method === 'POST' && url === '/v2/write/rephrase') {
    const params = new URLSearchParams(body);
    const texts = params.getAll('text');
    const inputText = texts[0] || '';

    const responseBody = {
      improvements: [{
        text: 'Improved: ' + inputText,
        target_language: params.get('target_lang') || 'en-US',
        detected_source_language: 'EN',
      }],
    };

    res.writeHead(200);
    res.end(JSON.stringify(responseBody));
    return;
  }

  if (method === 'GET' && url.startsWith('/v2/usage')) {
    const responseBody = {
      character_count: 42000,
      character_limit: 500000,
    };

    res.writeHead(200);
    res.end(JSON.stringify(responseBody));
    return;
  }

  if (method === 'GET' && url.startsWith('/v3/languages')) {
    // tag_handling is uniform so it exercises the suppression path; formality
    // and glossary vary so they stay as columns.
    var stable = { status: 'stable' };
    var languages = [
      {
        lang: 'en',
        name: 'English',
        usable_as_source: true,
        usable_as_target: true,
        features: { glossary: stable, tag_handling: stable },
      },
      {
        lang: 'de',
        name: 'German',
        usable_as_source: true,
        usable_as_target: true,
        features: { formality: stable, glossary: stable, tag_handling: stable },
      },
      {
        lang: 'fr',
        name: 'French',
        usable_as_source: true,
        usable_as_target: true,
        features: { formality: stable, glossary: stable, tag_handling: stable },
      },
      {
        lang: 'es',
        name: 'Spanish',
        usable_as_source: true,
        usable_as_target: true,
        features: { formality: stable, glossary: stable, tag_handling: stable },
      },
      {
        lang: 'en-us',
        name: 'English (American)',
        usable_as_source: false,
        usable_as_target: true,
        features: { glossary: stable, tag_handling: stable },
      },
      {
        lang: 'en-gb',
        name: 'English (British)',
        usable_as_source: false,
        usable_as_target: true,
        features: { glossary: stable, tag_handling: stable },
      },
    ];

    res.writeHead(200);
    res.end(JSON.stringify(languages));
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ message: 'Not found' }));
}

var server = http.createServer(function(req, res) {
  var body = '';
  req.on('data', function(chunk) {
    body += chunk.toString();
  });
  req.on('end', function() {
    handleRequest(req, res, body);
  });
});

server.keepAliveTimeout = 0;

server.listen(0, '127.0.0.1', function() {
  var addr = server.address();
  if (addr && typeof addr === 'object') {
    process.stdout.write('PORT=' + addr.port + '\n');
  }
});

process.on('SIGTERM', function() {
  server.close(function() { process.exit(0); });
});

process.on('SIGINT', function() {
  server.close(function() { process.exit(0); });
});
