const assert = require('node:assert/strict');
const Module = require('node:module');
const { afterEach, beforeEach, test } = require('node:test');

const database = { calls: [], error: null, results: [] };
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@neondatabase/serverless') {
    return {
      neon: () => async (strings, ...values) => {
        database.calls.push({ strings, values });
        if (database.error) throw database.error;
        if (database.results.length > 0) return database.results.shift();
        return [];
      }
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

process.env.DATABASE_URL = 'postgresql://test.invalid/database';
const { handler } = require('../netlify/functions/shows');
Module._load = originalLoad;

const context = { clientContext: { user: { sub: 'test-user' } } };
const request = (httpMethod, body, origin, userId = 'test-user') => handler({
  httpMethod,
  headers: origin ? { origin } : {},
  body: typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body)
}, { clientContext: { user: { sub: userId } } });

const validWatchedItem = overrides => ({
  instanceId: '42_1234567890123_abcd',
  show: { id: 42, name: 'Example show' },
  seasonsWatched: 1,
  totalMinutes: 45,
  episodesWatched: 1,
  userRating: 0,
  addedAt: 1234567890123,
  ...overrides
});

beforeEach(() => {
  database.calls.length = 0;
  database.error = null;
  database.results.length = 0;
});

afterEach(() => {
  database.error = null;
  database.results.length = 0;
});

test('requires an authenticated Netlify user', async () => {
  const response = await handler({ httpMethod: 'GET', headers: {} }, {});
  assert.equal(response.statusCode, 401);
  assert.equal(database.calls.length, 0);
});

test('rejects malformed, oversized, and non-object JSON before SQL', async () => {
  const malformed = await request('POST', '{bad json');
  const oversized = await request('POST', ' '.repeat(256 * 1024 + 1));
  const nonObject = await request('POST', '[]');

  assert.deepEqual([malformed.statusCode, oversized.statusCode, nonObject.statusCode], [400, 400, 400]);
  assert.equal(database.calls.length, 0);
});

test('rejects invalid action, show ID, and watched counts before SQL', async () => {
  const invalidAction = await request('POST', { action: 'purge' });
  const invalidShow = await request('POST', {
    type: 'watched',
    item: validWatchedItem({ show: { id: '42', name: 'Example show' } })
  });
  const invalidCounts = await request('POST', {
    type: 'watched',
    item: validWatchedItem({ seasonsWatched: 0 })
  });

  assert.deepEqual([invalidAction.statusCode, invalidShow.statusCode, invalidCounts.statusCode], [400, 400, 400]);
  assert.equal(database.calls.length, 0);
});

