/** The codes of MQTT 5.0 in plain words. Those from 128 on are failures. */
const reasons: Readonly<Record<number, string>> = {
  0: 'All is well',
  4: 'Disconnected, and the last will is sent',
  16: 'Nobody is subscribed to this topic',
  17: 'There was no such subscription',
  128: 'The broker gave no reason',
  129: 'The broker could not read the message',
  130: 'The broker says the protocol was not followed',
  131: 'The broker does not accept this, for a reason of its own',
  132: 'The broker does not support this version of MQTT',
  133: 'The broker does not accept this client ID',
  134: 'The user name or password is wrong',
  135: 'This is not allowed for this user',
  136: 'The broker is not available',
  137: 'The broker is busy',
  138: 'This client is banned',
  139: 'The broker is shutting down',
  140: 'The way of signing in is not supported or not right',
  141: 'The broker heard nothing from this client for too long',
  142: 'Another client connected with the same client ID',
  143: 'The broker does not accept this topic filter',
  144: 'The broker does not accept this topic',
  145: 'The number of this message is in use already',
  146: 'The broker does not know the number of this message',
  147: 'Too many messages were waiting for a confirmation',
  148: 'The topic alias is not valid',
  149: 'The message is larger than the broker allows',
  150: 'Messages are sent faster than the broker allows',
  151: 'A limit of the broker is reached',
  152: 'Someone who runs the broker ended it',
  153: 'The content does not have the announced format',
  154: 'The broker does not support retained messages',
  155: 'The broker does not support this QoS',
  156: 'Another server should be used for now',
  157: 'The server has moved',
  158: 'The broker does not support shared subscriptions',
  159: 'There are too many new connections',
  160: 'The longest time for a connection is over',
  161: 'The broker does not support subscription identifiers',
  162: 'The broker does not support wildcards',
};

/** Version 3.1.1 only has these, when connecting. They mean the same as newer ones. */
const oldCodes: Readonly<Record<number, number>> = { 1: 132, 2: 133, 3: 136, 4: 134, 5: 135 };

/** The code of version 5.0 for an answer to connecting. */
export const connectReason = (code: number): number => oldCodes[code] ?? code;

export const meaningOfReason = (code: number): string => reasons[code] ?? 'This code is not known';

/** Trying again can only help with these. */
export const isPassing = (code: number): boolean =>
  [128, 131, 136, 137, 139, 141, 151, 159, 160].includes(code);
