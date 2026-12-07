import mongoose from 'mongoose';
import User from '../models/User.model.js';
import AuditLog from '../models/AuditLog.model.js';
import { registerUser, inviteUser, approveUserRequest, rejectUserRequest, registerSelf, approveRegistration } from '../services/auth.service.js';
import { ACCOUNT_KEEPER, assertCanAdd, canDecide, canManageStatus, keeperLabel, keeperOf, keptFilter, listScope, permissionsOf } from '../services/userAccess.service.js';
import { safeNotify } from '../services/workflowNotification.service.js';
import { assertCanRegister, consumeRegistrationOtps, normalizePhone } from '../services/registrationOtp.service.js';
import asyncHandler from '../utils/asyncHandler.js';
import ApiResponse from '../utils/ApiResponse.js';
import ApiError from '../utils/ApiError.js';
import paginate from '../utils/paginate.js';
import { HTTP_STATUS } from '../constants/http.constants.js';
import USER_ROLES, { TIERS, WORKFLOW_ROLES } from '../constants/roles.constants.js';
import { ACTIVE_USER, actorLabel, escapeRegex, tierRoleQuery } from '../utils/access.js';
import logger from '../config/logger.js';
import NodeCache from 'node-cache';
import {
  sendAccountSuspendedEmail,
  sendAccountDeactivatedEmail,
  sendAccountRestoredEmail
} from '../utils/email/accountStatusEmails.js';
import { getBusinessAudit } from '../services/businessActivity.service.js';

const cache = new NodeCache({ stdTTL: 300 });

export const createUser = asyncHandler(async (req, res) => {
  const user = await registerUser(req.body);
  res.locals.auditTargetId = user._id;
  res.status(HTTP_STATUS.CREATED).json(new ApiResponse(HTTP_STATUS.CREATED, user, 'User created successfully'));
});

/** The people who approve `account`: its District Approvers, the HQ Approvers or the HQ Administrators (the fallback). */
const keepersOf = async (account) => {
  const admins = () => User.find({ ...ACTIVE_USER, role: USER_ROLES.SUPER_ADMIN, workflowRole: null });
  const keeper = keeperOf(account);
  const people = keeper === ACCOUNT_KEEPER.DISTRICT
    ? await User.find(tierRoleQuery(TIERS.DISTRICT, WORKFLOW_ROLES.APPROVER, { district: account.district }))
    : keeper === ACCOUNT_KEEPER.HQ ? await User.find(tierRoleQuery(TIERS.HQ, WORKFLOW_ROLES.APPROVER)) : await admins();
  return people.length ? people : admins();
};

/** Tell the account's approver that a request or a registration is waiting. */
const notifyKeepers = async (account, { title, message, emailDescription, actor }) => {
  try {
    await safeNotify(await keepersOf(account), {
      title,
      message,
      emailDescription,
      subject: 'Approval Required: SARRA User Account',
      referenceNo: account.email,
      projectTitle: account.name,
      actorName: actor?.name || account.name,
      actorRole: actor ? actorLabel(actor) : 'Self-registration',
      status: 'PENDING_APPROVER',
      eventDate: new Date(),
      relatedResource: 'User',
      relatedId: account._id,
      priority: 'HIGH',
      primaryLabel: 'Review Request',
      linkFor: (recipient) => (recipient.role === 'DD_LEVEL' ? '/dashboard/dd/users?approval=PENDING' : '/dashboard/admin/users?approval=PENDING'),
    });
  } catch (err) {
    logger.error(`Account saved but the approver could not be notified: ${err.message}`);
  }
};

/**
 * POST /users/invite — the HQ Administrator, and an account's own approver, add it at once
 * (an invitation is emailed); the HQ Maker and District Makers request it for that approver.
 */
export const inviteUserHandler = asyncHandler(async (req, res) => {
  const { direct } = assertCanAdd(req.user, req.body);
  const user = await inviteUser(req.body, req.user, { pendingApproval: !direct, tier: keeperOf(req.body) });
  res.locals.auditTargetId = user._id;
  res.locals.auditMetadata = { requested: !direct, role: user.role, workflowRole: user.workflowRole, district: user.district };

  if (!direct) {
    await notifyKeepers(user, {
      actor: req.user,
      title: `Account request: ${user.name}`,
      message: `${req.user.name} (${actorLabel(req.user)}) requested an account for ${user.name} as ${actorLabel(user)}${user.district ? `, ${user.district}` : ''}.`,
      emailDescription: 'A new user account has been requested and is waiting for your approval. The invitation is sent only after you approve it.',
    });
  }

  res
    .status(HTTP_STATUS.CREATED)
    .json(new ApiResponse(HTTP_STATUS.CREATED, user, direct ? 'Invitation sent successfully' : `Account requested. It will be invited once ${keeperLabel(user)} approves it.`));
});

