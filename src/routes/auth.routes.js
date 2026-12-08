import { Router } from 'express';
import {
  updateProfile,
  getCaptcha,
  registrationOtp,
  login,
  refreshToken,
  logout,
  getMe,
  changePassword,
  forgotPasswordHandler,
  verifyResetOtpHandler,
  resetPasswordHandler,
  verifyInviteOtpHandler,
  acceptInviteHandler,
  bootstrapAdmin
} from '../controllers/auth.controller.js';
import { verifyAccessToken } from '../middlewares/auth.middleware.js';
import { registerLimiter } from '../middlewares/rateLimiter.middleware.js';
import { resolveDepartment } from '../middlewares/department.middleware.js';
import { registerSelfHandler } from '../controllers/admin.controller.js';
import { validate } from '../middlewares/validate.middleware.js';
import { auditLog } from '../middlewares/audit.middleware.js';
import {
  updateProfileSchema,
  registrationOtpSchema,
  selfRegisterSchema,
  loginSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  verifyResetOtpSchema,
  resetPasswordSchema,
  verifyInviteOtpSchema,
  acceptInviteSchema
} from '../validators/auth.validator.js';

const router = Router();

router.post('/login', validate(loginSchema), auditLog('LOGIN'), login);
router.post('/refresh-token', auditLog('TOKEN_REFRESH'), refreshToken);
router.post('/forgot-password', validate(forgotPasswordSchema), forgotPasswordHandler);
router.post('/verify-reset-otp', validate(verifyResetOtpSchema), verifyResetOtpHandler);
router.post('/reset-password', validate(resetPasswordSchema), auditLog('PASSWORD_CHANGE'), resetPasswordHandler);

// Public invite acceptance (no auth)
router.post('/verify-invite-otp', validate(verifyInviteOtpSchema), verifyInviteOtpHandler);
router.post('/accept-invite', validate(acceptInviteSchema), auditLog('PASSWORD_CHANGE'), acceptInviteHandler);

// Picture captcha (sign-in and registration) and the registration's email / mobile codes
router.get('/captcha', getCaptcha);
router.post('/register/otp', registerLimiter, validate(registrationOtpSchema), registrationOtp);
// Public self-registration: the account waits for its approver and cannot sign in until approved.
router.post('/register', registerLimiter, validate(selfRegisterSchema), resolveDepartment, auditLog('USER_REQUEST'), registerSelfHandler);
router.post('/bootstrap', auditLog('BOOTSTRAP'), bootstrapAdmin);

router.use(verifyAccessToken);

router.post('/logout', auditLog('LOGOUT'), logout);
router.get('/me', getMe);
router.patch('/profile', validate(updateProfileSchema), auditLog('PROFILE_UPDATE'), updateProfile);
router.patch('/change-password', validate(changePasswordSchema), auditLog('PASSWORD_CHANGE'), changePassword);

export default router;
