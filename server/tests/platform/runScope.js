import crypto from "node:crypto";

export function createRunScope(runId = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString("hex")}`) {
  if (!/^[a-z0-9-]+$/i.test(runId)) throw new TypeError("Test run IDs may contain only letters, digits and hyphens.");

  const users = new Map();
  const cleanupTasks = [];

  return {
    runId,

    trackUser(user) {
      const id = user?.id;
      if (!Number.isInteger(id) || id < 1 || typeof user.email !== "string" || !user.email.startsWith(`platformtest+${runId}-`)) {
        throw new TypeError("Track only a user created with this test run's unique email.");
      }
      const existingEmail = users.get(id);
      if (existingEmail && existingEmail !== user.email) throw new TypeError("A tracked user ID cannot be associated with multiple emails.");
      users.set(id, user.email);
      return user;
    },

    trackCleanup(task) {
      if (typeof task !== "function") throw new TypeError("A run cleanup task must be a function.");
      cleanupTasks.push(task);
    },

    createdUserIds() {
      return [...users.keys()];
    },

    async cleanup(prisma) {
      const errors = [];
      for (const task of cleanupTasks.slice().reverse()) {
        try {
          await task(prisma);
        } catch (error) {
          errors.push(error);
        }
      }

      const trackedUsers = [...users].map(([id, email]) => ({ id, email }));
      if (trackedUsers.length) {
        try {
          await prisma.user.deleteMany({ where: { OR: trackedUsers } });
        } catch (error) {
          errors.push(error);
        }
      }

      if (errors.length) throw new AggregateError(errors, `Cleanup failed for test run ${runId}.`);
      cleanupTasks.length = 0;
      users.clear();
    },
  };
}
