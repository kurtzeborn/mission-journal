// The seam between a handler and the libraries it calls.
//
// Everything below the handlers is well covered, and that is exactly why this
// file exists. `readPrincipal` had a test proving it returns `{ email, ... }`.
// `redeemClaim` had a test proving it refuses a caller with no email. The line
// joining them asked for `principal.userDetails` -- a field name that belongs
// to the raw Static Web Apps header and not to the object in front of it -- so
// every claim in production was refused, and all 257 tests passed.
//
// Nothing here touches the network, a clock, a port, or Azure. The handlers
// take their store as an argument, so a fake goes in and the assertions are
// about status codes and stored bytes.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { memoryStore } from './memory-store.js';
import { redeem, describe as describeClaimHandler } from '../src/functions/claim.js';
import { memberships } from '../src/functions/memberships.js';
import { copy as copyMemberHandler } from '../src/functions/members.js';
import {
    publish,
    progress,
    deliver,
    review,
    cover,
    chooseTheCover,
    putCoverPicture,
    sections,
    changeSection
} from '../src/functions/book.js';
import { holdPending } from '../src/lib/pending.js';
import { attachClaimToken } from '../src/lib/claim.js';
import { deliveryKey, recordDelivery } from '../src/lib/delivery.js';
import { BOOKS, bookName, proofName, statusName } from '../src/lib/publish.js';
import { orderName } from '../src/lib/orders.js';
import { TABLES } from '../src/lib/tables.js';

const KEY = 'a-signing-key-from-key-vault';
const SLUG = 'elder.example';
const NOW = () => new Date('2026-08-03T12:00:00Z');

const silent = { info() {}, warn() {}, error() {}, log() {} };

// A Static Web Apps principal arrives base64-encoded on a header. Built here
// the way the platform builds it -- `userDetails` and all -- because a test
// that handed the handler an already-correct object would assert nothing about
// the field the handler actually has to read.
function principalHeader({ userDetails, identityProvider = 'aad', userId = 'abc123' }) {
    return Buffer.from(
        JSON.stringify({ identityProvider, userId, userDetails, userRoles: [] }),
        'utf8'
    ).toString('base64');
}

function request({ principal = null, body = {}, params = {}, bytes = null, type = null, method = 'GET' } = {}) {
    const headers = principal ? { 'x-ms-client-principal': principalHeader(principal) } : {};
    if (type) headers['content-type'] = type;

    return {
        headers: { get: (name) => headers[name.toLowerCase()] ?? null },
        method,
        params,
        json: async () => body,
        arrayBuffer: async () => (bytes ?? Buffer.alloc(0))
    };
}

// One held letter for a site nobody owns yet, and a token that opens it. The
// letter's bytes are not a real message on purpose: promotion is allowed to
// fail on it, and the assertions here are about who ends up owning the
// archive, not about what gets published into it.
async function readySite() {
    const store = memoryStore();
    await holdPending({
        store,
        slug: SLUG,
        ulid: '01TEST0000000000000000000',
        raw: Buffer.from('not a parseable message', 'utf8'),
        envelope: { to: 'post@pdayletters.com', from: `${SLUG}@missionary.org` },
        subject: 'Week 1',
        sender: `${SLUG}@missionary.org`,
        messageId: '<week1@missionary.org>',
        hasDirect: true,
        now: NOW,
        log: silent
    });

    const issued = await attachClaimToken({ store, slug: SLUG, key: KEY, now: NOW });
    assert.equal(issued.status, 'issued', 'the fixture itself must be claimable');
    return { store, token: issued.token };
}

const aclOf = (store) => store.json('config', `${SLUG}/acl.json`);

