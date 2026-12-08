import mongoose from 'mongoose';
import ProjectSanction from '../models/ProjectSanction.model.js';
import ProjectRevision, { REVISION_STATUS } from '../models/ProjectRevision.model.js';
import ProjectMPR, { PROJECT_MPR_STATUS } from '../models/ProjectMPR.model.js';
import { getActiveHead, resolveLocationChain } from './masterData.service.js';
import { buildAllocation, rollUpTargets, roundMoney, validateApprovalDates, validateProjectName } from './projectCreation.service.js';
import { historyStep } from './sanction.service.js';
import { runInTransaction } from '../utils/transaction.js';
import { SANCTION_STATUS } from '../constants/status.constants.js';
import { WORKFLOW_ROLES } from '../constants/roles.constants.js';
import { isHq, isSystemAdmin, sameId } from '../utils/access.js';
import ApiError from '../utils/ApiError.js';
import { HTTP_STATUS } from '../constants/http.constants.js';

/**
 * Target revisions (revised estimates) for sanctioned projects, through the
 * HQ Maker → Checker → Approver chain. Progress beyond an approved target is
 * only accepted after a revision raises it.
 *
 * A revision may change each department's shares and its activity targets.
 * It can never go below what has already happened: an activity's targets
 * cannot drop under the progress already reported.
 */

const REVISABLE = [
  SANCTION_STATUS.SANCTIONED, SANCTION_STATUS.FORWARDED_TO_DISTRICT, SANCTION_STATUS.DISTRICT_ACCEPTED, SANCTION_STATUS.DISTRICT_PENDING_CHECKER, SANCTION_STATUS.DISTRICT_PENDING_APPROVER,
  SANCTION_STATUS.FORWARDED_TO_PIA, SANCTION_STATUS.PIA_ACCEPTED,
];

const MONEY = 100000;
const PHYSICAL = 1000;
const money = (v) => Math.round((Number(v) || 0) * MONEY);
const physical = (v) => Math.round((Number(v) || 0) * PHYSICAL);
const lakh = (units) => `₹ ${(units / MONEY).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 5 })} Lakh`;

const bad = (message) => new ApiError(HTTP_STATUS.BAD_REQUEST, message);
const conflict = (message) => new ApiError(HTTP_STATUS.CONFLICT, message);
const notFound = (message) => new ApiError(HTTP_STATUS.NOT_FOUND, message);
const forbidden = (message) => new ApiError(HTTP_STATUS.FORBIDDEN, message);
const isId = (id) => typeof id === 'string' && mongoose.isValidObjectId(id);

const figuresOf = (allocation) => ({
  departmentId: allocation.departmentId,
  departmentName: allocation.departmentName,
  deptShareLakh: allocation.deptShareLakh,
  sarraShareLakh: allocation.sarraShareLakh,
  totalLakh: allocation.totalLakh,
  activityFinancialTotalLakh: allocation.activityFinancialTotalLakh,
  activities: (allocation.activities || []).map((a) => ({
    activityCode: a.activityCode, activityName: a.activityName, unit: a.unit,
    physicalTarget: a.physicalTarget, financialTargetLakh: a.financialTargetLakh,
  })),
});

/** What has already happened on the project: progress reported, per department (rejected reports do not count). */
const loadFloor = async (projectId, session) => {
  const reportsQuery = ProjectMPR.find({ project: projectId, status: { $ne: PROJECT_MPR_STATUS.REJECTED } })
    .select('departmentId activities.activityCode activities.activityName activities.physicalCurrent activities.financialCurrentLakh').lean();
  const reports = await (session ? reportsQuery.session(session) : reportsQuery);
  const reported = new Map(); // departmentId -> Map(activityCode -> { physical, financial, name })
  reports.forEach((r) => {
    const key = String(r.departmentId);
    if (!reported.has(key)) reported.set(key, new Map());
    (r.activities || []).forEach((a) => {
      const row = reported.get(key).get(a.activityCode) || { physical: 0, financial: 0, name: a.activityName };
      row.physical += physical(a.physicalCurrent);
      row.financial += money(a.financialCurrentLakh);
      reported.get(key).set(a.activityCode, row);
    });
  });
  return { reported };
};

