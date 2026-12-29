import { createHash } from 'node:crypto';
import { addressParser } from 'postal-mime';
import { TABLES } from './tables.js';
import { POST_ADDRESS } from './offer.js';

export const RESPONSE_HOURLY_RECIPIENT_LIMIT = 6;
export const RESPONSE_DAILY_GLOBAL_LIMIT = 100;
const PREFIX = 'failure-reply:';
const MESSAGE_PARTITION = `${PREFIX}message`;
const GLOBAL_PARTITION = `${PREFIX}rolling`;
const DAY_MS = 24 * 60 * 60 * 1000;
const hash = (value) => createHash('sha256').update(value).digest('hex');

// Only answer a person who explicitly addressed the service, not a list, an
// automatic message, a bounce, or an unauthenticated envelope.
export function mayRespond({ headers, envelopeFrom }) {
    const envelope = String(envelopeFrom ?? '').trim().toLowerCase();
    if (!envelope || envelope === '<>' || /^(?:<?)(?:mailer-daemon|postmaster|no-?reply)@/i.test(envelope)) return false;
    const fields = (headers ?? []).map((h) => ({
        key: String(h.key ?? '').toLowerCase(),
        value: String(h.value ?? '')
    }));
    if (fields.some((h) => h.key === 'auto-submitted' && !/^no(?:\s*;|$)/i.test(h.value.trim()))) return false;
    if (fields.some((h) => h.key === 'precedence' && /^(bulk|list|junk|auto[-_]reply)\b/i.test(h.value.trim()))) return false;
    if (fields.some((h) => ['list-id', 'list-post', 'list-unsubscribe', 'x-autoreply', 'x-autorespond'].includes(h.key))) return false;
    if (fields.some((h) => h.key === 'x-auto-response-suppress' && /\b(?:all|autoreply)\b/i.test(h.value))) return false;
    try {
        return fields
            .filter((h) => h.key === 'to' || h.key === 'cc')
            .flatMap((h) => addressParser(h.value, { flatten: true }))
            .some((address) => String(address.address ?? '').toLowerCase() === POST_ADDRESS);
    } catch {
        return false;
    }
}

async function reserveSlot(tables, partitionKey, prefix, count, at) {
    for (let slot = 0; slot < count; slot++) {
        if (await tables.insertEntity(TABLES.nudges, {
            partitionKey, rowKey: `${prefix}:${slot}`, at
        })) return true;
    }
    return false;
}

// A single conditional-update row makes the 24-hour cap atomic across hosts
// and prevents a fixed UTC-midnight boundary from doubling the allowance.
async function reserveGlobal(tables, at) {
    const time = Date.parse(at);
    for (let attempt = 0; attempt < 128; attempt++) {
        const row = await tables.getEntity(TABLES.nudges, GLOBAL_PARTITION, 'global');
        let times = [];
        if (row) {
            times = JSON.parse(row.times);
            if (!Array.isArray(times) || times.some((value) => !Number.isFinite(value))) {
                throw new Error('invalid global failure-response reservations');
            }
            times = times.filter((value) => value > time - DAY_MS);
        }
        if (times.length >= RESPONSE_DAILY_GLOBAL_LIMIT) return false;
        const entity = { partitionKey: GLOBAL_PARTITION, rowKey: 'global', times: JSON.stringify([...times, time]) };
        const reserved = row
            ? await tables.replaceEntityIfMatch(TABLES.nudges, entity, row.etag)
            : await tables.insertEntity(TABLES.nudges, entity);
        if (reserved) return true;
    }
    throw new Error('global failure-response reservations are contended');
}

// Reservations precede delivery. An ambiguous timeout is never retried for
// the same inbound message, but another attempt may be answered within the
// limits. Atomic inserts keep concurrent hosts inside the same limits.
export async function reserveFailureResponse({ tables, recipient, reason, ulid, now = () => new Date() }) {
    if (!tables || !recipient || !reason || !ulid) return { status: 'unavailable' };
    const at = now().toISOString();
    const day = at.slice(0, 10);
    const hour = at.slice(11, 13);
    const minute = at.slice(14, 16);
    const partitionKey = `${PREFIX}${day}`;
    const person = hash(recipient.toLowerCase());
    if (await tables.getEntity(TABLES.nudges, MESSAGE_PARTITION, ulid)) return { status: 'duplicate' };
    if (!await tables.insertEntity(TABLES.nudges, {
        partitionKey, rowKey: `minute:${hour}:${minute}:${person}:${reason}`, at
    })) return { status: 'rate-limited' };
    if (!await reserveSlot(tables, partitionKey, `person:${hour}:${person}`, RESPONSE_HOURLY_RECIPIENT_LIMIT, at)) {
        return { status: 'rate-limited' };
    }
    if (!await reserveGlobal(tables, at)) {
        return { status: 'rate-limited' };
    }
    if (!await tables.insertEntity(TABLES.nudges, {
        partitionKey: MESSAGE_PARTITION, rowKey: ulid, at
    })) return { status: 'duplicate' };
    return { status: 'reserved' };
}

// Keep message dedupe for the inbox lifetime; do not touch legacy nudge rows.
export async function sweepFailureResponses({ tables, now = () => new Date(), dryRun = false, log = console }) {
    const cutoff = now().getTime() - 30 * 86400_000;
    const rows = await tables.listEntities(TABLES.nudges);
    let deleted = 0;
    let failed = 0;
    for (const row of rows) {
        if (!/^failure-reply:(?:message|\d{4}-\d{2}-\d{2})$/.test(String(row.partitionKey))) continue;
        const at = Date.parse(row.at);
        if (!Number.isFinite(at) || at >= cutoff) continue;
        try {
            if (!dryRun) await tables.deleteEntity(TABLES.nudges, row.partitionKey, row.rowKey);
            deleted++;
        } catch (error) {
            failed++;
            log.error?.('failure-reply: could not remove expired reservation', { error: error.message });
        }
    }
    return { deleted, failed };
}
