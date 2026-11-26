require('dotenv').config();
const fs = require('fs');
const path = require('path');

// Email goes out through the Brevo HTTPS API (port 443). Many free hosts, Render
// among them, block the SMTP ports 25, 465 and 587. SMTP stays as a fallback for a
// machine without a Brevo key. With neither set, emails are only logged.
const cfg = {
  brevoKey:  process.env.BREVO_API_KEY || '',
  host:      process.env.SMTP_HOST || 'smtp.gmail.com',
  port:      parseInt(process.env.SMTP_PORT) || 587,
  secure:    process.env.SMTP_SECURE === 'true',
  user:      process.env.SMTP_USER || '',
  pass:      process.env.SMTP_PASS || '',
  fromName:  process.env.MAIL_FROM_NAME || process.env.SMTP_FROM_NAME || 'MLRIT Procurement',
  // Brevo only sends from an address verified in Brevo (Senders, domains & IPs).
  fromEmail: process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER || '',
};
const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';

const PLACEHOLDER_PATTERNS = ['your_', 'changeme', 'placeholder', 'example', 'xxx', 'test@', '_here'];
const looksReal = (val) => val.length > 5 && !PLACEHOLDER_PATTERNS.some((p) => val.toLowerCase().includes(p));
const provider = looksReal(cfg.brevoKey) && looksReal(cfg.fromEmail) ? 'brevo'
  : looksReal(cfg.user) && looksReal(cfg.pass) ? 'smtp'
  : null;
const isConfigured = provider !== null;

// nodemailer is loaded and the SMTP connection opened on first use, not at boot:
// requiring it and the TLS handshake used to add to every server start.
let transporter = null;

function getTransporter() {
  if (provider !== 'smtp') return null;
  if (!transporter) {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host:   cfg.host,
      port:   cfg.port,
      secure: cfg.secure,
      auth:   { user: cfg.user, pass: cfg.pass },
      tls:    { rejectUnauthorized: false },
      connectionTimeout: 10000,
      greetingTimeout:   10000,
    });
  }
  return transporter;
}

if (provider === 'brevo') {
  console.log('[MAILER] Sending through Brevo as ' + cfg.fromEmail);
} else if (provider === 'smtp') {
  console.log('[MAILER] Sending through SMTP (' + cfg.host + ':' + cfg.port + ')');
} else {
  console.warn('[MAILER] Email not configured. Emails will be logged to console only.');
  console.warn('[MAILER] Set BREVO_API_KEY and MAIL_FROM_EMAIL in backend/.env');
  if (looksReal(cfg.brevoKey)) console.warn('[MAILER] BREVO_API_KEY is set but MAIL_FROM_EMAIL is missing.');
}

// ─── MLRIT brand (same values as the frontend theme) ──────────
const C = {
  green:  '#1c6740', // MLRIT logo gear
  leaf:   '#8dc04a', // MLRIT logo arrow
  orange: '#ed7a1d', // MLRIT wordmark
  brand:  '#cc3d3d', // app primary (buttons)
  ink:    '#0f172a',
  text:   '#334155',
  muted:  '#64748b',
  line:   '#e2e8f0',
  canvas: '#f7f6f3',
};
const FONT = "'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

// ─── Logo ──────────────────────────────────────────────────────
// PNG copy of the frontend's MLRIT mark (public/brand/mlrit-mark.svg, on the white
// disc the login page uses). Mail clients do not render SVG, and they cannot reach
// a localhost URL, so the PNG travels inside each message as an inline (CID) part.
const LOGO_FILE = path.join(__dirname, '..', 'assets', 'mlrit-logo.png');
const LOGO_CID = 'mlrit-logo@mlrit-procurement';
let logoBuffer = null;
try {
  logoBuffer = fs.readFileSync(LOGO_FILE);
} catch (err) {
  console.warn('[MAILER] Logo not found at ' + LOGO_FILE + '. Emails will use the text header only.');
}

