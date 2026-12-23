import { describe, expect, it } from 'vitest';
import { authPayloadSchema, blankValues, hasNoValues } from './authPayload.ts';

describe('the auth payload', () => {
  it('keeps keys and variables, and leaves out what was typed', () => {
    expect(
      blankValues('{"token": "PLANTED", "user": "{{user}}", "n": 12345, "x": {{id}}, "y": null}'),
    ).toBe('{"token": "", "user": "{{user}}", "n": null, "x": {{id}}, "y": null}');
    expect(blankValues('{"a": ["PLANTED", {"b": "Bearer {{token}}"}, true]}')).toBe(
      '{"a": ["", {"b": ""}, null]}',
    );
  });

  it.each(['{"token": "PLAN', 'PLANTED', '{"a" "PLANTED": 1}', "{'token': 'PLANTED'}"])(
    'leaves out all of %s, which is not JSON',
    (text) => {
      expect(blankValues(text)).toBe('');
      expect(hasNoValues(text)).toBe(false);
    },
  );

  it('is not fooled by quotes, colons and braces inside a value', () => {
    expect(blankValues(String.raw`{"a": "PLA\"N:TED", "b": "{{x}} PLANTED {{y}}"}`)).toBe(
      '{"a": "", "b": ""}',
    );
  });

  it('can be a variable as a whole', () => {
    expect(hasNoValues('{{payload}}')).toBe(true);
    expect(hasNoValues('{"token": "{{token}}"}')).toBe(true);
  });

  it('cannot be saved in a record with a typed value', () => {
    const save = (text: string) => authPayloadSchema.safeParse({ text, secretId: null }).success;
    expect(save('{"token": ""}')).toBe(true);
    expect(save('{"token": "hunter2"}')).toBe(false);
  });
});