/** Validate a proposal against the Head master and against what has already happened. */
const buildProposal = async (project, inputs, session) => {
  const existing = project.departmentAllocations || [];
  const list = Array.isArray(inputs) ? inputs : [];
  if (list.length !== existing.length || existing.some((d) => !list.some((i) => i?.departmentId === String(d.departmentId)))) {
    throw bad('A revision must include every department of the project. Departments cannot be added or removed by a revision.');
  }
  const head = await getActiveHead(String(project.head?.headId || ''));
  const floor = await loadFloor(project._id, session);

  return existing.map((current) => {
    const input = list.find((i) => i.departmentId === String(current.departmentId));
    const allocation = buildAllocation(input, { _id: current.departmentId, name: current.departmentName }, head);
    const name = current.departmentName;
    const proposedByCode = new Map(allocation.activities.map((a) => [a.activityCode, a]));
    (floor.reported.get(String(current.departmentId)) || new Map()).forEach((done, code) => {
      if (done.physical === 0 && done.financial === 0) return;
      const proposed = proposedByCode.get(code);
      if (!proposed) throw bad(`${name}: "${done.name}" already has reported progress and cannot be removed.`);
      if (physical(proposed.physicalTarget) < done.physical) {
        throw bad(`${name} – ${done.name}: the revised physical target cannot be less than the progress already reported (${done.physical / PHYSICAL}).`);
      }
      if (money(proposed.financialTargetLakh) < done.financial) {
        throw bad(`${name} – ${done.name}: the revised financial target cannot be less than the expenditure already reported (${lakh(done.financial)}).`);
      }
    });
    return { head, allocation };
  });
};

const sameFigures = (a, b) => JSON.stringify(figuresOf(a)) === JSON.stringify(figuresOf(b));

const dto = (revision) => ({
  id: String(revision._id),
  projectId: String(revision.project),
  revisionNo: revision.revisionNo,
  reason: revision.reason,
  status: revision.status,
  before: revision.before,
  proposed: revision.proposed,
  beforeTotalLakh: revision.beforeTotalLakh,
  proposedTotalLakh: revision.proposedTotalLakh,
  maker: revision.makerUserId?.name ? { name: revision.makerUserId.name } : null,
  checker: revision.checkerUserId?.name ? { name: revision.checkerUserId.name } : null,
  checkerNote: revision.checkerNote || null,
  checkerAt: revision.checkerAt || null,
  approver: revision.approverUserId?.name ? { name: revision.approverUserId.name } : null,
  approverNote: revision.approverNote || null,
  approverAt: revision.approverAt || null,
  rejectedBy: revision.rejectedBy?.name ? { name: revision.rejectedBy.name } : null,
  rejectionReason: revision.rejectionReason || null,
  rejectedAt: revision.rejectedAt || null,
  createdAt: revision.createdAt,
});

export const listRevisions = async (projectId) => {
  if (!isId(projectId)) throw notFound('Project not found.');
  const revisions = await ProjectRevision.find({ project: projectId })
    .populate('makerUserId checkerUserId approverUserId rejectedBy', 'name')
    .sort({ revisionNo: -1 })
    .lean();
  return revisions.map(dto);
};

/** Maker proposes a revised estimate. */
// SARRA (Dec 2026): once sanctioned, a project is no longer revised by the HQ Maker; the HQ
// Administrator changes it directly (adminEditProject). Revisions proposed earlier can still be reviewed.
const MAKER_REVISIONS_ALLOWED = false;

