import { emptyOutgoing } from './realtime/request.ts';
import { describe, expect, it } from 'vitest';
import { findInRequest, findInResponse, looksSecret } from './findSecrets.ts';
import { emptyRequest, newRow } from './requests.ts';

const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc';

describe('finding secrets', () => {
  it.each([
    ['Authorization', 'Bearer abc123def', true],
    ['Authorization', 'Bearer {{token}}', false],
    ['X-Api-Key', '{{key}}', false],
    ['apiKey', 'abcd1234', true],
    ['access_token', 'abcd1234', true],
    ['password', '', false],
    ['anything', jwt, true],
    ['note', 'AKIAABCDEFGHIJKLMNOP', true],
    ['author', 'Jane Austen', false],
    ['monkey', 'banana split', false],
    ['Accept', 'application/json', false],
  ])('%s: %s', (name, value, expected) => {
    expect(looksSecret(name, value)).toBe(expected);
  });

  it('names the place in a request, never the value', () => {
    const request = {
      ...emptyRequest(),
      url: 'https://ann:hunter22@example.com/a?api_key=12345678',
      headers: [newRow('Cookie', 'sid=12345')],
      params: [newRow('api_key', '12345678')],
      body: { type: 'raw', language: 'json', text: '{"a":{"password":"hunter22"}}' } as const,
    };
    const places = findInRequest(request);
    expect(places).toEqual(['Header “Cookie”', 'Param “api_key”', 'URL', 'Body']);
    expect(places.join()).not.toMatch(/hunter|1234/);
    const body = { type: 'raw', language: 'json', text: '{"password":"{{password}}"}' } as const;
    expect(findInRequest({ ...emptyRequest(), url: 'https://x/a', body })).toEqual([]);
  });

  it('names saved messages', () => {
    const message = (name: string, text: string) => ({
      ...{ type: 'websocket' as const, id: crypto.randomUUID(), name },
      payload: { format: 'text' as const, text },
    });
    const messages = [message('Login', '{"token":"abcd12345"}'), message('Hi', 'hello')];
    expect(findInRequest({ ...emptyRequest('websocket'), messages })).toEqual(['Message “Login”']);
  });

  it('looks in every argument of an event', () => {
    const message = {
      ...{ type: 'socketio' as const, id: crypto.randomUUID(), name: 'Join', event: 'join' },
      args: [
        { format: 'text' as const, text: 'hello' },
        { format: 'json' as const, text: '{"token":"abcd12345"}' },
      ],
      ack: { enabled: false, timeoutSeconds: 5 },
    };
    const content = { ...emptyRequest('socketio'), messages: [message] };
    expect(findInRequest(content)).toEqual(['Message “Join”']);
  });

  it('looks in the last will and the user properties of MQTT', () => {
    const base = emptyRequest('mqtt');
    if (base.connection.type !== 'mqtt') throw new Error('Wrong type');
    const text = '{"token":"abcd12345"}';
    const will = { ...base.connection.will, payload: { format: 'json' as const, text } };
    const message = {
      ...{ ...emptyOutgoing.mqtt, id: crypto.randomUUID(), name: 'On' },
      properties: {
        ...emptyOutgoing.mqtt.properties,
        user: [{ key: 'api-key', value: 'abcd12345' }],
      },
    };
    const connection = { ...base.connection, will };
    expect(findInRequest({ ...base, connection, messages: [message] })).toEqual([
      'Message “On”',
      'Last will',
    ]);
  });

  it('looks in responses, except for cookies, which are not shared', () => {
    expect(findInResponse([['Set-Cookie', 'sid=1234567']], `{"token":"${jwt}"}`)).toEqual([
      'Response body',
    ]);
  });
});
