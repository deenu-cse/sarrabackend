import rateLimit from 'express-rate-limit';

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many login attempts from this IP, please try again after 15 minutes',
  standardHeaders: true,
  legacyHeaders: false,
});

export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_MAX) || 100,
  message: 'Too many requests from this IP, please try again after 15 minutes',
  standardHeaders: true,
  legacyHeaders: false,
});

export const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 100, // Increased to allow more uploads from the same IP
  message: 'Too many file uploads from this IP, please try again after an hour',
  standardHeaders: true,
  legacyHeaders: false,
});

// Public self-registration (asking for codes and registering): a handful per IP per hour.
export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: 'Too many registrations from this IP, please try again after an hour',
  standardHeaders: true,
  legacyHeaders: false,
});
