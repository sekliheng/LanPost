// Local servers to try requests against. They only listen on this computer.
import { createMqttBroker, mqttLogin, mqttTopics } from '../tests/servers/mqtt.ts';
import { createSocketIOServer, socketioEvents } from '../tests/servers/socketio.ts';
import { createWebSocketServer, websocketPaths } from '../tests/servers/websocket.ts';

const PORT = Number(process.env.PORT ?? 9101);

const start = (server, port, name) =>
  new Promise((resolve) => {
    server.on('error', (error) => {
      console.error(`The ${name} server did not start: ${error.message}`);
      console.error('If a port is in use, choose others: PORT=9201 npm run dev:servers');
      process.exit(1);
    });
    server.listen(port, '127.0.0.1', resolve);
  });

const list = (lines) => {
  for (const [name, what] of lines) console.log(`  ${name.padEnd(58)} ${what}`);
};

await start(createWebSocketServer(), PORT, 'WebSocket');
await start(createSocketIOServer('v4').server, PORT + 1, 'Socket.IO');
await start(createSocketIOServer('v2').server, PORT + 2, 'Socket.IO version 2');

const mqtt = await createMqttBroker({ hasClock: true });
await start(mqtt.server, PORT + 3, 'MQTT');
await start(mqtt.web, PORT + 4, 'MQTT over WebSocket');

console.log('\nWebSocket');
list(websocketPaths.map(([path, what]) => [`ws://127.0.0.1:${PORT}${path}`, what]));
console.log('\nSocket.IO');
list([
  [`http://127.0.0.1:${PORT + 1}`, 'for client versions 4 and 3'],
  [`http://127.0.0.1:${PORT + 2}`, 'for client version 2'],
]);
console.log('  Events and namespaces:');
list(socketioEvents.map(([name, what]) => [`  ${name}`, what]));
console.log('\nMQTT');
list([
  [`mqtt://127.0.0.1:${PORT + 3}`, 'for versions 5.0 and 3.1.1'],
  [`ws://127.0.0.1:${PORT + 4}/mqtt`, 'the same broker over WebSocket'],
]);
console.log(`  ${mqttLogin}`);
console.log('  Topics (any other works too):');
list(mqttTopics.map(([name, what]) => [`  ${name}`, what]));
console.log('\nPress Ctrl+C to stop.\n');
