// The nightly sweep of finished counting rows.
//
// 03:45 UTC, deliberately after `purge` at 03:15 and deliberately not on the
// hour. The two do not interact -- one works on blobs and one on a table --
// but running them back to back keeps the whole night's housekeeping in one
// place in the logs.
//
// `runOnStartup` is off, for the reason it is off on `purge`: a job that
// deletes should not fire because somebody deployed.

import { app } from '@azure/functions';
import { tableStore } from '../lib/clients.js';
import { sweepArrivals, sweepVisits } from '../lib/sweep.js';
import { sweepFailureResponses } from '../lib/failure-response.js';
import { setting } from '../lib/settings.js';

async function handler(timer, context) {
    // Opt-in, so forgetting it can only cause the sweep to run, never cause
    // it to quietly stop. Same reasoning as `PURGE_DRY_RUN`.
    const dryRun = setting('SWEEP_DRY_RUN', '') === 'true';
    const tables = tableStore();

    const result = await sweepArrivals({ tables, log: context, dryRun });

    context.log('sweep: cleared finished arrival rows', {
        scanned: result.scanned,
        deleted: result.deleted,
        kept: result.kept,
        failed: result.failed,
        oldest: result.oldest,
        dryRun,
        pastDue: Boolean(timer?.isPastDue)
    });

    // Sequential, and reported separately: one clears old arrival counters and
    // one normalizes any legacy visit rows. Either can fail without hiding the
    // other result.
    const visits = await sweepVisits({ tables, log: context, dryRun });

    context.log('sweep: normalized visit rows', {
        scanned: visits.scanned,
        deleted: visits.deleted,
        kept: visits.kept,
        failed: visits.failed,
        migrated: visits.migrated,
        oldest: visits.oldest,
        dryRun
    });

    const failureReplies = await sweepFailureResponses({ tables, log: context, dryRun });
    context.log('sweep: cleared expired failure response reservations', { ...failureReplies, dryRun });
    return { arrivals: result, visits, failureReplies };
}

app.timer('sweep', {
    schedule: '0 45 3 * * *',
    handler
});
