import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
export const hashPassword = (p: string) => argon2.hash(p, { type: argon2.argon2id });
export const verifyPassword = async (hash: string, p: string) => { try { return await argon2.verify(hash, p); } catch { return false; } };
export const MIN_PASSWORD = 10;
/** A random password that passes the panel's own rules (length, upper and lower case, digit, symbol). */
export const generatePassword = () => randomBytes(18).toString('base64url') + 'Aa1!';
