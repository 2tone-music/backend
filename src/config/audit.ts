export type AuditConfig = {
  webhookUrl?: string;
};

export const auditConfig: AuditConfig = {
  webhookUrl: process.env.AUDIT_WEBHOOK_URL?.trim() || undefined
};
