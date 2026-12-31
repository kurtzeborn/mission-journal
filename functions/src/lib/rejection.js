// Generic explanations do not disclose whether an archive exists or who can
// access it. Ingest authenticates the sender and reserves a response first.
import { POST_ADDRESS } from './offer.js';
import { HUMAN_ADDRESS, escapeHtml, wrapEmailHtml, mailFrom } from './mail.js';

export const TOLD = {
    noOriginal: 'no-recoverable-original',
    notMissionary: 'author-not-missionary'
};

export const isTold = (reason) => Object.values(TOLD).includes(reason);

export function rejectionEmail({ baseUrl = '', reason, author = '' }) {
    const faq = `${String(baseUrl).replace(/\/$/, '')}/faq#forward-did-nothing`;
    const instructions = `${String(baseUrl).replace(/\/$/, '')}/faq#forward-as-attachment`;
    const subject = 'We could not identify the forwarded letter';
    const paragraphs = [
        'We could not identify a missionary email in the message you sent, so it was not added to Pday Letters.',
        ...(reason === TOLD.notMissionary && author
            ? [`The sender we found was ${author}, not a missionary address. This can happen when a forward no longer includes the original sender.`]
            : []),
        `Open the missionary's original email in your inbox. To start an archive, choose "Forward as attachment" and send it to ${POST_ADDRESS}. Attach the original email itself, not just its photos. Some phone apps do not offer this option; try a browser or computer.`,
        `Attachment instructions: ${instructions}`,
        "If you already have access to the missionary's archive, an ordinary forward can work when it includes the original sender's details.",
        `If you need help, write to ${HUMAN_ADDRESS}.`,
        'We limit automatic replies, so another attempt may not receive a reply.',
        `Help: ${faq}`,
        'Pday Letters'
    ];
    const html = wrapEmailHtml(paragraphs.map((p) => {
        if (p === `Attachment instructions: ${instructions}`) return `<p><a href="${escapeHtml(instructions)}">Attachment instructions</a></p>`;
        if (p === `Help: ${faq}`) return `<p>Help: <a href="${escapeHtml(faq)}">troubleshooting guide</a></p>`;
        return `<p>${escapeHtml(p)}</p>`;
    }));
    return { subject, text: paragraphs.join('\n\n'), html };
}

export async function explainRejection({ mailer, to, reason, author = '', baseUrl = '', log = console }) {
    if (!mailer || !to || !isTold(reason)) return { status: 'skipped' };
    const body = rejectionEmail({ baseUrl, reason, author });
    const result = await mailer.send({
        from: mailFrom(POST_ADDRESS),
        to: String(to).toLowerCase(),
        ...body,
        headers: { 'Auto-Submitted': 'auto-replied' },
        log
    });
    log.info?.('rejection: explained', { reason, status: result.status });
    return { status: result.status };
}
