import Joi from 'joi';
import USER_ROLES from '../constants/roles.constants.js';
import { DISTRICTS } from '../constants/districts.constants.js';

/**
 * Every District and PIA account is a Maker, Checker or Approver of its tier.
 * An HQ account may be one too, or (without a role) an HQ administrator.
 * M&E accounts take no workflow role.
 */
const WORKFLOW_ROLE = Joi.string().valid('MAKER', 'CHECKER', 'APPROVER');
const workflowRoleRule = Joi.any().when('role', {
  switch: [
    { is: Joi.string().valid(USER_ROLES.PIA_OFFICER, USER_ROLES.DD_LEVEL), then: WORKFLOW_ROLE.required().messages({ 'any.required': 'Select the workflow role (Maker, Checker or Approver) of this District or PIA account' }) },
    { is: USER_ROLES.SUPER_ADMIN, then: WORKFLOW_ROLE.optional().allow(null, '') },
  ],
  otherwise: Joi.any().valid(null, '').optional().messages({ 'any.only': 'M&E accounts take no workflow role' }),
});

export const registerSchema = Joi.object({
  name: Joi.string().trim().required(),
  email: Joi.string().email().trim().required(),
  password: Joi.string().min(8),
  role: Joi.string().valid(...Object.values(USER_ROLES)).required(),
  district: Joi.string().valid(...DISTRICTS).when('role', {
    is: Joi.string().valid(USER_ROLES.PIA_OFFICER, USER_ROLES.DD_LEVEL),
    then: Joi.required(),
    otherwise: Joi.optional().allow(null, '')
  }),
  department: Joi.string().trim().max(80).when('role', {
    is: USER_ROLES.PIA_OFFICER,
    then: Joi.required(),
    otherwise: Joi.optional().allow(null, '')
  }),
  employeeId: Joi.string().optional().allow(''),
  phone: Joi.string().optional().allow(''),
  designation: Joi.string().optional().allow(''),
  workflowRole: workflowRoleRule
});

/**
 * Public self-registration. Any tier's Maker, Checker or Approver, or an M&E officer;
 * never an administrator. The account waits for its approver before it can sign in.
 */
export const selfRegisterSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).required(),
  email: Joi.string().email().trim().max(120).required(),
  password: Joi.string().min(8).max(128).pattern(/[A-Za-z]/).pattern(/\d/).required()
    .messages({ 'string.pattern.base': 'The password needs at least one letter and one number' }),
  role: Joi.string().valid(USER_ROLES.SUPER_ADMIN, USER_ROLES.DD_LEVEL, USER_ROLES.PIA_OFFICER, USER_ROLES.MND_OFFICER).required(),
  workflowRole: Joi.any().when('role', {
    is: Joi.string().valid(USER_ROLES.SUPER_ADMIN, USER_ROLES.DD_LEVEL, USER_ROLES.PIA_OFFICER),
    then: WORKFLOW_ROLE.required().messages({ 'any.required': 'Select Maker, Checker or Approver' }),
    otherwise: Joi.any().valid(null, '').optional(),
  }),
  district: Joi.string().valid(...DISTRICTS).when('role', {
    is: Joi.string().valid(USER_ROLES.PIA_OFFICER, USER_ROLES.DD_LEVEL),
    then: Joi.required(),
    otherwise: Joi.optional().allow(null, ''),
  }),
  department: Joi.string().trim().max(80).when('role', {
    is: USER_ROLES.PIA_OFFICER,
    then: Joi.required(),
    otherwise: Joi.optional().allow(null, ''),
  }),
  // A PIA of "Other Department/Organization" writes the name of their department or organisation.
  departmentOther: Joi.string().trim().max(120).optional().allow(''),
  designation: Joi.string().trim().max(80).optional().allow(''),
  phone: Joi.string().trim().max(20).required().messages({ 'any.required': 'Enter your mobile number', 'string.empty': 'Enter your mobile number' }),
  employeeId: Joi.string().trim().max(30).optional().allow(''),
  // The codes sent to the email (and mobile) for this registration
  challengeId: Joi.string().trim().max(40).required().messages({ 'any.required': 'Verify your email address first' }),
  emailOtp: Joi.string().trim().pattern(/^\d{6}$/).required().messages({ 'string.pattern.base': 'The email code has 6 digits', 'any.required': 'Enter the code sent to your email' }),
  phoneOtp: Joi.string().trim().pattern(/^\d{6}$/).optional().allow('').messages({ 'string.pattern.base': 'The mobile code has 6 digits' }),
  declaration: Joi.boolean().valid(true).required().messages({ 'any.only': 'Confirm that all the information is correct', 'any.required': 'Confirm that all the information is correct' }),
});

