import { Resend } from "resend";
import { config } from "./config";

const resend = config.resendApiKey ? new Resend(config.resendApiKey) : null;

export async function sendEmail(to: string, subject: string, html: string, attachment?: { filename: string; content: string }) {
  if (!resend) {
    console.log("\n--- EMAIL FALLBACK ---");
    console.log("TO:", to);
    console.log("SUBJECT:", subject);
    console.log(html.replace(/<[^>]+>/g, " "));
    console.log("----------------------\n");
    return;
  }

  await resend.emails.send({
    from: config.emailFrom,
    to,
    subject,
    html,
    attachments: attachment ? [{ filename: attachment.filename, content: Buffer.from(attachment.content, "base64") }] : undefined
  });
}
