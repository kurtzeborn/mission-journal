// What the people page actually says, driven through the real script.
//
// The interesting cases are all refusals. Inviting twelve relatives at once
// means twelve chances for one of them to be a typo, and the difference
// between a page that says "3 failed" and one that names them is the
// difference between fixing it and pasting the whole list again.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { fetching, page, run, settled } from './web-dom.js';

const SLUG = 'elder.example';

const OWNER_ONLY = {
    members: [{ email: 'mum@example.com', role: 'owner', you: true, removable: false, invitedEmail: '' }],
    invites: []
};

/** A page with the script loaded and its first render finished. */
async function people({ answer, qrcode = null }) {
    const view = page({ html: 'people.html', path: `/people/${SLUG}` });
    const net = fetching(answer);
    if (qrcode) view.context.qrcode = qrcode;
    run(['quick-join.js', 'people.js'], { context: view.context, fetch: net.fetch });
    await settled();
    return { ...view, calls: net.calls };
}

const listing = (payload) => async (url, init) =>
    init?.method === 'POST' ? { status: 200, body: {} } : { status: 200, body: payload };

test('adding a person offers owned archives and reports an existing membership', async () => {
    const view = await people({
        answer: async (url, init) => {
            if (url === '/api/memberships') return { status: 200, body: { memberships: [
                { slug: SLUG, role: 'owner' },
                { slug: 'sister.example', role: 'owner', missionaryDisplayName: 'Sister Example' },
                { slug: 'other.example', role: 'reader' }
            ] } };
            if (init?.method === 'POST') return { status: 200, body: { alreadyMember: true } };
            return { status: 200, body: { members: [
                { email: 'gran@example.com', role: 'reader', removable: true }
            ], invites: [] } };
        }
    });
    await view.button('people', 'Add gran@example.com to another archive').dispatch('click');
    assert.equal(view.el('copy-dialog').open, true);
    assert.deepEqual(view.el('copy-target').children.map((option) => option.value), ['sister.example']);
    view.el('copy-target').value = 'sister.example';
    await view.el('copy-form').dispatch('submit');
    assert.equal(view.text('copy-status'), 'This person already belongs to that archive.');
    const call = view.calls.find((item) => item.method === 'POST');
    assert.deepEqual(call.body, { targetSlug: 'sister.example' });
    assert.match(call.url, /gran%40example.com\/copy$/);
});

test('adding a person reports an unavailable archive list', async () => {
    const view = await people({
        answer: async (url) => url === '/api/memberships'
            ? { status: 503, body: {} }
            : { status: 200, body: OWNER_ONLY }
    });
    await view.button('people', 'Add mum@example.com to another archive').dispatch('click');
    assert.match(view.text('copy-status'), /Could not load/);
    assert.equal(view.el('copy-submit').disabled, true);
});

