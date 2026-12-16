'use strict';

const crypto = require('node:crypto');

const ACCOUNT_TYPES = new Set(['till', 'paybill', 'bank_paybill']);

function encryptionKey() {
  const value = String(process.env.OPERATOR_PAYOUT_DATA_KEY || '').trim();
  if (!value) return null;
  let key;
  try { key = Buffer.from(value, 'base64'); } catch { return null; }
  if (key.length !== 32 || key.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) return null;
  return key;
}

function adminEmails() {
  return new Set(String(process.env.OPERATOR_ADMIN_EMAILS || '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean));
}

function isAdmin(email) {
  const normalized = String(email || '').trim().toLowerCase();
  return !!normalized && adminEmails().has(normalized);
}

function cleanText(value, max = 100) {
  return String(value || '').normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function digits(value, min, max) {
  const normalized = String(value || '').replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${min},${max}}$`).test(normalized) ? normalized : '';
}

function accountNumber(value) {
  const normalized = String(value || '').normalize('NFKC').replace(/[\s-]/g, '');
  return /^[A-Za-z0-9]{4,34}$/.test(normalized) ? normalized : '';
}

function validName(value, min = 2, max = 100) {
  const normalized = String(value || '').normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return normalized.length >= min && normalized.length <= max ? normalized : '';
}

function normalizeSubmission(body, email) {
  const accountType = String(body.accountType || '').trim();
  if (!ACCOUNT_TYPES.has(accountType)) return { error: 'choose_supported_account_type' };
  const operatorEmail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(operatorEmail)) return { error: 'verified_operator_email_required' };

  let details;
  let reference;
  let label;
  if (accountType === 'till') {
    const tillNumber = digits(body.tillNumber, 4, 15);
    const businessName = validName(body.businessName, 2, 100);
    if (!tillNumber || !businessName) return { error: 'enter_valid_till_details' };
    details = { accountType, businessName, tillNumber };
    reference = tillNumber;
    label = `M-Pesa till ••••${tillNumber.slice(-4)}`;
  } else if (accountType === 'paybill') {
    const paybillNumber = digits(body.paybillNumber, 4, 15);
    const businessName = validName(body.businessName, 2, 100);
    if (!paybillNumber || !businessName) return { error: 'enter_valid_paybill_details' };
    details = { accountType, businessName, paybillNumber };
    reference = paybillNumber;
    label = `Paybill ••••${paybillNumber.slice(-4)}`;
  } else {
    const bankName = validName(body.bankName, 2, 80);
    const accountName = validName(body.accountName, 2, 100);
    const bankAccountNumber = accountNumber(body.bankAccountNumber);
    if (!bankName || !accountName || !bankAccountNumber) return { error: 'enter_valid_bank_details' };
    details = { accountType, bankName, accountName, bankAccountNumber };
    reference = bankAccountNumber;
    label = `${bankName} account ••••${bankAccountNumber.slice(-4)}`;
  }
  return { details: { ...details, operatorEmail }, accountType, maskedIdentifier: `••••${reference.slice(-4)}`, maskedLabel: label };
}

function encryptDetails(operatorUserId, requestId, details) {
  const key = encryptionKey();
  if (!key) throw new Error('payout_encryption_not_configured');
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(`${operatorUserId}:${requestId}`, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(details), 'utf8'), cipher.final()]);
  return { details_ciphertext: ciphertext.toString('base64'), details_nonce: nonce.toString('base64'), details_tag: cipher.getAuthTag().toString('base64') };
}

function decryptDetails(operatorUserId, requestId, encrypted) {
  const key = encryptionKey();
  if (!key) throw new Error('payout_encryption_not_configured');
  const nonce = Buffer.from(String(encrypted.details_nonce || ''), 'base64');
  const tag = Buffer.from(String(encrypted.details_tag || ''), 'base64');
  const ciphertext = Buffer.from(String(encrypted.details_ciphertext || ''), 'base64');
  if (nonce.length !== 12 || tag.length !== 16 || !ciphertext.length) throw new Error('invalid_encrypted_payout_data');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(Buffer.from(`${operatorUserId}:${requestId}`, 'utf8'));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(plaintext);
}

module.exports = { ACCOUNT_TYPES, encryptionKey, isAdmin, normalizeSubmission, encryptDetails, decryptDetails, _test: { cleanText, digits, accountNumber, validName } };
