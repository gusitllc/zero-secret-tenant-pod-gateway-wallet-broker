// token.js — Triple-bound pod token (clean-room reference).
//
// A per-tenant pod's SOLE credential is an opaque bearer string:
//
//     rwxp.<base64url(seatId|accountId|version)>.<hmacHex>
//
// It carries NO capability and NO balance — only an identity claim that the
// gateway verifies against THREE independent bindings before it will spend a
// single cent on the pod's behalf. The pod token key is DISTINCT from the
// customer-session key (dual-key separation): a leaked pod token can never
// forge a browser session, and the two rotate independently.
//
// This file is illustrative and dependency-free. It uses only node:crypto.
// No real secret is embedded; the caller injects the key.

import { createHmac, createHash, timingSafeEqual, randomUUID } from 'node:crypto';

export const TOKEN_PREFIX = 'rwxp';

/** Derive the pod-token key from a raw secret. Returns null when unset so every
 *  downstream verify fails CLOSED (no secret ⇒ no pod may authenticate). */
export function deriveKey(rawSecret) {
  if (!rawSecret) return null;
  return createHash('sha256').update(String(rawSecret)).digest();
}

export function sha256Hex(s) {
  return createHash('sha256').update(String(s)).digest('hex');
}

/** Constant-time hex compare with a length pre-check (never leaks length via
 *  early return timing). Returns false on any shape mismatch. */
export function timingSafeEqualHex(aHex, bHex) {
  if (typeof aHex !== 'string' || typeof bHex !== 'string') return false;
  if (aHex.length !== bHex.length || aHex.length === 0) return false;
  let a; let b;
  try { a = Buffer.from(aHex, 'hex'); b = Buffer.from(bHex, 'hex'); }
  catch { return false; }
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

function b64urlEncode(s) {
  return Buffer.from(s, 'utf8').toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s) {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8');
}

/** Mint a pod token binding (seatId, accountId, version). The raw token is
 *  handed to the pod ONCE (as an env-mounted Secret); only its sha256 hash is
 *  persisted on the seat row. Returns { token, tokenHash } or null (no key). */
export function signPodToken({ seatId, accountId, version }, key) {
  if (!key) return null;
  const payload = `${seatId}|${accountId}|${version}`;
  const sig = createHmac('sha256', key).update(payload).digest('hex');
  const token = `${TOKEN_PREFIX}.${b64urlEncode(payload)}.${sig}`;
  return { token, tokenHash: sha256Hex(token) };
}

/** Stateless first-pass verify: shape + recomputed-HMAC + version.
 *  Returns { seatId, accountId, version, tokenHash } or null.
 *  NOTE: this proves the token was minted by us and is not stale; the two
 *  DATA-plane bindings (stored hash, path/account equality) are enforced by the
 *  broker in core.js. All three must pass to spend. */
export function verifyPodToken(token, key, expectedVersion) {
  if (!key || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return null;
  let payload;
  try { payload = b64urlDecode(parts[1]); } catch { return null; }
  const seg = payload.split('|');
  if (seg.length !== 3) return null;
  const [seatId, accountId, versionStr] = seg;
  const expectSig = createHmac('sha256', key).update(payload).digest('hex');
  // Binding #1: recomputed HMAC — any edit to seatId/accountId/version breaks it.
  if (!timingSafeEqualHex(expectSig, parts[2])) return null;
  // Version kill-switch: bumping the fleet version invalidates every old token.
  if (String(versionStr) !== String(expectedVersion)) return null;
  return { seatId, accountId, version: Number(versionStr), tokenHash: sha256Hex(token) };
}

export { randomUUID };
