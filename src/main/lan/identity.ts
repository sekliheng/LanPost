import { createHash, randomBytes, webcrypto } from 'node:crypto';
import type { PeerCertificate, TLSSocket } from 'node:tls';
import 'reflect-metadata';
import * as x509 from '@peculiar/x509';
import type { Identity } from '../services/peers.ts';

const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };

/** Makes a key and self-signed certificate. It says nothing about the user. */
export async function createIdentity(): Promise<Identity> {
  const keys = await webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const certificate = await x509.X509CertificateGenerator.createSelfSigned(
    {
      serialNumber: `01${randomBytes(15).toString('hex')}`,
      name: 'CN=LAN device',
      // Trust comes from the pinned fingerprint, not from dates or a wrong clock.
      notBefore: new Date('2020-01-01'),
      notAfter: new Date('2099-01-01'),
      signingAlgorithm: algorithm,
      keys,
    },
    webcrypto,
  );
  const key = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey));
  const lines = key.toString('base64').match(/.{1,64}/g) ?? [];
  return {
    certificate: certificate.toString('pem'),
    privateKey: `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`,
  };
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export const fingerprintOf = ({ certificate }: Identity): string =>
  sha256(new Uint8Array(new x509.X509Certificate(certificate).rawData));

/** The other side has proven that it holds the key of this certificate. */
export function peerFingerprint(socket: TLSSocket): string | undefined {
  // The type leaves out that it is empty when no certificate was sent.
  const { raw } = socket.getPeerCertificate() as Partial<PeerCertificate>;
  return raw && sha256(raw);
}
