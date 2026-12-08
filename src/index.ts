import { createApp } from './app';
import { requireHumanAdmin } from './auth/human';
import type { Bindings } from './types';
import { jobForCron, runCollectionJob } from './bitcoin-signals/collector';
import { runTlsDailyMaintenance } from './tls/alerts';
import { runPublishingDailyMaintenance } from './publishing/monitor';

// Production administration is a normal human session with is_admin; there is no
// development bypass and no Cloudflare Access dependency in this entrypoint.
// HumanAuthService is a named internal service-binding entrypoint for the
// Analytics Worker; it does not expose an HTTP route.
export { HumanAuthService } from './auth/service';

const app = createApp(requireHumanAdmin);

// Scheduled collection runs in this Worker, so Bitcoin Signals keeps updating
// without an open browser. `wrangler.jsonc` declares two crons: an hourly market
// and network collection and a daily slower-adoption collection.
export default {
  fetch: (request: Request, env: Bindings = {} as Bindings): Response | Promise<Response> => app.fetch(request, env),
  scheduled: (event: ScheduledController, env: Bindings, ctx: ExecutionContext): void => {
    const job = jobForCron(event.cron);
    ctx.waitUntil(runCollectionJob(env, job, { trigger: 'cron' })
      .then(result => {
        console.log(JSON.stringify({
          event: 'bitcoin_signals_collection', job, status: result.status,
          reason: result.reason ?? null, added: result.observations_added, sources: result.sources.length,
        }));
      })
      .catch(() => {
        console.error(JSON.stringify({ event: 'bitcoin_signals_collection_failed', job }));
      }));
    if (job === 'daily') {
      ctx.waitUntil(runTlsDailyMaintenance(env)
        .then(result => {
          console.log(JSON.stringify({
            event: 'tls_observatory_daily',
            pruned: result.pruned_observations,
            alerts_opened: result.alerts.alerts_opened,
            alerts_resolved: result.alerts.alerts_resolved,
            weekly_digest_sent: result.weekly_digest_sent,
          }));
        })
        .catch(() => {
          console.error(JSON.stringify({ event: 'tls_observatory_daily_failed' }));
        }));
      ctx.waitUntil(runPublishingDailyMaintenance(env.DB)
        .then(result => {
          console.log(JSON.stringify({
            event: 'publishing_monitor_daily',
            skipped: result.skipped,
            reason: result.reason ?? null,
            status: result.run?.status ?? null,
            probed: result.run?.targets_probed ?? 0,
          }));
        })
        .catch(() => {
          console.error(JSON.stringify({ event: 'publishing_monitor_daily_failed' }));
        }));
    }
  },
} satisfies ExportedHandler<Bindings>;
