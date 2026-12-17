const { createApplication } = require('./app');

async function start() {
  const application = await createApplication();
  const { port } = await application.listen();
  console.log(`Restaurant API and live updates listening on port ${port}`);

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      await application.close();
      process.exit(0);
    });
  }
}

start().catch((error) => {
  console.error('Could not start restaurant service:', error);
  process.exitCode = 1;
});
