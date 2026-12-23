import { Bonjour, type Service } from 'bonjour-service';
import { z } from 'zod';
import { deviceNameSchema } from '../../shared/lan.ts';
import { PROTOCOL } from './protocol.ts';

/** Also listed in Info.plist, or macOS blocks it. */
export const SERVICE_TYPE = 'lanpost';

export interface NearbyDevice {
  deviceId: string;
  name: string;
  /** To be tried in this order, each with a port. */
  addresses: string[];
}

export interface Discovery {
  stop(): Promise<void>;
}

export interface DiscoveryOptions {
  deviceId: string;
  name: string;
  port: number;
  onChange: (devices: NearbyDevice[]) => void;
  onError: (error: Error) => void;
}

export type StartDiscovery = (options: DiscoveryOptions) => Discovery;

const textSchema = z.object({ id: z.uuid(), name: deviceNameSchema });
const MAX_DEVICES = 200;

/** What others announce is only a hint. The certificate decides who they are. */
function readService({ txt, port, referer, addresses }: Service): NearbyDevice | undefined {
  const text = textSchema.safeParse(txt);
  if (!text.success) return undefined;
  const all = [referer?.address, ...(addresses ?? [])].filter(
    (address) => address !== undefined && /^\d{1,3}(\.\d{1,3}){3}$/.test(address),
  );
  const list = [...new Set(all)].map((address) => `${address}:${port}`);
  return list.length === 0
    ? undefined
    : { deviceId: text.data.id, name: text.data.name, addresses: list };
}

/**
 * Announces this device and lists others on every network adapter, given by its address.
 * Adding 127.0.0.1 lets two profiles on one computer find each other.
 */
export const startBonjour =
  (interfaces: () => readonly string[]): StartDiscovery =>
  ({ deviceId, name, port, onChange, onError }) => {
    const found = new Map<string, NearbyDevice>();
    const report = () =>
      onChange(
        [...Map.groupBy(found.values(), (device) => device.deviceId).values()].flatMap((same) => {
          // Seen through several adapters, with an address on each.
          const addresses = [...new Set(same.flatMap((device) => device.addresses))];
          return same[0] ? [{ ...same[0], addresses }] : [];
        }),
      );
    const running = [...new Set(interfaces())].map((address) => {
      // The types leave out options that are passed on to multicast-dns.
      // Without `bind` it would listen on that address only, where no announcement arrives.
      const options: object = { interface: address, bind: '0.0.0.0' };
      const bonjour = new Bonjour(options, onError);
      bonjour.publish({
        // Unique, so two people with the same name do not clash.
        name: `${SERVICE_TYPE}-${deviceId}`,
        type: SERVICE_TYPE,
        port,
        txt: { id: deviceId, name, protocol: String(PROTOCOL) },
      });
      const browser = bonjour.find({ type: SERVICE_TYPE });
      const key = (service: Service) => `${address}/${service.fqdn}`;
      const add = (service: Service) => {
        const device = readService(service);
        if (!device || device.deviceId === deviceId) return;
        if (!found.has(key(service)) && found.size >= MAX_DEVICES) return;
        found.set(key(service), device);
        report();
      };
      browser.on('up', add);
      browser.on('txt-update', add);
      browser.on('srv-update', add);
      browser.on('down', (service: Service) => {
        if (found.delete(key(service))) report();
      });
      const again = setInterval(() => browser.update(), 15_000);
      return { bonjour, browser, again };
    });
    return {
      stop: async () => {
        await Promise.all(
          running.map(
            ({ bonjour, browser, again }) =>
              new Promise<void>((resolve) => {
                clearInterval(again);
                browser.stop();
                const finish = () => bonjour.destroy(() => resolve());
                // Says goodbye, so others notice at once. Does not wait for a blocked network.
                const timer = setTimeout(finish, 500);
                bonjour.unpublishAll(() => {
                  clearTimeout(timer);
                  finish();
                });
              }),
          ),
        );
      },
    };
  };