/**
 * POST /auth/register (public) — someone registers themselves. The account cannot sign in
 * until its approver approves it (see userAccess.service for who that is).
 */
export const registerSelfHandler = asyncHandler(async (req, res) => {
  const { challengeId, emailOtp, phoneOtp, declaration, ...data } = req.body;
  data.email = data.email.trim().toLowerCase();
  data.phone = normalizePhone(data.phone);
  if (!data.phone) throw new ApiError(HTTP_STATUS.BAD_REQUEST, 'Enter a valid 10-digit mobile number.');
  if (/^other\b/i.test(data.department || '') && !String(data.departmentOther || '').trim()) {
    throw new ApiError(HTTP_STATUS.BAD_REQUEST, 'Write the name of your department or organisation.');
  }
  if (!/^other\b/i.test(data.department || '')) delete data.departmentOther;
  await assertCanRegister(data.email);
  const verified = await consumeRegistrationOtps({ challengeId, email: data.email, phone: data.phone, emailOtp, phoneOtp });
  const user = await registerSelf(data, keeperOf(data), verified);
  res.locals.auditUser = { id: user._id, role: user.role };
  res.locals.auditTargetId = user._id;
  res.locals.auditMetadata = { selfRegistered: true, role: user.role, workflowRole: user.workflowRole, district: user.district };
  await notifyKeepers(user, {
    title: `Registration: ${user.name}`,
    message: `${user.name} registered as ${actorLabel(user)}${user.district ? `, ${user.district}` : ''}${user.department ? ` (${user.departmentOther || user.department})` : ''}. Approve or reject it under User Management.`,
    emailDescription: 'Someone has registered for a SARRA MIS account and is waiting for your approval. They can sign in only after you approve it.',
  });
  const approver = keeperLabel(user);
  res.status(HTTP_STATUS.CREATED).json(new ApiResponse(HTTP_STATUS.CREATED, { name: user.name, email: user.email, approver }, `Registration received. It goes to ${approver}; you can sign in once it is approved.`));
});

const loadTarget = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(HTTP_STATUS.NOT_FOUND, 'User not found');
  const user = await User.findById(id);
  if (!user) throw new ApiError(HTTP_STATUS.NOT_FOUND, 'User not found');
  return user;
};

/** PATCH /users/:id/approve — the account's approver approves a request (invitation sent) or a registration (can sign in) */
export const approveUserHandler = asyncHandler(async (req, res) => {
  const target = await loadTarget(req.params.id);
  if (!canDecide(req.user, target)) throw new ApiError(HTTP_STATUS.FORBIDDEN, target.approval?.status === 'PENDING' ? `Only ${keeperLabel(target)} (or the HQ Administrator) can approve this account, and never the person who requested it.` : 'This account is not awaiting approval.');
  const selfRegistered = Boolean(target.approval?.selfRegistered);
  const user = selfRegistered ? await approveRegistration(target, req.user, req.body?.note) : await approveUserRequest(target, req.user, req.body?.note);
  res.locals.auditTargetId = user._id;
  res.locals.auditMetadata = { targetEmail: user.email, role: user.role, workflowRole: user.workflowRole, selfRegistered };
  res.status(HTTP_STATUS.OK).json(new ApiResponse(HTTP_STATUS.OK, user, selfRegistered ? 'Registration approved. The user can now sign in.' : 'Account approved and invitation sent'));
});

