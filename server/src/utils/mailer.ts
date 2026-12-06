import { SystemConfigRepository } from '../repositories/SystemConfigRepository';

type Smtp = NonNullable<NonNullable<Awaited<ReturnType<typeof SystemConfigRepository.getConfig>>>['auth']['smtp']>;

/** SMTP is usable when an admin turned it on and filled in a server and a sender. */
export function smtpReady(smtp?: Partial<Smtp> | null): smtp is Smtp {
  return !!(smtp?.enabled && smtp.host?.trim() && smtp.fromAddress?.trim());
}

export async function sendMail(smtp: Smtp, mail: { to: string; subject: string; text: string }): Promise<void> {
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