describe('inviting a whole family in one sitting', () => {
    test('one address per invitation, however they were pasted', async () => {
        const view = await people({ answer: listing(OWNER_ONLY) });

        // The three shapes people actually have: a comma-separated line out of
        // an old email, a name-and-address pair from a mail client, and a
        // column copied from a spreadsheet.
        view.el('email').value =
            'grandma@example.com, uncle.bob@example.com\nAunt Kay <kay@example.com>\n\n  cousin@example.com  ';
        await view.el('invite').dispatch('submit');

        const invitationCalls = view.calls.filter((c) => c.method === 'POST');
        const invited = invitationCalls.map((c) => c.body.email);
        assert.deepEqual(invited, [
            'grandma@example.com',
            'uncle.bob@example.com',
            'kay@example.com',
            'cousin@example.com'
        ]);
        assert.deepEqual(Object.keys(invitationCalls[0].body), ['email']);
        assert.equal(view.text('invite-said'), '4 invitations sent. They work for two weeks.');
        assert.equal(view.el('email').value, '');
    });

    test('the compact action opens an invitation dialog', async () => {
        const view = await people({ answer: listing(OWNER_ONLY) });

        assert.notEqual(view.el('invite-dialog').open, true);
        await view.el('invite-open').dispatch('click');
        assert.equal(view.el('invite-dialog').open, true);
        await view.el('invite-close').dispatch('click');
        assert.equal(view.el('invite-dialog').open, false);
    });

    test('the same relative listed twice is only invited once', async () => {
        // Duplicates are the norm in a pasted list, and every one of them would
        // otherwise spend one of the day's twenty invitations to be refused.
        const view = await people({ answer: listing(OWNER_ONLY) });

        view.el('email').value = 'gran@example.com, Gran <GRAN@example.com>; gran@example.com';
        await view.el('invite').dispatch('submit');

        const invited = view.calls.filter((c) => c.method === 'POST').map((c) => c.body.email);
        assert.deepEqual(invited, ['gran@example.com']);
        assert.equal(view.text('invite-said'), 'Invitation sent. It works for two weeks.');
    });

    test('nothing recognisable means nothing is sent', async () => {
        const view = await people({ answer: listing(OWNER_ONLY) });

        view.el('email').value = '  ,  ;\n\n ';
        await view.el('invite').dispatch('submit');

        assert.equal(view.calls.filter((c) => c.method === 'POST').length, 0);
        assert.equal(view.text('invite-said'), 'No email addresses found in that.');
    });

    test('every refusal is named, in the words the server used', async () => {
        const view = await people({
            answer: async (url, init) => {
                if (init?.method !== 'POST') return { status: 200, body: OWNER_ONLY };
                const email = JSON.parse(init.body).email;
                if (email === 'nope') return { status: 400, body: { error: 'not an email address' } };
                if (email === 'mum@example.com') return { status: 400, body: { error: 'already a member' } };
                return { status: 200, body: {} };
            }
        });

        view.el('email').value = 'ok@example.com, nope, mum@example.com';
        await view.el('invite').dispatch('submit');

        assert.equal(view.text('invite-said'), 'Invitation sent. It works for two weeks.');
        assert.deepEqual(view.lines('invite-trouble'), [
            'nope — not an email address',
            'mum@example.com — already a member'
        ]);
        assert.equal(view.el('invite-trouble').hidden, false);
    });

    test('the ones that failed are left in the box to be fixed', async () => {
        // Clearing the box on a partial success throws away exactly the
        // addresses that still need an invitation.
        const view = await people({
            answer: async (url, init) => {
                if (init?.method !== 'POST') return { status: 200, body: OWNER_ONLY };
                return JSON.parse(init.body).email.startsWith('bad')
                    ? { status: 400, body: { error: 'not an email address' } }
                    : { status: 200, body: {} };
            }
        });

        view.el('email').value = 'good@example.com, bad-one@x, bad-two@y';
        await view.el('invite').dispatch('submit');

        assert.equal(view.el('email').value, 'bad-one@x\nbad-two@y');
    });

    test('hitting the daily cap says so, and says which ones missed out', async () => {
        // The cap is the one refusal an ordinary family can trip by doing
        // nothing wrong, so it has to arrive as an explanation rather than a
        // failure.
        let allowed = 2;
        const view = await people({
            answer: async (url, init) => {
                if (init?.method !== 'POST') return { status: 200, body: OWNER_ONLY };
                if (allowed-- > 0) return { status: 200, body: {} };
                return { status: 429, body: { error: 'too many invitations today, try again tomorrow' } };
            }
        });

        view.el('email').value = 'a@example.com\nb@example.com\nc@example.com';
        await view.el('invite').dispatch('submit');

        assert.equal(view.text('invite-said'), '2 invitations sent. They work for two weeks.');
        assert.deepEqual(view.lines('invite-trouble'), [
            'c@example.com — too many invitations today, try again tomorrow'
        ]);
    });

    test('the network dropping mid-list does not lose the rest of it', async () => {
        const view = await people({
            answer: async (url, init) => {
                if (init?.method !== 'POST') return { status: 200, body: OWNER_ONLY };
                return JSON.parse(init.body).email === 'b@example.com'
                    ? new Error('offline')
                    : { status: 200, body: {} };
            }
        });

        view.el('email').value = 'a@example.com, b@example.com, c@example.com';
        await view.el('invite').dispatch('submit');

        const invited = view.calls.filter((c) => c.method === 'POST').map((c) => c.body.email);
        assert.deepEqual(invited, ['a@example.com', 'b@example.com', 'c@example.com']);
        assert.deepEqual(view.lines('invite-trouble'), ['b@example.com — could not reach the server']);
        // Left ready to retry, and only that one.
        assert.equal(view.el('email').value, 'b@example.com');
    });

    test('the send button comes back even when everything failed', async () => {
        const view = await people({
            answer: async (url, init) =>
                init?.method === 'POST'
                    ? { status: 400, body: { error: 'not an email address' } }
                    : { status: 200, body: OWNER_ONLY }
        });

        view.el('email').value = 'x@example.com';
        await view.el('invite').dispatch('submit');

        assert.equal(view.el('invite-submit').disabled, false);
        assert.equal(view.text('invite-said'), 'Nothing was sent.');
    });
});