/** PATCH /users/:id/reject — the tier Approver rejects an account request */
export const rejectUserHandler = asyncHandler(async (req, res) => {
  const target = await loadTarget(req.params.id);
  if (!canDecide(req.user, target)) throw new ApiError(HTTP_STATUS.FORBIDDEN, 'You cannot decide this account request.');
  const reason = String(req.body?.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (reason.length < 5) throw new ApiError(HTTP_STATUS.BAD_REQUEST, 'Give the reason for rejecting the request.');
  const user = await rejectUserRequest(target, req.user, reason);
  res.locals.auditTargetId = user._id;
  res.locals.auditMetadata = { targetEmail: user.email, reason };
  res.status(HTTP_STATUS.OK).json(new ApiResponse(HTTP_STATUS.OK, user, 'Account request rejected'));
});

/** GET /users — accounts within the user's administrative scope, with what they may do with each */
export const getUsers = asyncHandler(async (req, res) => {
  const scope = listScope(req.user);
  if (!scope) throw new ApiError(HTTP_STATUS.FORBIDDEN, 'You do not have access to user management.');
  const { role, district, isActive, search, workflowRole, approval, page = 1, limit = 10 } = req.query;

  const matchObj = { ...scope };
  if (typeof role === 'string' && role) matchObj.role = scope.role ? { $in: scope.role.$in.filter((value) => value === role) } : role;
  if (typeof district === 'string' && district && !scope.district) matchObj.district = district;
  if (typeof workflowRole === 'string' && ['MAKER', 'CHECKER', 'APPROVER'].includes(workflowRole)) matchObj.workflowRole = workflowRole;
  if (approval === 'PENDING') matchObj['approval.status'] = 'PENDING';
  if (isActive !== undefined) matchObj.isActive = isActive === 'true';
  if (typeof search === 'string' && search.trim()) {
    const pattern = new RegExp(escapeRegex(search.trim().slice(0, 60)), 'i');
    matchObj.$or = [{ name: pattern }, { email: pattern }, { employeeId: pattern }];
  }

  const pipeline = [
    { $match: matchObj },
    { $project: { password: 0, inviteOtpHash: 0, passwordResetToken: 0 } },
    { $sort: { createdAt: -1 } }
  ];

  const result = await paginate(User, pipeline, page, limit);
  const data = result.data.map((user) => ({
    ...user,
    roleLabel: actorLabel(user),
    approverLabel: keeperLabel(user),
    canApprove: canDecide(req.user, user),
    canManage: canManageStatus(req.user, user),
  }));
  // Requests this user can decide; for a Maker, the requests waiting in their scope.
  const kept = keptFilter(req.user);
  const pendingApproval = await User.countDocuments(kept
    ? { $and: [scope, kept, { 'approval.status': 'PENDING', 'approval.requestedBy': { $ne: req.user._id }, _id: { $ne: req.user._id } }] }
    : { ...scope, 'approval.status': 'PENDING' });

  res.status(HTTP_STATUS.OK).json({
    ...new ApiResponse(HTTP_STATUS.OK, data, 'Users fetched successfully', result.pagination),
    permissions: permissionsOf(req.user),
    pendingApproval,
  });
});

/** Throws unless the signed-in user may change this account's status. */
const assertManageable = async (req) => {
  const target = await loadTarget(req.params.id);
  if (!canManageStatus(req.user, target)) {
    throw new ApiError(HTTP_STATUS.FORBIDDEN, req.params.id === String(req.user._id) ? 'Cannot change status of your own account' : 'You cannot change the status of this account.');
  }
};

export const toggleUserActive = asyncHandler(async (req, res) => {
  await assertManageable(req);
  const { id } = req.params;

  if (id === req.user._id.toString()) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json(new ApiResponse(HTTP_STATUS.BAD_REQUEST, null, 'Cannot change status of your own account'));
  }

  const user = await User.findById(id);
  if (!user) {
    return res.status(HTTP_STATUS.NOT_FOUND).json(new ApiResponse(HTTP_STATUS.NOT_FOUND, null, 'User not found'));
  }

  user.isActive = !user.isActive;
  user.accountStatus = user.isActive ? 'ACTIVE' : 'DEACTIVATED';
  if (!user.isActive) {
    user.deactivatedAt = new Date();
    user.deactivationReason = 'Toggled inactive';
  } else {
    user.deactivatedAt = undefined;
    user.deactivationReason = undefined;
    user.suspendedUntil = undefined;
    user.suspensionReason = undefined;
  }
  user.statusChangedBy = req.user._id;
  user.statusChangedAt = new Date();
  await user.save({ validateBeforeSave: false });

  res.locals.auditTargetId = user._id;
  res.locals.auditMetadata = { accountStatus: user.accountStatus };

  res.status(HTTP_STATUS.OK).json(new ApiResponse(HTTP_STATUS.OK, { isActive: user.isActive, accountStatus: user.accountStatus }, `User ${user.isActive ? 'activated' : 'deactivated'} successfully`));
});

const assertNotSelf = (req, id) => {
  if (id === req.user._id.toString()) {
    return 'Cannot change status of your own account';
  }
  return null;
};

