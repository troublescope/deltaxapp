/**
 * Copyright (c) 2026 Deltax App
 * Licensed under the MIT License.
 * See LICENSE in the project root for license information.
 */

import { escapeHtml } from './escape_html.js';

export function formatPartitionSize(bytes: number) {
  const mebibytes = Number((bytes / (1024 * 1024)).toFixed(2));
  return `${mebibytes} MiB`;
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Number((bytes / 1024).toFixed(1))} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${Number((bytes / (1024 * 1024)).toFixed(1))} MiB`;
  return `${Number((bytes / (1024 * 1024 * 1024)).toFixed(2))} GiB`;
}

export function renderDumpCaption(
  fileName: string,
  archiveName: string,
  partition: import('./extractors/payload.js').Partition,
  compressedSize?: number,
) {
  const size = formatPartitionSize(partition.size);
  const sizeLine =
    compressedSize === undefined ? size : `${size} → ${formatPartitionSize(compressedSize)} (gzip)`;

  let caption =
    `<b>${escapeHtml(fileName)}</b>\n\n` +
    `Partition: <code>${escapeHtml(partition.name)}</code>\n` +
    `Size: <code>${escapeHtml(sizeLine)}</code>\n` +
    `Archive: <code>${escapeHtml(archiveName)}</code>`;

  const verification = partition.verification;
  if (verification?.hash) {
    caption += `\nSHA-256: <code>${escapeHtml(verification.hash)}</code> (verified)`;
  }
  if (verification && Number.isFinite(verification.downloadedBytes)) {
    caption += `\nDownloaded: <code>${escapeHtml(formatBytes(verification.downloadedBytes))}</code>`;
  }

  return caption;
}
