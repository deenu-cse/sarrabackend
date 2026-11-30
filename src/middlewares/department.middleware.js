import Department from '../models/Department.model.js';
import { toNameKey } from '../services/masterData.service.js';
import ApiError from '../utils/ApiError.js';
import { HTTP_STATUS } from '../constants/http.constants.js';

/**
 * A PIA account's department must be one from the Department master. The stored
 * value is the master's own spelling, so it always matches project departments.
 */
export const resolveDepartment = async (req, res, next) => {
  try {
    const raw = typeof req.body?.department === 'string' ? req.body.department : '';
    if (!raw.trim()) return next();
    const department = await Department.findOne({ nameKey: toNameKey(raw), isActive: true }).lean();
    if (!department) return next(new ApiError(HTTP_STATUS.BAD_REQUEST, `Department "${raw.trim()}" does not exist. Add it under project departments first.`));
    req.body.department = department.name;
    return next();
  } catch (err) {
    return next(err);
  }
};
