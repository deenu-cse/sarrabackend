import crypto from 'node:crypto';
import svgCaptcha from 'svg-captcha';
import NodeCache from 'node-cache';
import ApiError from '../utils/ApiError.js';
import { HTTP_STATUS } from '../constants/http.constants.js';

/**
 * Picture captcha for sign-in and registration, self-hosted (no outside service).
 *
 * The picture's characters are drawn as shapes, so they cannot be read from the page. The
 * server keeps nothing per picture: the token carries a salted hash of the answer, an expiry
 * and a nonce, signed with HMAC. Each picture can be answered once (the nonce is remembered
 * until it expires), right or wrong; the page then loads a new one.
 */

const TTL_SECONDS = 5 * 60;
const used = new NodeCache({ stdTTL: TTL_SECONDS + 60, checkperiod: 120 });
const fallbackSecret = crypto.randomBytes(32).toString('hex');
const secret = () => process.env.CAPTCHA_SECRET || process.env.JWT_ACCESS_SECRET || fallbackSecret;
const hmac = (value) => crypto.createHmac('sha256', secret()).update(value).digest('base64url');
const answerHash = (answer, nonce) => hmac(`${nonce}:${String(answer).trim().toLowerCase()}`);
const bad = (message, code) => new ApiError(HTTP_STATUS.BAD_REQUEST, message, { code });

/** Only for local automated tests; never honoured in production. */
const disabled = () => process.env.CAPTCHA_DISABLED === 'true' && process.env.NODE_ENV !== 'production';

/** A new picture and its token. */
export const newCaptcha = () => {
  const made = svgCaptcha.create({
    size: 5, noise: 3, color: true, background: '#f8fafc', width: 160, height: 52, fontSize: 52,
    ignoreChars: '0oO1iIlL5sS2zZ',
  });
  const { text } = made;
  // SARRA (Dec 2026): black characters, dark grey noise lines (easier to read than colours).
  const data = made.data
    .replace(/<path fill="#[0-9a-fA-F]{3,8}"/g, '<path fill="#111111"')
    .replace(/stroke="#[0-9a-fA-F]{3,8}"/g, 'stroke="#555555"');
  const nonce = crypto.randomBytes(12).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ n: nonce, e: Date.now() + TTL_SECONDS * 1000, a: answerHash(text, nonce) })).toString('base64url');
  return { token: `${payload}.${hmac(payload)}`, svg: data, expiresInSeconds: TTL_SECONDS };
};

/** Throws unless `answer` matches the picture of `token`. The picture is used up either way. */
export const verifyCaptcha = (token, answer) => {
  if (disabled()) return;
  if (typeof token !== 'string' || !token.includes('.') || typeof answer !== 'string' || !answer.trim()) {
    throw bad('Type the characters shown in the picture.', 'CAPTCHA_REQUIRED');
  }
  const [payload, signature] = token.split('.');
  const expected = hmac(payload);
  if (!signature || signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    throw bad('The picture is not valid. Load a new one.', 'CAPTCHA_INVALID');
  }
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw bad('The picture is not valid. Load a new one.', 'CAPTCHA_INVALID'); }
  if (!data?.n || Date.now() > data.e) throw bad('The picture has expired. Type the characters of the new one.', 'CAPTCHA_EXPIRED');
  if (used.has(data.n)) throw bad('This picture has already been used. Type the characters of the new one.', 'CAPTCHA_USED');
  used.set(data.n, true);
  if (answerHash(answer, data.n) !== data.a) throw bad('The characters do not match the picture. Type the characters of the new one.', 'CAPTCHA_WRONG');
};
