// Local servers to try requests against. They only listen on this computer.
import { createWebSocketServer, websocketPaths } from '../tests/servers/websocket.ts';

const PORT = Number(process.env.PORT ?? 9101);

const server = createWebSocketServer();
server.on('error', (error) => {
  console.error(`The WebSocket server did not start: ${error.message}`);
  console.error('If the port is in use, choose another: PORT=9201 npm run dev:servers');
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('\nWebSocket');
  for (const [path, what] of websocketPaths) {
    console.log(`  ${`ws://127.0.0.1:${PORT}${path}`.padEnd(58)} ${what}`);
  }
  console.log('\nPress Ctrl+C to stop.\n');
});
