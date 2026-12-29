import test from 'node:test';
import assert from 'node:assert/strict';
import { reserveFailureResponse, sweepFailureResponses, RESPONSE_DAILY_GLOBAL_LIMIT } from '../src/lib/failure-response.js';
import { TABLES } from '../src/lib/tables.js';
import { memoryStore } from './memory-store.js';

const clock = (at) => () => new Date(at);
const reserve = (tables, ulid, options = {}) => reserveFailureResponse({
    tables, ulid, recipient: options.recipient ?? 'parent@example.com',
    reason: options.reason ?? 'author-not-missionary',
    now: clock(options.at ?? '2026-08-03T12:00:00Z')
});

test('simultaneous attempts are capped per minute and can be retried later', async () => {
    const store = memoryStore();
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => reserve(store, `id${i}`)));
    assert.equal(results.filter((r) => r.status === 'reserved').length, 1);
    assert.equal((await reserve(store, 'later', { at: '2026-08-03T12:01:00Z' })).status, 'reserved');
    assert.equal((await reserve(store, 'id0', { at: '2026-08-04T12:01:00Z' })).status, 'duplicate');
});

test('a recipient is limited to six attempts per UTC hour across reasons', async () => {
    const store = memoryStore();
    for (let i = 0; i < 7; i++) {
        const result = await reserve(store, `id${i}`, { at: `2026-08-03T12:0${i}:00Z`, reason: `reason${i}` });
        assert.equal(result.status, i < 6 ? 'reserved' : 'rate-limited');
    }
    assert.equal((await reserve(store, 'next', { at: '2026-08-03T13:00:00Z' })).status, 'reserved');
});

test('global rolling-day cap holds under concurrent distinct senders and across midnight', async () => {
    const store = memoryStore();
    const results = await Promise.all(Array.from({ length: RESPONSE_DAILY_GLOBAL_LIMIT + 10 }, (_, i) =>
        reserve(store, `id${i}`, { recipient: `parent${i}@example.com`, at: '2026-08-03T23:59:00Z' })
    ));
    assert.equal(results.filter((r) => r.status === 'reserved').length, RESPONSE_DAILY_GLOBAL_LIMIT);
    assert.equal(results.filter((r) => r.status === 'rate-limited').length, 10);
    assert.equal((await reserve(store, 'midnight', { recipient: 'new@example.com', at: '2026-08-04T00:00:00Z' })).status, 'rate-limited');
    assert.equal((await reserve(store, 'next-day', { recipient: 'new@example.com', at: '2026-08-04T23:59:00Z' })).status, 'reserved');
});

test('a replay does not consume another global reservation', async () => {
    const store = memoryStore();
    assert.equal((await reserve(store, 'same')).status, 'reserved');
    assert.equal((await reserve(store, 'same', { at: '2026-08-03T12:01:00Z' })).status, 'duplicate');
    const row = await store.getEntity(TABLES.nudges, 'failure-reply:rolling', 'global');
    assert.equal(JSON.parse(row.times).length, 1);
});

test('cleanup removes expired response reservations but keeps active and legacy locks', async () => {
    const store = memoryStore();
    await reserve(store, 'old', { at: '2026-07-01T00:00:00Z' });
    await reserve(store, 'new', { at: '2026-08-02T00:00:00Z' });
    await store.insertEntity(TABLES.nudges, { partitionKey: 'parent@example.com', rowKey: 'elder:attach', at: '2020-01-01T00:00:00Z' });
    const now = clock('2026-08-03T12:00:00Z');
    const dry = await sweepFailureResponses({ tables: store, now, dryRun: true });
    assert.ok(dry.deleted > 0);
    assert.ok(await store.getEntity(TABLES.nudges, 'failure-reply:message', 'old'));
    await sweepFailureResponses({ tables: store, now });
    assert.equal(await store.getEntity(TABLES.nudges, 'failure-reply:message', 'old'), null);
    assert.ok(await store.getEntity(TABLES.nudges, 'failure-reply:message', 'new'));
    assert.ok(await store.getEntity(TABLES.nudges, 'parent@example.com', 'elder:attach'));
});