describe('reading the list of who has access', () => {
    test('uses one visible identity and keeps the account address behind an email button', async () => {
        const view = await people({
            answer: listing({
                members: [{
                    email: 'mum@example.com',
                    displayName: 'Ana Example',
                    role: 'owner',
                    you: true,
                    removable: false,
                    invitedEmail: ''
                }],
                invites: []
            })
        });

        const row = view.el('people').children[0];
        const address = row.descendants().find((child) => child.className === 'people__address');
        const hint = row.descendants().find((child) => child.className === 'hint people__email-hint');

        assert.equal(address.textContent, 'Ana Example');
        assert.equal(hint.children[0].getAttribute('aria-label'), 'Show email address for Ana Example');
        assert.equal(hint.children[0].children[0].className, 'fa-solid fa-envelope');
        assert.equal(hint.children[1].textContent, 'mum@example.com');
    });

    test('an unfamiliar address keeps its invitation address behind the email button', async () => {
        const view = await people({
            answer: listing({
                members: [
                    { email: 'mum@example.com', role: 'owner', you: true, removable: false, invitedEmail: '' },
                    {
                        email: 'g.example@gmail.com',
                        role: 'reader',
                        removable: true,
                        invitedEmail: 'grandma@aol.com'
                    }
                ],
                invites: []
            })
        });

        const rows = view.el('people').children;
        const hint = rows[1].descendants().find((child) => child.className === 'hint people__email-hint');
        const mark = hint.children[0];
        const panel = hint.children[1];

        assert.match(rows[1].textContent, /g\.example@gmail\.com/);
        assert.equal(mark.className, 'hint__mark');
        assert.equal(mark.getAttribute('aria-label'), 'Show invitation address for g.example@gmail.com');
        assert.equal(panel.className, 'hint__panel');
        assert.equal(panel.textContent, 'g.example@gmail.com\nInvited as grandma@aol.com');
        // And the one that never changed has no unnecessary disclosure.
        assert.equal(rows[0].descendants().some((child) => child.className === 'hint people__email-hint'), false);
        assert.match(rows[0].textContent, /You/);
    });

    test('a pending invitation is marked as an offer, not as access', async () => {
        const view = await people({
            answer: listing({
                members: OWNER_ONLY.members,
                invites: [{ id: 'abc', email: 'later@example.com', role: 'reader' }]
            })
        });

        assert.match(view.lines('people')[1], /Invited/);
    });

    test('shows the most recent access day without inventing one', async () => {
        const view = await people({
            answer: listing({
                members: [
                    {
                        email: 'mum@example.com',
                        role: 'owner',
                        lastAccessAt: '2026-08-16T23:58:00.000Z'
                    },
                    { email: 'gran@example.com', role: 'reader', lastAccessAt: '' }
                ],
                invites: []
            })
        });

        assert.match(view.lines('people')[0], /08\/16\/26/);
        assert.match(view.lines('people')[1], /\u2014/);
        assert.equal(
            view.el('people').children[1].children[1].getAttribute('aria-label'),
            'No access recorded'
        );
    });

    /** The pill, wherever in the name cell it ended up. */
    const pillIn = (view, i) =>
        view
            .el('people')
            .children[i].children[0].children.find((child) => String(child.className).startsWith('role'));

    test('the kind is chosen from a fixed set, never taken from the server', async () => {
        // It goes into a class attribute, which is no place to discover that
        // `role` was something this page has never heard of.
        const view = await people({
            answer: listing({
                members: [{ email: 'odd@example.com', role: 'archivist" onload="', removable: true }],
                invites: []
            })
        });

        assert.equal(pillIn(view, 0), undefined);
    });

    test('a reader who reaches the page is told why it is empty', async () => {
        const view = await people({ answer: async () => ({ status: 403, body: {} }) });

        assert.equal(view.text('state'), 'Only owners can see who has access to an archive.');
        assert.equal(view.el('everything').hidden, true);
    });

    test('the list says how many it is, so a long one can be checked', async () => {
        const view = await people({
            answer: listing({
                members: [
                    { email: 'a@example.com', role: 'owner', you: true },
                    { email: 'b@example.com', role: 'reader', removable: true }
                ],
                invites: [{ id: 'x', email: 'later@example.com', role: 'reader' }]
            })
        });

        assert.equal(view.text('people-count'), '2 people, 1 invitation waiting');
    });

    test('Remove is a glyph on screen and a word to a screen reader', async () => {
        // The list has to survive thirty relatives, and "Remove" spelled out on
        // every row is the widest thing in it. What must not shrink with it is
        // the name the button answers to.
        const view = await people({
            answer: listing({
                members: [{ email: 'gran@example.com', role: 'reader', removable: true }],
                invites: []
            })
        });

        const remove = view.button('people', 'Remove');
        assert.equal(remove.textContent, '');
        assert.equal(remove.getAttribute('aria-label'), 'Remove');
        assert.equal(remove.getAttribute('title'), 'Remove');
        assert.equal(remove.children[0].className, 'fa-solid fa-user-slash');
    });

    test('role changes and resends are compact controls with accessible names', async () => {
        const view = await people({
            answer: listing({
                members: [
                    { email: 'reader@example.com', role: 'reader', removable: true },
                    { email: 'owner@example.com', role: 'owner', removable: true }
                ],
                invites: [{ id: 'x', email: 'later@example.com', role: 'reader' }]
            })
        });

        assert.equal(view.button('people', 'Make owner').textContent, '');
        assert.equal(view.button('people', 'Make reader').textContent, '');
        assert.equal(view.button('people', 'Resend').textContent, '');
    });

    test('shows weekly and monthly digest choices as accessible calendar icons', async () => {
        const view = await people({
            answer: listing({
                members: [
                    { email: 'weekly@example.com', role: 'reader', digestFrequency: 'weekly' },
                    { email: 'monthly@example.com', role: 'reader', digestFrequency: 'monthly' },
                    { email: 'off@example.com', role: 'reader', digestFrequency: 'off' }
                ],
                invites: []
            })
        });

        const digests = [...view.el('people').children].map(
            (row) => row.descendants().find((child) => child.className === 'people__digest')
        );
        assert.equal(digests[0].getAttribute('aria-label'), 'Monthly email digest enabled');
        assert.equal(digests[0].children[0].className, 'fa-solid fa-calendar-day');
        assert.equal(digests[1].getAttribute('aria-label'), 'Email digest disabled');
        assert.equal(digests[1].children.length, 0);
        assert.equal(digests[2].getAttribute('aria-label'), 'Weekly email digest enabled');
        assert.equal(digests[2].children[0].className, 'fa-solid fa-calendar-week');
    });

    test('owners come before readers, then newer access and a stable name', async () => {
        const view = await people({
            answer: listing({
                members: [
                    {
                        email: 'zoe@example.com',
                        displayName: 'Zoe',
                        role: 'reader',
                        lastAccessAt: '2026-08-16T10:00:00Z',
                        removable: true
                    },
                    {
                        email: 'dad@example.com',
                        displayName: 'Dad',
                        role: 'owner',
                        lastAccessAt: '2026-08-14T10:00:00Z',
                        removable: true
                    },
                    {
                        email: 'elder@example.com',
                        role: 'owner',
                        verifiedMissionary: true,
                        lastAccessAt: '2026-08-15T10:00:00Z'
                    },
                    {
                        email: 'aunt@example.com',
                        displayName: 'Aunt',
                        role: 'reader',
                        lastAccessAt: '2026-08-16T10:00:00Z',
                        removable: true
                    }
                ],
                invites: [
                    { id: 'b', email: 'second@example.com', role: 'reader' },
                    { id: 'a', email: 'first@example.com', role: 'reader' }
                ]
            })
        });

        assert.deepEqual(
            [...view.el('people').children].map(
                (row) => row.descendants().find((child) => child.className === 'people__address').textContent
            ),
            [
                'elder@example.com',
                'Dad',
                'Aunt',
                'Zoe',
                'first@example.com',
                'second@example.com'
            ]
        );
    });

    test('withdrawing an invitation asks first, and asks about the invitation', async () => {
        // Removing a member and withdrawing an offer read the same on screen
        // and are not the same act. The confirmation is the only place the
        // difference is stated.
        const view = await people({
            answer: listing({
                members: OWNER_ONLY.members,
                invites: [{ id: 'abc', email: 'later@example.com', role: 'reader' }]
            })
        });

        view.context.confirmed = false;
        await view.button('people', 'Remove').dispatch('click');

        assert.equal(view.calls.filter((c) => c.method === 'DELETE').length, 0);
    });

    test('a withdrawal is addressed by invitation, never by email', async () => {
        // The invites table is keyed by token hash. Sending the address would
        // delete nothing, silently.
        const view = await people({
            answer: listing({
                members: OWNER_ONLY.members,
                invites: [{ id: 'the-hash', email: 'later@example.com', role: 'reader' }]
            })
        });

        await view.button('people', 'Remove').dispatch('click');

        const deleted = view.calls.find((c) => c.method === 'DELETE');
        assert.equal(deleted.url, `/api/members/${SLUG}/the-hash`);
    });
});

