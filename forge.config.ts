import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerZIP } from '@electron-forge/maker-zip';
import { VitePlugin } from '@electron-forge/plugin-vite';

const signingIdentity = process.env.APPLE_SIGNING_IDENTITY;
const appleId = process.env.APPLE_ID;
const appleIdPassword = process.env.APPLE_PASSWORD;
const teamId = process.env.APPLE_TEAM_ID;

const config: ForgeConfig = {
  packagerConfig: {
    name: 'nxrpc',
    executableName: 'nxrpc',
    appBundleId: 'dev.nxrpc.app',
    asar: true,
    ...(signingIdentity
      ? {
          osxSign: {
            identity: signingIdentity,
            optionsForFile: () => ({
              hardenedRuntime: true,
            }),
          },
        }
      : {}),
    ...(appleId && appleIdPassword && teamId
      ? {
          osxNotarize: {
            appleId,
            appleIdPassword,
            teamId,
          },
        }
      : {}),
  },
  makers: [
    new MakerZIP({}, ['darwin']),
    new MakerDMG({
      format: 'ULFO',
    }),
  ],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'src/main.ts',
          config: 'vite.main.config.ts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.ts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.ts',
        },
      ],
    }),
  ],
};

export default config;
