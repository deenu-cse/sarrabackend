import USER_ROLES, { WORKFLOW_ROLES } from '../constants/roles.constants.js';
import { isDistrict, isHq, isSystemAdmin, sameId, workflowRoleOf } from '../utils/access.js';
import ApiError from '../utils/ApiError.js';
import { HTTP_STATUS } from '../constants/http.constants.js';

/**
 * Who looks after which login (SARRA, Nov 2026). The same person approves a
 * registration or request for the account, may add it directly, and may
 * activate, suspend or deactivate it:
 *
 *   PIA Maker, Checker, Approver      District Approver of that district
 *   District Maker, District Checker  District Approver of that district
 *   District Approver                 HQ Approver
 *   HQ Maker, HQ Checker              HQ Approver
 *   M&E administrator, M&E officer    HQ Approver
 *   HQ Approver, HQ Administrator     HQ Administrator
 *
 * The HQ Administrator can do all of it for every account. The HQ Maker and
 * District Makers may still request accounts; the request goes to the approver
 * above. Anyone may register themselves (except as an administrator); the
 * registration also goes to that approver. Nobody decides a request they made,
 * or changes their own account.
 */

const { MAKER, CHECKER, APPROVER } = WORKFLOW_ROLES;
const forbidden = (message) => new ApiError(HTTP_STATUS.FORBIDDEN, message);

/** Who approves and manages an account: DISTRICT (its District Approver), HQ (the HQ Approver) or ADMIN (the HQ Administrator). */
export const ACCOUNT_KEEPER = { DISTRICT: 'DISTRICT', HQ: 'HQ', ADMIN: 'ADMIN' };

export const keeperOf = (account) => {
  const role = workflowRoleOf(account);
  switch (account?.role) {
    case USER_ROLES.PIA_OFFICER: return ACCOUNT_KEEPER.DISTRICT;
    case USER_ROLES.DD_LEVEL: return role === APPROVER ? ACCOUNT_KEEPER.HQ : ACCOUNT_KEEPER.DISTRICT;
    case USER_ROLES.SUPER_ADMIN: return [MAKER, CHECKER].includes(role) ? ACCOUNT_KEEPER.HQ : ACCOUNT_KEEPER.ADMIN;
    case USER_ROLES.MND_SUPER_ADMIN:
    case USER_ROLES.MND_OFFICER: return ACCOUNT_KEEPER.HQ;
    default: return ACCOUNT_KEEPER.ADMIN;
  }
};

/** "the Almora District Approver", "the HQ Approver", "the HQ Administrator". */
export const keeperLabel = (account) => ({
  [ACCOUNT_KEEPER.DISTRICT]: `the ${account?.district ? `${account.district} ` : ''}District Approver`,
  [ACCOUNT_KEEPER.HQ]: 'the HQ Approver',
  [ACCOUNT_KEEPER.ADMIN]: 'the HQ Administrator',
}[keeperOf(account)]);

/** Is `actor` the keeper of `account` (the HQ Administrator always is)? */
export const keeps = (actor, account) => {
  if (isSystemAdmin(actor)) return true;
  const keeper = keeperOf(account);
  if (keeper === ACCOUNT_KEEPER.HQ) return isHq(actor, APPROVER);
  if (keeper === ACCOUNT_KEEPER.DISTRICT) return isDistrict(actor, APPROVER) && Boolean(actor.district) && actor.district === account.district;
  return false;
};

/** Mongo filter of the accounts `actor` keeps (null = none). */
export const keptFilter = (actor) => {
  if (isSystemAdmin(actor)) return {};
  if (isHq(actor, APPROVER)) {
    return { $or: [
      { role: USER_ROLES.SUPER_ADMIN, workflowRole: { $in: [MAKER, CHECKER] } },
      { role: USER_ROLES.DD_LEVEL, workflowRole: APPROVER },
      { role: { $in: [USER_ROLES.MND_SUPER_ADMIN, USER_ROLES.MND_OFFICER] } },
    ] };
  }
  if (isDistrict(actor, APPROVER) && actor.district) {
    return { district: actor.district, $or: [
      { role: USER_ROLES.PIA_OFFICER },
      { role: USER_ROLES.DD_LEVEL, workflowRole: { $in: [MAKER, CHECKER, null] } },
    ] };
  }
  return null;
};

/**
 * How `actor` may add an account with these details: `{ direct: true }` (added at once),
 * `{ direct: false }` (a request for its keeper), or throws.
 */
export const assertCanAdd = (actor, data) => {
  const admin = data.role === USER_ROLES.SUPER_ADMIN && !data.workflowRole;
  if (isSystemAdmin(actor)) return { direct: true };
  if (admin) throw forbidden('Only the HQ Administrator can create another administrator account.');
  if (keeps(actor, data)) return { direct: true };
  if (isHq(actor, MAKER)) return { direct: false };
  if (isDistrict(actor, MAKER) && actor.district) {
    if (![USER_ROLES.DD_LEVEL, USER_ROLES.PIA_OFFICER].includes(data.role)) throw forbidden('A District Maker can request District and PIA accounts only.');
    if (data.district !== actor.district) throw forbidden(`A District Maker can request accounts for ${actor.district} district only.`);
    return { direct: false };
  }
  if (isDistrict(actor, APPROVER)) throw forbidden(`A District Approver adds District Makers, District Checkers and PIA accounts of ${actor.district} district. ${keeperLabel(data).replace(/^the /, 'The ')} adds this account.`);
  if (isHq(actor, APPROVER)) throw forbidden(`The HQ Approver adds District Approvers, HQ Makers, HQ Checkers and M&E accounts. ${keeperLabel(data).replace(/^the /, 'The ')} adds this account.`);
  throw forbidden('You cannot add users.');
};

/** May `actor` approve or reject the pending registration or request `target`? */
export const canDecide = (actor, target) => target.approval?.status === 'PENDING'
  && !sameId(target.approval.requestedBy, actor._id)
  && !sameId(target._id, actor._id)
  && keeps(actor, target);

/** May `actor` activate, suspend, deactivate or restore `target`? */
export const canManageStatus = (actor, target) => !sameId(actor._id, target._id) && keeps(actor, target);

/** Which accounts `actor` may list (null = none). */
export const listScope = (actor) => {
  if ([USER_ROLES.SUPER_ADMIN, USER_ROLES.MND_SUPER_ADMIN].includes(actor.role)) return {};
  if (actor.role === USER_ROLES.DD_LEVEL && actor.district) return { district: actor.district, role: { $in: [USER_ROLES.DD_LEVEL, USER_ROLES.PIA_OFFICER] } };
  return null;
};

/** What the signed-in user may do on the user-management screens. */
export const permissionsOf = (actor) => {
  const keeper = Boolean(keptFilter(actor));
  const requests = isHq(actor, MAKER) || (isDistrict(actor, MAKER) && Boolean(actor.district));
  return {
    canCreate: keeper || requests,
    createsDirectly: keeper,
    requestDistrict: isDistrict(actor, MAKER, APPROVER) ? actor.district || null : null,
    canApprove: keeper,
    canManageStatus: keeper,
  };
};