describe('inviting people in person', () => {
    const qr = () => ({
        addData(value) {
            this.value = value;
        },
        make() {},
        createDataURL() {
            return `data:image/gif;base64,${this.value}`;
        }
    });

    test('opens a reader-only QR invitation for the gathering', async () => {
        const view = await people({
            qrcode: qr,
            answer: async (url, init) => {
                if (url.endsWith('/qr') && init?.method === 'POST') {
                    return {
                        body: {
                            id: 'gathering',
                            url: 'https://pdayletters.com/join#code-1'
                        }
                    };
                }
                return { body: OWNER_ONLY };
            }
        });

        await view.el('qr-open').dispatch('click');
        await settled();

        assert.equal(view.el('qr-dialog').open, true);
        assert.match(view.el('qr-image').getAttribute('src'), /code-1/);
    });

    test('shows a spinner instead of an empty image while a cold function starts', async () => {
        let answerQr;
        const waitingForQr = new Promise((resolve) => {
            answerQr = resolve;
        });
        const view = await people({
            qrcode: qr,
            answer: async (url, init) => {
                if (url.endsWith('/qr') && init?.method === 'POST') return waitingForQr;
                return { body: OWNER_ONLY };
            }
        });

        const opening = view.el('qr-open').dispatch('click');

        assert.equal(view.el('qr-loading').hidden, false);
        assert.equal(view.el('qr-image').hidden, true);
        assert.equal(view.el('qr-image').getAttribute('src'), null);

        answerQr({
            body: {
                id: 'gathering',
                url: 'https://pdayletters.com/join#code'
            }
        });
        await opening;

        assert.equal(view.el('qr-loading').hidden, true);
        assert.equal(view.el('qr-image').hidden, false);
        assert.match(view.el('qr-image').getAttribute('src'), /code/);
    });

    test('closing the dialog revokes the gathering session', async () => {
        const view = await people({
            qrcode: qr,
            answer: async (url, init) => {
                if (url.endsWith('/qr') && init?.method === 'POST') {
                    return { body: { id: 'gathering', url: 'https://pdayletters.com/join#code' } };
                }
                if (url.endsWith('/qr/gathering') && init?.method === 'DELETE') return { body: { ok: true } };
                return { body: OWNER_ONLY };
            }
        });

        await view.el('qr-open').dispatch('click');
        await settled();
        view.el('qr-dialog').close();
        await settled();

        assert.ok(view.calls.some(
            (call) => call.url.endsWith('/qr/gathering') && call.method === 'DELETE'
        ));
    });
});