export const suspendUser = asyncHandler(async (req, res) => {
  await assertManageable(req);
  const { id } = req.params;
  const { until, reason } = req.body;

  const selfErr = assertNotSelf(req, id);
  if (selfErr) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json(new ApiResponse(HTTP_STATUS.BAD_REQUEST, null, selfErr));
  }

  const untilDate = new Date(until);
  if (Number.isNaN(untilDate.getTime()) || untilDate <= new Date()) {
    return res
      .status(HTTP_STATUS.BAD_REQUEST)
      .json(new ApiResponse(HTTP_STATUS.BAD_REQUEST, null, 'Suspend until date must be a valid future date'));
  }

  const user = await User.findById(id);
  if (!user) {
    return res.status(HTTP_STATUS.NOT_FOUND).json(new ApiResponse(HTTP_STATUS.NOT_FOUND, null, 'User not found'));
  }

  if (user.accountStatus === 'DEACTIVATED') {
    return res
      .status(HTTP_STATUS.BAD_REQUEST)
      .json(new ApiResponse(HTTP_STATUS.BAD_REQUEST, null, 'User is deactivated. Restore the account before suspending.'));
  }

  user.accountStatus = 'SUSPENDED';
  user.isActive = false;
  user.suspendedUntil = untilDate;
  user.suspensionReason = reason?.trim() || undefined;
  user.deactivatedAt = undefined;
  user.deactivationReason = undefined;
  user.statusChangedBy = req.user._id;
  user.statusChangedAt = new Date();
  await user.save({ validateBeforeSave: false });

  try {
    await sendAccountSuspendedEmail({
      user,
      admin: req.user,
      until: untilDate,
      reason: user.suspensionReason
    });
  } catch (err) {
    console.error('[suspendUser] Failed to send suspension email:', err.message);
  }

  res.locals.auditTargetId = user._id;
  res.locals.auditMetadata = {
    accountStatus: 'SUSPENDED',
    suspendedUntil: untilDate,
    reason: user.suspensionReason || null,
    targetEmail: user.email,
    emailNotified: true
  };

  res.status(HTTP_STATUS.OK).json(
    new ApiResponse(
      HTTP_STATUS.OK,
      {
        _id: user._id,
        accountStatus: user.accountStatus,
        suspendedUntil: user.suspendedUntil,
        suspensionReason: user.suspensionReason || null,
        isActive: user.isActive
      },
      'User suspended successfully'
    )
  );
});

export const deactivateUser = asyncHandler(async (req, res) => {
  await assertManageable(req);
  const { id } = req.params;
  const { reason } = req.body;

  const selfErr = assertNotSelf(req, id);
  if (selfErr) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json(new ApiResponse(HTTP_STATUS.BAD_REQUEST, null, selfErr));
  }

  const user = await User.findById(id);
  if (!user) {
    return res.status(HTTP_STATUS.NOT_FOUND).json(new ApiResponse(HTTP_STATUS.NOT_FOUND, null, 'User not found'));
  }

  user.accountStatus = 'DEACTIVATED';
  user.isActive = false;
  user.deactivatedAt = new Date();
  user.deactivationReason = reason?.trim() || undefined;
  user.suspendedUntil = undefined;
  user.suspensionReason = undefined;
  user.statusChangedBy = req.user._id;
  user.statusChangedAt = new Date();
  await user.save({ validateBeforeSave: false });

  try {
    await sendAccountDeactivatedEmail({
      user,
      admin: req.user,
      reason: user.deactivationReason,
      deactivatedAt: user.deactivatedAt
    });
  } catch (err) {
    console.error('[deactivateUser] Failed to send deactivation email:', err.message);
  }

  res.locals.auditTargetId = user._id;
  res.locals.auditMetadata = {
    accountStatus: 'DEACTIVATED',
    reason: user.deactivationReason || null,
    targetEmail: user.email,
    emailNotified: true
  };

  res.status(HTTP_STATUS.OK).json(
    new ApiResponse(
      HTTP_STATUS.OK,
      {
        _id: user._id,
        accountStatus: user.accountStatus,
        deactivatedAt: user.deactivatedAt,
        deactivationReason: user.deactivationReason || null,
        isActive: user.isActive
      },
      'User deactivated successfully'
    )
  );
});

