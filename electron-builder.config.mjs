import { APP_NAME } from './src/shared/app.ts';

const sqlite = 'node_modules/better-sqlite3';

// Without a certificate, sign ad hoc: Apple Silicon refuses to run an app whose signature was
// broken by setting fuses. An ad hoc app cannot use the hardened runtime, which needs a team ID.
const hasCertificate = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

/** @type {import('electron-builder').Configuration} */
export default {
  // Must not change: macOS ties keychain and local network permission to it.
  appId: 'app.lanpost.desktop',
  productName: APP_NAME,
  directories: { output: 'dist', buildResources: 'build' },
  files: [
    'out/**',
    'package.json',
    `!${sqlite}/{deps,src,binding.gyp}`,
    `!${sqlite}/prebuilds/linux*`,
  ],
  asarUnpack: ['**/*.node'],
  // better-sqlite3 ships ready-made binaries that work in any Electron version.
  npmRebuild: false,
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  mac: {
    category: 'public.app-category.developer-tools',
    target: 'dmg',
    // Without these, macOS blocks finding and reaching other computers.
    extendInfo: {
      NSLocalNetworkUsageDescription: `${APP_NAME} finds and connects to people on your network that you share projects with.`,
      NSBonjourServices: ['_lanpost._tcp'],
    },
    hardenedRuntime: hasCertificate,
    ...(hasCertificate ? {} : { identity: '-' }),
    files: [`!${sqlite}/prebuilds/win32*`],
  },
  win: { target: 'nsis', files: [`!${sqlite}/prebuilds/darwin*`] },
};