// SMTP sends the logo inside the message (CID). The Brevo API has no inline parts,
// so there the logo is linked from the live site (frontend/public/brand), and only
// when that site is on https: a mail client cannot reach localhost.
function logoSrc() {
  if (provider === 'brevo') {
    var site = frontendUrl();
    return /^https:\/\//i.test(site) ? site + '/brand/mlrit-logo.png' : null;
  }
  return logoBuffer ? 'cid:' + LOGO_CID : null;
}

function logoAttachment() {
  return {
    filename: 'mlrit-logo.png',
    content: logoBuffer,
    contentType: 'image/png',
    cid: LOGO_CID,
    contentDisposition: 'inline',
  };
}

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
// Escaped, with the writer's own line breaks kept (remarks, reasons, item lists).
function escMultiline(v) {
  return esc(v).replace(/\r?\n/g, '<br>');
}
// Only web links go into buttons, whatever the caller passes.
function safeUrl(url) {
  var u = String(url == null ? '' : url).trim();
  return /^https?:\/\//i.test(u) ? u : '';
}
function frontendUrl() {
  return (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
}

// ─── HTML Email Template ───────────────────────────────────────
// One wrapper for every email: header (logo + college name), body, footer.
// Table layout with inline styles so it renders the same in Gmail, Outlook and phones;
// the <style> block only tightens the padding on small screens where it is supported.
function baseTemplate(content, opts) {
  var preheader = (opts && opts.preheader) || '';
  var portal = frontendUrl();
  var logo = logoSrc();
  var logoCell = logo
    ? '<td width="52" valign="middle" style="width:52px;padding-right:14px;">' +
      '<img src="' + esc(logo) + '" width="52" height="52" alt="MLRIT logo" style="display:block;width:52px;height:52px;border:0;outline:none;text-decoration:none;">' +
      '</td>'
    : '';
  return [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">',
    '<title>MLRIT Procurement</title>',
    '<style>',
    'body{margin:0;padding:0;}',
    'img{border:0;line-height:100%;}',
    'table{border-collapse:separate;}',
    '@media only screen and (max-width:520px){',
    '.em-outer{padding:12px 6px !important;}',
    '.em-pad{padding-left:18px !important;padding-right:18px !important;}',
    '.em-h{font-size:19px !important;}',
    '.em-label{width:40% !important;}',
    '.em-btn a{display:block !important;text-align:center !important;}',
    '.em-btn{width:100% !important;}',
    '}',
    '</style></head>',
    '<body style="margin:0;padding:0;background:' + C.canvas + ';font-family:' + FONT + ';-webkit-text-size-adjust:100%;">',
    preheader
      ? '<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:' + C.canvas + ';mso-hide:all;">' + esc(preheader) + '</div>'
      : '',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + C.canvas + '" style="background:' + C.canvas + ';">',
    '<tr><td align="center" class="em-outer" style="padding:28px 12px;">',
    '<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td><![endif]-->',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:600px;background:#ffffff;border:1px solid ' + C.line + ';border-radius:14px;overflow:hidden;">',
    // Logo-colour strip
    '<tr><td bgcolor="' + C.green + '" style="height:5px;line-height:5px;font-size:0;background:' + C.green + ';">',
    '<div style="width:34%;height:5px;line-height:5px;font-size:0;background:' + C.leaf + ';">&nbsp;</div></td></tr>',
    // Header: logo + wordmark
    '<tr><td class="em-pad" style="padding:22px 32px 18px;border-bottom:1px solid ' + C.line + ';">',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>',
    logoCell,
    '<td valign="middle" style="font-family:' + FONT + ';">',
    '<div style="font-size:24px;font-weight:900;letter-spacing:0.5px;color:' + C.orange + ';line-height:1.1;">MLRIT</div>',
    '<div style="margin-top:4px;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:' + C.green + ';line-height:1.4;">MLR Institute of Technology &middot; Procurement</div>',
    '</td></tr></table>',
    '</td></tr>',
    // Body
    '<tr><td class="em-pad" style="padding:28px 32px 32px;color:' + C.text + ';font-family:' + FONT + ';font-size:15px;line-height:1.65;">' + content + '</td></tr>',
    // Footer
    '<tr><td class="em-pad" bgcolor="#fafaf9" style="padding:18px 32px;background:#fafaf9;border-top:1px solid ' + C.line + ';font-family:' + FONT + ';font-size:12px;line-height:1.6;color:' + C.muted + ';text-align:center;">',
    '<div style="font-weight:700;color:' + C.green + ';">MLR Institute of Technology</div>',
    '<div>Dundigal, Hyderabad, Telangana</div>',
    '<div style="margin-top:6px;"><a href="' + esc(portal) + '" style="color:' + C.green + ';text-decoration:underline;">Open the procurement portal</a></div>',
    '<div style="margin-top:8px;">This is an automated message from the MLRIT Procurement system. Please do not reply.</div>',
    '</td></tr>',
    '</table>',
    '<!--[if mso]></td></tr></table><![endif]-->',
    '</td></tr></table></body></html>',
  ].join('\n');
}

// Reusable pieces
function heading(text) {
  return '<h1 class="em-h" style="margin:0 0 10px;font-family:' + FONT + ';font-size:21px;font-weight:700;line-height:1.3;color:' + C.ink + ';">' + esc(text) + '</h1>';
}
function para(text, style) {
  return '<p style="margin:8px 0;' + (style || '') + '">' + text + '</p>';
}
// rows: [[label, value, { mono }], ...]. Labels and values are escaped here.
function detailsTable(rows) {
  if (!rows.length) return '';
  return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0;border:1px solid ' + C.line + ';border-radius:10px;border-collapse:separate;overflow:hidden;">' +
    rows.map(function (r, i) {
      var border = i < rows.length - 1 ? 'border-bottom:1px solid #f1f5f9;' : '';
      var mono = r[2] && r[2].mono ? "font-family:Consolas,'Courier New',monospace;font-size:15px;letter-spacing:0.5px;" : '';
      return '<tr>' +
        '<td class="em-label" width="36%" bgcolor="#fafaf9" style="padding:11px 14px;width:36%;background:#fafaf9;font-family:' + FONT + ';font-size:13px;font-weight:600;color:' + C.muted + ';vertical-align:top;' + border + '">' + esc(r[0]) + '</td>' +
        '<td style="padding:11px 14px;font-family:' + FONT + ';font-size:14px;line-height:1.5;color:' + C.ink + ';vertical-align:top;word-break:break-word;' + border + mono + '">' + escMultiline(r[1]) + '</td>' +
        '</tr>';
    }).join('') + '</table>';
}
function button(label, url) {
  var href = safeUrl(url);
  if (!href) return '';
  return '<table role="presentation" class="em-btn" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;"><tr>' +
    '<td align="center" bgcolor="' + C.brand + '" style="border-radius:10px;background:' + C.brand + ';">' +
    '<a href="' + esc(href) + '" target="_blank" style="display:inline-block;padding:13px 28px;font-family:' + FONT + ';font-size:15px;font-weight:700;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:10px;">' + esc(label) + ' &rarr;</a>' +
    '</td></tr></table>' +
    '<p style="margin:12px 0 0;font-size:12px;line-height:1.5;color:' + C.muted + ';">Button not working? Open this link: <a href="' + esc(href) + '" style="color:' + C.brand + ';word-break:break-all;">' + esc(href) + '</a></p>';
}
function callout(html, tone) {
  var t = tone === 'red'
    ? { bg: '#fef2f2', border: '#fecaca', color: '#991b1b' }
    : { bg: '#fffbeb', border: '#fde68a', color: '#92400e' };
  return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0;"><tr>' +
    '<td bgcolor="' + t.bg + '" style="padding:12px 16px;border:1px solid ' + t.border + ';background:' + t.bg + ';border-radius:10px;font-family:' + FONT + ';font-size:13px;line-height:1.55;color:' + t.color + ';">' + html + '</td></tr></table>';
}

// ─── Plain-text alternative ────────────────────────────────────
// Sent alongside the HTML for text-only clients, notifications and spam filters.
// lines: strings ('' is a blank line); null entries are dropped.
function textBody(lines) {
  return lines
    .filter(function (l) { return l != null && l !== false; })
    .concat(['', '--', 'MLR Institute of Technology, Dundigal, Hyderabad, Telangana', 'Automated message from the MLRIT Procurement system. Please do not reply.'])
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}
function textRows(rows) {
  return rows.map(function (r) { return r[0] + ': ' + String(r[1]).replace(/\r?\n/g, '\n  '); });
}
// Fallback for callers that hand sendMail raw HTML.
function htmlToText(html) {
  return String(html || '')
    .replace(/<(style|script|title)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, function (m, href, label) {
      var t = label.replace(/<[^>]+>/g, '').trim();
      return t && t !== href ? t + ' (' + href + ')' : href;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr|table|li)>/gi, '\n')
    .replace(/<\/td>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&rarr;/g, '→')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ─── Core Send Function ────────────────────────────────────────
// attachments (optional): nodemailer format, e.g. [{ filename, content: Buffer }]
// text (optional): plain-text alternative; derived from the HTML when omitted.
// A bare HTML fragment (no <html>) is placed inside the shared MLRIT layout.
async function sendMail(to, subject, html, attachments, text) {
  var body = /<html[\s>]/i.test(String(html || '')) ? html : baseTemplate(String(html || ''));
  var files = (attachments || []).slice();
  if (logoBuffer && body.indexOf('cid:' + LOGO_CID) !== -1) files.push(logoAttachment());

  if (provider === 'brevo') return sendViaBrevo(to, subject, body, attachments, text);

  const transporter = getTransporter();
  if (!transporter) {
    var userFiles = (attachments || []).length;
    console.log('[MAILER STUB] To: ' + to + ' | Subject: ' + subject + (userFiles ? ' | ' + userFiles + ' attachment(s)' : ''));
    return { stubbed: true, to: to, subject: subject };
  }
  try {
    const info = await transporter.sendMail({
      from: { name: cfg.fromName, address: cfg.fromEmail },
      to: to,
      subject: subject,
      text: text || htmlToText(body),
      html: body,
      attachments: files.length ? files : undefined,
    });
    console.log('[MAILER] Sent to ' + to + ' | ID: ' + info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (err) {
    console.error('[MAILER] Failed to send to ' + to + ':', err.message);
    return { success: false, error: err.message };
  }
}

// Brevo transactional API. attachments: nodemailer format ({ filename, content }
// or { filename, path }); Brevo takes them as base64.
async function sendViaBrevo(to, subject, html, attachments, text) {
  var recipients = (Array.isArray(to) ? to : String(to || '').split(','))
    .map(function (a) { return String(a).trim(); })
    .filter(Boolean)
    .map(function (email) { return { email: email }; });
  if (!recipients.length) return { success: false, error: 'No recipient' };
  var payload = {
    sender: { name: cfg.fromName, email: cfg.fromEmail },
    to: recipients,
    subject: subject,
    htmlContent: html,
    textContent: text || htmlToText(html),
  };
  var files = (attachments || []).map(function (a) {
    var data = a.content != null ? a.content : fs.readFileSync(a.path);
    return { name: a.filename || path.basename(a.path || 'attachment'), content: Buffer.from(data).toString('base64') };
  });
  if (files.length) payload.attachment = files;
  try {
    const res = await fetch(BREVO_URL, {
      method: 'POST',
      headers: { 'api-key': cfg.brevoKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var reason = 'Brevo ' + res.status + (data.message ? ': ' + data.message : '');
      console.error('[MAILER] Failed to send to ' + to + ': ' + reason);
      return { success: false, error: reason };
    }
    console.log('[MAILER] Sent to ' + to + ' | ID: ' + data.messageId);
    return { success: true, messageId: data.messageId };
  } catch (err) {
    console.error('[MAILER] Failed to send to ' + to + ':', err.message);
    return { success: false, error: err.message };
  }
}

// ─── Builders: each returns { subject, html, text } ────────────
function buildWelcomeEmail(opts) {
  var to = opts.to, name = opts.name, role = opts.role, password = opts.password;
  var loginUrl = frontendUrl() + '/login';
  var rows = [
    ['Email', to],
    ['Temporary password', password, { mono: true }],
    ['Role', role],
  ].filter(function (r) { return r[1] != null && r[1] !== ''; });
  var intro = 'Your account on the MLRIT Procurement system is ready. Sign in with the details below.';
  var html = [
    heading('Welcome, ' + name),
    para(intro),
    detailsTable(rows),
    callout('<strong>Change your password</strong> after your first sign-in, and do not share this email.'),
    button('Sign in', loginUrl),
  ].join('\n');
  return {
    subject: 'Your MLRIT Procurement account is ready',
    html: baseTemplate(html, { preheader: 'Your account is ready. Sign in and change your password.' }),
    text: textBody(['Welcome, ' + name, '', intro, ''].concat(textRows(rows), [
      '', 'Change your password after your first sign-in, and do not share this email.', '', 'Sign in: ' + loginUrl,
    ])),
  };
}

// rows: [[label, value], ...]   cta: { label, url }
function buildNotice(opts) {
  var rows = (opts.rows || []).filter(function (r) { return r && r[1] != null && r[1] !== ''; });
  var title = opts.heading || opts.subject;
  var cta = opts.cta && safeUrl(opts.cta.url) ? opts.cta : null;
  var hasFiles = opts.attachments && opts.attachments.length;
  var html = [
    heading(title),
    opts.intro ? para(escMultiline(opts.intro)) : '',
    detailsTable(rows),
    cta ? button(cta.label, cta.url) : '',
  ].join('\n');
  return {
    subject: opts.subject,
    html: baseTemplate(html, { preheader: opts.intro || title }),
    text: textBody([title, '', opts.intro || null, opts.intro ? '' : null].concat(textRows(rows), [
      cta ? '' : null, cta ? cta.label + ': ' + cta.url : null,
      hasFiles ? '' : null, hasFiles ? 'Attached: ' + opts.attachments.map(function (a) { return a.filename; }).filter(Boolean).join(', ') : null,
    ])),
  };
}

function buildPasswordChangedEmail(opts) {
  var name = opts.name;
  var html = [
    heading('Your password was changed'),
    para('Hello <strong>' + esc(name) + '</strong>, the password for your MLRIT Procurement account was changed.'),
    callout('<strong>Did not make this change?</strong> Contact your administrator immediately to secure your account.', 'red'),
    para('No action is needed if you changed it yourself.', 'font-size:13px;color:' + C.muted + ';'),
  ].join('\n');
  return {
    subject: 'MLRIT Procurement: password changed',
    html: baseTemplate(html, { preheader: 'Your account password was changed.' }),
    text: textBody([
      'Your password was changed', '',
      'Hello ' + name + ', the password for your MLRIT Procurement account was changed.', '',
      'Did not make this change? Contact your administrator immediately to secure your account.', '',
      'No action is needed if you changed it yourself.',
    ]),
  };
}

// ─── Welcome Email ─────────────────────────────────────────────
function sendWelcomeEmail(opts) {
  var m = buildWelcomeEmail(opts);
  return sendMail(opts.to, m.subject, m.html, undefined, m.text);
}

// ─── Generic workflow notice (all order-cycle emails) ─────────
function sendNotice(opts) {
  var m = buildNotice(opts);
  return sendMail(opts.to, m.subject, m.html, opts.attachments, m.text);
}

// ─── Password Changed Notification ─────────────────────────────
function sendPasswordChangedEmail(opts) {
  var m = buildPasswordChangedEmail(opts);
  return sendMail(opts.to, m.subject, m.html, undefined, m.text);
}

module.exports = {
  provider,
  sendMail, sendNotice, sendWelcomeEmail,
  sendPasswordChangedEmail,
  // For previews and tests: build a message without sending it.
  templates: {
    baseTemplate, buildNotice, buildWelcomeEmail, buildPasswordChangedEmail, htmlToText,
    LOGO_CID, LOGO_FILE,
  },
};