export const restoreUser = asyncHandler(async (req, res) => {
  await assertManageable(req);
  const { id } = req.params;

  const selfErr = assertNotSelf(req, id);
  if (selfErr) {
    return res.status(HTTP_STATUS.BAD_REQUEST).json(new ApiResponse(HTTP_STATUS.BAD_REQUEST, null, selfErr));
  }

  const user = await User.findById(id);
  if (!user) {
    return res.status(HTTP_STATUS.NOT_FOUND).json(new ApiResponse(HTTP_STATUS.NOT_FOUND, null, 'User not found'));
  }

  const previousStatus = user.accountStatus;
  user.accountStatus = 'ACTIVE';
  user.isActive = true;
  user.suspendedUntil = undefined;
  user.suspensionReason = undefined;
  user.deactivatedAt = undefined;
  user.deactivationReason = undefined;
  user.statusChangedBy = req.user._id;
  user.statusChangedAt = new Date();
  await user.save({ validateBeforeSave: false });

  try {
    await sendAccountRestoredEmail({
      user,
      admin: req.user,
      previousStatus
    });
  } catch (err) {
    console.error('[restoreUser] Failed to send restore email:', err.message);
  }

  res.locals.auditTargetId = user._id;
  res.locals.auditMetadata = {
    accountStatus: 'ACTIVE',
    previousStatus,
    targetEmail: user.email,
    emailNotified: true
  };

  res.status(HTTP_STATUS.OK).json(
    new ApiResponse(
      HTTP_STATUS.OK,
      {
        _id: user._id,
        accountStatus: user.accountStatus,
        isActive: user.isActive
      },
      'User access restored successfully'
    )
  );
});

export const getOverviewAnalytics = asyncHandler(async (req, res) => {
  res.status(HTTP_STATUS.OK).json(new ApiResponse(HTTP_STATUS.OK, {
    totalSubmitted: 0,
    totalApproved: 0,
    totalUnderReview: 0,
    totalRejected: 0
  }, 'Analytics fetched successfully'));
});

export const getDistrictAnalytics = asyncHandler(async (req, res) => {
  res.status(HTTP_STATUS.OK).json(new ApiResponse(HTTP_STATUS.OK, {
    byStatus: [],
    byDepartment: [],
    recentForms: []
  }, 'District analytics fetched successfully'));
});

export const getAuditLogs = asyncHandler(async (req, res) => {
  const { action, actions, role, userId, from, to, search, page = 1, limit = 20 } = req.query;

  const matchObj = {};
  const actionList = typeof actions === 'string' ? actions.split(',').map((item) => item.trim()).filter(Boolean).slice(0, 40) : [];
  if (typeof action === 'string' && action) matchObj.action = action;
  else if (actionList.length) matchObj.action = { $in: actionList };
  if (role) matchObj.performedByRole = role;
  if (userId) matchObj.performedBy = userId;
  if (from || to) {
    matchObj.timestamp = {};
    if (from) matchObj.timestamp.$gte = new Date(from);
    if (to) matchObj.timestamp.$lte = new Date(to);
  }

  const pipeline = [
    { $match: matchObj },
    { $sort: { timestamp: -1 } },
    { $lookup: { from: 'users', localField: 'performedBy', foreignField: '_id', as: 'user' } },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } }
  ];

  if (search?.trim()) {
    const term = search.trim();
    pipeline.push({
      $match: {
        $or: [
          { 'user.name': { $regex: term, $options: 'i' } },
          { 'user.email': { $regex: term, $options: 'i' } },
          { targetResource: { $regex: term, $options: 'i' } },
          { action: { $regex: term, $options: 'i' } },
          { ipAddress: { $regex: term, $options: 'i' } }
        ]
      }
    });
  }

  pipeline.push({
    $project: {
      action: 1,
      performedByRole: 1,
      targetResource: 1,
      targetId: 1,
      ipAddress: 1,
      userAgent: 1,
      metadata: 1,
      timestamp: 1,
      performerName: { $ifNull: ['$user.name', 'System'] },
      performerEmail: { $ifNull: ['$user.email', ''] },
      performerId: '$performedBy'
    }
  });

  const result = await paginate(AuditLog, pipeline, page, limit);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const [todayCount, actionBreakdown] = await Promise.all([
    AuditLog.countDocuments({ ...matchObj, timestamp: { $gte: todayStart } }),
    AuditLog.aggregate([
      { $match: matchObj },
      { $group: { _id: '$action', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 }
    ])
  ]);

  res.status(HTTP_STATUS.OK).json(
    new ApiResponse(
      HTTP_STATUS.OK,
      {
        logs: result.data,
        stats: {
          total: result.pagination.total,
          today: todayCount,
          byAction: actionBreakdown.map((a) => ({ action: a._id, count: a.count }))
        }
      },
      'Audit logs fetched successfully',
      {
        page: result.pagination.page,
        limit: result.pagination.limit,
        total: result.pagination.total,
        totalPages: result.pagination.pages
      }
    )
  );
});

export const getBusinessAuditLogs = asyncHandler(async (req, res) => {
  const data = await getBusinessAudit({
    projectId: req.query.projectId,
    search: req.query.search,
    limit: req.query.limit
  });

  res
    .status(HTTP_STATUS.OK)
    .json(new ApiResponse(HTTP_STATUS.OK, data, 'Business audit timeline fetched successfully'));
});