test('copy member handler requires a signed-in owner of both archives', async () => {
    const store = memoryStore();
    const target = 'sister.example';
    const owner = { email: 'parent@example.com', role: 'owner' };
    const reader = { email: 'reader@example.com', role: 'reader' };
    await store.writeBlob('config', `${SLUG}/acl.json`, Buffer.from(JSON.stringify({ members: [owner, reader] })));
    await store.writeBlob('config', `${target}/acl.json`, Buffer.from(JSON.stringify({ members: [{ ...owner, role: 'reader' }] })));
    const params = { slug: SLUG, email: reader.email };
    const body = { targetSlug: target };
    const call = (principal) => copyMemberHandler({
        request: request({ principal, params, body, method: 'POST' }), context: silent, store, tables: store
    });
    assert.equal((await call(null)).status, 401);
    assert.equal((await call({ userDetails: owner.email })).status, 403);
    assert.equal(store.json('config', `${target}/acl.json`).members.length, 1);
    await store.writeBlob('config', `${target}/acl.json`, Buffer.from(JSON.stringify({ members: [owner] })));
    assert.equal((await call({ userDetails: owner.email })).status, 200);
    assert.equal(store.json('config', `${target}/acl.json`).members[1].email, reader.email);
});

describe('the claim redeem handler', () => {
    test('the signed-in address becomes the owner', async () => {
        const { store, token } = await readySite();

        const response = await redeem({
            request: request({ principal: { userDetails: 'Parent@Example.COM' }, body: { token } }),
            context: silent,
            store,
            tables: store,
            key: KEY,
            now: NOW
        });

        assert.equal(response.status, 200);
        assert.equal(response.jsonBody.status, 'ok');

        // The whole point. If the handler reads the wrong field off the
        // principal, this is `unauthenticated` and there is no ACL at all.
        const owner = aclOf(store).members.find((m) => m.role === 'owner');
        assert.equal(owner.email, 'parent@example.com');
    });

    test('a caller with no session is refused before anything is spent', async () => {
        const { store, token } = await readySite();

        const response = await redeem({
            request: request({ body: { token } }),
            context: silent,
            store,
            tables: store,
            key: KEY,
            now: NOW
        });

        assert.equal(response.status, 401);
        assert.equal(response.jsonBody.status, 'unauthenticated');
        assert.equal(store.json('pending', `${SLUG}/claim.json`).claimedAt, null);
    });

    test('a principal carrying no address is refused as unauthenticated, not as a bad link', async () => {
        const { store, token } = await readySite();

        const response = await redeem({
            request: request({ principal: { userDetails: '' }, body: { token } }),
            context: silent,
            store,
            tables: store,
            key: KEY,
            now: NOW
        });

        // 401 rather than 409. The claim page redirects on 401 and shows "this
        // link cannot be used" on anything it has no copy for, so a session
        // problem reported as a 409 tells the claimant their link is broken.
        assert.equal(response.status, 401);
    });

    test('a missing token is refused without consulting the store', async () => {
        const response = await redeem({
            request: request({ principal: { userDetails: 'parent@example.com' } }),
            context: silent,
            store: null,
            tables: null,
            key: KEY,
            now: NOW
        });

        assert.equal(response.status, 400);
        assert.equal(response.jsonBody.status, 'invalid');
    });

    test('an unconfigured signing key refuses rather than trusting the token', async () => {
        const { store, token } = await readySite();

        const response = await redeem({
            request: request({ principal: { userDetails: 'parent@example.com' }, body: { token } }),
            context: silent,
            store,
            tables: store,
            key: null,
            now: NOW
        });

        assert.equal(response.status, 503);
        assert.equal(response.jsonBody.status, 'unavailable');
    });
});

describe('the claim describe handler', () => {
    test('an anonymous caller can read a pending site', async () => {
        const { store, token } = await readySite();

        const response = await describeClaimHandler({
            request: request({ body: { token } }),
            context: silent,
            store,
            key: KEY,
            now: NOW
        });

        assert.equal(response.status, 200);
        assert.equal(response.jsonBody.status, 'ready');
        assert.equal(response.jsonBody.sender, `${SLUG}@missionary.org`);
    });

    test('a bad token still answers 200, so a scanner learns nothing from the code', async () => {
        const { store } = await readySite();

        const response = await describeClaimHandler({
            request: request({ body: { token: 'not-a-token' } }),
            context: silent,
            store,
            key: KEY,
            now: NOW
        });

        assert.equal(response.status, 200);
        assert.equal(response.jsonBody.status, 'invalid');
    });
});