test('clamps watched ratings and slims show metadata to watchlist fields', async () => {
  const response = await request('POST', {
    type: 'watched',
    item: validWatchedItem({
      userRating: 15,
      show: {
        id: 42,
        name: 'Example show',
        poster_path: null,
        genres: ['Drama'],
        status: 'Returning Series',
        summary: 'Long overview text that should not be persisted',
        seasons: [{ season_number: 1, episode_count: 8, extra: 'discarded' }],
        cast: [{ id: 7, name: 'Example actor', character: 'Lead', profile_path: null }],
        networks: [{ id: 1, name: 'HBO', logo_path: '/hbo.png' }],
        watch_providers: [{ provider_id: 8, provider_name: 'Netflix' }],
        all_watch_providers: { US: [{ provider_id: 8, provider_name: 'Netflix' }] },
        recommendations: [{ id: 99 }],
        unexpected: { nested: true }
      }
    })
  });

  assert.equal(response.statusCode, 200);
  const inserts = database.calls.filter(c => c.strings.join(' ').includes('INSERT'));
  const savedShow = JSON.parse(inserts[0].values[3]);
  assert.equal(inserts[0].values[7], 10);
  assert.match(inserts[0].values[8], /^\d{4}-\d{2}-\d{2}T/);
  assert.match(inserts[0].values[9], /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(savedShow.poster_path, null);
  assert.deepEqual(savedShow.genres, ['Drama']);
  assert.equal(savedShow.status, 'Returning Series');
  assert.equal(savedShow.seasons[0].extra, undefined);
  assert.equal(savedShow.summary, undefined);
  assert.equal(savedShow.cast, undefined);
  assert.equal(savedShow.networks, undefined);
  assert.equal(savedShow.watch_providers, undefined);
  assert.equal(savedShow.all_watch_providers, undefined);
  assert.equal(savedShow.recommendations, undefined);
  assert.equal(savedShow.unexpected, undefined);

  const lowerRating = await request('POST', {
    type: 'watched',
    item: validWatchedItem({ instanceId: '42_1234567890124_abcd', userRating: -3 })
  });
  assert.equal(lowerRating.statusCode, 200);
  const allInserts = database.calls.filter(c => c.strings.join(' ').includes('INSERT'));
  assert.equal(allInserts[1].values[7], 0);
});

test('stores pending added_at and updated_at as ISO TIMESTAMPTZ and returns ms timestamps on GET', async () => {
  const addedAt = 1_700_000_000_000;
  const updatedAt = 1_700_000_500_000;
  const postRes = await request('POST', {
    type: 'pending',
    item: {
      id: '99_p_1',
      show: { id: 99, name: 'Pending show' },
      addedAt,
      updatedAt
    }
  });
  assert.equal(postRes.statusCode, 200);
  const inserts = database.calls.filter(c => c.strings.join(' ').includes('INSERT'));
  assert.equal(inserts[0].values[4], new Date(addedAt).toISOString());
  assert.equal(inserts[0].values[5], new Date(updatedAt).toISOString());

  database.results.push(
    [{
      instance_id: '42_1234567890123_abcd',
      show_data: { id: 42, name: 'Watched show' },
      seasons_watched: 1,
      total_minutes: 45,
      episodes_watched: 1,
      user_rating: 8,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-02T00:00:00.000Z'
    }],
    [{
      pending_id: '99_p_1',
      show_data: { id: 99, name: 'Pending show' },
      added_at: '2026-01-03T00:00:00.000Z',
      updated_at: '2026-01-04T00:00:00.000Z'
    }]
  );

  const getRes = await request('GET');
  assert.equal(getRes.statusCode, 200);
  const body = JSON.parse(getRes.body);
  assert.equal(body.watched[0].addedAt, Date.parse('2026-01-01T00:00:00.000Z'));
  assert.equal(body.watched[0].updatedAt, Date.parse('2026-01-02T00:00:00.000Z'));
  assert.equal(body.pending[0].addedAt, Date.parse('2026-01-03T00:00:00.000Z'));
  assert.equal(body.pending[0].updatedAt, Date.parse('2026-01-04T00:00:00.000Z'));
});

test('batchUpsert validates, deduplicates, and bulk-upserts watched and pending shows', async () => {
  const emptyBatch = await request('POST', { action: 'batchUpsert', watched: [], pending: [] });
  assert.equal(emptyBatch.statusCode, 400);
  assert.equal(database.calls.length, 0);

  const invalidBatch = await request('POST', {
    action: 'batchUpsert',
    watched: [validWatchedItem(), validWatchedItem({ instanceId: 'bad', seasonsWatched: 0 })]
  });
  assert.equal(invalidBatch.statusCode, 400);
  assert.equal(database.calls.length, 0);

  const validBatch = await request('POST', {
    action: 'batchUpsert',
    watched: [
      validWatchedItem({ instanceId: '42_1_a', userRating: 5 }),
      validWatchedItem({ instanceId: '42_1_a', userRating: 12 }),
      validWatchedItem({ instanceId: '43_2_b', show: { id: 43, name: 'Second show' } })
    ],
    pending: [
      { id: '99_p_1', show: { id: 99, name: 'Pending 1' }, addedAt: 1_700_000_000_000 }
    ]
  });

  assert.equal(validBatch.statusCode, 200);
  const resBody = JSON.parse(validBatch.body);
  assert.equal(resBody.watchedCount, 2);
  assert.equal(resBody.pendingCount, 1);

  const inserts = database.calls.filter(c => c.strings.join(' ').includes('INSERT'));
  assert.equal(inserts.length, 2);
  assert.deepEqual(inserts[0].values[1], ['42_1_a', '43_2_b']);
  assert.deepEqual(inserts[0].values[7], [10, 0]);
  assert.deepEqual(inserts[1].values[1], ['99_p_1']);
});

test('GET slims legacy show_data rows before returning them', async () => {
  database.results.push(
    [{
      instance_id: '42_1234567890123_abcd',
      show_data: {
        id: 42,
        name: 'Example show',
        poster_path: '/poster.jpg',
        genres: ['Drama'],
        summary: 'Heavy overview',
        cast: [{ id: 1, name: 'Actor' }],
        networks: [{ id: 1, name: 'HBO' }],
        all_watch_providers: { ES: [{ provider_id: 8, provider_name: 'Netflix' }] }
      },
      seasons_watched: 1,
      total_minutes: 45,
      episodes_watched: 1,
      user_rating: 8,
      created_at: '2026-01-01T00:00:00.000Z'
    }],
    [{
      pending_id: '99_p_1',
      show_data: {
        id: 99,
        name: 'Pending show',
        poster_path: null,
        summary: 'Heavy summary',
        cast: [{ id: 2, name: 'Actor 2' }]
      },
      added_at: 1234567890123
    }]
  );

  const response = await request('GET');
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.watched[0].show.summary, undefined);
  assert.equal(body.watched[0].show.cast, undefined);
  assert.equal(body.watched[0].show.networks, undefined);
  assert.equal(body.watched[0].show.all_watch_providers, undefined);
  assert.deepEqual(body.watched[0].show.genres, ['Drama']);
  assert.equal(body.pending[0].show.summary, undefined);
  assert.equal(body.pending[0].show.cast, undefined);
});

