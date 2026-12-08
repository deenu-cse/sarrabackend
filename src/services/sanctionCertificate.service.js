import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import ProjectSanction from '../models/ProjectSanction.model.js';
import { assertCanReadProject } from './projectMpr.service.js';
import ApiError from '../utils/ApiError.js';
import { HTTP_STATUS } from '../constants/http.constants.js';

/**
 * Project Sanction Certificate: issued once the HQ Approver has sanctioned a project.
 * It states the project, its location, Head, departments with their shares, the approvals
 * and who prepared, verified and sanctioned it. Generated on request, never stored.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const logo = (name) => {
  const file = path.join(here, '..', 'assets', 'logos', name);
  return fs.existsSync(file) ? file : null;
};
const NAVY = '#0a3d62';
const SAFFRON = '#e67e22';
const lakh = (value) => `Rs. ${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 5 })} lakh`;
const day = (value) => (value ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '-');
const person = (user, fallback) => (user?.name ? `${user.name}${user.designation ? `, ${user.designation}` : ''}` : fallback);

const buffer = (doc) => new Promise((resolve, reject) => {
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);
  doc.end();
});

export const buildSanctionCertificate = async (projectId, user) => {
  await assertCanReadProject(projectId, user);
  const project = await ProjectSanction.findById(projectId)
    .populate('makerUserId', 'name designation')
    .populate('checkerUserId', 'name designation')
    .populate('approverUserId', 'name designation')
    .lean();
  if (!project) throw new ApiError(HTTP_STATUS.NOT_FOUND, 'Project not found.');
  if (!project.sanctionId || !project.approverAt) {
    throw new ApiError(HTTP_STATUS.CONFLICT, 'The certificate is issued once the HQ Approver has sanctioned the project.');
  }

  const doc = new PDFDocument({ size: 'A4', margins: { top: 46, bottom: 46, left: 50, right: 50 }, info: { Title: `Sanction Certificate ${project.sanctionId}`, Author: 'SARRA MIS-MPR Portal' } });
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;

  // Border
  doc.lineWidth(2).strokeColor(NAVY).rect(24, 24, doc.page.width - 48, doc.page.height - 48).stroke();
  doc.lineWidth(0.6).strokeColor(SAFFRON).rect(29, 29, doc.page.width - 58, doc.page.height - 58).stroke();

  // Header with logos
  const sarra = logo('sarra.png');
  const wmd = logo('wmd.png');
  if (sarra) doc.image(sarra, left, 46, { fit: [62, 62] });
  if (wmd) doc.image(wmd, left + width - 60, 46, { fit: [60, 62] });
  doc.font('Helvetica-Bold').fontSize(14).fillColor(NAVY).text('SPRING AND RIVER REJUVENATION AUTHORITY (SARRA)', left + 70, 56, { width: width - 140, align: 'center' });
  doc.font('Helvetica').fontSize(10).fillColor('#334155').text('Government of Uttarakhand', left + 70, doc.y + 2, { width: width - 140, align: 'center' });
  doc.moveDown(2.2);
  doc.font('Helvetica-Bold').fontSize(20).fillColor(SAFFRON).text('PROJECT SANCTION CERTIFICATE', left, 132, { width, align: 'center', characterSpacing: 0.8 });
  doc.moveTo(left + width / 2 - 120, doc.y + 4).lineTo(left + width / 2 + 120, doc.y + 4).lineWidth(1).strokeColor(SAFFRON).stroke();

  doc.font('Helvetica').fontSize(10).fillColor('#0f172a');
  doc.text(`Certificate / Sanction No.: ${project.sanctionId}`, left, 172, { width: width / 2 });
  doc.text(`Date of sanction: ${day(project.approverAt)}`, left + width / 2, 172, { width: width / 2, align: 'right' });

  const location = [project.location?.village, project.location?.gramPanchayat, project.location?.block, project.location?.district || project.district].filter(Boolean).join(', ');
  doc.moveDown(1.4);
  doc.font('Helvetica').fontSize(11).fillColor('#0f172a').text(
    `This is to certify that the project "${project.projectTitle || ''}" (Project ID ${project.projectId || '-'}) in ${location || project.district} has been sanctioned by SARRA HQ under Head ${project.head?.code || ''} ${project.head?.name ? `(${project.head.name})` : ''}, after verification by the HQ Checker and approval by the HQ Approver, for a total amount of ${lakh(project.totalSanctionedBudgetLakh)}.`,
    left, doc.y, { width, align: 'justify', lineGap: 3 },
  );

  // Details table
  const rows = [
    ['Project ID', project.projectId || '-'],
    ['Sanction ID', project.sanctionId],
    ['Project name', project.projectTitle || '-'],
    ['District', project.location?.district || project.district || '-'],
    ['Block / Gram Panchayat / Village', [project.location?.block, project.location?.gramPanchayat, project.location?.village].filter(Boolean).join(' / ') || '-'],
    ['Head', `${project.head?.code || ''} ${project.head?.name || ''}`.trim() || '-'],
    ['Financial year', project.financialYear || '-'],
    ['Approval dates', [project.approvalDates?.dlec && `DLEC ${day(project.approvalDates.dlec)}`, project.approvalDates?.slec && `SLEC ${day(project.approvalDates.slec)}`, project.approvalDates?.hpc && `HPC ${day(project.approvalDates.hpc)}`].filter(Boolean).join(';  ') || '-'],
  ];
  doc.moveDown(1);
  let y = doc.y;
  rows.forEach(([label, value], index) => {
    const height = Math.max(20, doc.heightOfString(String(value), { width: width - 190 }) + 8);
    if (index % 2 === 0) doc.rect(left, y, width, height).fill('#f1f5f9');
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#334155').text(label, left + 8, y + 5, { width: 170 });
    doc.font('Helvetica').fontSize(9.5).fillColor('#0f172a').text(String(value), left + 185, y + 5, { width: width - 190 });
    y += height;
  });

  // Departments
  y += 14;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(NAVY).text('Departments (PIA) and sanctioned shares (Rs. lakh)', left, y);
  y = doc.y + 6;
  const cols = [['Department', 0.46], ['Department share', 0.18], ['SARRA share', 0.18], ['Total', 0.18]];
  const header = (atY) => {
    let x = left;
    doc.rect(left, atY, width, 20).fill(NAVY);
    cols.forEach(([label, share], i) => {
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#ffffff').text(label, x + 6, atY + 6, { width: width * share - 12, align: i ? 'right' : 'left' });
      x += width * share;
    });
    return atY + 20;
  };
  y = header(y);
  const money = (value) => Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 5 });
  const lines = (project.departmentAllocations || []).map((d) => [d.departmentName, money(d.deptShareLakh), money(d.sarraShareLakh), money(d.totalLakh)]);
  lines.push(['Total', money(project.deptShareLakh), money(project.sarraShareLakh), money(project.totalSanctionedBudgetLakh)]);
  lines.forEach((line, row) => {
    const last = row === lines.length - 1;
    if (last) doc.rect(left, y, width, 20).fill('#fde9d7');
    else if (row % 2) doc.rect(left, y, width, 20).fill('#f8fafc');
    let x = left;
    line.forEach((value, i) => {
      doc.font(last ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#0f172a').text(String(value), x + 6, y + 6, { width: width * cols[i][1] - 12, align: i ? 'right' : 'left', lineBreak: false, ellipsis: true });
      x += width * cols[i][1];
    });
    y += 20;
  });
  doc.rect(left, y - 20 * lines.length - 20, width, 20 * lines.length + 20).lineWidth(0.5).strokeColor('#cbd5e1').stroke();

  // Approvals
  y += 18;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(NAVY).text('Approvals', left, y);
  y = doc.y + 6;
  const steps = [
    ['Prepared by (HQ Maker)', person(project.makerUserId, 'HQ Maker'), project.makerAt || project.createdAt],
    ['Verified by (HQ Checker)', person(project.checkerUserId, 'HQ Checker'), project.checkerAt],
    ['Sanctioned by (HQ Approver)', person(project.approverUserId, 'HQ Approver'), project.approverAt],
  ];
  const third = width / 3;
  steps.forEach(([role, name, at], i) => {
    const x = left + i * third;
    doc.rect(x + 3, y, third - 6, 62).lineWidth(0.6).strokeColor('#cbd5e1').stroke();
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#475569').text(role, x + 10, y + 8, { width: third - 20 });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a').text(name, x + 10, y + 22, { width: third - 20, height: 24, ellipsis: true });
    doc.font('Helvetica').fontSize(8.5).fillColor('#475569').text(day(at), x + 10, y + 46, { width: third - 20 });
  });

  // Footer
  doc.font('Helvetica-Oblique').fontSize(8).fillColor('#64748b').text(
    `This certificate is generated electronically by the SARRA MIS-MPR Portal on ${day(new Date())} from the approved project record and does not require a physical signature. Verify it on the portal with Project ID ${project.projectId || ''} / Sanction ID ${project.sanctionId}.`,
    left, doc.page.height - 92, { width, align: 'center' },
  );

  return { buffer: await buffer(doc), filename: `Sanction-Certificate-${project.sanctionId}.pdf` };
};
