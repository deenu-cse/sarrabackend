import ExcelJS from 'exceljs';
import {
  FY_MONTHS, MONTH_SHEETS, buildMonth, fyLabel, getDepartmentReport, getDistrictReport, getProjectDetails, getShareReport,
  loadMasterData, monthLabel, resolveFy, resolveMonth, startedMonths,
} from './hqReports.service.js';

/**
 * Excel downloads of the SARRA HQ reports. The MPR master sheet follows SARRA's
 * "MPR MASTER SHEET" workbook: one sheet per month (APR … MAR), each with Prarup-6, 5, 4, 3, 2 and 1.
 */

const FILL = {
  head: 'FFFCE4D6', group: 'FFF8CBAD', sub: 'FFFFF2CC', total: 'FFF4B183', grand: 'FFC65911', note: 'FFF2F2F2', title: 'FF0A3D62',
};
const MONEY = '#,##0.00';
const QTY = '#,##0.###';
const PCT = '0.00"%"';
const DATE = 'dd-mmm-yyyy';
const border = { top: { style: 'thin', color: { argb: 'FFBFBFBF' } }, left: { style: 'thin', color: { argb: 'FFBFBFBF' } }, bottom: { style: 'thin', color: { argb: 'FFBFBFBF' } }, right: { style: 'thin', color: { argb: 'FFBFBFBF' } } };

const fill = (cell, argb) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } }; };

/** Title block of a form: name, period, unit note. Returns the next row. */
const title = (ws, row, form, heading, period, cols) => {
  ws.mergeCells(row, 1, row, cols);
  const a = ws.getCell(row, 1);
  a.value = `${form}: ${heading}`;
  a.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
  fill(a, FILL.title);
  a.alignment = { vertical: 'middle' };
  ws.getRow(row).height = 22;
  ws.mergeCells(row + 1, 1, row + 1, cols - 2);
  ws.getCell(row + 1, 1).value = period;
  ws.getCell(row + 1, 1).font = { bold: true, italic: true };
  ws.mergeCells(row + 1, cols - 1, row + 1, cols);
  ws.getCell(row + 1, cols - 1).value = '(Amount in Rs. lakh)';
  ws.getCell(row + 1, cols - 1).alignment = { horizontal: 'right' };
  return row + 2;
};

/** Two header rows: groups (with spans) over column names. */
const headers = (ws, row, groups, names) => {
  let col = 1;
  groups.forEach(([label, span]) => {
    if (span > 1) ws.mergeCells(row, col, row, col + span - 1);
    const cell = ws.getCell(row, col);
    cell.value = label;
    col += span;
  });
  names.forEach((label, i) => { ws.getCell(row + 1, i + 1).value = label; });
  [row, row + 1].forEach((r) => {
    for (let c = 1; c <= names.length; c += 1) {
      const cell = ws.getCell(r, c);
      cell.font = { bold: true, size: 9 };
      cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
      cell.border = border;
      fill(cell, r === row ? FILL.group : FILL.head);
    }
  });
  ws.getRow(row + 1).height = 48;
  return row + 2;
};

/** One data row; `formats[i]` is MONEY, QTY, PCT or null (text). `tone` = sub | total | grand. */
const line = (ws, row, values, formats, tone) => {
  values.forEach((value, i) => {
    const cell = ws.getCell(row, i + 1);
    cell.value = value === undefined ? null : value;
    cell.border = border;
    if (formats[i] && (typeof value === 'number' || value instanceof Date)) cell.numFmt = formats[i];
    if (!formats[i]) cell.alignment = { wrapText: true, vertical: 'top' };
    if (tone) {
      cell.font = { bold: true, color: tone === 'grand' ? { argb: 'FFFFFFFF' } : undefined };
      fill(cell, FILL[tone]);
    }
  });
  return row + 1;
};

const note = (ws, row, text, cols) => {
  ws.mergeCells(row, 1, row, cols);
  const cell = ws.getCell(row, 1);
  cell.value = text;
  cell.font = { italic: true, size: 9, color: { argb: 'FF595959' } };
  cell.alignment = { wrapText: true };
  fill(cell, FILL.note);
  ws.getRow(row).height = 28;
  return row + 1;
};

// ─── Master sheet forms ──────────────────────────────────────────────────────

