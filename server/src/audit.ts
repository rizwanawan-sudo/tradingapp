import { prisma } from './db.js';

export async function audit(
  userId: string | null,
  action: string,
  entity: string,
  entityId: string,
  detail: unknown = {},
): Promise<void> {
  await prisma.auditLog.create({
    data: { userId, action, entity, entityId, detailJson: JSON.stringify(detail) },
  });
}
