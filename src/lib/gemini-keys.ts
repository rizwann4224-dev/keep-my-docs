/**
 * Gemini key rotation: the original key is always the default; the backup key
 * (GEMINI_API_KEY_BACKUP) is used only while the original is rate limited /
 * out of quota. A limited key is parked for a cooldown, after which the next
 * request goes back to the original automatically.
 */

import { readServerKey } from "@/lib/load-env";

const DEFAULT_COOLDOWN_MS = 60_000;
const limitedUntil = new Map<string, number>();

/** Statuses that mean "this key is unavailable right now" — switch key. */
export function isKeyLimitStatus(status: number, body = ""): boolean {
  if (status === 429 || status === 403 || status === 401 || status === 503) return true;
  if (status !== 400) return false;
  return /\bAPI_KEY_INVALID\b|api[\s_-]?key.{0,80}(?:invalid|not valid|expired|revoked|unauthorized)|(?:invalid|not valid|expired|revoked).{0,30}api[\s_-]?key/i.test(
    body,
  );
}

/** All configured Gemini keys, original first, without duplicates. */
export function configuredGeminiKeys(): string[] {
  const keys = [
    // Keep the intended primary/backup pair first. Older alias secrets must
    // not silently shadow the current primary key when both are configured.
    readServerKey("GEMINI_API_KEY"),
    readServerKey("GEMINI_API_KEY_BACKUP"),
    readServerKey("GOOGLE_API_KEY"),
    readServerKey("gemini"),
  ].filter((k): k is string => !!k);
  return [...new Set(keys)];
}

/** Marking-only Gemini key first, followed by the shared keys as fallback. */
export function configuredMarkingGeminiKeys(): string[] {
  const markingKey = readServerKey("GEMINI_API_KEY_MARKING");
  return [...new Set([...(markingKey ? [markingKey] : []), ...configuredGeminiKeys()])];
}

function orderAvailableKeys(keys: string[], now: number): string[] {
  const ready = keys.filter((key) => (limitedUntil.get(key) ?? 0) <= now);
  const parked = keys.filter((key) => (limitedUntil.get(key) ?? 0) > now);
  return [...ready, ...parked];
}

/**
 * Keys in the order to try for this request: the original first unless it is
 * still cooling down from a limit hit; limited keys go last (never dropped, so
 * a request still has a chance if every key is parked).
 */
export function orderedGeminiKeys(now = Date.now()): string[] {
  return orderAvailableKeys(configuredGeminiKeys(), now);
}

/** Marking-only key first, then the shared answer keys if it is unavailable. */
export function orderedMarkingGeminiKeys(now = Date.now()): string[] {
  return orderAvailableKeys(configuredMarkingGeminiKeys(), now);
}

/**
 * Order keys for a continuation request. Normally keep the active key first;
 * after an empty answer, try another configured key before retrying that key.
 * A key still in cooldown is never promoted ahead of a ready key.
 */
export function continuationGeminiKeys(
  currentKey?: string,
  preferCurrent = true,
  now = Date.now(),
): string[] {
  return continuationKeys(orderedGeminiKeys(now), currentKey, preferCurrent);
}

/** Continuation ordering for marking, without exposing its private key to answers. */
export function continuationMarkingGeminiKeys(
  currentKey?: string,
  preferCurrent = true,
  now = Date.now(),
): string[] {
  return continuationKeys(orderedMarkingGeminiKeys(now), currentKey, preferCurrent);
}

function continuationKeys(
  keys: string[],
  currentKey: string | undefined,
  preferCurrent: boolean,
): string[] {
  if (!currentKey || !keys.includes(currentKey)) return keys;
  if (preferCurrent && keys[0] === currentKey) return keys;
  if (!preferCurrent) {
    return [...keys.filter((key) => key !== currentKey), currentKey];
  }
  return keys;
}

/** Park a key after a limit hit. Honors Retry-After (seconds) when given. */
export function markGeminiKeyLimited(key: string, retryAfter?: string | null, now = Date.now()) {
  const value = retryAfter?.trim() ?? "";
  const seconds = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  const retryDate = Number.isFinite(seconds) ? NaN : Date.parse(value);
  const ms = Number.isFinite(seconds) && seconds > 0
    ? seconds * 1000
    : Number.isFinite(retryDate) && retryDate > now
      ? retryDate - now
      : DEFAULT_COOLDOWN_MS;
  limitedUntil.set(key, now + ms);
}

/** A successful answer proves the key works again. */
export function markGeminiKeyHealthy(key: string) {
  limitedUntil.delete(key);
}

export function keyLabel(key: string, keys = configuredGeminiKeys()): string {
  if (key === readServerKey("GEMINI_API_KEY_MARKING")) return "marking";
  return keys.indexOf(key) === 0 ? "primary" : "backup";
}

/** Test helper. */
export function resetGeminiKeyState() {
  limitedUntil.clear();
}