const v56 = (v) => [v.prevFyPhysical, v.targetPhysical, v.size, v.toPrevMonthPhysical, v.currentPhysical, v.totalFyPhysical, v.cumulativePhysical, v.prevFyExp, v.rate, v.targetDept, v.targetSarra, v.toPrevMonthExp, v.currentExp, v.totalFyExp, v.expPercent, v.cumulativeExp];
const F56 = [null, null, null, null, QTY, QTY, QTY, QTY, QTY, QTY, QTY, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, PCT, MONEY];

const prarup6 = (ws, row, sheet) => {
  const m = sheet.monthLabel;
  row = title(ws, row, 'Prarup-6', `Monthly progress of grants under Head 56 – non-salary (SARRA HQ, District SARRA Centres and PIAs), FY ${sheet.financialYear}`, `Month: ${m}`, 20);
  row = headers(ws, row,
    [['', 4], ['Physical target and achievement', 7], ['Financial target and achievement', 9]],
    ['S.No.', 'Code', 'Activity / item', 'Unit (HQ / District / PIA)', `Total progress up to FY ${sheet.prevFyLabel}`, `Target FY ${sheet.financialYear} (number / ha)`, 'Size (cu m)', 'Progress up to previous month', `Progress in ${m}`, `Total progress FY ${sheet.financialYear}`, 'Cumulative progress',
      `Total expenditure up to FY ${sheet.prevFyLabel} (SARRA share)`, 'Rate', `Target FY ${sheet.financialYear}: department share`, `Target FY ${sheet.financialYear}: SARRA share`, 'Expenditure up to previous month (SARRA share)', `Expenditure in ${m}`, `Total expenditure FY ${sheet.financialYear} (SARRA share)`, 'Expenditure %', 'Cumulative expenditure']);
  ws.getCell(row, 1).value = '56 – Grant-in-aid (general, non-salary)';
  ws.mergeCells(row, 1, row, 20);
  ws.getCell(row, 1).font = { bold: true };
  row += 1;
  sheet.prarup6.units.forEach((unit) => {
    unit.rows.forEach((r, i) => { row = line(ws, row, [i + 1, r.code, r.name, unit.name, ...v56(r)], F56); });
    row = line(ws, row, [`Total – ${unit.name}`, '', '', '', ...v56(unit.subtotal)], F56, 'sub');
  });
  ws.getCell(row, 1).value = 'OVERALL (all units)';
  ws.mergeCells(row, 1, row, 20);
  ws.getCell(row, 1).font = { bold: true };
  row += 1;
  sheet.prarup6.overall.forEach((r, i) => { row = line(ws, row, [i + 1, r.code, r.name, 'OVERALL', ...v56(r)], F56); });
  row = line(ws, row, ['Grand total – Head 56 (non-salary)', '', '', '', ...v56(sheet.prarup6.grandTotal)], F56, 'grand');
  return row + 2;
};

const v55 = (v) => [v.prevFyPhysical, v.targetPhysical, v.size, v.toPrevMonthPhysical, v.currentPhysical, v.totalFyPhysical, v.cumulativePhysical, v.prevFyExp, v.rate, v.targetDept, v.targetSarra, v.toPrevMonthExp, v.currentExp, v.totalFyExp, v.expPercent, v.cumulativeExp];
const F55 = [null, null, null, null, null, QTY, QTY, QTY, QTY, QTY, QTY, QTY, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, PCT, MONEY];

