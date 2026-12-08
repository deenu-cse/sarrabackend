import * as reports from '../services/hqReports.service.js';
import * as excel from '../services/hqReportsExcel.service.js';
import asyncHandler from '../utils/asyncHandler.js';
import ApiResponse from '../utils/ApiResponse.js';
import { HTTP_STATUS } from '../constants/http.constants.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const single = (value) => (Array.isArray(value) ? value[0] : value);
const queryOf = (req) => ({
  financialYear: single(req.query.financialYear) || undefined,
  month: single(req.query.month),
  scope: single(req.query.scope) === 'year' ? 'year' : 'month',
  department: single(req.query.department) || '',
  verifiedOnly: single(req.query.verifiedOnly) === 'true',
});
const ok = (res, data) => res.status(HTTP_STATUS.OK).json(new ApiResponse(HTTP_STATUS.OK, data, 'Report'));
const send = (res, { buffer, filename }) => {
  res.setHeader('Content-Type', XLSX);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.send(Buffer.from(buffer));
};
const download = (build) => asyncHandler(async (req, res) => {
  const file = await build(queryOf(req));
  res.locals.auditMetadata = { file: file.filename };
  send(res, file);
});

/** SARRA HQ reports: MPR master sheet, department-wise, district-wise, SARRA and department shares. */
export const mprMaster = asyncHandler(async (req, res) => ok(res, await reports.getMasterMonth(queryOf(req))));
export const mprMasterExcel = download(excel.buildMasterWorkbook);
export const departments = asyncHandler(async (req, res) => ok(res, await reports.getDepartmentReport(queryOf(req))));
export const departmentsExcel = download(excel.buildDepartmentWorkbook);
export const districts = asyncHandler(async (req, res) => ok(res, await reports.getDistrictReport(queryOf(req))));
export const districtsExcel = download(excel.buildDistrictWorkbook);
export const shares = asyncHandler(async (req, res) => ok(res, await reports.getShareReport(queryOf(req))));
export const sharesExcel = download(excel.buildShareWorkbook);

/** Every project with all its details (Excel), with the Project Status filters. */
export const projectDetailsExcel = asyncHandler(async (req, res) => {
  const file = await excel.buildProjectDetailsWorkbook({
    district: single(req.query.district) || '', headCode: single(req.query.headCode) || '',
    group: single(req.query.group) || '', search: single(req.query.search) || '',
  });
  res.locals.auditMetadata = { file: file.filename };
  send(res, file);
});