test('rejects preflights from unapproved origins and allows configured site origins', async () => {
  const allowed = await handler({
    httpMethod: 'OPTIONS',
    headers: { origin: 'https://bingetimes.netlify.app' }
  }, {});
  const denied = await handler({
    httpMethod: 'OPTIONS',
    headers: { origin: 'https://attacker.example' }
  }, {});

  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.headers['Access-Control-Allow-Origin'], 'https://bingetimes.netlify.app');
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.headers['Access-Control-Allow-Origin'], undefined);
});

test('does not expose database error details in HTTP responses', async () => {
  database.error = new Error('private SQL connection detail');
  const originalError = console.error;
  let serverLog = '';
  console.error = (...args) => { serverLog += args.join(' '); };

  try {
    const response = await request('GET', undefined, 'http://localhost:3000');
    assert.equal(response.statusCode, 500);
    assert.equal(JSON.parse(response.body).error, 'Internal Server Error');
    assert.equal(JSON.parse(response.body).error.includes('private SQL'), false);
    assert.match(serverLog, /private SQL connection detail/);
    assert.equal(response.headers['Access-Control-Allow-Origin'], 'http://localhost:3000');
  } finally {
    console.error = originalError;
  }
});

test('throttles user bursts with 429 and allows requests again after the window', async () => {
  const originalNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;

  try {
    for (let index = 0; index < 300; index++) {
      const response = await request('POST', { action: 'invalid' }, undefined, 'burst-test-user');
      assert.equal(response.statusCode, 400);
    }

    const limited = await request('POST', { action: 'invalid' }, undefined, 'burst-test-user');
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.headers['Retry-After'], '60');

    now += 60_000;
    const resumed = await request('POST', { action: 'invalid' }, undefined, 'burst-test-user');
    assert.equal(resumed.statusCode, 400);
  } finally {
    Date.now = originalNow;
  }
});
