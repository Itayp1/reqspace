import fs from 'fs';
import path from 'path';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';

type Smtp = NonNullable<NonNullable<Awaited<ReturnType<typeof SystemConfigRepository.getConfig>>>['auth']['smtp']>;

/** SMTP is usable when an admin turned it on and filled in a server and a sender. */
export function smtpReady(smtp?: Partial<Smtp> | null): smtp is Smtp {
  return !!(smtp?.enabled && smtp.host?.trim() && smtp.fromAddress?.trim());
}

export async function sendMail(smtp: Smtp, mail: { to: string; subject: string; text: string; html?: string; attachments?: { filename: string; path: string; cid: string }[] }): Promise<void> {
  const nodemailer = await import('nodemailer');
  const port = smtp.port || 587;
  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port,
    secure: port === 465,
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass || '' } : undefined,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 8000,
  });
  try {
    await transporter.sendMail({ from: smtp.fromAddress, ...mail });
  } finally {
    transporter.close();
  }
}

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** The logo travels inside the mail (cid image): a link to the app is unreachable from a mail client when the app is private or on localhost. */
function logoFile(): string | null {
  const candidates = [
    path.resolve(__dirname, '../../../client/dist/reqspace-logo.jpg'), // built: server/dist/utils
    path.resolve(__dirname, '../../../client/public/reqspace-logo.jpg'), // ts-node: server/src/utils
  ];
  return candidates.find((f) => fs.existsSync(f)) || null;
}

/** Sign-up mail in the look of the app (orange brand colour, logo, card, button); inline styles because mail clients drop <style>. */
export function signupMail(link: string, origin: string) {
  const safeLink = escapeHtml(link);
  const logoPath = logoFile();
  const logo = logoPath ? 'cid:reqspace-logo' : escapeHtml(`${origin}/reqspace-logo.jpg`);
  const subject = 'Finish creating your Reqspace account';
  const text = `Open this link to choose your name and password:\n\n${link}\n\nThe link works for one hour. If you did not ask for it, ignore this email.`;
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f9f9f9;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f9f9f9;padding:32px 12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<tr><td align="center">
<table role="presentation" width="480" cellspacing="0" cellpadding="0" style="max-width:480px;width:100%;background:#ffffff;border:1px solid #e6e6e6;border-radius:12px;">
<tr><td style="height:4px;background:#ff6c37;border-radius:12px 12px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td align="center" style="padding:32px 32px 8px;">
<img src="${logo}" width="64" height="64" alt="Reqspace" style="display:block;border-radius:12px;border:1px solid #e6e6e6;">
<div style="margin-top:12px;font-size:20px;font-weight:700;color:#212121;">Reqspace</div>
</td></tr>
<tr><td style="padding:16px 32px 8px;color:#212121;font-size:15px;line-height:1.6;text-align:center;">
<h1 style="margin:0 0 12px;font-size:22px;color:#212121;">Finish creating your account</h1>
Click the button to choose your name and password.
</td></tr>
<tr><td align="center" style="padding:16px 32px 24px;">
<a href="${safeLink}" style="display:inline-block;background:#c2410c;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 28px;border-radius:8px;">Create my account</a>
</td></tr>
<tr><td style="padding:0 32px 24px;color:#6b6b6b;font-size:13px;line-height:1.6;text-align:center;">
The link works for one hour and can be used once.<br>If you did not ask for it, ignore this email.
</td></tr>
<tr><td style="padding:16px 32px;border-top:1px solid #e6e6e6;color:#6b6b6b;font-size:12px;line-height:1.5;text-align:center;">
Button not working? Copy this address into your browser:<br><span style="word-break:break-all;color:#6b6b6b;">${safeLink}</span>
</td></tr>
</table></td></tr></table></body></html>`;
  const attachments = logoPath ? [{ filename: 'reqspace-logo.jpg', path: logoPath, cid: 'reqspace-logo' }] : undefined;
  return { subject, text, html, attachments };
}

/** The same card as signupMail for the account mails: title, a paragraph (html), an optional button and a small footer line. */
function accountMail(origin: string, o: { title: string; intro: string; button?: { label: string; link: string }; footer: string; fallbackLink?: string }) {
  const logoPath = logoFile();
  const logo = logoPath ? 'cid:reqspace-logo' : escapeHtml(`${origin}/reqspace-logo.jpg`);
  const button = o.button
    ? `<tr><td align="center" style="padding:16px 32px 24px;">
<a href="${escapeHtml(o.button.link)}" style="display:inline-block;background:#c2410c;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 28px;border-radius:8px;">${escapeHtml(o.button.label)}</a>
</td></tr>`
    : '';
  const fallback = o.fallbackLink
    ? `<tr><td style="padding:16px 32px;border-top:1px solid #e6e6e6;color:#6b6b6b;font-size:12px;line-height:1.5;text-align:center;">
Button not working? Copy this address into your browser:<br><span style="word-break:break-all;color:#6b6b6b;">${escapeHtml(o.fallbackLink)}</span>
</td></tr>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f9f9f9;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f9f9f9;padding:32px 12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<tr><td align="center">
<table role="presentation" width="480" cellspacing="0" cellpadding="0" style="max-width:480px;width:100%;background:#ffffff;border:1px solid #e6e6e6;border-radius:12px;">
<tr><td style="height:4px;background:#ff6c37;border-radius:12px 12px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td align="center" style="padding:32px 32px 8px;">
<img src="${logo}" width="64" height="64" alt="Reqspace" style="display:block;border-radius:12px;border:1px solid #e6e6e6;">
<div style="margin-top:12px;font-size:20px;font-weight:700;color:#212121;">Reqspace</div>
</td></tr>
<tr><td style="padding:16px 32px 8px;color:#212121;font-size:15px;line-height:1.6;text-align:center;">
<h1 style="margin:0 0 12px;font-size:22px;color:#212121;">${escapeHtml(o.title)}</h1>
${o.intro}
</td></tr>
${button}
<tr><td style="padding:0 32px 24px;color:#6b6b6b;font-size:13px;line-height:1.6;text-align:center;">
${o.footer}
</td></tr>
${fallback}
</table></td></tr></table></body></html>`;
  const attachments = logoPath ? [{ filename: 'reqspace-logo.jpg', path: logoPath, cid: 'reqspace-logo' }] : undefined;
  return { html, attachments };
}

/** Mail for an account with a password: the link to choose a new one. */
export function resetMail(link: string, origin: string, email: string) {
  const subject = 'Reset your reqSpace password';
  const text = `Someone asked to reset the password for ${email} on reqSpace.\n\nOpen this link to choose a new password:\n\n${link}\n\nThe link works for one hour, and only once. If you didn't ask for this, you can ignore this email: your password stays the same.`;
  const { html, attachments } = accountMail(origin, {
    title: 'Reset your password',
    intro: `Someone asked to reset the password for <b>${escapeHtml(email)}</b> on reqSpace.`,
    button: { label: 'Choose a new password', link },
    footer: "The link works for one hour, and only once.<br>If you didn't ask for this, you can ignore this email: your password stays the same.",
    fallbackLink: link,
  });
  return { subject, text, html, attachments };
}

