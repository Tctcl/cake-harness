import { createHubServer } from './server.js';

async function main(): Promise<void> {
  const hub = await createHubServer({ logger: true });

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[cake-hub] Received ${signal}, shutting down cleanly...`);
    await hub.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await hub.app.listen({
    port: hub.config.port,
    host: hub.config.host,
  });
  console.log(`[cake-hub] Listening on http://${hub.config.host}:${hub.config.port}`);
}

main().catch((err) => {
  console.error('[cake-hub] Fatal startup error:', err);
  process.exit(1);
});
