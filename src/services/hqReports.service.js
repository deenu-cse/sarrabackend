import ProjectSanction from '../models/ProjectSanction.model.js';
import ProjectMPR, { PROJECT_MPR_STATUS } from '../models/ProjectMPR.model.js';
import User from '../models/User.model.js';
import BudgetHead from '../models/BudgetHead.model.js';
import Head56Mpr from '../models/Head56Mpr.model.js';
import Head56Allocation from '../models/Head56Allocation.model.js';
import { H56_LEVELS } from '../models/Head56Item.model.js';
import { reportableItems } from './head56Master.service.js';
import { DISTRICTS } from '../constants/districts.constants.js';
import { PROJECT_STATUS_GROUPS } from '../constants/status.constants.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex } from '../utils/access.js';
import { HTTP_STATUS } from '../constants/http.constants.js';

/**
 * SARRA HQ reports built from the portal's own records:
 *
 *   MPR master sheet   the six forms of SARRA's "MPR MASTER SHEET" for a month (Prarup-6 Head 56,
 *                      Prarup-5 Head 55 district-wise, Prarup-4 district consolidated, Prarup-3
 *                      physical, Prarup-2 head-wise, Prarup-1 funds), from project MPRs (Head
 *                      55-01 … 55-05) and Head 56 reports of HQ, District SARRA Centres and PIAs
 *   Department-wise    projects, shares and expenditure per department and financial year
 *   District-wise      the same per district and project, for one department or all
 *   Shares             SARRA share and department share by department and by district
 *   Project details    every project at any stage with all its details (one row per project and per department)
 *
 * Amounts are in Rs. lakh. Reports in a draft, or rejected, never count; with `verifiedOnly`
 * only reports verified by the State count. Figures the portal does not hold (funds received,
 * budget provision, unit rate and size of Head 55 works) are left empty.
 */

const S = PROJECT_MPR_STATUS;
export const FY_MONTHS = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];
export const MONTH_SHEETS = ['APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC', 'JAN', 'FEB', 'MAR'];
export const HEADS_55 = [
  { code: '55-01', name: 'Spring treatment (springshed)' },
  { code: '55-02', name: 'Rain-fed tributary / stream treatment' },
  { code: '55-03', name: 'Major rain-fed river treatment' },
  { code: '55-04', name: 'Groundwater recharge in plains' },
  { code: '55-05', name: 'Ponds / wetlands' },
];
const SANCTIONED = PROJECT_STATUS_GROUPS.APPROVED;

const bad = (message) => new ApiError(HTTP_STATUS.BAD_REQUEST, message);
const r5 = (value) => Math.round((Number(value) || 0) * 1e5) / 1e5;
const r3 = (value) => Math.round((Number(value) || 0) * 1e3) / 1e3;
const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 10000) / 100 : 0);
const sum = (list, pick) => list.reduce((total, item) => total + (Number(pick(item)) || 0), 0);

// ─── Financial years and months ──────────────────────────────────────────────