const prarup5 = (ws, row, sheet) => {
  const m = sheet.monthLabel;
  row = title(ws, row, 'Prarup-5', `Monthly progress of capital assets under Head 55 (55-01 to 55-05), FY ${sheet.financialYear}`, `Month: ${m}`, 21);
  const counts = sheet.prarup5.projectCounts;
  row = note(ws, row, `Sanctioned projects: ${Object.entries(counts).map(([code, n]) => `${code}: ${n}`).join('   ')}. Targets are the sanctioned project targets; the financial target is split into department and SARRA share in the ratio of each department's sanctioned shares. Size and rate are not recorded in the portal.`, 21);
  row = headers(ws, row,
    [['', 5], ['Physical target and achievement', 7], ['Financial target and achievement', 9]],
    ['S.No.', 'Head', 'Code', 'Activity', 'District', `Total progress up to FY ${sheet.prevFyLabel}`, 'Sanctioned target (unit)', 'Size (cu m)', 'Progress up to previous month', `Progress in ${m}`, `Total progress FY ${sheet.financialYear}`, 'Cumulative progress',
      `Total expenditure up to FY ${sheet.prevFyLabel}`, 'Rate', 'Target: department share', 'Target: SARRA share', 'Expenditure up to previous month', `Expenditure in ${m}`, `Total expenditure FY ${sheet.financialYear}`, 'Expenditure %', 'Cumulative expenditure']);
  const block = (district, sections, total, label) => {
    sections.forEach((section) => {
      section.rows.forEach((r, i) => { row = line(ws, row, [i + 1, `${section.head} ${section.headName}`, r.code, r.name, district, ...v55(r)], F55); });
      row = line(ws, row, ['', `${section.head} total`, '', '', district, ...v55(section.subtotal)], F55, 'sub');
    });
    row = line(ws, row, ['', label, '', '', district, ...v55(total)], F55, 'total');
  };
  sheet.prarup5.districts.forEach((d) => block(d.district, d.sections, d.total, 'Total (Head 55)'));
  block('ALL', sheet.prarup5.all, sheet.prarup5.grandTotal, 'GRAND TOTAL SARRA (HEAD-55) – CONSOLIDATED');
  return row + 2;
};

const prarup4 = (ws, row, sheet) => {
  const m = sheet.monthLabel;
  const F = [null, null, MONEY, MONEY, MONEY, MONEY, MONEY, PCT, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, PCT, MONEY, MONEY];
  row = title(ws, row, 'Prarup-4', `Consolidated financial progress under SARRA (Head 55 + Head 56), FY ${sheet.financialYear}`, `Month: ${m}`, 17);
  row = headers(ws, row,
    [['', 2], ['Head 55', 7], ['Head 56', 6], ['', 2]],
    ['S.No.', 'District', `Expenditure up to FY ${sheet.prevFyLabel}`, 'Sanctioned target', 'Expenditure up to previous month', `Expenditure in ${m}`, `Total expenditure FY ${sheet.financialYear}`, 'Annual expenditure %', 'Total expenditure (Head 55)',
      `Expenditure up to FY ${sheet.prevFyLabel}`, `Annual financial target FY ${sheet.financialYear}`, 'Expenditure up to previous month', `Expenditure in ${m}`, `Total expenditure FY ${sheet.financialYear}`, 'Annual expenditure %',
      'Total expenditure (Head 56)', 'Total cumulative expenditure (55 + 56)']);
  const values = (r) => [r.h55.prevFyExp, r.h55.target, r.h55.toPrevMonthExp, r.h55.currentExp, r.h55.totalFyExp, r.h55.percent, r.h55.totalExp, r.h56.prevFyExp, r.h56.target, r.h56.toPrevMonthExp, r.h56.currentExp, r.h56.totalFyExp, r.h56.percent, r.h56.totalExp, r.cumulative];
  sheet.prarup4.rows.forEach((r, i) => { row = line(ws, row, [i + 1, r.district, ...values(r)], F); });
  row = line(ws, row, ['', 'Total', ...values(sheet.prarup4.total)], F, 'grand');
  return row + 2;
};

const prarup3 = (ws, row, sheet) => {
  const m = sheet.monthLabel;
  const F = [null, null, null, QTY, QTY, QTY, QTY, QTY, PCT, QTY];
  row = title(ws, row, 'Prarup-3', `Physical progress statement, FY ${sheet.financialYear}`, `Month: ${m}`, 10);
  sheet.prarup3.sections.forEach((section, n) => {
    row = note(ws, row, `${n + 1}. ${section.title}: sanctioned projects ${section.projects}`, 10);
    row = headers(ws, row, [['', 4], [`Progress FY ${sheet.financialYear}`, 5], ['', 1]],
      ['S.No.', 'Activity', 'Unit', `Total progress up to FY ${sheet.prevFyLabel}`, 'Sanctioned target', 'Progress up to previous month', `Progress in ${m}`, 'Total progress', 'Physical progress %', 'Cumulative progress']);
    if (!section.rows.length) row = line(ws, row, ['', 'No activity with a physical target', '', '', '', '', '', '', '', ''], F);
    section.rows.forEach((r, i) => { row = line(ws, row, [i + 1, r.activity, r.unit, r.prevFyPhysical, r.targetPhysical, r.toPrevMonthPhysical, r.currentPhysical, r.totalFyPhysical, r.percent, r.cumulativePhysical], F); });
    row += 1;
  });
  return row + 1;
};

