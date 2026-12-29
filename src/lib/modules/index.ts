// Modules ported from DeltaUniverse/DeltaxApp; see docs/migration.md.
import { DownloaderModule } from './downloader.js';
import { DumpModule } from './dump.js';
import { HelpModule } from './help.js';
import { AlertModule } from './alert.js';
import { PingModule } from './ping.js';
import { StartModule } from './start.js';
import { WallpaperModule } from './wallpaper.js';
import { WebModule } from './web.js';

/**
 * Array of all auto-discovered module classes
 */
export const DUMP_ENABLED = false;
export const AUTO_MODULES = [
  DownloaderModule,
  ...(DUMP_ENABLED ? [DumpModule] : []),
  HelpModule,
  AlertModule,
  PingModule,
  StartModule,
  WallpaperModule,
  WebModule,
];
