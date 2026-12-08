// Fake board members for a local database only (board1..board4@example.com), in the on-call rotation.
// Usage: DEV_LOCAL=1 DATABASE_URL=postgres://…@127.0.0.1:<port>/<db> node scripts/dev/seed-board.mjs
// Sends nothing: local mode records each invite in the board outbox as "logged" (never sent).
import { assertLocalDev } from '../../packages/school/src/dev/local-guard.ts';

assertLocalDev();
const { addBoardMember, saveRotationOrder, listBoardMembers, db } = await import('../../packages/school/src/index.ts');
const FAKE = [
	['Jordan Hale', 'board1@example.com'], ['Casey Moreno', 'board2@example.com'],
	['Riley Chen', 'board3@example.com'], ['Taylor Brooks', 'board4@example.com'],
];
const ids = [];
for (const [name, email] of FAKE) {
	const added = await addBoardMember({ name, email, admin: true, by: 'dev-seed', superAdmin: true });
	if (!added.ok) throw new Error(added.error);
	ids.push(added.id);
}
await saveRotationOrder(ids);
console.log((await listBoardMembers()).map((member) => `${member.name} <${member.email}> admin=${member.admin}`).join('\n'));
await db().end({ timeout: 1 });