const prarup2 = (ws, row, sheet) => {
  const m = sheet.monthLabel;
  const F = [null, null, null, MONEY, MONEY, MONEY, MONEY, MONEY];
  row = title(ws, row, 'Prarup-2', `Monthly progress report – financial progress statement, state level, FY ${sheet.financialYear}`, `Month: ${m}`, 8);
  row = headers(ws, row, [['', 4], [`FY ${sheet.financialYear}`, 3], ['', 1]],
    ['S.No.', 'Head', 'Head / activities', `Total expenditure up to FY ${sheet.prevFyLabel}`, 'Expenditure up to previous month', `Expenditure in ${m}`, 'Total expenditure', 'Total cumulative expenditure']);
  const values = (r) => [r.prevFyExp, r.toPrevMonthExp, r.currentExp, r.totalFyExp, r.cumulativeExp];
  sheet.prarup2.rows55.forEach((r, i) => { row = line(ws, row, [i === 0 ? 1 : '', '55', `${r.head} ${r.name}`, ...values(r)], F); });
  row = line(ws, row, ['', '', 'Total – 55', ...values(sheet.prarup2.total55)], F, 'sub');
  row = line(ws, row, [2, '56', 'Non-salary grant (Head 56)', ...values(sheet.prarup2.row56)], F);
  row = line(ws, row, ['', '', 'Grand total', ...values(sheet.prarup2.grandTotal)], F, 'grand');
  return row + 2;
};

const prarup1 = (ws, row, sheet) => {
  const m = sheet.monthLabel;
  const F = [null, null, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, MONEY, PCT];
  row = title(ws, row, 'Prarup-1', `Monthly financial progress report, Spring and River Rejuvenation Authority, FY ${sheet.financialYear}`, `Month: ${m}`, 11);
  row = note(ws, row, 'Funds received, budget provision and funds available are not recorded in the portal; fill them in. Expenditure is taken from the monthly progress reports.', 11);
  row = headers(ws, row, [['', 5], [`Progress FY ${sheet.financialYear}`, 4], ['', 2]],
    ['S.No.', 'Head', `Total funds received up to FY ${sheet.prevFyLabel}`, `Total expenditure up to FY ${sheet.prevFyLabel}`, 'Balance of previous years (3 - 4)', 'Total budget provision', 'Funds received this year', 'Total funds available (5 + 7)', 'Expenditure this year', 'Cumulative expenditure', 'Cumulative progress %']);
  const values = (r) => [r.receivedToPrevFy, r.prevFyExp, r.balancePrevFy, r.budgetProvision, r.receivedThisYear, r.available, r.expThisYear, r.cumulativeExp, r.cumulativePercent];
  sheet.prarup1.rows.forEach((r, i) => { row = line(ws, row, [i + 1, r.name, ...values(r)], F); });
  row = line(ws, row, ['', 'Total', ...values(sheet.prarup1.total)], F, 'grand');
  return row + 2;
};