export const fyStartOf = (date = new Date()) => (date.getMonth() >= 3 ? date.getFullYear() : date.getFullYear() - 1);
export const fyLabel = (start) => `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
const periodFor = (fyStart, monthIndex) => (fyStart + (monthIndex >= 9 ? 1 : 0)) * 12 + ((monthIndex + 3) % 12);
const currentPeriod = () => { const now = new Date(); return now.getFullYear() * 12 + now.getMonth(); };
export const monthLabel = (fyStart, monthIndex) => `${FY_MONTHS[monthIndex]} ${fyStart + (monthIndex >= 9 ? 1 : 0)}`;

/** Financial year from "2026-27" (default: the current one). */
export const resolveFy = (raw) => {
  if (!raw) return fyStartOf();
  const match = /^(\d{4})-(\d{2})$/.exec(String(raw).trim());
  if (!match || fyLabel(Number(match[1])) !== String(raw).trim()) throw bad('Choose a valid financial year, e.g. 2026-27.');
  return Number(match[1]);
};

/** Months of a financial year that have started, as indexes 0 (April) … 11 (March). */
export const startedMonths = (fyStart) => FY_MONTHS.map((_, i) => i).filter((i) => periodFor(fyStart, i) <= currentPeriod());

/** A month of the FY by name ("November") or index; default: the latest started month. */
export const resolveMonth = (fyStart, raw) => {
  const started = startedMonths(fyStart);
  if (!started.length) throw bad('This financial year has not started yet.');
  if (raw === undefined || raw === null || raw === '') return started[started.length - 1];
  const index = Number.isInteger(Number(raw)) ? Number(raw) : FY_MONTHS.indexOf(String(raw));
  if (!started.includes(index)) throw bad('Choose a month of the financial year that has started.');
  return index;
};

const reportStatus = (verifiedOnly) => (verifiedOnly ? S.VERIFIED_BY_STATE : { $nin: [S.DRAFT, S.REJECTED] });

// ─── Data ────────────────────────────────────────────────────────────────────

const loadProjects = () => ProjectSanction.find({ status: { $in: SANCTIONED } })
  .select('projectId sanctionId projectTitle district location head departmentAllocations totalSanctionedBudgetLakh deptShareLakh sarraShareLakh approverAt closure status')
  .lean();

const loadProjectMprs = (verifiedOnly) => ProjectMPR.find({ status: reportStatus(verifiedOnly) })
  .select('project departmentId departmentName district head.code fyStartYear periodIndex activities.activityCode activities.physicalCurrent activities.financialCurrentLakh')
  .lean();

const loadHeads = async () => {
  const heads = await BudgetHead.find({ code: { $in: HEADS_55.map((h) => h.code) } }).lean();
  return new Map(heads.map((head) => [head.code, (head.activities || [])
    .filter((a) => a.isActive !== false)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))]));
};

// ─── MPR master sheet: one month ─────────────────────────────────────────────

const blank55 = () => ({ prevFyPhysical: 0, targetPhysical: 0, toPrevMonthPhysical: 0, currentPhysical: 0, prevFyExp: 0, targetDept: 0, targetSarra: 0, toPrevMonthExp: 0, currentExp: 0 });
const add55 = (a, b) => Object.keys(a).forEach((k) => { a[k] += b[k] || 0; });
const finish55 = (v) => {
  const totalFyPhysical = v.toPrevMonthPhysical + v.currentPhysical;
  const totalFyExp = v.toPrevMonthExp + v.currentExp;
  const target = v.targetDept + v.targetSarra;
  return {
    prevFyPhysical: r3(v.prevFyPhysical), targetPhysical: r3(v.targetPhysical), size: null,
    toPrevMonthPhysical: r3(v.toPrevMonthPhysical), currentPhysical: r3(v.currentPhysical), totalFyPhysical: r3(totalFyPhysical), cumulativePhysical: r3(v.prevFyPhysical + totalFyPhysical),
    prevFyExp: r5(v.prevFyExp), rate: null, targetDept: r5(v.targetDept), targetSarra: r5(v.targetSarra),
    toPrevMonthExp: r5(v.toPrevMonthExp), currentExp: r5(v.currentExp), totalFyExp: r5(totalFyExp), expPercent: pct(totalFyExp, target),
    cumulativeExp: r5(v.prevFyExp + totalFyExp),
  };
};

const blank56 = () => ({ prevFyPhysical: 0, targetPhysical: 0, size: 0, toPrevMonthPhysical: 0, currentPhysical: 0, prevFyExp: 0, rate: 0, targetDept: 0, targetSarra: 0, toPrevMonthExp: 0, currentExp: 0 });
const finish56 = (v) => {
  const totalFyPhysical = v.toPrevMonthPhysical + v.currentPhysical;
  const totalFyExp = v.toPrevMonthExp + v.currentExp;
  return {
    prevFyPhysical: r3(v.prevFyPhysical), targetPhysical: r3(v.targetPhysical), size: r3(v.size),
    toPrevMonthPhysical: r3(v.toPrevMonthPhysical), currentPhysical: r3(v.currentPhysical), totalFyPhysical: r3(totalFyPhysical), cumulativePhysical: r3(v.prevFyPhysical + totalFyPhysical),
    prevFyExp: r5(v.prevFyExp), rate: r5(v.rate), targetDept: r5(v.targetDept), targetSarra: r5(v.targetSarra),
    toPrevMonthExp: r5(v.toPrevMonthExp), currentExp: r5(v.currentExp), totalFyExp: r5(totalFyExp), expPercent: pct(totalFyExp, v.targetSarra),
    cumulativeExp: r5(v.prevFyExp + totalFyExp),
  };
};

/** Everything a month needs, loaded once (a year's workbook reuses it for every month). */
export const loadMasterData = async ({ fyStart, verifiedOnly = false }) => {
  const fy = fyLabel(fyStart);
  const [projects, mprs, heads, h56Reports, allocations, items] = await Promise.all([
    loadProjects(),
    loadProjectMprs(verifiedOnly),
    loadHeads(),
    Head56Mpr.find({ financialYear: fy, status: reportStatus(verifiedOnly) }).select('unitKey level district departmentName unitName periodIndex lines.code lines.physicalCurrent lines.expenditureCurrentLakh').lean(),
    Head56Allocation.find({ financialYear: fy, 'published.version': { $gt: 0 } }).select('unitKey level district departmentName unitName published.lines').lean(),
    Promise.all(Object.values(H56_LEVELS).map(async (level) => [level, await reportableItems(level)])),
  ]);
  return { fyStart, verifiedOnly, projects, mprs, heads, h56Reports, allocations, items56: new Map(items) };
};

/** The six forms of the master sheet for one month of the loaded financial year. */
export const buildMonth = (data, monthIndex) => {
  const { fyStart, projects, mprs, heads } = data;
  const fyStartPeriod = periodFor(fyStart, 0);
  const period = periodFor(fyStart, monthIndex);
  const projectById = new Map(projects.map((p) => [String(p._id), p]));

  // Head 55: values per district + activity code
  const cells = new Map();
  const cell = (district, code) => {
    const key = `${district}|${code}`;
    if (!cells.has(key)) cells.set(key, blank55());
    return cells.get(key);
  };
  projects.forEach((project) => (project.departmentAllocations || []).forEach((department) => {
    const total = Number(department.totalLakh) || 0;
    const deptPart = total > 0 ? (Number(department.deptShareLakh) || 0) / total : 0;
    (department.activities || []).forEach((activity) => {
      const v = cell(project.district, activity.activityCode);
      const target = Number(activity.financialTargetLakh) || 0;
      v.targetPhysical += Number(activity.physicalTarget) || 0;
      v.targetDept += target * deptPart;
      v.targetSarra += target * (1 - deptPart);
    });
  }));
  mprs.forEach((mpr) => {
    if (mpr.periodIndex > period || !projectById.has(String(mpr.project))) return;
    const when = mpr.periodIndex < fyStartPeriod ? 'prevFy' : mpr.periodIndex < period ? 'toPrevMonth' : 'current';
    (mpr.activities || []).forEach((activity) => {
      const v = cell(mpr.district, activity.activityCode);
      v[`${when}Physical`] += Number(activity.physicalCurrent) || 0;
      v[`${when}Exp`] += Number(activity.financialCurrentLakh) || 0;
    });
  });

  const activitiesOf = (headCode) => heads.get(headCode) || [];
  const districtBlock = (district) => {
    const total = blank55();
    const sections = HEADS_55.map((head) => {
      const subtotal = blank55();
      const rows = activitiesOf(head.code).map((activity) => {
        const v = cells.get(`${district}|${activity.code}`) || blank55();
        add55(subtotal, v);
        return { code: activity.code, name: activity.name, unit: activity.unit || '', hasPhysical: activity.hasPhysical !== false, ...finish55(v) };
      });
      add55(total, subtotal);
      return { head: head.code, headName: head.name, rows, subtotal: finish55(subtotal) };
    });
    return { district, sections, total: finish55(total) };
  };
  const districts55 = DISTRICTS.map(districtBlock);
  const all55 = HEADS_55.map((head) => {
    const subtotal = blank55();
    const rows = activitiesOf(head.code).map((activity) => {
      const v = blank55();
      DISTRICTS.forEach((district) => add55(v, cells.get(`${district}|${activity.code}`) || blank55()));
      add55(subtotal, v);
      return { code: activity.code, name: activity.name, unit: activity.unit || '', hasPhysical: activity.hasPhysical !== false, ...finish55(v), raw: v };
    });
    return { head: head.code, headName: head.name, rows, subtotal: finish55(subtotal), rawSubtotal: subtotal };
  });
  const grand55Raw = blank55();
  all55.forEach((section) => add55(grand55Raw, section.rawSubtotal));
  const prarup5 = {
    projectCounts: Object.fromEntries(HEADS_55.map((head) => [head.code, projects.filter((p) => p.head?.code === head.code).length])),
    districts: districts55,
    all: all55.map(({ rawSubtotal, rows, ...rest }) => ({ ...rest, rows: rows.map(({ raw, ...row }) => row) })),
    grandTotal: finish55(grand55Raw),
  };

  // Head 56: units (HQ, District SARRA Centres, PIAs), lines per unit
  const units = new Map();
  const unitOf = (key, meta) => {
    if (!units.has(key)) units.set(key, { key, ...meta, lines: new Map() });
    return units.get(key);
  };
  unitOf('HQ', { level: H56_LEVELS.HQ, district: null, name: 'SARRA HQ' });
  DISTRICTS.forEach((district) => unitOf(`DISTRICT:${district}`, { level: H56_LEVELS.DISTRICT, district, name: `${district} District SARRA Centre` }));
  const lineOf = (unit, code) => {
    if (!unit.lines.has(code)) unit.lines.set(code, blank56());
    return unit.lines.get(code);
  };
  data.allocations.forEach((allocation) => {
    const unit = unitOf(allocation.unitKey, { level: allocation.level, district: allocation.district, name: allocation.unitName });
    (allocation.published?.lines || []).forEach((line) => {
      const v = lineOf(unit, line.code);
      v.prevFyPhysical += Number(line.openingPhysical) || 0;
      v.prevFyExp += Number(line.openingSarraLakh) || 0;
      v.targetPhysical += Number(line.physicalTarget) || 0;
      v.size += Number(line.targetSize) || 0;
      v.rate += Number(line.rate) || 0;
      v.targetDept += Number(line.deptShareLakh) || 0;
      v.targetSarra += Number(line.sarraShareLakh) || 0;
    });
  });
  data.h56Reports.forEach((report) => {
    if (report.periodIndex > period) return;
    const unit = unitOf(report.unitKey, { level: report.level, district: report.district, name: report.unitName });
    const when = report.periodIndex < period ? 'toPrevMonth' : 'current';
    (report.lines || []).forEach((line) => {
      const v = lineOf(unit, line.code);
      v[`${when}Physical`] += Number(line.physicalCurrent) || 0;
      v[`${when}Exp`] += Number(line.expenditureCurrentLakh) || 0;
    });
  });
  const ordered = [units.get('HQ'), ...DISTRICTS.flatMap((district) => [
    units.get(`DISTRICT:${district}`),
    ...[...units.values()].filter((u) => u.level === H56_LEVELS.PIA && u.district === district).sort((a, b) => a.name.localeCompare(b.name)),
  ])];
  const overall = new Map();
  const grand56 = blank56();
  const units56 = ordered.map((unit) => {
    const master = data.items56.get(unit.level) || [];
    const codes = [...new Set([...master.map((item) => item.code), ...unit.lines.keys()])].sort((a, b) => a.localeCompare(b, 'en'));
    const names = new Map(master.map((item) => [item.code, item]));
    const subtotal = blank56();
    const rows = codes.map((code) => {
      const v = unit.lines.get(code) || blank56();
      Object.keys(subtotal).forEach((k) => { subtotal[k] += v[k]; });
      if (!overall.has(code)) overall.set(code, { name: names.get(code)?.name || code, unit: names.get(code)?.unit || '', v: blank56() });
      const o = overall.get(code);
      if (!o.name || o.name === code) o.name = names.get(code)?.name || o.name;
      Object.keys(o.v).forEach((k) => { o.v[k] += v[k]; });
      return { code, name: names.get(code)?.name || code, unit: names.get(code)?.unit || '', ...finish56(v) };
    });
    Object.keys(grand56).forEach((k) => { grand56[k] += subtotal[k]; });
    return { key: unit.key, level: unit.level, district: unit.district, name: unit.name, rows, subtotal: finish56(subtotal), rawSubtotal: subtotal };
  });
  const prarup6 = {
    units: units56.map(({ rawSubtotal, ...unit }) => unit),
    overall: [...overall.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en')).map(([code, o]) => ({ code, name: o.name, unit: o.unit, ...finish56(o.v) })),
    grandTotal: finish56(grand56),
  };

  // Prarup-4: district consolidated (Head 55 + Head 56)
  const consolidated = (raw55, raw56) => {
    const f55 = finish55(raw55);
    const f56 = finish56(raw56);
    const target55 = r5(raw55.targetDept + raw55.targetSarra);
    return {
      h55: { prevFyExp: f55.prevFyExp, target: target55, toPrevMonthExp: f55.toPrevMonthExp, currentExp: f55.currentExp, totalFyExp: f55.totalFyExp, percent: pct(f55.totalFyExp, target55), totalExp: f55.cumulativeExp },
      h56: { prevFyExp: f56.prevFyExp, target: f56.targetSarra, toPrevMonthExp: f56.toPrevMonthExp, currentExp: f56.currentExp, totalFyExp: f56.totalFyExp, percent: f56.expPercent, totalExp: f56.cumulativeExp },
      cumulative: r5(f55.cumulativeExp + f56.cumulativeExp),
    };
  };
  const raw56OfDistrict = (district) => {
    const v = blank56();
    units56.filter((u) => u.district === district).forEach((u) => Object.keys(v).forEach((k) => { v[k] += u.rawSubtotal[k]; }));
    return v;
  };
  const rawDistrict55 = (district) => {
    const v = blank55();
    HEADS_55.forEach((head) => activitiesOf(head.code).forEach((activity) => add55(v, cells.get(`${district}|${activity.code}`) || blank55())));
    return v;
  };
  const prarup4Rows = DISTRICTS.map((district) => ({ district, ...consolidated(rawDistrict55(district), raw56OfDistrict(district)) }));
  prarup4Rows.push({ district: 'Headquarter', ...consolidated(blank55(), units56[0].rawSubtotal) });
  const prarup4 = { rows: prarup4Rows, total: consolidated(grand55Raw, grand56) };

  // Prarup-3: physical progress (55-01…03 together by activity; 55-04; 55-05)
  const physical = (headCodes) => {
    const byName = new Map();
    all55.filter((section) => headCodes.includes(section.head)).forEach((section) => section.rows.forEach((row) => {
      if (!row.hasPhysical) return;
      const key = `${row.name}|${row.unit}`;
      if (!byName.has(key)) byName.set(key, { activity: row.name, unit: row.unit, v: blank55() });
      add55(byName.get(key).v, row.raw);
    }));
    return [...byName.values()].map(({ activity, unit, v }) => {
      const f = finish55(v);
      return { activity, unit, prevFyPhysical: f.prevFyPhysical, targetPhysical: f.targetPhysical, toPrevMonthPhysical: f.toPrevMonthPhysical, currentPhysical: f.currentPhysical, totalFyPhysical: f.totalFyPhysical, percent: pct(f.totalFyPhysical, f.targetPhysical), cumulativePhysical: f.cumulativePhysical };
    });
  };
  const count = (codes) => projects.filter((p) => codes.includes(p.head?.code)).length;
  const prarup3 = {
    sections: [
      { title: 'Springs, tributaries / streams and rivers (Heads 55-01, 55-02, 55-03)', projects: count(['55-01', '55-02', '55-03']), rows: physical(['55-01', '55-02', '55-03']) },
      { title: 'Groundwater recharge in plains (Head 55-04)', projects: count(['55-04']), rows: physical(['55-04']) },
      { title: 'Ponds / wetlands (Head 55-05)', projects: count(['55-05']), rows: physical(['55-05']) },
    ],
  };

  // Prarup-2: expenditure by head
  const headRow = (code, name, f) => ({ head: code, name, prevFyExp: f.prevFyExp, toPrevMonthExp: f.toPrevMonthExp, currentExp: f.currentExp, totalFyExp: f.totalFyExp, cumulativeExp: f.cumulativeExp });
  const rows2 = all55.map((section) => headRow(section.head, section.headName, finish55(section.rawSubtotal)));
  const total55 = finish55(grand55Raw);
  const total56 = finish56(grand56);
  const prarup2 = {
    rows55: rows2,
    total55: headRow('55', 'Total Head 55', total55),
    row56: headRow('56', 'Non-salary grant (Head 56)', total56),
    grandTotal: {
      head: '', name: 'Grand total',
      prevFyExp: r5(total55.prevFyExp + total56.prevFyExp), toPrevMonthExp: r5(total55.toPrevMonthExp + total56.toPrevMonthExp),
      currentExp: r5(total55.currentExp + total56.currentExp), totalFyExp: r5(total55.totalFyExp + total56.totalFyExp), cumulativeExp: r5(total55.cumulativeExp + total56.cumulativeExp),
    },
  };

  // Prarup-1: funds (receipts and budget provision are not held in the portal)
  const fundRow = (name, f) => ({ name, receivedToPrevFy: null, prevFyExp: f.prevFyExp, balancePrevFy: null, budgetProvision: null, receivedThisYear: null, available: null, expThisYear: f.totalFyExp, cumulativeExp: f.cumulativeExp, cumulativePercent: null });
  const prarup1 = {
    rows: [
      { name: 'Revenue (05)', receivedToPrevFy: null, prevFyExp: null, balancePrevFy: null, budgetProvision: null, receivedThisYear: null, available: null, expThisYear: null, cumulativeExp: null, cumulativePercent: null },
      fundRow('Non-salary (56)', total56),
      fundRow('Capital (55)', total55),
    ],
    total: fundRow('Total', { prevFyExp: r5(total55.prevFyExp + total56.prevFyExp), totalFyExp: r5(total55.totalFyExp + total56.totalFyExp), cumulativeExp: r5(total55.cumulativeExp + total56.cumulativeExp) }),
  };

  return {
    financialYear: fyLabel(fyStart),
    monthIndex,
    month: FY_MONTHS[monthIndex],
    monthLabel: monthLabel(fyStart, monthIndex),
    prevFyLabel: fyLabel(fyStart - 1),
    verifiedOnly: data.verifiedOnly,
    prarup6, prarup5, prarup4, prarup3, prarup2, prarup1,
  };
};

/** On-screen master sheet of one month (the district-wise detail of 55 and 56 is in the download). */
export const getMasterMonth = async ({ financialYear, month, verifiedOnly }) => {
  const fyStart = resolveFy(financialYear);
  const monthIndex = resolveMonth(fyStart, month);
  const data = await loadMasterData({ fyStart, verifiedOnly });
  const sheet = buildMonth(data, monthIndex);
  return {
    ...sheet,
    months: startedMonths(fyStart).map((i) => ({ index: i, name: FY_MONTHS[i], label: monthLabel(fyStart, i) })),
    prarup5: { projectCounts: sheet.prarup5.projectCounts, all: sheet.prarup5.all, grandTotal: sheet.prarup5.grandTotal },
    prarup6: { overall: sheet.prarup6.overall, grandTotal: sheet.prarup6.grandTotal, units: sheet.prarup6.units.map(({ rows, ...unit }) => unit) },
  };
};

// ─── Department-wise, district-wise and share reports ───────────────────────

/** Expenditure per project + department + financial year (start year). */
const expenditureIndex = (mprs, upToFyStart) => {
  const index = new Map();
  mprs.forEach((mpr) => {
    if (mpr.fyStartYear > upToFyStart) return;
    const key = `${mpr.project}|${mpr.departmentId}`;
    if (!index.has(key)) index.set(key, new Map());
    const byFy = index.get(key);
    byFy.set(mpr.fyStartYear, (byFy.get(mpr.fyStartYear) || 0) + sum(mpr.activities || [], (a) => a.financialCurrentLakh));
  });
  return index;
};

const yearsOf = (mprs, fyStart) => {
  const years = new Set(mprs.map((m) => m.fyStartYear).filter((y) => y <= fyStart));
  years.add(fyStart);
  return [...years].sort((a, b) => a - b);
};

/** One row per project and department (the unit of the department and district reports). */
const allocationRows = (projects, expIndex, years) => projects.flatMap((project) => (project.departmentAllocations || []).map((d) => {
  const byFy = expIndex.get(`${project._id}|${d.departmentId}`) || new Map();
  const expByFy = Object.fromEntries(years.map((y) => [fyLabel(y), r5(byFy.get(y) || 0)]));
  const totalExp = r5(Object.values(expByFy).reduce((a, b) => a + b, 0));
  const total = r5(d.totalLakh);
  return {
    projectId: String(project._id), projectCode: project.projectId || project.sanctionId || '', projectName: project.projectTitle || '',
    district: project.district, department: d.departmentName, head: project.head?.code || '',
    deptShare: r5(d.deptShareLakh), sarraShare: r5(d.sarraShareLakh), total,
    expByFy, totalExp, balance: r5(total - totalExp), percent: pct(totalExp, total),
  };
}));

const totalsOf = (rows, years) => {
  const expByFy = Object.fromEntries(years.map((y) => [fyLabel(y), r5(sum(rows, (r) => r.expByFy[fyLabel(y)]))]));
  const total = r5(sum(rows, (r) => r.total));
  const totalExp = r5(sum(rows, (r) => r.totalExp));
  return {
    projects: new Set(rows.map((r) => r.projectId)).size,
    deptShare: r5(sum(rows, (r) => r.deptShare)), sarraShare: r5(sum(rows, (r) => r.sarraShare)), total,
    expByFy, totalExp, balance: r5(total - totalExp), percent: pct(totalExp, total),
  };
};

const reportBase = async ({ financialYear, verifiedOnly }) => {
  const fyStart = resolveFy(financialYear);
  const [projects, mprs] = await Promise.all([loadProjects(), loadProjectMprs(verifiedOnly)]);
  const years = yearsOf(mprs, fyStart);
  const rows = allocationRows(projects, expenditureIndex(mprs, fyStart), years);
  return { fyStart, years, yearLabels: years.map(fyLabel), rows };
};

/** Department-wise summary: projects, shares and expenditure of each department. */
export const getDepartmentReport = async (query = {}) => {
  const { fyStart, years, yearLabels, rows } = await reportBase(query);
  const departments = [...new Set(rows.map((r) => r.department))].sort((a, b) => a.localeCompare(b));
  return {
    financialYear: fyLabel(fyStart), years: yearLabels,
    rows: departments.map((department) => ({ department, ...totalsOf(rows.filter((r) => r.department === department), years) })),
    total: totalsOf(rows, years),
  };
};

/** District-wise detail for one department (or all): projects grouped by district with subtotals. */
export const getDistrictReport = async (query = {}) => {
  const { fyStart, years, yearLabels, rows } = await reportBase(query);
  const department = typeof query.department === 'string' && query.department.trim() ? query.department.trim() : '';
  const scoped = department ? rows.filter((r) => r.department === department) : rows;
  const order = (district) => { const i = DISTRICTS.indexOf(district); return i === -1 ? 99 : i; };
  const districts = [...new Set(scoped.map((r) => r.district))].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  return {
    financialYear: fyLabel(fyStart), years: yearLabels, department,
    departments: [...new Set(rows.map((r) => r.department))].sort((a, b) => a.localeCompare(b)),
    districts: districts.map((district) => {
      const list = scoped.filter((r) => r.district === district).sort((a, b) => a.projectName.localeCompare(b.projectName));
      return { district, rows: list, subtotal: totalsOf(list, years) };
    }),
    total: totalsOf(scoped, years),
  };
};

/** SARRA share and department share, by department and by district. */
export const getShareReport = async (query = {}) => {
  const { fyStart, years, rows } = await reportBase(query);
  const shares = (list) => {
    const t = totalsOf(list, years);
    return { projects: t.projects, deptShare: t.deptShare, sarraShare: t.sarraShare, total: t.total, sarraPercent: pct(t.sarraShare, t.total), deptPercent: pct(t.deptShare, t.total), totalExp: t.totalExp };
  };
  const group = (key) => [...new Set(rows.map((r) => r[key]))].sort((a, b) => String(a).localeCompare(String(b))).map((name) => ({ name, ...shares(rows.filter((r) => r[key] === name)) }));
  const order = (district) => { const i = DISTRICTS.indexOf(district); return i === -1 ? 99 : i; };
  return {
    financialYear: fyLabel(fyStart),
    byDepartment: group('department'),
    byDistrict: group('district').sort((a, b) => order(a.name) - order(b.name)),
    projects: rows.map((r) => ({ projectCode: r.projectCode, projectName: r.projectName, district: r.district, department: r.department, deptShare: r.deptShare, sarraShare: r.sarraShare, total: r.total, sarraPercent: pct(r.sarraShare, r.total) })),
    total: shares(rows),
  };
};

// ─── All project details ─────────────────────────────────────────────────────

const STAGE_LABELS = {
  DRAFT: 'Draft', PENDING_CHECKER: 'With HQ Checker', PENDING_APPROVER: 'With HQ Approver', SANCTIONED: 'Sanctioned',
  FORWARDED_TO_DISTRICT: 'Sent to district', DISTRICT_ACCEPTED: 'Accepted by district', DISTRICT_PENDING_CHECKER: 'With District Checker',
  DISTRICT_PENDING_APPROVER: 'With District Approver', FORWARDED_TO_PIA: 'Assigned to PIA', PIA_ACCEPTED: 'Active (implementation)', REJECTED: 'Returned to HQ Maker',
};
const GROUP_LABELS = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected' };
const groupOf = (status) => GROUP_LABELS[Object.keys(PROJECT_STATUS_GROUPS).find((key) => PROJECT_STATUS_GROUPS[key].includes(status))] || '';

/**
 * Every project at any stage with all its details: identification, location, committee approvals,
 * shares, expenditure reported so far, stage and the dates and officers of each workflow step.
 * Filters: district, headCode, group (PENDING | APPROVED | REJECTED), search.
 */
export const getProjectDetails = async (filters = {}) => {
  const match = {};
  if (filters.district) match.district = String(filters.district);
  if (filters.headCode) match['head.code'] = String(filters.headCode);
  if (Object.hasOwn(PROJECT_STATUS_GROUPS, filters.group || '')) match.status = { $in: PROJECT_STATUS_GROUPS[filters.group] };
  const term = typeof filters.search === 'string' ? filters.search.trim().slice(0, 80) : '';
  if (term) {
    const pattern = new RegExp(escapeRegex(term), 'i');
    match.$or = [{ projectId: pattern }, { sanctionId: pattern }, { projectTitle: pattern }, { 'location.village': pattern }, { 'location.block': pattern }];
  }

  const projects = await ProjectSanction.find(match)
    .select('-workflowHistory -sanctionedTargets -departmentAllocations.activities -departmentAllocations.piaHistory')
    .sort({ createdAt: -1 })
    .lean();
  const ids = projects.map((p) => p._id);
  const [mprs, people] = await Promise.all([
    ProjectMPR.find({ project: { $in: ids }, status: reportStatus(false) }).select('project departmentId activities.financialCurrentLakh').lean(),
    User.find({
      _id: {
        $in: [...new Set(projects.flatMap((p) => [p.makerUserId, p.checkerUserId, p.approverUserId, p.districtAcceptedBy,
          ...(p.departmentAllocations || []).flatMap((d) => [d.piaUserId, d.districtStaffUserId])]).filter(Boolean).map(String))],
      },
    }).select('name').lean(),
  ]);
  const nameOf = new Map(people.map((u) => [String(u._id), u.name]));
  const who = (id) => (id ? nameOf.get(String(id)) || '' : '');
  const spent = new Map();
  const filed = new Map();
  mprs.forEach((mpr) => {
    const key = `${mpr.project}|${mpr.departmentId}`;
    spent.set(key, (spent.get(key) || 0) + sum(mpr.activities || [], (a) => a.financialCurrentLakh));
    filed.set(key, (filed.get(key) || 0) + 1);
  });

  const departments = [];
  const rows = projects.map((p) => {
    const allocations = p.departmentAllocations || [];
    allocations.forEach((d) => {
      const key = `${p._id}|${d.departmentId}`;
      const total = r5(d.totalLakh);
      const expenditure = r5(spent.get(key) || 0);
      const district = d.reportingMode === 'DISTRICT';
      departments.push({
        projectCode: p.projectId || '', sanctionId: p.sanctionId || '', projectName: p.projectTitle || '', district: p.district,
        stage: STAGE_LABELS[p.status] || p.status, department: d.departmentName,
        deptShare: r5(d.deptShareLakh), sarraShare: r5(d.sarraShareLakh), total,
        reportingMode: district ? 'District entry' : 'PIA entry',
        reportingOfficer: who(district ? d.districtStaffUserId : d.piaUserId),
        piaAssignedAt: d.piaAssignedAt || null, piaAcceptedAt: d.piaAcceptedAt || null,
        reports: filed.get(key) || 0, expenditure, balance: r5(total - expenditure), percent: pct(expenditure, total),
      });
    });
    const total = r5(p.totalSanctionedBudgetLakh || sum(allocations, (d) => d.totalLakh));
    const expenditure = r5(sum(allocations, (d) => spent.get(`${p._id}|${d.departmentId}`) || 0));
    return {
      projectCode: p.projectId || '', sanctionId: p.sanctionId || '', dprNo: p.dprApplicationNo || '', projectName: p.projectTitle || '',
      headCode: p.head?.code || '', headName: p.head?.name || '', projectType: p.projectType || p.dprType || '', financialYear: p.financialYear || '',
      district: p.district || '', block: p.location?.block || '', gramPanchayat: p.location?.gramPanchayat || '', village: p.location?.village || '',
      departments: allocations.map((d) => d.departmentName).join(', ') || p.department || '', numberOfPIA: p.numberOfPIA || allocations.length || null,
      total, sarraShare: r5(p.sarraShareLakh || sum(allocations, (d) => d.sarraShareLakh)), deptShare: r5(p.deptShareLakh || sum(allocations, (d) => d.deptShareLakh)),
      expenditure, balance: r5(total - expenditure), percent: pct(expenditure, total),
      group: groupOf(p.status), stage: STAGE_LABELS[p.status] || p.status, closed: p.closure?.status === 'CLOSED' ? 'Yes' : 'No',
      rejectionReason: p.status === 'REJECTED' ? p.rejectionReason || '' : '',
      dlec: p.approvalDates?.dlec || null, slec: p.approvalDates?.slec || null, hpc: p.approvalDates?.hpc || null,
      maker: who(p.makerUserId), createdAt: p.createdAt || null, checker: who(p.checkerUserId), checkerAt: p.checkerAt || null,
      approver: who(p.approverUserId), approverAt: p.approverAt || null, forwardedToDistrictAt: p.forwardedToDistrictAt || null,
      districtAcceptedBy: who(p.districtAcceptedBy), districtAcceptedAt: p.districtAcceptedAt || null, piaAcceptedAt: p.piaAcceptedAt || null,
      closedAt: p.closure?.closedAt || null,
    };
  });
  const totals = {
    projects: rows.length,
    total: r5(sum(rows, (r) => r.total)), sarraShare: r5(sum(rows, (r) => r.sarraShare)), deptShare: r5(sum(rows, (r) => r.deptShare)),
    expenditure: r5(sum(rows, (r) => r.expenditure)),
  };
  totals.balance = r5(totals.total - totals.expenditure);
  totals.percent = pct(totals.expenditure, totals.total);
  return { generatedAt: new Date(), rows, departments, totals };
};