describe('sending an invitation again', () => {
    const WAITING = {
        members: OWNER_ONLY.members,
        invites: [{ id: 'the-hash', email: 'later@example.com', role: 'reader' }]
    };

    test('the button is offered on invitations and on nobody else', async () => {
        const view = await people({
            answer: listing({
                members: [
                    ...OWNER_ONLY.members,
                    { email: 'reader@example.com', role: 'reader', removable: true, invitedEmail: '' }
                ],
                invites: WAITING.invites
            })
        });

        const hasResend = (row) =>
            row.descendants().some((child) => child.getAttribute?.('aria-label') === 'Resend');
        const rows = view.el('people').children;
        assert.equal(hasResend(rows[0]), false);
        assert.equal(hasResend(rows[1]), false);
        assert.equal(hasResend(rows[2]), true);
    });

    test('it names the invitation, not the address', async () => {
        // Same reason withdrawal does: the invites table is keyed by token
        // hash, and an address would match nothing.
        const view = await people({ answer: listing(WAITING) });

        await view.button('people', 'Resend').dispatch('click');

        const sent = view.calls.find((c) => c.url.endsWith('/resend'));
        assert.equal(sent.method, 'POST');
        assert.equal(sent.url, `/api/members/${SLUG}/the-hash/resend`);
    });

    test('it does not ask first', async () => {
        // The cost of a misfire is one duplicate email to somebody already
        // being invited. A dialog in front of that is worse than the mistake.
        const view = await people({ answer: listing(WAITING) });

        view.context.confirmed = false;
        await view.button('people', 'Resend').dispatch('click');

        assert.ok(view.calls.some((c) => c.url.endsWith('/resend')));
    });

    test('a refusal is said out loud, next to the row it belongs to', async () => {
        // The failure this replaces: the button re-enabled itself, the list
        // reloaded unchanged, and nothing on the page explained why. An owner
        // presses it again, and again.
        const view = await people({
            answer: async (url, init) =>
                url.endsWith('/resend')
                    ? { status: 429, body: { error: 'too many invitations today, try again tomorrow' } }
                    : { status: 200, body: WAITING }
        });

        await view.button('people', 'Resend').dispatch('click');
        await settled();

        assert.match(view.lines('people')[1], /too many invitations today/);
    });

    test('and the button comes back so it can be tried tomorrow', async () => {
        const view = await people({
            answer: async (url) =>
                url.endsWith('/resend')
                    ? { status: 429, body: { error: 'too many invitations today, try again tomorrow' } }
                    : { status: 200, body: WAITING }
        });

        await view.button('people', 'Resend').dispatch('click');
        await settled();

        assert.equal(view.button('people', 'Resend').disabled, false);
    });

    test('a refusal the owner cannot act on links to the answer', async () => {
        // The opt-out is the one refusal an owner cannot fix and did not
        // cause, so "has asked us not to email them" reads like our bug
        // rather than the recipient's choice. The link is the whole reason
        // the questions page is anchored instead of collapsed.
        const view = await people({
            answer: async (url) =>
                url.endsWith('/resend')
                    ? { status: 403, body: { error: 'has asked us not to email them' } }
                    : { status: 200, body: WAITING }
        });

        await view.button('people', 'Resend').dispatch('click');
        await settled();

        assert.match(view.lines('people')[1], /has asked us not to email them/);
        assert.equal(view.link('people', 'Why?').href, '/faq#stop-emails');
    });

    test('the network dropping is reported rather than swallowed', async () => {
        const view = await people({
            answer: async (url) => (url.endsWith('/resend') ? new Error('offline') : { status: 200, body: WAITING })
        });

        await view.button('people', 'Resend').dispatch('click');
        await settled();

        assert.match(view.lines('people')[1], /could not reach the server/);
    });

    test('success reloads the list rather than claiming anything', async () => {
        // There is nothing honest to say. The mail has been handed to a
        // provider, which is not the same as arriving, and the row is already
        // where the owner is looking.
        const view = await people({ answer: listing(WAITING) });
        const before = view.calls.filter((c) => c.method === 'GET').length;

        await view.button('people', 'Resend').dispatch('click');
        await settled();

        assert.equal(view.calls.filter((c) => c.method === 'GET').length, before + 1);
        assert.doesNotMatch(view.lines('people')[1], /could not/);
    });
});

