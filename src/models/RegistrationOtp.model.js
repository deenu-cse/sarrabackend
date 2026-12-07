import mongoose from 'mongoose';

/**
 * One-time codes that verify the email address (and, when an SMS gateway is configured, the
 * mobile number) of a self-registration. Only hashes are kept; the record removes itself
 * when it expires.
 */
const registrationOtpSchema = new mongoose.Schema({
  email: { type: String, required: true, lowercase: true, trim: true },
  phone: { type: String, required: true, trim: true },
  emailOtpHash: { type: String, required: true },
  phoneOtpHash: { type: String, default: null },
  phoneRequired: { type: Boolean, default: false },
  attempts: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

registrationOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
registrationOtpSchema.index({ email: 1, createdAt: -1 });

const RegistrationOtp = mongoose.model('RegistrationOtp', registrationOtpSchema);
export default RegistrationOtp;