export const createRevision = async (projectId, body = {}, makerUser) => {
  if (!MAKER_REVISIONS_ALLOWED) throw forbidden('A sanctioned project is no longer revised by the HQ Maker. The HQ Administrator can change it (Edit Project).');
  if (!isHq(makerUser, WORKFLOW_ROLES.MAKER)) throw forbidden('Only the HQ Maker can propose a target revision.');
  if (!isId(projectId)) throw notFound('Project not found.');
  const project = await ProjectSanction.findById(projectId).lean();
  if (!project) throw notFound('Project not found.');
  if (!(project.departmentAllocations || []).length) throw bad('This project has no department-wise budget to revise.');
  if (project.closure?.status === 'CLOSED') throw conflict('This project is closed and can no longer be revised.');
  if (!REVISABLE.includes(project.status)) throw conflict('Only a sanctioned project can be revised. Correct and resubmit the project instead.');

  const reason = String(body.reason ?? '').replace(/\s+/g, ' ').trim();
  if (reason.length < 10) throw bad('Give the reason for the revision (at least 10 characters).');
  if (await ProjectRevision.exists({ project: project._id, status: { $in: [REVISION_STATUS.PENDING_CHECKER, REVISION_STATUS.PENDING_APPROVER] } })) {
    throw conflict('A revision of this project is already awaiting review.');
  }

  const proposal = await buildProposal(project, body.departments, null);
  const proposed = proposal.map(({ allocation }) => allocation);
  if (project.departmentAllocations.every((current, index) => sameFigures(current, proposed[index]))) {
    throw bad('Nothing has been changed. Revise at least one share or target.');
  }

  const last = await ProjectRevision.findOne({ project: project._id }).sort({ revisionNo: -1 }).select('revisionNo').lean();
  const revision = await ProjectRevision.create({
    project: project._id,
    revisionNo: (last?.revisionNo || 0) + 1,
    reason,
    before: project.departmentAllocations.map(figuresOf),
    proposed: proposed.map(figuresOf),
    beforeTotalLakh: project.totalSanctionedBudgetLakh,
    proposedTotalLakh: roundMoney(proposed.reduce((sum, a) => sum + a.totalLakh, 0)),
    makerUserId: makerUser._id,
  });
  return { revision: dto(revision), project };
};

const loadPending = async (revisionId, expectedStatus, session) => {
  if (!isId(revisionId)) throw notFound('Revision not found.');
  const query = ProjectRevision.findById(revisionId);
  const revision = await (session ? query.session(session) : query);
  if (!revision) throw notFound('Revision not found.');
  if (revision.status !== expectedStatus) throw conflict('This revision has already been reviewed.');
  return revision;
};

/** Checker verifies a proposed revision. */
export const verifyRevision = async (revisionId, note, checkerUser) => {
  if (!isHq(checkerUser, WORKFLOW_ROLES.CHECKER)) throw forbidden('Only the HQ Checker can verify a revision.');
  const revision = await loadPending(revisionId, REVISION_STATUS.PENDING_CHECKER);
  if (sameId(revision.makerUserId, checkerUser._id)) throw forbidden('You proposed this revision, so you cannot verify it.');
  revision.status = REVISION_STATUS.PENDING_APPROVER;
  revision.checkerUserId = checkerUser._id;
  revision.checkerNote = String(note ?? '').trim().slice(0, 1000);
  revision.checkerAt = new Date();
  await revision.save();
  return { revision: dto(revision), project: await ProjectSanction.findById(revision.project).lean() };
};