/** Mail for an account without a password (signs in with a sign-in service): how to sign in. `providers` are labels such as "Google". */
export function ssoSignInMail(origin: string, providers: string[], email: string) {
  const via = providers.length > 1 ? `${providers.slice(0, -1).join(', ')} or ${providers[providers.length - 1]}` : providers[0] || 'a sign-in service';
  const link = `${origin}/login`;
  const subject = 'How you sign in to reqSpace';
  const text = `Someone asked to reset the password for ${email} on reqSpace.\n\nThis account has no password: you sign in with ${via}. Open reqSpace and choose Continue with ${providers[0] || 'your sign-in service'}.\n\n${link}\n\nIf you didn't ask for this, you can ignore this email.`;
  const { html, attachments } = accountMail(origin, {
    title: 'How you sign in',
    intro: `Someone asked to reset the password for <b>${escapeHtml(email)}</b> on reqSpace.<br>This account has no password: you sign in with ${escapeHtml(via)}. Open reqSpace and choose <b>Continue with ${escapeHtml(providers[0] || 'your sign-in service')}</b>.`,
    button: { label: 'Open reqSpace', link },
    footer: "If you didn't ask for this, you can ignore this email.",
  });
  return { subject, text, html, attachments };
}

/** Sent after a successful reset. */
export function passwordChangedMail(origin: string, email: string, when: Date = new Date()) {
  const date = when.toUTCString();
  const subject = 'Your reqSpace password was changed';
  const text = `The password for ${email} was changed on ${date}. If this wasn't you, contact your workspace admin.`;
  const { html, attachments } = accountMail(origin, {
    title: 'Your password was changed',
    intro: `The password for <b>${escapeHtml(email)}</b> was changed on ${escapeHtml(date)}.`,
    footer: "If this wasn't you, contact your workspace admin.",
  });
  return { subject, text, html, attachments };
}