describe('showing that somebody is not getting their mail', () => {
    // The last line of the resend suite is the reason this exists: success
    // reloads and claims nothing, because handing mail to a provider is not
    // arriving. This is where "and it did not arrive" eventually shows up.
    const undeliverable = (delivery) =>
        listing({
            members: [
                ...OWNER_ONLY.members,
                { email: 'gran@example.com', role: 'reader', removable: true, invitedEmail: '', delivery }
            ],
            invites: []
        });

    const classesOn = (view, i) => view.el('people').children[i].classList.added;

    const markerIn = (view, i) =>
        view
            .el('people')
            .children[i].descendants()
            .find((child) => child.className === 'people__undelivered');

    test('the row is dimmed and says why, in words nobody has to look up', async () => {
        const view = await people({ answer: undeliverable('failed') });

        assert.ok(classesOn(view, 1).includes('people__row--undelivered'));

        // The row gets one icon; the actionable sentence remains available to
        // a screen reader and as the pointer tooltip.
        const marker = markerIn(view, 1);
        assert.equal(marker.textContent, '');
        assert.match(marker.getAttribute('title'), /Mail is not reaching this address/);
        assert.match(marker.getAttribute('title'), /Check the spelling/);
        assert.equal(marker.getAttribute('aria-label'), marker.getAttribute('title'));
    });

    test('one sentence, whatever the provider called it', async () => {
        // The three-way split came out again: we cannot reliably tell a
        // suppression from a bounce over this API, and the owner's remedy is
        // the same either way.
        const bounced = await people({ answer: undeliverable('bounced') });
        const failed = await people({ answer: undeliverable('failed') });

        assert.equal(bounced.lines('people')[1], failed.lines('people')[1]);
    });

    test('everybody else looks exactly as they did', async () => {
        const view = await people({ answer: undeliverable('bounced') });

        assert.deepEqual(classesOn(view, 0), []);
        assert.doesNotMatch(view.lines('people')[0], /not reaching/);
    });

    test('a healthy list is unmarked from top to bottom', async () => {
        const view = await people({ answer: listing(OWNER_ONLY) });

        assert.deepEqual(classesOn(view, 0), []);
    });
});
