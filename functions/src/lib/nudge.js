// Advice for an authenticated forwarder whose first letter cannot establish
// an archive. The specialized response retains the accepted existence signal.
import { TABLES } from './tables.js';
import { POST_ADDRESS } from './offer.js';
import { HUMAN_ADDRESS, escapeHtml, wrapEmailHtml, mailFrom } from './mail.js';

export const NUDGE = { attach: 'attach', rebuilt: 'rebuilt' };
const SIGNATURE = 'Pday Letters';

export function nudgeEmail({ author, baseUrl, kind = NUDGE.attach, askUrl = '', requester = '' }) {
    const faq = `${String(baseUrl ?? '').replace(/\/$/, '')}/faq#forward-did-nothing`;
    const instructions = `${String(baseUrl ?? '').replace(/\/$/, '')}/faq#forward-as-attachment`;
    const rebuilt = kind === NUDGE.rebuilt;
    const subject = rebuilt
        ? 'We could not verify the attached email'
        : 'Please attach the original email to start the archive';
    const intro = rebuilt
        ? `We received an attached email identified as from ${author}, but could not verify it. This can happen when a mail program changes the original message. To start an archive from a forward, we need to verify the original.`
        : `We received a forwarded letter identified as from ${author}, but the original email from the missionary was not included as an attachment. An ordinary forward does not provide the verification needed to start an archive from that letter.`;
    const steps = rebuilt
        ? `Try forwarding the original email again as an attachment from another mail program, such as Outlook on the web. Send it to ${POST_ADDRESS}. Attach the email itself, not just its photos.`
        : `Open the missionary's original email in your inbox. Choose "Forward as attachment" and send it to ${POST_ADDRESS}. Attach the email itself, not just its photos. Some phone apps do not offer this option; try a browser or computer.`;
    const vouch = askUrl
        ? `An alternative archive setup option would be to ask ${author} to vouch for you: open the link below and choose to send the request. We will ask them to forward a setup link to ${requester || 'you'}. Sign in with that link to set up the archive, then forward the letter again.`
        : `The option to ask the missionary to vouch is unavailable in this email. For help, write to ${HUMAN_ADDRESS}.`;
    const paragraphs = [
        intro,
        steps,
        `Attachment instructions: ${instructions}`,
        `If the attached email is accepted, check your inbox and spam folder for a setup link. If it does not arrive, write to ${HUMAN_ADDRESS}.`,
        vouch,
        ...(askUrl ? [askUrl] : []),
        'We limit automatic replies, so another attempt may not receive a reply.',
        `Help: ${faq}`,
        SIGNATURE
    ];
    const html = wrapEmailHtml(paragraphs.map((paragraph) => {
        if (paragraph === askUrl && askUrl) return `<p><a href="${escapeHtml(askUrl)}">Ask your missionary</a></p>`;
        if (paragraph === `Attachment instructions: ${instructions}`) return `<p><a href="${escapeHtml(instructions)}">Attachment instructions</a></p>`;
        if (paragraph === `Help: ${faq}`) return `<p>Help: <a href="${escapeHtml(faq)}">troubleshooting guide</a></p>`;
        const content = escapeHtml(paragraph).replaceAll(POST_ADDRESS, `<a href="mailto:${POST_ADDRESS}">${POST_ADDRESS}</a>`).replaceAll(HUMAN_ADDRESS, `<a href="mailto:${HUMAN_ADDRESS}">${HUMAN_ADDRESS}</a>`);
        return `<p>${content}</p>`;
    }));
    return { subject, text: paragraphs.join('\n\n'), html };
}

// Operator-initiated advice uses the legacy lock; automated ingest uses the
// shared bounded reservations in failure-response.js instead.
export async function nudgeOnce({
    tables, mailer, to, author, slug, baseUrl = '', kind = NUDGE.attach,
    askUrl = '', now = () => new Date(), log = console
}) {
    if (!tables || !mailer || !to || !slug) return { status: 'skipped' };
    const recipient = String(to).toLowerCase();
    const first = await tables.insertEntity(TABLES.nudges, {
        partitionKey: recipient, rowKey: `${slug}:${kind}`,
        sentAt: now().toISOString(), author: author ?? ''
    });
    if (!first) {
        log.info?.('nudge: already advised, staying quiet', { slug, kind });
        return { status: 'duplicate' };
    }
    return sendNudge({ mailer, to: recipient, author, slug, baseUrl, kind, askUrl, log });
}

export async function sendNudge({ mailer, to, author, slug, baseUrl = '', kind = NUDGE.attach, askUrl = '', log = console }) {
    const recipient = String(to).toLowerCase();
    const body = nudgeEmail({ author, baseUrl, kind, askUrl, requester: recipient });
    const result = await mailer.send({
        from: mailFrom(POST_ADDRESS), to: recipient, ...body,
        headers: { 'Auto-Submitted': 'auto-replied' }, log
    });
    log.info?.('nudge: sent', { slug, kind, status: result.status });
    return { status: result.status };
}

export async function forgetNudge({ tables, to, slug, kind = NUDGE.attach }) {
    if (!tables || !to || !slug) return false;
    await tables.deleteEntity(TABLES.nudges, String(to).toLowerCase(), `${slug}:${kind}`);
    return true;
}
