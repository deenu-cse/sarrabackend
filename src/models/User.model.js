import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import USER_ROLES, { WORKFLOW_ROLES } from '../constants/roles.constants.js';
import { DISTRICTS } from '../constants/districts.constants.js';

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Please provide a name'],
      trim: true,
    },
    email: {
      type: String,
      required: [true, 'Please provide an email'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email address'],
    },
    password: {
      type: String,
      required: [true, 'Please provide a password'],
      minlength: 8,
      select: false,
    },
    role: {
      type: String,
      enum: Object.values(USER_ROLES),
      required: true,
    },
    workflowRole: {
      type: String,
      enum: [...Object.values(WORKFLOW_ROLES), null],
      default: null,
    },
    district: {
      type: String,
      enum: [...DISTRICTS, null],
      required: function () {
        return this.role === USER_ROLES.PIA_OFFICER || this.role === USER_ROLES.DD_LEVEL;
      },
    },
    department: {
      type: String,
      required: function () {
        return this.role === USER_ROLES.PIA_OFFICER;
      },
    },
    employeeId: {
      type: String,
      unique: true,
      sparse: true,
    },
    phone: {
      type: String,
      trim: true,
    },
    // A PIA of "Other Department/Organization": the name of their department or organisation.
    departmentOther: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    // When the email address and mobile number were verified by OTP (self-registration).
    emailVerifiedAt: Date,
    phoneVerifiedAt: Date,
    designation: {
      type: String,
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    accountStatus: {
      type: String,
      enum: ['ACTIVE', 'SUSPENDED', 'DEACTIVATED'],
      default: 'ACTIVE',
    },
    suspendedUntil: Date,
    suspensionReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    deactivatedAt: Date,
    deactivationReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    statusChangedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    statusChangedAt: Date,
    passwordChangedAt: Date,
    passwordResetToken: String,
    passwordResetExpires: Date,
    invitePending: {
      type: Boolean,
      default: false,
    },
    inviteOtpHash: String,
    inviteOtpExpires: Date,
    invitedAt: Date,
    invitedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    // Accounts requested by a Maker, or registered by the person themselves, wait for the
    // account's keeper (userAccess.service): DISTRICT = its District Approver, HQ = the HQ
    // Approver, ADMIN = the HQ Administrator. Accounts without this record were created directly.
    approval: {
      status: { type: String, enum: ['PENDING', 'APPROVED', 'REJECTED'] },
      tier: { type: String, enum: ['HQ', 'DISTRICT', 'ADMIN'] },
      // Registered on the public registration page (with their own password); no invitation is sent.
      selfRegistered: { type: Boolean, default: undefined },
      requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      requestedAt: Date,
      decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      decidedAt: Date,
      note: { type: String, trim: true, maxlength: 500 },
    },
    lastLogin: Date,
    loginAttempts: {
      type: Number,
      default: 0,
    },
    lockUntil: Date,
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, Number(process.env.BCRYPT_ROUNDS) || 12);
  if (!this.isNew) {
    this.passwordChangedAt = Date.now() - 1000;
  }
  next();
});

userSchema.methods.comparePassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

export const MAX_LOGIN_ATTEMPTS = 3;
export const LOCK_MINUTES = 20;

userSchema.methods.isAccountLocked = function () {
  return !!(this.lockUntil && this.lockUntil > Date.now());
};

/**
 * Sync isActive with accountStatus. Auto-lifts expired suspensions.
 * @returns {{ status: string, lifted?: boolean }}
 */
userSchema.methods.resolveAccountAccess = async function () {
  if (
    this.accountStatus === 'SUSPENDED' &&
    this.suspendedUntil &&
    this.suspendedUntil <= new Date()
  ) {
    this.accountStatus = 'ACTIVE';
    this.isActive = true;
    this.suspendedUntil = undefined;
    this.suspensionReason = undefined;
    this.statusChangedAt = new Date();
    await this.save({ validateBeforeSave: false });
    return { status: 'ACTIVE', lifted: true };
  }

  // Backfill older records that only used isActive
  if (!this.accountStatus) {
    this.accountStatus = this.isActive === false ? 'DEACTIVATED' : 'ACTIVE';
  }

  if (this.accountStatus === 'ACTIVE' && this.isActive === false) {
    this.isActive = true;
    await this.save({ validateBeforeSave: false });
  }

  return { status: this.accountStatus || (this.isActive ? 'ACTIVE' : 'DEACTIVATED') };
};

userSchema.methods.getRestrictionPayload = function () {
  return {
    accountStatus: this.accountStatus,
    name: this.name,
    email: this.email,
    suspendedUntil: this.suspendedUntil || null,
    suspensionReason: this.suspensionReason || null,
    deactivatedAt: this.deactivatedAt || null,
    deactivationReason: this.deactivationReason || null,
    statusChangedAt: this.statusChangedAt || null,
  };
};

userSchema.methods.incrementLoginAttempts = async function () {
  if (this.lockUntil && this.lockUntil < Date.now()) {
    this.loginAttempts = 1;
    this.lockUntil = undefined;
    return this.save({ validateBeforeSave: false });
  }

  // SARRA (Dec 2026): 3 wrong passwords lock the account for 20 minutes.
  this.loginAttempts += 1;
  if (this.loginAttempts >= MAX_LOGIN_ATTEMPTS) {
    this.lockUntil = Date.now() + LOCK_MINUTES * 60 * 1000;
  }
  return this.save({ validateBeforeSave: false });
};

userSchema.methods.changedPasswordAfter = function (JWTTimestamp) {
  if (this.passwordChangedAt) {
    const changedTimestamp = parseInt(this.passwordChangedAt.getTime() / 1000, 10);
    return JWTTimestamp < changedTimestamp;
  }
  return false;
};

const User = mongoose.model('User', userSchema);
export default User;
