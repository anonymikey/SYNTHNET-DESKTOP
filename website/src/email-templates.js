'use strict';
(() => {
  const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Courier New',monospace";
  const SITE = 'https://synthnetdesktop.anonymiketech.space';
  const LOGO = `${SITE}/assets/email-logo.png`;
  const STORAGE_KEY = 'synthnet.operator.emailTemplates.v1';

  const paragraph = (text) => `<p style="margin:0 0 14px;color:#33474f;font-family:${FONT};font-size:15px;line-height:1.68;">${text}</p>`;
  const button = (label, href = '{{ .ConfirmationURL }}') => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0;"><tr><td align="center" bgcolor="#0b8b98" style="border-radius:10px;background-color:#0b8b98;background-image:linear-gradient(135deg,#0b8b98 0%,#16b3b8 55%,#59d8e1 100%);box-shadow:0 8px 20px rgba(11,139,152,0.28);"><a class="sn-btn" href="${href}" target="_blank" style="display:inline-block;padding:15px 32px;border-radius:10px;color:#ffffff;font-family:${FONT};font-size:15px;font-weight:800;letter-spacing:0.2px;line-height:1.2;text-decoration:none;">${label}</a></td></tr></table>`;
  const fallbackLink = `<p style="margin:22px 0 0;color:#6b8089;font-family:${FONT};font-size:12px;line-height:1.6;">If the button does not work, copy this address into your browser:</p><p style="margin:6px 0 0;font-family:${FONT};font-size:12px;line-height:1.6;word-break:break-all;"><a href="{{ .ConfirmationURL }}" style="color:#0b8b98;text-decoration:underline;">{{ .ConfirmationURL }}</a></p>`;
  const notice = (html) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0;"><tr><td bgcolor="#f2f8f9" style="padding:14px 16px;background-color:#f2f8f9;border-left:3px solid #55d4df;border-radius:6px;color:#4d636c;font-family:${FONT};font-size:13px;line-height:1.65;">${html}</td></tr></table>`;
  const codeBlock = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 0;"><tr><td align="center" bgcolor="#071119" style="padding:18px 26px;border-radius:12px;background-color:#071119;background-image:linear-gradient(135deg,#071119,#0d2731);border:1px solid #1f5560;"><p style="margin:0;color:#6de1df;font-family:${MONO};font-size:34px;font-weight:700;letter-spacing:9px;line-height:1.3;">{{ .Token }}</p></td></tr></table>`;

  function layout({ preheader, accent = '#0b8b98', chip = 'Secure sign-in', chipColor = '#0b8b98', chipBg = '#e6f5f6', heading, body, note, footer }) {
    return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="color-scheme" content="light only">
  <meta name="supported-color-schemes" content="light">
  <title>${heading}</title>
  <style>
    @media only screen and (max-width:620px){
      .sn-card{width:100%!important;border-radius:14px!important}
      .sn-pad{padding-left:20px!important;padding-right:20px!important}
      .sn-header{padding:18px 20px!important}
      .sn-h1{font-size:23px!important}
      .sn-hide{display:none!important}
      .sn-btn{display:block!important;padding:15px 18px!important}
    }
    @keyframes snShimmer{0%{background-position:0% 50%}100%{background-position:200% 50%}}
    @keyframes snPulse{0%,100%{box-shadow:0 8px 20px rgba(11,139,152,0.30),0 0 0 0 rgba(11,139,152,0.38)}50%{box-shadow:0 8px 20px rgba(11,139,152,0.30),0 0 0 9px rgba(11,139,152,0)}}
    .sn-bar{background-size:200% 100%!important;animation:snShimmer 5s linear infinite}
    .sn-btn{animation:snPulse 2.6s ease-out infinite}
    @media (prefers-reduced-motion:reduce){.sn-bar,.sn-btn{animation:none!important}}
  </style>
</head>
<body style="margin:0;padding:0;width:100%;background-color:#eaf1f3;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-family:${FONT};font-size:1px;line-height:1px;color:#eaf1f3;opacity:0;">${preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#eaf1f3;">
    <tr>
      <td align="center" style="padding:30px 12px 34px;">
        <table role="presentation" class="sn-card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #d7e3e7;border-radius:18px;overflow:hidden;box-shadow:0 14px 40px rgba(7,17,25,0.10);">
          <tr>
            <td class="sn-bar" height="6" style="height:6px;line-height:6px;font-size:0;background-color:${accent};background-image:linear-gradient(90deg,#0b8b98 0%,#59d8e1 30%,#7c5cff 55%,#ff4fd8 80%,#0b8b98 100%);">&nbsp;</td>
          </tr>
          <tr>
            <td class="sn-header sn-pad" bgcolor="#071119" style="padding:22px 28px;background-color:#071119;background-image:linear-gradient(135deg,#071119 0%,#0b2530 60%,#102331 100%);">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td width="56" height="56" align="center" valign="middle" bgcolor="#ffffff" style="width:56px;height:56px;border-radius:14px;background-color:#ffffff;border:1px solid #1f5560;">
                          <img src="${LOGO}" width="46" height="46" alt="SYNTHNET logo" style="display:block;width:46px;height:46px;border:0;outline:none;text-decoration:none;">
                        </td>
                        <td style="padding-left:14px;vertical-align:middle;font-family:${FONT};color:#effbfc;">
                          <div style="font-size:16px;font-weight:800;letter-spacing:2.4px;line-height:1.2;">SYNTHNET</div>
                          <div style="margin-top:5px;font-size:9px;font-weight:700;letter-spacing:2.6px;color:#7e99a1;line-height:1.2;">OPERATOR ACCOUNT</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td class="sn-hide" align="right" valign="middle" style="font-family:${FONT};font-size:9px;font-weight:800;letter-spacing:2px;color:#6de1df;">
                    <span style="display:inline-block;padding:6px 10px;border:1px solid #1f5560;border-radius:99px;background-color:#0f2a33;color:#9feef0;">&#9679; SECURE</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="sn-pad" style="padding:34px 28px 10px;">
              <p style="margin:0 0 14px;"><span style="display:inline-block;padding:5px 11px;border-radius:99px;background-color:${chipBg};color:${chipColor};font-family:${FONT};font-size:10px;font-weight:800;letter-spacing:1.6px;line-height:1.4;text-transform:uppercase;">${chip}</span></p>
              <h1 class="sn-h1" style="margin:0 0 16px;color:#0d1b22;font-family:${FONT};font-size:26px;font-weight:800;letter-spacing:-0.5px;line-height:1.25;">${heading}</h1>
              ${body}
              ${note || ''}
            </td>
          </tr>
          <tr>
            <td class="sn-pad" style="padding:22px 28px 26px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #e3edf0;">
                <tr>
                  <td style="padding-top:16px;color:#6b8089;font-family:${FONT};font-size:12px;line-height:1.7;">${footer}</td>
                </tr>
                <tr>
                  <td style="padding-top:9px;color:#8aa0a8;font-family:${FONT};font-size:11px;line-height:1.7;">SYNTHNET Operator Account &middot; Anonymike Tech &middot; <a href="{{ .SiteURL }}" style="color:#0b8b98;text-decoration:none;">synthnetdesktop.anonymiketech.space</a></td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
        <p style="margin:16px 0 0;color:#8aa0a8;font-family:${FONT};font-size:10px;line-height:1.6;">This is an automated security email. Never share your sign-in link or code with anyone.</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  const templates = [
    {
      id: 'magic_link',
      name: 'Magic link (operator sign-in)',
      supabaseName: 'Magic Link',
      previewType: 'magiclink',
      subject: 'Your SYNTHNET sign-in link',
      html: layout({
        preheader: 'Use this one-time link to sign in to your SYNTHNET operator account.',
        chip: 'Secure sign-in',
        accent: '#0b8b98',
        chipColor: '#0b8b98',
        chipBg: '#e6f5f6',
        heading: 'Your sign-in link is ready.',
        body: paragraph('Use the button below to sign in to your SYNTHNET operator account. From there you can link your desktop and manage your services.') + button('Sign in to SYNTHNET') + fallbackLink + notice('This one-time link expires shortly and can be used only once. If you did not request it, ignore this email. No one can sign in without this link.'),
        footer: 'You received this email because a sign-in link was requested for {{ .Email }}.'
      })
    },
    {
      id: 'signup',
      name: 'Confirm signup',
      supabaseName: 'Confirm signup',
      previewType: 'signup',
      subject: 'Confirm your SYNTHNET operator account',
      html: layout({
        preheader: 'Confirm your email address to finish setting up your SYNTHNET operator account.',
        chip: 'Account confirmation',
        accent: '#2b6fd6',
        chipColor: '#2b6fd6',
        chipBg: '#e8f0fc',
        heading: 'Confirm your email address.',
        body: paragraph('Thank you for creating a SYNTHNET operator account. Confirm your email address so you can sign in and link your desktop.') + button('Confirm my email') + fallbackLink + notice('If you did not create this account, ignore this email. No account is activated without this confirmation.'),
        footer: 'You received this email because this address was used to register a SYNTHNET operator account.'
      })
    },
    {
      id: 'invite',
      name: 'Invite user',
      supabaseName: 'Invite user',
      previewType: 'invite',
      subject: 'You are invited to SYNTHNET Operator Account',
      html: layout({
        preheader: 'You have been invited to open a SYNTHNET operator account.',
        chip: 'Invitation',
        accent: '#7c5cff',
        chipColor: '#6a4be0',
        chipBg: '#efeafd',
        heading: 'You are invited to SYNTHNET.',
        body: paragraph('SYNTHNET has invited you to open an operator account. Accept the invitation to set up sign-in and link your Windows desktop.') + button('Accept invitation') + fallbackLink + notice('If you were not expecting this invitation, ignore this email and no account will be created.'),
        footer: 'You received this email because SYNTHNET invited this address to open an operator account.'
      })
    },
    {
      id: 'email_change',
      name: 'Confirm change of email',
      supabaseName: 'Confirm change of email',
      previewType: 'email_change',
      subject: 'Confirm your new SYNTHNET email address',
      html: layout({
        preheader: 'Confirm the new email address for your SYNTHNET operator account.',
        chip: 'Email change',
        accent: '#d6519f',
        chipColor: '#b23f83',
        chipBg: '#fbeaf3',
        heading: 'Confirm your new email address.',
        body: paragraph('You asked to change the email address for your SYNTHNET operator account to {{ .Email }}. Confirm the change with the button below.') + button('Confirm new email') + fallbackLink + notice('If you did not request this change, ignore this email. Your current email address stays active.'),
        footer: 'You received this email because an email address change was requested for a SYNTHNET operator account.'
      })
    },
    {
      id: 'recovery',
      name: 'Reset password',
      supabaseName: 'Reset password',
      previewType: 'recovery',
      subject: 'Reset your SYNTHNET operator password',
      html: layout({
        preheader: 'Use this one-time link to choose a new password for your SYNTHNET operator account.',
        chip: 'Password reset',
        accent: '#d07a1f',
        chipColor: '#a85f10',
        chipBg: '#fdf1e2',
        heading: 'Reset your password.',
        body: paragraph('Use the button below to choose a new password for your SYNTHNET operator account.') + button('Reset my password') + fallbackLink + notice('This one-time link expires shortly and can be used only once. If you did not ask for a reset, ignore this email. Your password stays the same.'),
        footer: 'You received this email because a password reset was requested for {{ .Email }}.'
      })
    },
    {
      id: 'reauthentication',
      name: 'Reauthentication code',
      supabaseName: 'Reauthentication',
      previewType: 'reauthentication',
      subject: 'Your SYNTHNET verification code',
      html: layout({
        preheader: 'Enter your one-time SYNTHNET verification code.',
        chip: 'Verification code',
        accent: '#0b8b98',
        heading: 'Confirm it is you.',
        body: paragraph('Enter this one-time code to confirm your identity for your SYNTHNET operator account:') + codeBlock + notice('The code expires shortly and can be used only once. If you did not request it, ignore this email and do not share the code.'),
        footer: 'You received this email because identity confirmation was requested for {{ .Email }}.'
      })
    },
    {
      id: 'password_changed',
      name: 'Password changed (security notice)',
      supabaseName: 'Password changed',
      previewType: '',
      subject: 'Your SYNTHNET password was changed',
      html: layout({
        preheader: 'The password for your SYNTHNET operator account was changed.',
        chip: 'Security notice',
        accent: '#2b6fd6',
        chipColor: '#2b6fd6',
        chipBg: '#e8f0fc',
        heading: 'Your password was changed.',
        body: paragraph('The password for your SYNTHNET operator account ({{ .Email }}) was changed. You can now sign in with the new password.') + notice('If you did not make this change, contact SYNTHNET support at <a href="mailto:anonymiketech@gmail.com" style="color:#0b8b98;">anonymiketech@gmail.com</a> now and secure your email account.'),
        footer: 'You received this email because the password for your SYNTHNET operator account was changed.'
      })
    }
  ];

  function previewValues(template) {
    const type = template.previewType || 'magiclink';
    return {
      ConfirmationURL: `${SITE}/account?token_hash=pkce_9f3a7c2e51b04d6f8a0e2c9d7b1f4a63c8e5d2b0a9f7c6e4d3b2a1908f7e6d5c4&type=${type}`,
      Token: '482913',
      TokenHash: 'pkce_9f3a7c2e51b04d6f8a0e2c9d7b1f4a63c8e5d2b0a9f7c6e4d3b2a1908f7e6d5c4',
      SiteURL: SITE,
      RedirectTo: `${SITE}/account`,
      Email: template.id === 'email_change' ? 'new-address@example.com' : 'operator@example.com',
      NewEmail: 'new-address@example.com'
    };
  }

  function renderPreviewDocument(html, template) {
    const values = previewValues(template);
    const filled = String(html || '').replace(/\{\{\s*\.\s*([A-Za-z0-9_]+)\s*\}\}/g, (match, name) => (
      Object.prototype.hasOwnProperty.call(values, name) ? values[name] : match
    ));
    if (/^\s*(<!doctype|<html)/i.test(filled)) return filled;
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"></head><body style="margin:0;padding:0;background-color:#eaf1f3;">${filled}</body></html>`;
  }

  function readEdits() {
    try { const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); return value && typeof value === 'object' ? value : {}; } catch { return {}; }
  }
  function saveEdits(edits) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(edits)); return true; } catch { return false; }
  }
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
    }
    const area = document.createElement('textarea');
    area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
    document.body.append(area); area.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }

  function init() {
    const $ = (id) => document.getElementById(id);
    const select = $('emailTemplateSelect'), subjectInput = $('emailTemplateSubject'), htmlInput = $('emailTemplateHtml');
    const preview = $('emailTemplatePreview'), status = $('emailTemplateStatus');
    if (!select || !subjectInput || !htmlInput || !preview) return;
    if (select.dataset.ready === '1') return;
    select.dataset.ready = '1';
    let edits = readEdits();
    let current = templates[0].id;
    const byId = new Map(templates.map((template) => [template.id, template]));
    const setStatus = (text, error = false) => { status.textContent = text; status.classList.toggle('is-error', error); };
    const defaultValue = (template) => ({ subject: template.subject, html: template.html });
    const currentValue = (template) => {
      const saved = edits[template.id];
      const base = defaultValue(template);
      return { subject: typeof saved?.subject === 'string' ? saved.subject : base.subject, html: typeof saved?.html === 'string' ? saved.html : base.html };
    };
    function renderPreview() {
      const template = byId.get(current);
      preview.srcdoc = renderPreviewDocument(htmlInput.value, template);
    }
    function showTemplate(id) {
      current = id;
      const template = byId.get(id);
      const value = currentValue(template);
      subjectInput.value = value.subject;
      htmlInput.value = value.html;
      renderPreview();
      setStatus(edits[id] ? 'Showing your saved edits for this template.' : 'Showing the default template.');
    }
    function storeCurrent() {
      const template = byId.get(current);
      const base = defaultValue(template);
      const next = { subject: subjectInput.value, html: htmlInput.value };
      if (next.subject === base.subject && next.html === base.html) delete edits[current];
      else edits[current] = next;
      saveEdits(edits);
    }
    for (const template of templates) {
      const option = document.createElement('option');
      option.value = template.id;
      option.textContent = `${template.name} — Supabase: ${template.supabaseName}`;
      select.append(option);
    }
    select.addEventListener('change', () => showTemplate(select.value));
    subjectInput.addEventListener('input', () => { storeCurrent(); });
    htmlInput.addEventListener('input', () => { storeCurrent(); renderPreview(); });
    $('copyTemplateSubject').addEventListener('click', async () => {
      const ok = await copyText(subjectInput.value);
      setStatus(ok ? 'Subject line copied. Paste it into the Supabase subject field.' : 'Copy failed. Select the subject text and copy it manually.', !ok);
    });
    $('copyTemplateHtml').addEventListener('click', async () => {
      const ok = await copyText(htmlInput.value);
      setStatus(ok ? 'HTML copied. Paste it into the Supabase message body for this template.' : 'Copy failed. Select the HTML code and copy it manually.', !ok);
    });
    $('resetEmailTemplate').addEventListener('click', () => {
      delete edits[current];
      saveEdits(edits);
      const template = byId.get(current);
      subjectInput.value = template.subject;
      htmlInput.value = template.html;
      renderPreview();
      setStatus('Reset to the default template.');
    });
    showTemplate(current);
  }

  window.SYNTHNET_EMAIL_TEMPLATES = { templates, init, renderPreviewDocument, _test: { previewValues } };
})();
