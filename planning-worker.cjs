const {settings,createService} = require('./planning-server.cjs');
(async () => {
  const config = settings();
  if (!config) throw Error('Reminder configuration is incomplete.');
  const service = createService(config);
  try { await service.run(); }
  finally { service.close(); }
})().catch(() => {
  console.error('Planning reminder worker failed. Check the service configuration and database.');
  process.exitCode = 1;
});
