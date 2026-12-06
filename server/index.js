import { loadConfig } from './src/config.js';
import { createApp } from './src/server.js';

const config = loadConfig();
const app = createApp(config);
const port = await app.listen(config.port);
console.log(`CAR OS ${config.version}${config.commit ? ` (${config.commit.slice(0, 7)})` : ''} слушает порт ${port}; TURN: ${config.relay ? 'настроен' : 'нет'}`);

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => app.close().then(() => process.exit(0)));
}
