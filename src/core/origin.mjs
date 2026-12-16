/* SPDX-License-Identifier: GPL-3.0-only */
/** Origin helpers shared by the standalone website. */
export function isLocalPageExtensionHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1";
}
