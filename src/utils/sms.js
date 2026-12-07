/**
 * Text messages through any HTTP SMS gateway (MSG91, NIC SMS gateway, Fast2SMS, Twilio …).
 *
 *   SMS_API_URL      the gateway URL; {phone}, {message} and {otp} are filled in (URL-encoded)
 *   SMS_API_METHOD   GET (default) or POST
 *   SMS_API_BODY     for POST: the body, with the same placeholders (JSON-escaped)
 *   SMS_API_HEADERS  optional JSON object of headers, e.g. {"authkey":"…","Content-Type":"application/json"}
 *
 * Indian gateways need a DLT-registered sender ID and template; put their ids in the URL or body.
 * Without SMS_API_URL no message is sent and mobile numbers are not verified by OTP.
 */

export const smsConfigured = () => Boolean(process.env.SMS_API_URL);

const fill = (template, values, escape) => Object.entries(values)
  .reduce((text, [key, value]) => text.split(`{${key}}`).join(escape(String(value))), template);

/** Sends `message`; returns false when no gateway is configured, throws when the gateway refuses. */
export const sendSms = async (phone, message, otp = '') => {
  if (!smsConfigured()) return false;
  const values = { phone, message, otp };
  const method = (process.env.SMS_API_METHOD || 'GET').toUpperCase();
  let headers = {};
  try { headers = process.env.SMS_API_HEADERS ? JSON.parse(process.env.SMS_API_HEADERS) : {}; } catch { headers = {}; }
  const url = fill(process.env.SMS_API_URL, values, encodeURIComponent);
  const body = method === 'POST' && process.env.SMS_API_BODY
    ? fill(process.env.SMS_API_BODY, values, (value) => JSON.stringify(value).slice(1, -1))
    : undefined;
  const response = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`SMS gateway answered ${response.status}`);
  return true;
};