/** Ask for the registration codes: after the picture captcha. */
export const registrationOtpSchema = Joi.object({
  name: Joi.string().trim().max(100).optional().allow(''),
  email: Joi.string().email().trim().max(120).required(),
  phone: Joi.string().trim().max(20).required(),
  captchaToken: Joi.string().max(2000).required(),
  captchaAnswer: Joi.string().trim().max(20).required(),
});

export const loginSchema = Joi.object({
  email: Joi.string().email().trim().required(),
  password: Joi.string().required(),
  // Picture captcha (services/captcha.service)
  captchaToken: Joi.string().max(2000).optional().allow(''),
  captchaAnswer: Joi.string().trim().max(20).optional().allow(''),
});

/** A user's own profile: the name, email, role, district and department are not changed here. */
export const updateProfileSchema = Joi.object({
  phone: Joi.string().trim().max(20).allow('').optional(),
  designation: Joi.string().trim().max(80).allow('').optional(),
  employeeId: Joi.string().trim().max(30).allow('').optional(),
});

export const changePasswordSchema = Joi.object({
  currentPassword: Joi.string().required(),
  newPassword: Joi.string().min(8).required()
});

export const forgotPasswordSchema = Joi.object({
  email: Joi.string().email().trim().required()
});

export const verifyResetOtpSchema = Joi.object({
  email: Joi.string().email().trim().required(),
  otp: Joi.string().length(6).pattern(/^\d+$/).required()
});

export const resetPasswordSchema = Joi.object({
  email: Joi.string().email().trim().required(),
  otp: Joi.string().length(6).pattern(/^\d+$/).required(),
  newPassword: Joi.string().min(8).required()
});

export const inviteUserSchema = Joi.object({
  name: Joi.string().trim().required(),
  email: Joi.string().email().trim().required(),
  role: Joi.string().valid(...Object.values(USER_ROLES)).required(),
  district: Joi.string().valid(...DISTRICTS).when('role', {
    is: Joi.string().valid(USER_ROLES.PIA_OFFICER, USER_ROLES.DD_LEVEL),
    then: Joi.required(),
    otherwise: Joi.optional().allow(null, '')
  }),
  department: Joi.string().trim().max(80).when('role', {
    is: USER_ROLES.PIA_OFFICER,
    then: Joi.required(),
    otherwise: Joi.optional().allow(null, '')
  }),
  employeeId: Joi.string().optional().allow(''),
  phone: Joi.string().optional().allow(''),
  designation: Joi.string().optional().allow(''),
  workflowRole: workflowRoleRule
});

export const verifyInviteOtpSchema = Joi.object({
  email: Joi.string().email().trim().required(),
  otp: Joi.string().length(6).pattern(/^\d+$/).required()
});

export const acceptInviteSchema = Joi.object({
  email: Joi.string().email().trim().required(),
  otp: Joi.string().length(6).pattern(/^\d+$/).required(),
  password: Joi.string().min(8).required()
});

export const suspendUserSchema = Joi.object({
  until: Joi.date().greater('now').required().messages({
    'date.greater': 'Suspend until date must be in the future',
    'any.required': 'Suspend until date is required'
  }),
  reason: Joi.string().trim().max(500).allow('', null)
});

export const deactivateUserSchema = Joi.object({
  reason: Joi.string().trim().max(500).allow('', null)
});
