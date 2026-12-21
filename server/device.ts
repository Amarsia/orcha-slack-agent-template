import type { Context } from "hono";

const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Browser-generated ID sent as `X-Device-Id`. Web preview conversations are scoped to it.
 * It identifies a browser; it is not a credential.
 */
export function deviceIdFrom(c: Context): string | undefined {
  const value = c.req.header("X-Device-Id")?.trim();
  return value && DEVICE_ID_PATTERN.test(value) ? value.toLowerCase() : undefined;
}
