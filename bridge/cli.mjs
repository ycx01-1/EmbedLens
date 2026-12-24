#!/usr/bin/env node
import path from 'node:path';
import { createBridgeServer } from './server.mjs';

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--port') options.port = Number(argv[++index]);
    else if (argument === '--host') options.host = argv[++index];
    else if (argument === '--db') options.dbPath = path.resolve(argv[++index]);
  }
  return options;
}

const options = parseArguments(process.argv.slice(2));
const bridge = createBridgeServer(options);

bridge.start()
  .then(({ port, host, dbPath }) => {
    console.log(`EmbedLens 硬件桥已就绪 · ws://${host}:${port}/control`);
    console.log(`记录库：${dbPath}`);
  })
  .catch((error) => {
    console.error(`硬件桥启动失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });

const shutdown = () => {
  void bridge.close().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
