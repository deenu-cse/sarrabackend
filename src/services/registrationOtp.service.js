import crypto from 'node:crypto';
import mongoose from 'mongoose';
import RegistrationOtp from '../models/RegistrationOtp.model.js';
import User from '../models/User.model.js';
import { sendEmail } from '../utils/email/sendEmail.js';
import { sendSms, smsConfigured } from '../utils/sms.js';
import ApiError from '../utils/ApiError.js';
import { HTTP_STATUS } from '../constants/http.constants.js';
import logger from '../config/logger.js';

/**
 * Email (and mobile) one-time codes for self-registration.
 *
 * The person asks for codes (after the picture captcha); a 6-digit code goes to their email
 * and, when an SMS gateway is configured (utils/sms.js), another to their mobile. The
 * registration is accepted only with the right codes, within 10 minutes and 5 attempts.
 */

const OTP_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const RESEND_SECONDS = 60;
const fallbackSecret = crypto.randomBytes(32).toString('hex');
const secret = () => process.env.OTP_SECRET || process.env.JWT_ACCESS_SECRET || fallbackSecret;
const codeHash = (who, code) => crypto.createHmac('sha256', secret()).update(`registration:${who}:${String(code ?? '').trim()}`).digest('hex');
const sameHash = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const bad = (message, code) => new ApiError(HTTP_STATUS.BAD_REQUEST, message, { code });
const devMode = () => process.env.NODE_ENV !== 'production';

/** Indian mobile number as 10 digits (accepts +91 / 0 prefixes, spaces and dashes), or null. */
export const normalizePhone = (raw) => {
  const digits = String(raw ?? '').replace(/[\s\-()]/g, '').replace(/^\+?91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
};

/** Mobile numbers are verified by OTP only when an SMS gateway is configured (or, locally, SMS_DEV_LOG). */
export const phoneVerificationRequired = () => smsConfigured() || (devMode() && process.env.SMS_DEV_LOG === 'true');

/** Throws when this email cannot register (an account exists that is not a rejected registration). */
export const assertCanRegister = async (email) => {
  const existing = await User.findOne({ email }).select('approval').lean();
  if (existing && !(existing.approval?.selfRegistered && existing.approval.status === 'REJECTED')) {
    throw new ApiError(HTTP_STATUS.CONFLICT, existing.approval?.status === 'PENDING'
      ? 'A registration for this email is already waiting for approval.'
      : 'An account with this email already exists. Sign in, or use "Forgot password".');
  }
};

/** Sends the codes. Returns the challenge id the registration must quote. */
export const sendRegistrationOtps = async ({ email: rawEmail, phone: rawPhone, name }) => {
  const email = String(rawEmail ?? '').trim().toLowerCase();
  const phone = normalizePhone(rawPhone);
  if (!phone) throw bad('Enter a valid 10-digit mobile number.', 'PHONE_INVALID');
  await assertCanRegister(email);

  const recent = await RegistrationOtp.findOne({ email }).sort({ createdAt: -1 }).lean();
  const wait = recent ? Math.ceil((recent.createdAt.getTime() + RESEND_SECONDS * 1000 - Date.now()) / 1000) : 0;
  if (wait > 0) throw new ApiError(429, `Codes were sent a moment ago. You can ask again in ${wait} seconds.`, { code: 'OTP_WAIT', wait });
  await RegistrationOtp.deleteMany({ email });

  const phoneRequired = phoneVerificationRequired();
  const emailCode = newCode();
  const phoneCode = phoneRequired ? newCode() : null;
  const record = await RegistrationOtp.create({
    email, phone, phoneRequired,
    emailOtpHash: codeHash(email, emailCode),
    phoneOtpHash: phoneCode ? codeHash(phone, phoneCode) : null,
    expiresAt: new Date(Date.now() + OTP_MINUTES * 60 * 1000),
  });

  try {
    await sendEmail({
      to: email,
      subject: 'SARRA MIS-MPR Portal: your registration code',
      template: 'registrationOtp.html',
      data: { name: String(name || '').trim() || 'there', otp: emailCode, expiryMinutes: OTP_MINUTES, year: new Date().getFullYear() },
    });
    if (phoneCode) {
      const sent = await sendSms(phone, `${phoneCode} is your SARRA MIS-MPR Portal registration code. It is valid for ${OTP_MINUTES} minutes.`, phoneCode);
      if (!sent) logger.info(`[SMS_DEV_LOG] Registration mobile code for ${phone}: ${phoneCode}`);
    }
  } catch (err) {
    await RegistrationOtp.deleteOne({ _id: record._id });
    logger.error(`Registration codes could not be sent to ${email}: ${err.message}`);
    throw new ApiError(502, 'The verification codes could not be sent. Check the email address and mobile number, then try again.');
  }

  const result = { challengeId: String(record._id), phoneRequired, expiresInMinutes: OTP_MINUTES, resendAfterSeconds: RESEND_SECONDS };
  // Local automated tests only: return the codes. Never in production.
  if (devMode() && process.env.REGISTRATION_OTP_ECHO === 'true') result.devCodes = { email: emailCode, phone: phoneCode };
  return result;
};

/** Checks the codes of a registration and uses them up. Returns what was verified. */
export const consumeRegistrationOtps = async ({ challengeId, email: rawEmail, phone: rawPhone, emailOtp, phoneOtp }) => {
  const email = String(rawEmail ?? '').trim().toLowerCase();
  const phone = normalizePhone(rawPhone);
  if (typeof challengeId !== 'string' || !mongoose.isValidObjectId(challengeId)) throw bad('Verify your email address first: send the codes and enter them.', 'OTP_REQUIRED');
  const record = await RegistrationOtp.findById(challengeId);
  if (!record || record.expiresAt < new Date()) throw bad('The verification codes have expired. Send new codes.', 'OTP_EXPIRED');
  if (record.email !== email || record.phone !== phone) throw bad('The email or mobile number was changed after the codes were sent. Send new codes.', 'OTP_MISMATCH');
  if (record.attempts >= MAX_ATTEMPTS) throw bad('Too many wrong codes. Send new codes.', 'OTP_LOCKED');

  const emailOk = sameHash(codeHash(email, emailOtp), record.emailOtpHash);
  const phoneOk = !record.phoneRequired || sameHash(codeHash(phone, phoneOtp), record.phoneOtpHash);
  if (!emailOk || !phoneOk) {
    await RegistrationOtp.updateOne({ _id: record._id }, { $inc: { attempts: 1 } });
    const which = !emailOk && !phoneOk ? 'The email and mobile codes are' : !emailOk ? 'The email code is' : 'The mobile code is';
    throw bad(`${which} not correct.`, 'OTP_WRONG');
  }
  const used = await RegistrationOtp.findOneAndDelete({ _id: record._id, attempts: record.attempts });
  if (!used) throw bad('These codes have just been used. Send new codes.', 'OTP_USED');
  return { emailVerified: true, phoneVerified: record.phoneRequired };
};
