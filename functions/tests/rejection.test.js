import test from 'node:test';
import assert from 'node:assert/strict';
import { runIngest } from '../src/lib/ingest.js';
import { explainRejection, rejectionEmail, TOLD } from '../src/lib/rejection.js';
import { TABLES } from '../src/lib/tables.js';
import { JSDOM } from 'jsdom';
import { memoryStore } from './memory-store.js';

const config = {
    authservId: 'mx.cloudflare.net',
    missionaryDomains: ['missionary.org'],
    baseUrl: 'https://pdayletters.com'
};
const silent = { info() {}, warn() {}, error() {} };
const recorder = () => {
    const mailer = { sent: [], send: async (message) => (mailer.sent.push(message), { status: 'sent' }) };
    return mailer;
};
const message = ({ extra = '', from = 'gran@example.com', auth = 'pass', inline = false } = {}) => [
    `Authentication-Results: mx.cloudflare.net; dmarc=${auth} header.from=example.com;`,
    `From: ${from}`,
    'To: post@pdayletters.com',
    'Subject: Fwd: letter',
    extra,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="test"',
    '',
    '--test',
    'Content-Type: text/plain; charset=utf-8',
    '',
    ...(inline ? ['---------- Forwarded message ---------', 'From: elder.one@missionary.org', 'Subject: Letter', '', 'Letter body.'] : ['Letter body without the original message headers.']),
    '--test',
    'Content-Type: image/jpeg; name="photo.jpg"',
    'Content-Disposition: attachment; filename="photo.jpg"',
    'Content-Transfer-Encoding: base64',
    '',
    '/9j/2Q==',
    '--test--',
    ''
].filter((line, i) => line !== '' || i > 5).join('\r\n');

test('each rejection provides attachment instructions in text and HTML', () => {
    const url = `${config.baseUrl}/faq#forward-as-attachment`;
    for (const reason of Object.values(TOLD)) {
        const { text, html } = rejectionEmail({ baseUrl: `${config.baseUrl}/`, reason, author: 'gran@example.com' });
        assert.ok(text.includes(url));
        assert.ok(new JSDOM(html).window.document.querySelector(`a[href="${url}"]`));
    }
});

async function ingest(store, mailer, id, options = {}) {
    store.seed(id, Buffer.from(message(options)), { from: options.envelopeFrom ?? 'gran@example.com' });
    return runIngest({
        ulid: id, store, tables: store, mailer, config, log: silent,
        now: () => new Date(options.at ?? '2026-08-03T12:00:00Z'),
        verifyDkim: async () => ({ verified: false, reason: 'test', signatures: [] })
    });
}

test('a first-time sender whose photo attachments are not an original email gets actionable, non-enumerating help', async () => {
    const store = memoryStore();
    const mailer = recorder();
    const result = await ingest(store, mailer, 'first');
    assert.equal(result.reason, 'author-not-missionary');
    assert.equal(mailer.sent.length, 1);
    assert.match(mailer.sent[0].text, /original email itself, not just its photos/i);
    assert.match(mailer.sent[0].text, /forward as attachment/i);
    assert.match(mailer.sent[0].text, /already have access.*ordinary forward can work/s);
    assert.match(mailer.sent[0].text, /sender we found was gran@example\.com/i);
    assert.match(mailer.sent[0].html, /sender we found was gran@example\.com/i);
    assert.doesNotMatch(mailer.sent[0].text, /your archive|already on|exists/i);
    assert.equal(mailer.sent[0].headers['Auto-Submitted'], 'auto-replied');
    assert.equal([...store.blobs.keys()].some((key) => key.startsWith('pending/')), false);
});

test('a changed failure gets another answer, and a later same failure can get help again', async () => {
    const store = memoryStore();
    const mailer = recorder();
    assert.equal((await ingest(store, mailer, 'inline', { inline: true })).reason, 'bootstrap-not-attached');
    assert.equal((await ingest(store, mailer, 'photos', { at: '2026-08-03T12:03:00Z' })).reason, 'author-not-missionary');
    await ingest(store, mailer, 'photos2', { at: '2026-08-03T12:04:00Z' });
    assert.equal(mailer.sent.length, 3);
    assert.match(mailer.sent[1].text, /original email itself/);
});

test('existing members receive applicable ordinary-forward advice without claiming membership in the intended archive', async () => {
    const store = memoryStore();
    await store.upsertEntity(TABLES.memberships, { partitionKey: 'gran@example.com', rowKey: 'other-archive', role: 'reader' });
    const mailer = recorder();
    await ingest(store, mailer, 'member');
    assert.match(mailer.sent[0].text, /If you already have access.*ordinary forward can work/s);
    assert.doesNotMatch(mailer.sent[0].text, /you are already on the list/i);
    const html = new JSDOM(mailer.sent[0].html).window.document.body.textContent;
    assert.match(html, /If you already have access.*ordinary forward can work/s);
});

test('the no-original explanation gives setup and member remedies without inventing an author', async () => {
    const mailer = recorder();
    await explainRejection({ mailer, to: 'gran@example.com', reason: TOLD.noOriginal, baseUrl: config.baseUrl, log: silent });
    const { text, html } = mailer.sent[0];
    for (const rendered of [text, new JSDOM(html).window.document.body.textContent]) {
        assert.match(rendered, /forward as attachment/i);
        assert.match(rendered, /ordinary forward can work/i);
        assert.doesNotMatch(rendered, /sender we found/i);
    }
});

test('a failed or ambiguous send is not repeated for the same message but a new attempt can be answered', async () => {
    for (const outcome of ['failed', 'throws']) {
        const store = memoryStore();
        let sends = 0;
        const mailer = { async send() {
            sends++;
            if (outcome === 'throws') throw new Error('timeout');
            return { status: 'failed' };
        } };
        await ingest(store, mailer, 'original');
        await ingest(store, mailer, 'original', { at: '2026-08-03T12:03:00Z' });
        assert.equal(sends, 1, outcome);
        await ingest(store, mailer, 'new-attempt', { at: '2026-08-03T12:04:00Z' });
        assert.equal(sends, 2, outcome);
    }
});

test('automatic, list, bounce, unaddressed and unauthenticated messages are not answered', async () => {
    for (const options of [
        { extra: 'Auto-Submitted: auto-replied' },
        { extra: 'Auto-Submitted: auto-generated' },
        { extra: 'Precedence: bulk' },
        { extra: 'List-Id: list.example.com' },
        { extra: 'X-Auto-Response-Suppress: All' },
        { envelopeFrom: '<>' },
        { envelopeFrom: 'no-reply@example.com' },
        { auth: 'fail' }
    ]) {
        const store = memoryStore();
        const mailer = recorder();
        await ingest(store, mailer, 'untrusted', options);
        assert.equal(mailer.sent.length, 0, JSON.stringify(options));
    }
    const store = memoryStore();
    const mailer = recorder();
    store.seed('bcc', Buffer.from(message().replace('To: post@pdayletters.com', 'To: someone@example.com')));
    await runIngest({ ulid: 'bcc', store, tables: store, mailer, config, log: silent });
    assert.equal(mailer.sent.length, 0);
});

test('an unauthorized forward to an existing archive remains silent', async () => {
    const store = memoryStore();
    store.acl('elder.one', [{ email: 'owner@example.com', role: 'owner' }]);
    const mailer = recorder();
    assert.equal((await ingest(store, mailer, 'private', { inline: true })).reason, 'forwarder-not-on-acl');
    assert.equal(mailer.sent.length, 0);
});