/** Checker or Approver rejects a proposed revision; the project is left unchanged. */
export const rejectRevision = async (revisionId, reason, user) => {
  const text = String(reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (!text) throw bad('A reason is required to reject the revision.');
  if (!isId(revisionId)) throw notFound('Revision not found.');
  const revision = await ProjectRevision.findById(revisionId);
  if (!revision) throw notFound('Revision not found.');
  const allowed = (revision.status === REVISION_STATUS.PENDING_CHECKER && isHq(user, WORKFLOW_ROLES.CHECKER))
    || (revision.status === REVISION_STATUS.PENDING_APPROVER && isHq(user, WORKFLOW_ROLES.APPROVER));
  if (!allowed) throw forbidden('You cannot reject this revision at its current stage.');
  revision.status = REVISION_STATUS.REJECTED;
  revision.rejectedBy = user._id;
  revision.rejectionReason = text;
  revision.rejectedAt = new Date();
  await revision.save();
  return { revision: dto(revision), project: await ProjectSanction.findById(revision.project).lean() };
};

/**
 * HQ Approver authorises the revision: the project takes the revised figures.
 * Done in one transaction and re-validated first, because progress may have
 * been reported since the revision was proposed.
 */
export const approveRevision = async (revisionId, note, approverUser) => {
  if (!isHq(approverUser, WORKFLOW_ROLES.APPROVER)) throw forbidden('Only the HQ Approver can authorise a revision.');
  return runInTransaction(async (session) => {
    const options = session ? { session } : {};
    const revision = await loadPending(revisionId, REVISION_STATUS.PENDING_APPROVER, session);
    if (sameId(revision.makerUserId, approverUser._id) || sameId(revision.checkerUserId, approverUser._id)) {
      throw forbidden('You proposed or verified this revision, so you cannot approve it.');
    }
    const projectQuery = ProjectSanction.findById(revision.project);
    const project = await (session ? projectQuery.session(session) : projectQuery);
    if (!project) throw notFound('Project not found.');
    if (project.closure?.status === 'CLOSED') throw conflict('This project is closed and can no longer be revised.');

    const inputs = revision.proposed.map((d) => ({
      departmentId: String(d.departmentId),
      deptShareLakh: d.deptShareLakh,
      sarraShareLakh: d.sarraShareLakh,
      activities: d.activities.map((a) => ({ activityCode: a.activityCode, physicalTarget: a.physicalTarget, financialTargetLakh: a.financialTargetLakh })),
    }));
    const proposal = await buildProposal(project.toObject(), inputs, session);

    // Apply figures in place so each department keeps its PIA officer and history.
    project.departmentAllocations.forEach((current, index) => {
      const { allocation } = proposal[index];
      current.deptShareLakh = allocation.deptShareLakh;
      current.sarraShareLakh = allocation.sarraShareLakh;
      current.totalLakh = allocation.totalLakh;
      current.activityFinancialTotalLakh = allocation.activityFinancialTotalLakh;
      current.activities = allocation.activities;
    });
    const { head } = proposal[0];
    const allocations = project.departmentAllocations.map((d) => d.toObject());
    project.deptShareLakh = roundMoney(allocations.reduce((s, a) => s + a.deptShareLakh, 0));
    project.sarraShareLakh = roundMoney(allocations.reduce((s, a) => s + a.sarraShareLakh, 0));
    project.totalSanctionedBudgetLakh = roundMoney(project.deptShareLakh + project.sarraShareLakh);
    project.sanctionedTargets = rollUpTargets(allocations, head);
    // Reports being saved at this instant are validated again against the new targets.
    project.mprVersion = (project.mprVersion || 0) + 1;

    const now = new Date();
    project.workflowHistory.push(historyStep(approverUser, 'REVISED', `Target revision ${revision.revisionNo} approved: ${revision.reason}`));
    await project.save(options);

    revision.status = REVISION_STATUS.APPROVED;
    revision.approverUserId = approverUser._id;
    revision.approverNote = String(note ?? '').trim().slice(0, 1000);
    revision.approverAt = now;
    await revision.save(options);
    return { revision: dto(revision), project: project.toObject() };
  });
};

// ─── HQ Administrator: change a project directly ─────────────────────────────

const dayOf = (value) => (value ? new Date(value).toISOString().slice(0, 10) : '');

/**
 * The HQ Administrator changes a project at any stage, without the review chain: its name,
 * approval dates, block / Gram Panchayat / village, and each department's shares and activity
 * targets. The district (part of the Project ID), the Head and the departments stay as they are,
 * and a target can never go below the progress already reported. The reason and what changed
 * are recorded in the project history.
 */
export const adminEditProject = async (projectId, body = {}, adminUser) => {
  if (!isSystemAdmin(adminUser)) throw forbidden('Only the HQ Administrator can change a project directly.');
  if (!isId(projectId)) throw notFound('Project not found.');
  const reason = String(body.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (reason.length < 10) throw bad('Give the reason for the change (at least 10 characters).');

  return runInTransaction(async (session) => {
    const options = session ? { session } : {};
    const query = ProjectSanction.findById(projectId);
    const project = await (session ? query.session(session) : query);
    if (!project) throw notFound('Project not found.');

    const changes = [];
    const projectTitle = validateProjectName(body.projectName);
    if (projectTitle !== project.projectTitle) changes.push('name');

    const approvalDates = validateApprovalDates(body.approvalDates || {});
    const current = project.approvalDates || {};
    if (['dlec', 'slec', 'hpc'].some((key) => dayOf(approvalDates[key]) !== dayOf(current[key]))) changes.push('approval dates');

    const { district, block, gramPanchayat, village } = await resolveLocationChain(body.location || {});
    const sameDistrict = project.location?.districtId ? sameId(project.location.districtId, district._id) : project.district === district.name;
    if (!sameDistrict) throw bad(`The district cannot be changed: the Project ID belongs to ${project.district}.`);
    const location = {
      districtId: district._id, district: district.name,
      blockId: block?._id, block: block?.name,
      gramPanchayatId: gramPanchayat?._id, gramPanchayat: gramPanchayat?.name,
      villageId: village?._id, village: village?.name,
    };
    const was = project.location || {};
    if (['blockId', 'gramPanchayatId', 'villageId'].some((key) => String(was[key] || '') !== String(location[key] || ''))) changes.push('location');

    const beforeTotal = project.totalSanctionedBudgetLakh;
    let figuresChanged = false;
    if ((project.departmentAllocations || []).length) {
      const proposal = await buildProposal(project.toObject(), body.departments, session);
      figuresChanged = project.departmentAllocations.some((currentAllocation, index) => !sameFigures(currentAllocation.toObject(), proposal[index].allocation));
      if (figuresChanged) {
        // Apply figures in place so each department keeps its PIA officer and history.
        project.departmentAllocations.forEach((allocationDoc, index) => {
          const { allocation } = proposal[index];
          allocationDoc.deptShareLakh = allocation.deptShareLakh;
          allocationDoc.sarraShareLakh = allocation.sarraShareLakh;
          allocationDoc.totalLakh = allocation.totalLakh;
          allocationDoc.activityFinancialTotalLakh = allocation.activityFinancialTotalLakh;
          allocationDoc.activities = allocation.activities;
        });
        const allocations = project.departmentAllocations.map((d) => d.toObject());
        project.deptShareLakh = roundMoney(allocations.reduce((s, a) => s + a.deptShareLakh, 0));
        project.sarraShareLakh = roundMoney(allocations.reduce((s, a) => s + a.sarraShareLakh, 0));
        project.totalSanctionedBudgetLakh = roundMoney(project.deptShareLakh + project.sarraShareLakh);
        project.sanctionedTargets = rollUpTargets(allocations, proposal[0].head);
        // Reports being saved at this instant are validated again against the new targets.
        project.mprVersion = (project.mprVersion || 0) + 1;
        changes.push(beforeTotal === project.totalSanctionedBudgetLakh ? 'shares and targets' : `shares and targets (total ${lakh(money(beforeTotal))} → ${lakh(money(project.totalSanctionedBudgetLakh))})`);
      }
    }
    if (!changes.length) throw bad('Nothing has been changed.');

    project.projectTitle = projectTitle;
    project.approvalDates = approvalDates;
    project.location = location;
    project.workflowHistory.push(historyStep(adminUser, 'ADMIN_EDITED', `Changed by the HQ Administrator (${changes.join('; ')}): ${reason}`));
    await project.save(options);
    return { project: project.toObject(), changes, reason };
  });
};
