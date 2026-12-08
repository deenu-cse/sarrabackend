import { Router } from 'express';
import { verifyAccessToken } from '../middlewares/auth.middleware.js';
import { requireRole } from '../middlewares/role.middleware.js';
import { auditLog } from '../middlewares/audit.middleware.js';
import USER_ROLES from '../constants/roles.constants.js';
import * as ctrl from '../controllers/hqReport.controller.js';

/** SARRA HQ reports, for SARRA HQ and the M&E administrator. */
const router = Router();
router.use(verifyAccessToken, requireRole(USER_ROLES.SUPER_ADMIN, USER_ROLES.MND_SUPER_ADMIN));

router.get('/mpr-master', ctrl.mprMaster);
router.get('/mpr-master/excel', auditLog('REPORT_DOWNLOAD'), ctrl.mprMasterExcel);
router.get('/departments', ctrl.departments);
router.get('/departments/excel', auditLog('REPORT_DOWNLOAD'), ctrl.departmentsExcel);
router.get('/districts', ctrl.districts);
router.get('/districts/excel', auditLog('REPORT_DOWNLOAD'), ctrl.districtsExcel);
router.get('/shares', ctrl.shares);
router.get('/shares/excel', auditLog('REPORT_DOWNLOAD'), ctrl.sharesExcel);
router.get('/projects/excel', auditLog('REPORT_DOWNLOAD'), ctrl.projectDetailsExcel);

export default router;