describe('the memberships handler', () => {
    test('an owner is told about the site they just claimed', async () => {
        const { store, token } = await readySite();

        await redeem({
            request: request({ principal: { userDetails: 'Parent@Example.COM' }, body: { token } }),
            context: silent,
            store,
            tables: store,
            key: KEY,
            now: NOW
        });

        const response = await memberships({
            request: request({ principal: { userDetails: 'Parent@Example.COM' } }),
            store,
            tables: store
        });

        assert.equal(response.status, 200);

        // The silent half of the same bug: reading the wrong field here returns
        // an empty list, and an owner is shown a home page saying they have no
        // archives rather than an error saying anything went wrong.
        assert.deepEqual(
            response.jsonBody.memberships.map((m) => m.slug),
            [SLUG]
        );
    });

    test('a caller with no session is refused', async () => {
        const store = memoryStore();
        const response = await memberships({ request: request(), store, tables: store });

        assert.equal(response.status, 401);
    });

    test('asking which archives are mine clears the mark against my address', async () => {
        // The nearest thing this API has to a sign-in. Nothing that records a
        // delivery outcome recurs, so without a hook here a bounce is shown to
        // an owner for years after the person it names started signing in.
        const store = memoryStore();
        await recordDelivery({ tables: store, email: 'parent@example.com', status: 'failed', log: silent });

        await memberships({
            request: request({ principal: { userDetails: 'Parent@Example.COM' } }),
            store,
            tables: store
        });

        assert.equal(await store.getEntity(TABLES.deliveries, 'delivery', deliveryKey('parent@example.com')), null);
    });

    test('and binds their sign-in to the archives they own', async () => {
        // The other half of the same hook. Nothing else on the API knows the
        // moment somebody has just proved who they are, so if the identity is
        // not stamped here it is never stamped at all.
        const { store, token } = await readySite();
        const principal = {
            userDetails: 'Parent@Example.COM',
            identityProvider: 'aad',
            userId: 'oid-42'
        };

        await redeem({
            request: request({ principal, body: { token } }),
            context: silent,
            store,
            tables: store,
            key: KEY,
            now: NOW
        });

        await memberships({ request: request({ principal }), store, tables: store });

        const acl = JSON.parse(
            (await store.readBlob('config', `${SLUG}/acl.json`)).bytes.toString('utf8')
        );
        assert.equal(acl.members[0].identity, 'aad:oid-42');
    });
});

