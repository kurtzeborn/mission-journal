// The people page: who can read one archive, and the controls to change it.
//
// Everything drawn here is decided by the server. `removable` arrives on each
// row already computed, and the buttons are drawn from it rather than from any
// rule restated in this file -- a second copy of the policy would drift, and it
// would drift in the direction of offering a button that then fails. The API
// re-checks all of it on every call regardless; this decides what to draw, not
// who is allowed to do it.

/* global Confirm, QuickJoin */

(() => {
    'use strict';

    // `/people/<slug>`. Read from the path rather than a query string so the
    // page has the same shape as the archive it belongs to.
    const slug = decodeURIComponent(window.location.pathname.split('/').filter(Boolean)[1] ?? '');

    const $ = (id) => document.getElementById(id);
    const state = $('state');

    const show = (message) => {
        state.textContent = message;
        state.hidden = false;
        $('everything').hidden = true;
    };

    const api = (path, init) =>
        fetch(`/api/members/${encodeURIComponent(slug)}${path}`, {
            cache: 'no-store',
            ...init
        });

    let copyPerson = null;
    let copySession = 0;
    async function openCopy(person) {
        const session = ++copySession;
        copyPerson = person;
        const dialog = $('copy-dialog');
        const target = $('copy-target');
        target.replaceChildren();
        $('copy-person').textContent = person.displayName || person.email;
        $('copy-status').textContent = 'Loading archives...';
        $('copy-submit').disabled = true;
        dialog.showModal();
        try {
            const response = await fetch('/api/memberships', { cache: 'no-store' });
            if (!response.ok) throw new Error('memberships unavailable');
            const { memberships } = await response.json();
            if (!Array.isArray(memberships)) throw new Error('invalid memberships');
            if (session !== copySession) return;
            for (const archive of memberships.filter((item) => item.role === 'owner' && item.slug !== slug)) {
                const option = document.createElement('option');
                option.value = archive.slug;
                option.textContent = archive.missionaryDisplayName || archive.slug;
                target.appendChild(option);
            }
            $('copy-status').textContent = target.children.length ? '' : 'You do not own another archive.';
            $('copy-submit').disabled = !target.children.length;
        } catch {
            if (session === copySession) $('copy-status').textContent = 'Could not load your archives. Close and try again.';
        }
    }

    $('copy-dialog').addEventListener('close', () => { copySession++; });
    $('copy-close').addEventListener('click', () => $('copy-dialog').close());
    $('copy-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!copyPerson || !$('copy-target').value) return;
        const session = copySession;
        $('copy-submit').disabled = true;
        $('copy-status').textContent = 'Adding reader...';
        try {
            const response = await api(`/${encodeURIComponent(copyPerson.email)}/copy`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ targetSlug: $('copy-target').value })
            });
            const result = await response.json();
            if (session !== copySession) return;
            if (!response.ok) {
                $('copy-status').textContent = result.error || 'Could not add this person.';
            } else if (result.alreadyMember) {
                $('copy-status').textContent = 'This person already belongs to that archive.';
            } else if (result.indexPending) {
                $('copy-status').textContent = 'Access was added, but their archive list could not be updated. Contact support.';
            } else {
                $('copy-status').textContent = 'Reader added to that archive.';
            }
        } catch {
            if (session === copySession) $('copy-status').textContent = 'Could not reach the server. Please try again.';
        } finally {
            if (session === copySession) $('copy-submit').disabled = false;
        }
    });

    // What an undeliverable address looks like to the person reading it, in
    // the terms they can act in. Not the provider's vocabulary: "suppressed"
    // is a fact about Cloudflare's account list, and the owner's question is
    // only ever "is my mother getting these".
    //
    // One sentence for every cause. There were briefly three -- a bounce, a
    // suppression and a plain failure -- and the split did not survive contact
    // with the fact that we cannot reliably tell them apart. It also does not
    // matter: the remedy an owner has is the same in all three cases, which is
    // to check the address and then ask the person directly.
    //
    // Deliberately non-accusatory about the recipient, because the most likely
    // cause is that they pressed a spam button once, years ago, on something
    // else entirely.
    const UNDELIVERED = 'Mail is not reaching this address. Check the spelling, or ask them for another one.';

    const accessDate = (value) => {
        const at = new Date(value);
        if (Number.isNaN(at.getTime())) return '';
        return new Intl.DateTimeFormat('en-US', {
            year: '2-digit',
            month: '2-digit',
            day: '2-digit',
            timeZone: 'UTC'
        }).format(at);
    };

    const fullAccessDate = (value) => {
        const at = new Date(value);
        if (Number.isNaN(at.getTime())) return '';
        return new Intl.DateTimeFormat(undefined, {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            timeZone: 'UTC'
        }).format(at);
    };

    const badge = (label, kind) => {
        const el = document.createElement('span');
        el.className = `role role--${kind}`;
        el.textContent = label;
        return el;
    };

    // Kept out of the markup. Every one of these strings is either an address
    // somebody typed or a name somebody typed, so nothing here builds HTML.
    function row(person) {
        const item = document.createElement('li');
        item.className = 'people__row';

        // Dimmed rather than badged, like a hidden letter: the row is still a
        // real person with real access, and the point is that the eye lands on
        // it without the list acquiring a column that is blank for everybody
        // else.
        if (person.delivery) item.classList.add('people__row--undelivered');

        const who = document.createElement('span');
        who.className = 'people__who';

        // Its own element so the row can be dimmed without dimming the marker
        // that says why: opacity on the parent is not something a child undoes.
        const address = document.createElement('span');
        address.className = 'people__address';
        address.textContent = person.displayName || person.email;
        address.title = person.displayName || person.email;
        who.appendChild(address);

        // Reader is the ordinary state and earns no badge. Only the states an
        // owner needs to notice take horizontal space.
        if (!person.pending && person.verifiedMissionary) {
            who.appendChild(badge('Missionary', 'missionary'));
        } else if (!person.pending && person.you) {
            who.appendChild(badge('You', 'you'));
        } else if (!person.pending && person.role === 'owner') {
            who.appendChild(badge('Owner', 'owner'));
        }

        // An icon rather than a second line. Its full sentence remains the
        // accessible name and the pointer tooltip.
        if (person.delivery) {
            const bad = document.createElement('span');
            bad.className = 'people__undelivered';
            bad.setAttribute('title', UNDELIVERED);
            bad.setAttribute('aria-label', UNDELIVERED);
            const warning = document.createElement('i');
            warning.className = 'fa-solid fa-triangle-exclamation';
            warning.setAttribute('aria-hidden', 'true');
            bad.appendChild(warning);
            who.appendChild(bad);
        }

        // When a provider name is available, the address moves behind one
        // envelope rather than consuming a second line. A changed invitation
        // address uses the same disclosure even when there is no provider name.
        if (person.displayName || person.invitedEmail) {
            const label = person.displayName
                ? `Show email address for ${person.displayName}`
                : `Show invitation address for ${person.email}`;
            const hint = document.createElement('details');
            hint.className = 'hint people__email-hint';
            hint.setAttribute('name', 'invitation-address');

            const mark = document.createElement('summary');
            mark.className = 'hint__mark';
            mark.setAttribute('aria-label', label);
            mark.setAttribute('title', label);
            const envelope = document.createElement('i');
            envelope.className = 'fa-solid fa-envelope';
            envelope.setAttribute('aria-hidden', 'true');
            mark.appendChild(envelope);

            const panel = document.createElement('div');
            panel.className = 'hint__panel';
            panel.textContent = person.invitedEmail
                ? `${person.email}\nInvited as ${person.invitedEmail}`
                : person.email;

            hint.appendChild(mark);
            hint.appendChild(panel);
            who.appendChild(hint);
        }

        item.appendChild(who);

        const access = document.createElement('span');
        access.className = 'people__access';

        if (person.pending) {
            access.textContent = 'Invited';
            access.setAttribute('aria-label', 'Invitation not yet accepted');
        } else if (accessDate(person.lastAccessAt)) {
            const time = document.createElement('time');
            time.dateTime = person.lastAccessAt;
            time.textContent = accessDate(person.lastAccessAt);
            time.title = fullAccessDate(person.lastAccessAt);
            time.setAttribute('aria-label', `Last viewed ${fullAccessDate(person.lastAccessAt)}`);
            access.appendChild(time);
        } else {
            access.textContent = '\u2014';
            access.setAttribute('aria-label', 'No access recorded');
        }
        item.appendChild(access);

        const digest = document.createElement('span');
        digest.className = 'people__digest';
        const digestKind =
            person.digestFrequency === 'weekly'
                ? { icon: 'fa-calendar-week', label: 'Weekly email digest enabled' }
                : person.digestFrequency === 'monthly'
                  ? { icon: 'fa-calendar-day', label: 'Monthly email digest enabled' }
                  : null;
        if (digestKind) {
            digest.setAttribute('aria-label', digestKind.label);
            digest.setAttribute('title', digestKind.label);
            const digestIcon = document.createElement('i');
            digestIcon.className = `fa-solid ${digestKind.icon}`;
            digestIcon.setAttribute('aria-hidden', 'true');
            digest.appendChild(digestIcon);
        } else {
            digest.setAttribute('aria-label', 'Email digest disabled');
        }
        item.appendChild(digest);

        const controls = document.createElement('span');
        controls.className = 'people__controls';

        // Where a refused action says why. Lives in the row rather than in the
        // form's status line at the bottom of the page, because the answer to
        // "why did nothing happen" has to be next to the thing that did
        // nothing.
        const trouble = document.createElement('span');
        trouble.className = 'note people__trouble';
        trouble.hidden = true;

        if (!person.pending) {
            const copy = document.createElement('button');
            copy.type = 'button';
            copy.className = 'button button--quiet button--compact button--icon';
            copy.setAttribute('aria-label', `Add ${person.displayName || person.email} to another archive`);
            copy.title = 'Add to another archive';
            const icon = document.createElement('i');
            icon.className = 'fa-solid fa-user-plus';
            icon.setAttribute('aria-hidden', 'true');
            copy.appendChild(icon);
            copy.addEventListener('click', () => openCopy(person));
            controls.appendChild(copy);
        }

        if (!person.pending && person.removable) {
            controls.appendChild(
                button(person.role === 'owner' ? 'Make reader' : 'Make owner', async () => {
                    await api(`/${encodeURIComponent(person.email)}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ role: person.role === 'owner' ? 'reader' : 'owner' })
                    });
                }, trouble, person.role === 'owner' ? 'fa-book-open' : 'fa-key')
            );
        }

        if (person.pending) {
            controls.appendChild(
                button('Resend', async () => {
                    // No confirmation. The consequence of an accidental press
                    // is one duplicate email to somebody who was already being
                    // invited, which is a smaller cost than a dialog in front
                    // of the button people came here to press.
                    const response = await api(`/${encodeURIComponent(person.id)}/resend`, {
                        method: 'POST'
                    });
                    if (response.ok) return;

                    // The refusals this one can actually hit are the daily cap
                    // and an opt-out, both of which are about the recipient
                    // rather than about the owner doing something wrong.
                    const body = await response.json().catch(() => ({}));
                    return body.error ?? 'could not send that again';
                }, trouble, 'fa-rotate-right')
            );
        }

        if (person.pending || person.removable) {
            controls.appendChild(
                button('Remove', async () => {
                    // The one destructive control on the page, and the one
                    // whose consequence is invisible: the person is simply
                    // gone the next time they look.
                    const identity = person.displayName
                        ? `${person.displayName} (${person.email})`
                        : person.email;
                    const sure = person.pending
                        ? {
                              question: `Withdraw the invitation to ${identity}?`,
                              action: 'Withdraw'
                          }
                        : {
                              question: `Remove ${identity} from this archive?`,
                              detail:
                                  'They will no longer be able to read the letters. ' +
                                  'Nothing is emailed to them.',
                              action: 'Remove'
                          };
                    if (!(await Confirm.ask(sure))) return 'canceled';
                    await api(`/${encodeURIComponent(person.pending ? person.id : person.email)}`, {
                        method: 'DELETE'
                    });
                }, trouble, 'fa-user-slash')
            );
        }

        item.appendChild(controls);
        item.appendChild(trouble);

        return item;
    }

    // Refusals that are true but read like a malfunction unless you know the
    // rule behind them. The questions page has the rule; these are the anchors
    // that reach it. An owner told "has asked us not to email them" about
    // their own mother is owed the sentence explaining that it was her doing
    // and not ours.
    const EXPLAINED = {
        'has asked us not to email them': '/faq#stop-emails',
        'too many invitations today, try again tomorrow': '/faq#adding-family'
    };

    // An action may return a string to mean "this did not happen, and here is
    // why". Anything else means it did, and the list is reloaded to show it.
    //
    // `canceled` is the one string that reports nothing, because the person
    // who dismissed the confirmation already knows what they chose.
    function button(label, action, trouble, icon = '') {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = icon
            ? 'button button--quiet button--compact button--icon'
            : 'button button--quiet button--compact';
        el.textContent = icon ? '' : label;
        if (icon) {
            el.setAttribute('aria-label', label);
            el.setAttribute('title', label);
            const glyph = document.createElement('i');
            glyph.className = `fa-solid ${icon}`;
            glyph.setAttribute('aria-hidden', 'true');
            el.appendChild(glyph);
        }
        el.addEventListener('click', async () => {
            el.disabled = true;
            if (trouble) trouble.hidden = true;

            let outcome;
            try {
                outcome = await action();
            } catch {
                outcome = 'could not reach the server';
            }

            if (typeof outcome === 'string') {
                el.disabled = false;
                if (trouble && outcome !== 'canceled') {
                    trouble.textContent = `${outcome} `;
                    if (EXPLAINED[outcome]) {
                        const why = document.createElement('a');
                        why.href = EXPLAINED[outcome];
                        why.textContent = 'Why?';
                        trouble.appendChild(why);
                    }
                    trouble.hidden = false;
                }
                return;
            }

            await load();
        });
        return el;
    }

    async function load() {
        let response;
        try {
            response = await api('');
        } catch {
            show('Could not load this page. Please try again.');
            return;
        }

        if (response.status === 401) {
            // Through the chooser, never straight at a provider. There are two
            // now, and sending a Google owner to Microsoft strands them on an
            // account that has never heard of this archive -- with a page that
            // then tells them, correctly and uselessly, that they are not the
            // owner.
            location.href = `/login.html?post_login_redirect_uri=${encodeURIComponent(location.pathname)}`;
            return;
        }
        if (response.status === 403) {
            show('Only owners can see who has access to an archive.');
            return;
        }
        if (!response.ok) {
            show('This archive is not available to you.');
            return;
        }

        const payload = await response.json();
        const list = $('people');
        list.textContent = '';

        // Owners first, then whoever came most recently. People with no visit
        // yet fall to the end of their role, and names make equal timestamps
        // deterministic rather than preserving storage order.
        const rank = (p) => (p.role === 'owner' ? 0 : 1);
        const ordered = (people) =>
            [...people].sort(
                (a, b) =>
                    rank(a) - rank(b) ||
                    String(b.lastAccessAt ?? '').localeCompare(String(a.lastAccessAt ?? '')) ||
                    String(a.displayName || a.email).localeCompare(String(b.displayName || b.email))
            );

        for (const person of ordered(payload.members)) list.appendChild(row(person));
        // Invitations after members, and marked, because an invitation is an
        // offer rather than access and the difference has to be visible.
        for (const invited of ordered(payload.invites)) list.appendChild(row({ ...invited, pending: true }));

        // So a long list can be checked against a number rather than counted.
        const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
        $('people-count').textContent = payload.invites.length
            ? `${count(payload.members.length, 'person', 'people')}, ` +
              `${count(payload.invites.length, 'invitation', 'invitations')} waiting`
            : count(payload.members.length, 'person', 'people');

        state.hidden = true;
        $('everything').hidden = false;
    }

    // Pulls addresses out of whatever got pasted.
    //
    // Written to accept the shapes people actually have rather than to be a
    // parser: a comma-separated line out of an old email, a column copied from
    // a spreadsheet, `Aunt Kay <kay@example.com>` straight from a mail client,
    // or all three at once. Names and stray punctuation are dropped rather
    // than rejected, because a paste that fails wholesale over one trailing
    // semicolon sends somebody back to retype the lot.
    //
    // Nothing here decides whether an address is real. That is the server's
    // job and it does it again anyway; this only decides where one address
    // ends and the next begins.
    function parseAddresses(text) {
        const found = [];
        for (const chunk of String(text ?? '').split(/[\n,;]+/)) {
            // The angle-bracket form wins when present: `Kay <kay@x.com>` has
            // a name that could otherwise be mistaken for an address.
            const angled = chunk.match(/<([^>]*)>/);
            const candidate = (angled ? angled[1] : chunk).trim().replace(/^["']|["']$/g, '');
            if (candidate) found.push(candidate.toLowerCase());
        }
        // Deduped because the same relative appears twice in a pasted list far
        // more often than not, and every duplicate would otherwise spend one
        // of the day's twenty invitations to be refused.
        return [...new Set(found)];
    }

    async function invite(event) {
        event.preventDefault();
        const said = $('invite-said');
        const trouble = $('invite-trouble');
        const submit = $('invite-submit');

        trouble.textContent = '';
        trouble.hidden = true;

        const addresses = parseAddresses($('email').value);
        if (!addresses.length) {
            said.textContent = 'No email addresses found in that.';
            return;
        }

        submit.disabled = true;
        const refused = [];
        let sent = 0;

        // One at a time, deliberately.
        //
        // The daily cap is a read-then-check with no atomic counter behind it,
        // so a dozen requests in flight together can each read the same count
        // and all pass. Sequential sending is what makes the cap mean exactly
        // what it says on the path most likely to reach it. It is also the
        // only way to tell somebody *which* addresses failed.
        for (const email of addresses) {
            said.textContent =
                addresses.length > 1
                    ? `Sending ${sent + refused.length + 1} of ${addresses.length}\u2026`
                    : 'Sending\u2026';

            let response;
            try {
                response = await api('', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email })
                });
            } catch {
                refused.push({ email, why: 'could not reach the server' });
                continue;
            }

            const body = await response.json().catch(() => ({}));
            if (response.ok) {
                sent++;
                continue;
            }

            // The server's own words. Every refusal it produces is already a
            // sentence written for the person reading it, and translating them
            // here would mean maintaining the same list twice.
            refused.push({ email, why: body.error ?? 'did not go through' });
        }

        submit.disabled = false;

        // Deliberately does not claim the mail arrived. It has been handed to
        // the provider, which is a different thing, and telling somebody their
        // invitation was delivered when it went to spam sends them looking in
        // the wrong place.
        said.textContent = sent
            ? `${sent === 1 ? 'Invitation' : `${sent} invitations`} sent. ${sent === 1 ? 'It works' : 'They work'} for two weeks.`
            : 'Nothing was sent.';

        // Named one by one rather than counted. "3 failed" is the message that
        // makes somebody paste the whole list again to find out which three.
        for (const { email, why } of refused) {
            const line = document.createElement('li');
            line.textContent = `${email} \u2014 ${why}`;
            trouble.appendChild(line);
        }
        trouble.hidden = refused.length === 0;

        // Only cleared when the whole list went through. Leaving the refusals
        // in the box is what lets somebody fix a typo and press send again,
        // and clearing it would throw away the addresses that still need one.
        if (!refused.length) {
            $('email').value = '';
            $('invite-dialog').close();
        }
        else $('email').value = refused.map((r) => r.email).join('\n');

        await load();
    }

    if (!slug) {
        show('No archive was named.');
    } else {
        $('back').href = `/${encodeURIComponent(slug)}/`;
        $('invite-open').addEventListener('click', () => {
            $('invite-said').textContent = '';
            $('invite-trouble').textContent = '';
            $('invite-trouble').hidden = true;
            $('invite-dialog').showModal();
        });
        $('invite-close').addEventListener('click', () => $('invite-dialog').close());
        $('invite').addEventListener('submit', invite);
        QuickJoin.mount(slug);
        load();
    }
})();
