import { APP_NAME } from './src/shared/app.ts';

const sqlite = 'node_modules/better-sqlite3';

// Without a certificate, sign ad hoc: Apple Silicon refuses to run an app whose signature was
// broken by setting fuses. An ad hoc app cannot use the hardened runtime, which needs a team ID.
const hasCertificate = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

// Repeated for each system below: a list with only exclusions would add the whole project.
const appFiles = ['out/**', 'package.json', `!${sqlite}/{deps,src,binding.gyp}`];
const iconFile = { from: 'build/icon.png', to: 'icon.png' };

/** @type {import('electron-builder').Configuration} */
export default {
  // Must not change: macOS ties keychain and local network permission to it.
  appId: 'app.lanpost.desktop',
  productName: APP_NAME,
  directories: { output: 'dist', buildResources: 'build' },
  files: appFiles,
  // The app is in English only, so Chromium's other translations are left out.
  electronLanguages: ['en', 'en-US'],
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
  // For example TreePost-1.0.0-mac-arm64.dmg.
  artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  mac: {
    icon: 'build/icon.icns',
    category: 'public.app-category.developer-tools',
    target: { target: 'dmg', arch: ['arm64', 'x64'] },
    // Without these, macOS blocks finding and reaching other computers.
    extendInfo: {
      NSLocalNetworkUsageDescription: `${APP_NAME} finds and connects to people on your network that you share projects with.`,
      NSBonjourServices: ['_lanpost._tcp'],
    },
    // Notarized as well if the APPLE_ variables are set. See docs/RELEASING.md.
    hardenedRuntime: hasCertificate,
    ...(hasCertificate ? {} : { identity: '-' }),
    files: [...appFiles, `!${sqlite}/prebuilds/{linux*,win32*}`],
  },
  // Also for the installer, the uninstaller and the shortcuts.
  win: {
    icon: 'build/icon.ico',
    target: { target: 'nsis', arch: ['x64'] },
    files: [...appFiles, `!${sqlite}/prebuilds/{darwin*,linux*,win32-arm64*}`],
  },
  linux: {
    icon: 'build/icon.png',
    target: { target: 'AppImage', arch: ['x64'] },
    category: 'Development',
    // For the window. Other systems take it from the app itself.
    extraResources: [iconFile],
    files: [...appFiles, `!${sqlite}/prebuilds/{darwin*,win32*,linuxmusl*,linux-arm64*}`],
  },
  // Needs no FUSE library, and keeps Chromium's sandbox where the system allows it. The default
  // always turns the sandbox off.
  toolsets: { appimage: '1.0.3' },
  // Installs for one user, so it never needs an administrator. Data is kept when it is removed.
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false },
};