describe('the book handlers', () => {
    const OWNER = 'mum@example.com';
    const READER = 'gran@example.com';
    const OPERATOR = 'ops@pdayletters.com';

    const printable = () => {
        const store = memoryStore();
        store.acl(SLUG, [
            { email: OWNER, role: 'owner' },
            { email: READER, role: 'reader' }
        ]);
        store.blobs.set(`config/${SLUG}/profile.json`, {
            bytes: Buffer.from(JSON.stringify({
                slug: SLUG,
                displayName: 'Elder Example',
                startDate: '2024-07-01',
                returnDate: '2026-01-15'
            }), 'utf8'),
            metadata: {},
            etag: 'etag-profile'
        });
        return store;
    };

    const asOwner = (extra = {}) =>
        request({ principal: { userDetails: OWNER }, params: { slug: SLUG }, ...extra });

    test('an owner is handed a build to watch', async () => {
        const store = printable();
        const response = await publish({ request: asOwner(), context: silent, store });

        assert.equal(response.status, 202);
        assert.equal(response.jsonBody.state, 'building');
        assert.equal(store.queues.get('book').length, 1);
    });

    test('a reader cannot commit the family to a printed object', async () => {
        const store = printable();
        const response = await publish({
            request: request({ principal: { userDetails: READER }, params: { slug: SLUG } }),
            context: silent,
            store
        });

        assert.equal(response.status, 403);
        assert.equal(store.queues.get('book'), undefined);
    });

    test('a stranger is not told whether the site exists', async () => {
        const store = printable();
        const response = await publish({
            request: request({ principal: { userDetails: 'nobody@example.com' }, params: { slug: SLUG } }),
            context: silent,
            store
        });

        assert.equal(response.status, 404);
    });

    test('the status of a build says nothing about who asked for it', async () => {
        const store = printable();
        await publish({ request: asOwner(), context: silent, store });

        const response = await progress({ request: asOwner(), context: silent, store });

        assert.equal(response.status, 200);
        assert.equal(response.jsonBody.state, 'building');
        assert.equal('requestedBy' in response.jsonBody, false);
    });

    test('only an operator is offered the direct print-file download', async () => {
        const store = printable();
        await publish({ request: asOwner(), context: silent, store });

        const was = process.env.OPERATOR_EMAILS;
        try {
            const ordinary = await progress({ request: asOwner(), context: silent, store });
            assert.equal(ordinary.jsonBody.operator, false);

            process.env.OPERATOR_EMAILS = `${OWNER},${OPERATOR}`;

            const operatorOwner = await progress({ request: asOwner(), context: silent, store });
            const operatorBypass = await progress({
                request: request({
                    principal: { userDetails: OPERATOR },
                    params: { slug: SLUG }
                }),
                context: silent,
                store
            });

            assert.equal(operatorOwner.jsonBody.operator, true);
            assert.equal(operatorBypass.jsonBody.operator, true);
        } finally {
            if (was === undefined) delete process.env.OPERATOR_EMAILS;
            else process.env.OPERATOR_EMAILS = was;
        }
    });

    test('a site nobody has published yet says so rather than failing', async () => {
        const response = await progress({ request: asOwner(), context: silent, store: printable() });

        assert.equal(response.status, 404);
    });

    test('a build says whether there is a printer to order it from', async () => {
        const store = printable();
        await publish({ request: asOwner(), context: silent, store });

        const was = process.env.PEECHO_API_KEY;
        try {
            delete process.env.PEECHO_API_KEY;
            const off = await progress({ request: asOwner(), context: silent, store });
            assert.equal(off.jsonBody.printing, false);

            process.env.PEECHO_API_KEY = 'a-key';
            const on = await progress({ request: asOwner(), context: silent, store });
            assert.equal(on.jsonBody.printing, true);
        } finally {
            if (was === undefined) delete process.env.PEECHO_API_KEY;
            else process.env.PEECHO_API_KEY = was;
        }
    });

    test('an active checkout is included without exposing the printer record', async () => {
        const store = printable();
        const started = await publish({ request: asOwner(), context: silent, store });
        store.blobs.set(`${BOOKS}/${orderName(SLUG, started.jsonBody.id)}`, {
            bytes: Buffer.from(JSON.stringify({
                checkoutUrl: 'https://www.peecho.com/checkout/print/en/a-book?token=secret',
                listedUntil: '2027-02-01T12:00:00.000Z',
                publicationId: 'private-provider-id',
                status: 'PAID'
            })),
            metadata: {},
            etag: 'etag-order'
        });

        const response = await progress({
            request: asOwner(),
            context: silent,
            store,
            now: () => new Date('2026-10-01T12:00:00.000Z')
        });

        assert.deepEqual(response.jsonBody.checkout, {
            active: true,
            visible: true,
            checkoutUrl: 'https://www.peecho.com/checkout/print/en/a-book?token=secret',
            listedUntil: '2027-02-01T12:00:00.000Z'
        });
        assert.equal('publicationId' in response.jsonBody.checkout, false);
        assert.equal('status' in response.jsonBody.checkout, false);
    });

    test('an expired checkout is identified without offering its old link', async () => {
        const store = printable();
        const started = await publish({ request: asOwner(), context: silent, store });
        store.blobs.set(`${BOOKS}/${orderName(SLUG, started.jsonBody.id)}`, {
            bytes: Buffer.from(JSON.stringify({
                checkoutUrl: 'https://www.peecho.com/checkout/print/en/expired?token=old',
                listedUntil: '2026-09-30T12:00:00.000Z'
            })),
            metadata: {},
            etag: 'etag-order'
        });

        const response = await progress({
            request: asOwner(),
            context: silent,
            store,
            now: () => new Date('2026-10-01T12:00:00.000Z')
        });

        assert.deepEqual(response.jsonBody.checkout, {
            active: false,
            visible: true,
            listedUntil: '2026-09-30T12:00:00.000Z'
        });
    });

    test('a locally closed checkout is still shown to its owner', async () => {
        const store = printable();
        const started = await publish({ request: asOwner(), context: silent, store });
        store.blobs.set(`${BOOKS}/${orderName(SLUG, started.jsonBody.id)}`, {
            bytes: Buffer.from(JSON.stringify({
                checkoutUrl: 'https://www.peecho.com/checkout/print/en/closed?token=secret',
                listedUntil: '2027-02-01T12:00:00.000Z',
                checkoutHiddenAt: '2026-10-01T12:00:00.000Z'
            })),
            metadata: {},
            etag: 'etag-order'
        });

        const response = await progress({
            request: asOwner(),
            context: silent,
            store,
            now: () => new Date('2026-10-02T12:00:00.000Z')
        });

        assert.deepEqual(response.jsonBody.checkout, {
            active: true,
            visible: false,
            checkoutUrl: 'https://www.peecho.com/checkout/print/en/closed?token=secret',
            listedUntil: '2027-02-01T12:00:00.000Z'
        });
    });

    test('a live checkout keeps its own proof pinned when a newer draft exists', async () => {
        const store = printable();
        const saleId = '20261001T120000Z-sale';
        const draftId = '20261005T120000Z-draft';
        for (const [id, builtAt, pages, letters] of [
            [saleId, '2026-10-01T12:00:00.000Z', 24, 3],
            [draftId, '2026-10-05T12:00:00.000Z', 30, 4]
        ]) {
            store.blobs.set(`${BOOKS}/${statusName(SLUG, id)}`, {
                bytes: Buffer.from(JSON.stringify({
                    id,
                    slug: SLUG,
                    state: 'ready',
                    builtAt,
                    pages,
                    letters
                })),
                metadata: {},
                etag: `etag-${id}`
            });
        }
        store.blobs.set(`${BOOKS}/${orderName(SLUG, saleId)}`, {
            bytes: Buffer.from(JSON.stringify({
                checkoutUrl: 'https://www.peecho.com/checkout/print/en/sale?token=secret',
                listedUntil: '2027-02-01T12:00:00.000Z'
            })),
            metadata: {},
            etag: 'etag-order'
        });

        const response = await progress({
            request: asOwner(),
            context: silent,
            store,
            now: () => new Date('2026-10-05T13:00:00.000Z')
        });

        assert.equal(response.jsonBody.id, draftId);
        assert.deepEqual(response.jsonBody.sale, {
            id: saleId,
            builtAt: '2026-10-01T12:00:00.000Z',
            pages: 24,
            letters: 3,
            checkout: {
                active: true,
                visible: true,
                checkoutUrl: 'https://www.peecho.com/checkout/print/en/sale?token=secret',
                listedUntil: '2027-02-01T12:00:00.000Z'
            }
        });
    });

    test('an unfinished book cannot be fetched in either form', async () => {
        const store = printable();
        await publish({ request: asOwner(), context: silent, store });

        // The fake refuses to sign a link to a blob that is not there, so
        // reaching for one at all would throw rather than return a status --
        // which is the assertion underneath this one: a building book must be
        // refused before that point.
        const print = await deliver({ request: asOwner(), context: silent, store });
        const proof = await review({ request: asOwner(), context: silent, store });

        assert.equal(print.status, 404);
        assert.equal(proof.status, 404);
    });

    test('a finished book is handed over with a short-lived uncached link', async () => {
        const store = printable();
        const started = await publish({ request: asOwner(), context: silent, store });
        const id = started.jsonBody.id;
        const status = {
            id,
            slug: SLUG,
            state: 'ready',
            requestedAt: NOW().toISOString(),
            builtAt: NOW().toISOString(),
            pages: 24,
            letters: 1
        };

        await store.writeBlob(BOOKS, statusName(SLUG, id), Buffer.from(JSON.stringify(status)));
        await store.writeBlob(BOOKS, bookName(SLUG, id), Buffer.from('print'));
        await store.writeBlob(BOOKS, proofName(SLUG, id), Buffer.from('proof'));

        const bookRequest = request({
            principal: { userDetails: OWNER },
            params: { slug: SLUG, id }
        });
        const print = await deliver({ request: bookRequest, context: silent, store });
        const proof = await review({ request: bookRequest, context: silent, store });

        assert.equal(print.status, 302);
        assert.match(print.headers.Location, /book\.pdf\?.*se=15m/);
        assert.equal(print.headers['Cache-Control'], 'no-store');
        assert.equal(proof.status, 302);
        assert.match(proof.headers.Location, /proof\.pdf\?.*se=15m/);
        assert.equal(proof.headers['Cache-Control'], 'no-store');
    });

    test('an owner is offered a palette and told what the cover says', async () => {
        const response = await cover({ request: asOwner(), context: silent, store: printable() });

        assert.equal(response.status, 200);
        assert.equal(response.jsonBody.title, 'Elder Example');
        assert.equal(response.jsonBody.mission, '');
        assert.equal(response.jsonBody.dates, 'July 1, 2024 \u2013 January 15, 2026');
        assert.ok(response.jsonBody.cloth);
        // The hexes come down the wire so the page and the PDF cannot end up
        // with two different ideas of what navy is.
        for (const entry of response.jsonBody.cloths) {
            assert.ok(entry.name);
            assert.match(entry.paper, /^#[0-9a-f]{6}$/);
            assert.match(entry.ink, /^#[0-9a-f]{6}$/);
            assert.match(entry.quiet, /^#[0-9a-f]{6}$/);
            assert.notEqual(entry.paper, entry.ink);
        }
    });

    test('a color is saved without disturbing the name', async () => {
        const store = printable();

        const saved = await chooseTheCover({
            request: asOwner({ body: { cloth: 'navy', picture: '' } }),
            context: silent,
            store
        });

        assert.equal(saved.status, 200);

        const read = await cover({ request: asOwner(), context: silent, store });
        assert.equal(read.jsonBody.cloth, 'navy');
        assert.equal(read.jsonBody.title, 'Elder Example');
    });

    test('a color nobody offered is refused', async () => {
        const response = await chooseTheCover({
            request: asOwner({ body: { cloth: 'rebeccapurple', picture: '' } }),
            context: silent,
            store: printable()
        });

        assert.equal(response.status, 400);
    });

    test('a reader cannot choose how the family\u2019s book is bound', async () => {
        const response = await chooseTheCover({
            request: request({
                principal: { userDetails: READER },
                params: { slug: SLUG },
                body: { cloth: 'navy', picture: '' }
            }),
            context: silent,
            store: printable()
        });

        assert.equal(response.status, 403);
    });

    test('only an owner can read or write book-only sections', async () => {
        const store = printable();
        const reader = request({
            principal: { userDetails: READER },
            params: { slug: SLUG, section: 'foreword' },
            method: 'PUT',
            body: { bodyHtml: '<p>Not mine.</p>' }
        });

        assert.equal((await sections({ request: reader, context: silent, store })).status, 403);
        assert.equal((await changeSection({ request: reader, context: silent, store })).status, 403);
    });

    test('an owner can create, read, and delete sanitized book-only sections', async () => {
        const store = printable();
        const save = await changeSection({
            request: asOwner({
                params: { slug: SLUG, section: 'foreword' },
                method: 'PUT',
                body: { bodyHtml: '<p>Hello <b>there</b><img src="/api/photo/elder.example/p1/large.webp"></p>' }
            }),
            context: silent,
            store
        });

        assert.equal(save.status, 200);
        assert.equal(save.jsonBody.foreword, '<p>Hello <b>there</b></p>');

        const found = await sections({ request: asOwner(), context: silent, store });
        assert.equal(found.jsonBody.foreword, '<p>Hello <b>there</b></p>');
        assert.equal(found.jsonBody.afterword, null);

        const removed = await changeSection({
            request: asOwner({
                params: { slug: SLUG, section: 'foreword' },
                method: 'DELETE'
            }),
            context: silent,
            store
        });
        assert.equal(removed.status, 200);
        assert.equal(removed.jsonBody.foreword, null);
    });

    test('a cover upload that is not a picture is refused before it is decoded', async () => {
        const response = await putCoverPicture({
            request: asOwner({ type: 'application/pdf', bytes: Buffer.from('%PDF-') }),
            context: silent,
            store: printable()
        });

        assert.equal(response.status, 415);
    });
});