const monthSheet = (wb, sheet) => {
  const ws = wb.addWorksheet(MONTH_SHEETS[sheet.monthIndex], { views: [{ showGridLines: false }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
  ws.columns = [7, 16, 34, 30, ...Array(17).fill(14)].map((width) => ({ width }));
  let row = 1;
  row = prarup6(ws, row, sheet);
  row = prarup5(ws, row, sheet);
  row = prarup4(ws, row, sheet);
  row = prarup3(ws, row, sheet);
  row = prarup2(ws, row, sheet);
  prarup1(ws, row, sheet);
};

/** The MPR master workbook: one month, or every month of the year up to `month`. */
export const buildMasterWorkbook = async ({ financialYear, month, scope = 'month', verifiedOnly = false }) => {
  const fyStart = resolveFy(financialYear);
  const last = resolveMonth(fyStart, month);
  const months = scope === 'year' ? startedMonths(fyStart).filter((i) => i <= last) : [last];
  const data = await loadMasterData({ fyStart, verifiedOnly });
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SARRA MIS-MPR Portal';
  wb.created = new Date();
  months.forEach((i) => monthSheet(wb, buildMonth(data, i)));
  const about = wb.addWorksheet('About');
  about.columns = [{ width: 110 }];
  [
    `SARRA MPR master sheet – FY ${fyLabel(fyStart)}${scope === 'year' ? `, April to ${monthLabel(fyStart, last)}` : `, ${monthLabel(fyStart, last)}`}`,
    `Generated by the SARRA MIS-MPR Portal on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.`,
    `Reports counted: ${verifiedOnly ? 'only reports verified by the State' : 'all filed reports (drafts and rejected reports excluded)'}.`,
    'Head 55 (55-01 to 55-05) comes from the project monthly progress reports; Head 56 from the Head 56 reports of SARRA HQ, District SARRA Centres and PIAs.',
    'Amounts are in Rs. lakh. Head 55 targets are the sanctioned project targets. Funds received, budget provision, and the size and rate of Head 55 works are not held in the portal and are left blank.',
  ].forEach((text, i) => { about.getCell(i + 1, 1).value = text; about.getCell(i + 1, 1).font = i === 0 ? { bold: true, size: 13 } : {}; });
  const name = scope === 'year'
    ? `SARRA_MPR_MASTER_SHEET_${fyLabel(fyStart)}_APR-${MONTH_SHEETS[last]}.xlsx`
    : `SARRA_MPR_MASTER_SHEET_${fyLabel(fyStart)}_${MONTH_SHEETS[last]}.xlsx`;
  return { buffer: await wb.xlsx.writeBuffer(), filename: name, month: FY_MONTHS[last] };
};

// ─── Department, district and share workbooks ────────────────────────────────

const simpleSheet = (wb, name, heading, columns, rows, formats, extra = {}) => {
  const ws = wb.addWorksheet(name, { views: [{ showGridLines: false, state: 'frozen', ySplit: 4 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
  ws.columns = columns.map((c) => ({ width: c.width || 14 }));
  let row = title(ws, 1, extra.form || 'Report', heading, extra.period || '', columns.length);
  row = headers(ws, row, extra.groups || [['', columns.length]], columns.map((c) => c.label));
  rows.forEach(({ values, tone }) => { row = line(ws, row, values, formats, tone); });
  return ws;
};

export const buildDepartmentWorkbook = async (query) => {
  const report = await getDepartmentReport(query);
  const wb = new ExcelJS.Workbook();
  const years = report.years;
  const cols = [{ label: 'S.No.', width: 7 }, { label: 'Department', width: 34 }, { label: 'Total projects', width: 10 }, { label: 'Department share', width: 15 }, { label: 'SARRA share', width: 15 }, { label: 'Total', width: 15 },
    ...years.map((y) => ({ label: `Expenditure ${y}`, width: 15 })), { label: 'Total expenditure', width: 15 }, { label: 'Balance', width: 15 }, { label: 'Expenditure %', width: 12 }];
  const formats = [null, null, '0', MONEY, MONEY, MONEY, ...years.map(() => MONEY), MONEY, MONEY, PCT];
  const values = (r) => [r.projects, r.deptShare, r.sarraShare, r.total, ...years.map((y) => r.expByFy[y]), r.totalExp, r.balance, r.percent];
  simpleSheet(wb, 'Department-wise', `Department-wise sanctioned budget and expenditure, up to FY ${report.financialYear}`, cols,
    [...report.rows.map((r, i) => ({ values: [i + 1, r.department, ...values(r)] })), { values: ['', 'Total', ...values(report.total)], tone: 'grand' }],
    formats, { form: 'SARRA', groups: [['', 3], ['Sanctioned', 3], ['Expenditure', years.length + 1], ['', 2]] });
  return { buffer: await wb.xlsx.writeBuffer(), filename: `SARRA_Department_wise_${report.financialYear}.xlsx` };
};

export const buildDistrictWorkbook = async (query) => {
  const report = await getDistrictReport(query);
  const wb = new ExcelJS.Workbook();
  const years = report.years;
  const cols = [{ label: 'S.No.', width: 7 }, { label: 'District', width: 16 }, { label: 'Project name / area', width: 36 }, { label: 'Project ID', width: 22 }, { label: 'Proponent department', width: 24 },
    { label: 'Convergence (department share)', width: 15 }, { label: 'SARRA grant', width: 15 }, { label: 'Total', width: 15 },
    ...years.map((y) => ({ label: `Expenditure ${y}`, width: 15 })), { label: 'Cumulative expenditure', width: 15 }, { label: 'Balance', width: 15 }, { label: 'Expenditure %', width: 12 }];
  const formats = [null, null, null, null, null, MONEY, MONEY, MONEY, ...years.map(() => MONEY), MONEY, MONEY, PCT];
  const values = (r) => [r.deptShare, r.sarraShare, r.total, ...years.map((y) => r.expByFy[y]), r.totalExp, r.balance, r.percent];
  const rows = [];
  report.districts.forEach((d) => {
    d.rows.forEach((r, i) => rows.push({ values: [i + 1, d.district, r.projectName, r.projectCode, r.department, ...values(r)] }));
    rows.push({ values: ['', `District ${d.district} (${d.rows.length})`, '', '', '', ...values(d.subtotal)], tone: 'sub' });
  });
  rows.push({ values: ['', `Total (${report.total.projects})`, '', '', '', ...values(report.total)], tone: 'grand' });
  simpleSheet(wb, 'District-wise', `District-wise budget and expenditure (${report.department || 'all departments'}), up to FY ${report.financialYear}`, cols, rows, formats,
    { form: 'SARRA', groups: [['', 5], ['Sanctioned (in lakh)', 3], ['Expenditure (Rs. in lakh)', years.length + 1], ['', 2]] });
  const safe = (report.department || 'All_departments').replace(/[^A-Za-z0-9]+/g, '_');
  return { buffer: await wb.xlsx.writeBuffer(), filename: `SARRA_District_wise_${safe}_${report.financialYear}.xlsx` };
};

export const buildShareWorkbook = async (query) => {
  const report = await getShareReport(query);
  const wb = new ExcelJS.Workbook();
  const cols = (first) => [{ label: 'S.No.', width: 7 }, { label: first, width: 32 }, { label: 'Projects', width: 10 }, { label: 'Department share', width: 15 }, { label: 'SARRA share', width: 15 }, { label: 'Total', width: 15 }, { label: 'Department share %', width: 12 }, { label: 'SARRA share %', width: 12 }];
  const formats = [null, null, '0', MONEY, MONEY, MONEY, PCT, PCT];
  const values = (r) => [r.projects, r.deptShare, r.sarraShare, r.total, r.deptPercent, r.sarraPercent];
  const sheet = (name, first, list) => simpleSheet(wb, name, `SARRA share and department share – ${name.toLowerCase()}`, cols(first),
    [...list.map((r, i) => ({ values: [i + 1, r.name, ...values(r)] })), { values: ['', 'Total', ...values(report.total)], tone: 'grand' }], formats, { form: 'SARRA' });
  sheet('By department', 'Department', report.byDepartment);
  sheet('By district', 'District', report.byDistrict);
  simpleSheet(wb, 'Projects', 'SARRA share and department share – project-wise',
    [{ label: 'S.No.', width: 7 }, { label: 'Project ID', width: 22 }, { label: 'Project', width: 36 }, { label: 'District', width: 16 }, { label: 'Department', width: 26 }, { label: 'Department share', width: 15 }, { label: 'SARRA share', width: 15 }, { label: 'Total', width: 15 }, { label: 'SARRA share %', width: 12 }],
    report.projects.map((r, i) => ({ values: [i + 1, r.projectCode, r.projectName, r.district, r.department, r.deptShare, r.sarraShare, r.total, r.sarraPercent] })),
    [null, null, null, null, null, MONEY, MONEY, MONEY, PCT], { form: 'SARRA' });
  return { buffer: await wb.xlsx.writeBuffer(), filename: `SARRA_SARRA_and_department_share_${report.financialYear}.xlsx` };
};

/** Every project with all its details: one sheet per project, one per project department. */
export const buildProjectDetailsWorkbook = async (filters) => {
  const report = await getProjectDetails(filters);
  const wb = new ExcelJS.Workbook();
  const stamp = report.generatedAt.toISOString().slice(0, 10);
  const projectCols = [
    ['S.No.', 7, null], ['Project ID', 22, null], ['Sanction ID', 22, null], ['DPR No.', 14, null], ['Project', 36, null],
    ['Head', 8, null], ['Head name', 22, null], ['Project type', 13, null], ['Financial year', 11, null],
    ['District', 14, null], ['Block', 14, null], ['Gram Panchayat', 16, null], ['Village', 16, null],
    ['Departments (PIA)', 30, null], ['No. of PIA', 8, '0'],
    ['Total', 13, MONEY], ['SARRA share', 13, MONEY], ['Department share', 13, MONEY], ['Expenditure reported', 13, MONEY], ['Balance', 13, MONEY], ['Expenditure %', 11, PCT],
    ['Status', 11, null], ['Current step', 20, null], ['Closed', 8, null], ['Return reason', 26, null],
    ['DLEC', 12, DATE], ['SLEC', 12, DATE], ['HPC', 12, DATE],
    ['HQ Maker', 18, null], ['Created on', 12, DATE], ['HQ Checker', 18, null], ['Verified on', 12, DATE], ['HQ Approver', 18, null], ['Sanctioned on', 12, DATE],
    ['Sent to district on', 12, DATE], ['Accepted by (district)', 18, null], ['District accepted on', 12, DATE], ['PIA accepted on', 12, DATE], ['Closed on', 12, DATE],
  ];
  const projectValues = (r) => [r.projectCode, r.sanctionId, r.dprNo, r.projectName, r.headCode, r.headName, r.projectType, r.financialYear,
    r.district, r.block, r.gramPanchayat, r.village, r.departments, r.numberOfPIA,
    r.total, r.sarraShare, r.deptShare, r.expenditure, r.balance, r.percent, r.group, r.stage, r.closed, r.rejectionReason,
    r.dlec, r.slec, r.hpc, r.maker, r.createdAt, r.checker, r.checkerAt, r.approver, r.approverAt,
    r.forwardedToDistrictAt, r.districtAcceptedBy, r.districtAcceptedAt, r.piaAcceptedAt, r.closedAt];
  const t = report.totals;
  const totalRow = ['', `Total (${t.projects} projects)`, '', '', '', '', '', '', '', '', '', '', '', '', '', t.total, t.sarraShare, t.deptShare, t.expenditure, t.balance, t.percent];
  simpleSheet(wb, 'Projects', 'All project details', projectCols.map(([label, width]) => ({ label, width })),
    [...report.rows.map((r, i) => ({ values: [i + 1, ...projectValues(r)] })), { values: totalRow, tone: 'grand' }],
    projectCols.map(([, , format]) => format),
    { form: 'SARRA', period: `Generated on ${stamp}`, groups: [['', 1], ['Project', 4], ['Head and year', 4], ['Location', 4], ['Departments', 2], ['Amount (Rs. lakh)', 6], ['Status', 4], ['Committee approval', 3], ['Workflow', 11]] });

  const deptCols = [
    ['S.No.', 7, null], ['Project ID', 22, null], ['Sanction ID', 22, null], ['Project', 34, null], ['District', 14, null], ['Current step', 20, null],
    ['Department (PIA)', 28, null], ['Department share', 13, MONEY], ['SARRA share', 13, MONEY], ['Total', 13, MONEY],
    ['MPR reporting', 13, null], ['Reporting officer', 20, null], ['PIA assigned on', 12, DATE], ['PIA accepted on', 12, DATE],
    ['Reports filed', 9, '0'], ['Expenditure reported', 13, MONEY], ['Balance', 13, MONEY], ['Expenditure %', 11, PCT],
  ];
  simpleSheet(wb, 'Departments', 'All project details – department-wise', deptCols.map(([label, width]) => ({ label, width })),
    report.departments.map((d, i) => ({ values: [i + 1, d.projectCode, d.sanctionId, d.projectName, d.district, d.stage, d.department, d.deptShare, d.sarraShare, d.total,
      d.reportingMode, d.reportingOfficer, d.piaAssignedAt, d.piaAcceptedAt, d.reports, d.expenditure, d.balance, d.percent] })),
    deptCols.map(([, , format]) => format), { form: 'SARRA', period: `Generated on ${stamp}` });
  return { buffer: await wb.xlsx.writeBuffer(), filename: `SARRA_Project_Details_${stamp}.xlsx` };
};
