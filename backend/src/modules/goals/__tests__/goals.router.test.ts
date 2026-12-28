import { describe, it, expect, afterAll } from "bun:test";
import {
  app,
  request,
  prisma,
  createTestUser,
  deleteTestUsers,
  type TestUser,
} from "../../../test/helpers.ts";
import { generateClassCode } from "../../classes/classCode.util.ts";

// ───────────────────────────────────────────────────────────────────────────
// Phase 5b — Goals (self-set + tutor-assigned, COMPLETED auto-fields, authz)
//
// Access (assertCanAccess): ADMIN always; owner (goal.userId) or the assigning
// tutor (goal.assignedByTutorId) otherwise; else 403.
// Tutor assigning / viewing a student requires the student to be a STUDENT in
// one of the tutor's classes, else 404.
// ───────────────────────────────────────────────────────────────────────────

const NONEXISTENT_ID = "00000000-0000-4000-8000-000000000000";
const createdUserIds: string[] = [];
const createdClassIds: string[] = [];

const track = (u: TestUser) => (createdUserIds.push(u.id), u);
const createStudent = async () => track(await createTestUser({ role: "STUDENT" }));
const createTutor = async () => track(await createTestUser({ role: "TUTOR" }));
const createAdmin = async () => track(await createTestUser({ role: "ADMIN" }));
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

/** Creates a class with the tutor as TUTOR and the student as STUDENT member. */
async function classWith(tutorId: string, studentId: string) {
  const cls = await prisma.class.create({
    data: {
      className: "Goals Class",
      classCode: generateClassCode(),
      createdById: tutorId,
      users: {
        create: [
          { userId: tutorId, role: "TUTOR" },
          { userId: studentId, role: "STUDENT" },
        ],
      },
    },
    select: { id: true },
  });
  createdClassIds.push(cls.id);
  return cls;
}

const makeGoal = (userId: string, assignedByTutorId?: string) =>
  prisma.goal.create({
    data: {
      userId,
      assignedByTutorId: assignedByTutorId ?? null,
      type: "VOCABULARY",
      description: "Learn 50 new words",
      target: 50,
    },
    select: { id: true, status: true },
  });

afterAll(async () => {
  await prisma.class.deleteMany({ where: { id: { in: createdClassIds } } });
  await deleteTestUsers(createdUserIds);
  await prisma.$disconnect();
});

// ─────────────────────────────────────────────────────────────────────────
describe("POST /api/v1/goals — create", () => {
  it("201 — a student creates a goal for themselves", async () => {
    const s = await createStudent();
    const res = await request(app)
      .post("/api/v1/goals")
      .set(auth(s.token))
      .send({ type: "VOCABULARY", description: "Learn 100 words", target: 100 });
    expect(res.status).toBe(201);
    expect(res.body.data.userId).toBe(s.id);
    expect(res.body.data.assignedByTutorId).toBeNull();
  });

  it("201 — a tutor assigns a goal to a student in their class", async () => {
    const tutor = await createTutor();
    const student = await createStudent();
    await classWith(tutor.id, student.id);
    const res = await request(app)
      .post("/api/v1/goals")
      .set(auth(tutor.token))
      .send({ assignedToUserId: student.id, type: "SPEAKING", description: "Practice daily", target: 7 });
    expect(res.status).toBe(201);
    expect(res.body.data.userId).toBe(student.id);
    expect(res.body.data.assignedByTutorId).toBe(tutor.id);
  });

  it("403 — a student cannot assign a goal to someone else", async () => {
    const s = await createStudent();
    const other = await createStudent();
    const res = await request(app)
      .post("/api/v1/goals")
      .set(auth(s.token))
      .send({ assignedToUserId: other.id, type: "GRAMMAR", description: "x", target: 1 });
    expect(res.status).toBe(403);
  });

  it("404 — a tutor cannot assign to a student not in their class", async () => {
    const tutor = await createTutor();
    const stranger = await createStudent();
    const res = await request(app)
      .post("/api/v1/goals")
      .set(auth(tutor.token))
      .send({ assignedToUserId: stranger.id, type: "GRAMMAR", description: "x", target: 1 });
    expect(res.status).toBe(404);
  });

  it("422 — invalid type", async () => {
    const s = await createStudent();
    const res = await request(app)
      .post("/api/v1/goals")
      .set(auth(s.token))
      .send({ type: "DANCING", description: "x", target: 1 });
    expect(res.status).toBe(422);
  });

  it("401 — no token", async () => {
    const res = await request(app)
      .post("/api/v1/goals")
      .send({ type: "VOCABULARY", description: "x", target: 1 });
    expect(res.status).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("GET /api/v1/goals — list", () => {
  it("200 — a student lists their own goals, filterable by status", async () => {
    const s = await createStudent();
    await makeGoal(s.id);
    const res = await request(app).get("/api/v1/goals?status=ACTIVE").set(auth(s.token));
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data.every((g: { status: string }) => g.status === "ACTIVE")).toBe(true);
  });

  it("403 — a student cannot use ?studentId= to view another user", async () => {
    const s = await createStudent();
    const other = await createStudent();
    const res = await request(app)
      .get(`/api/v1/goals?studentId=${other.id}`)
      .set(auth(s.token));
    expect(res.status).toBe(403);
  });

  it("200 — a tutor views ?studentId= for a student in their class", async () => {
    const tutor = await createTutor();
    const student = await createStudent();
    await classWith(tutor.id, student.id);
    await makeGoal(student.id);
    const res = await request(app)
      .get(`/api/v1/goals?studentId=${student.id}`)
      .set(auth(tutor.token));
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
  });

  it("404 — a tutor cannot view ?studentId= for a non-class student", async () => {
    const tutor = await createTutor();
    const stranger = await createStudent();
    const res = await request(app)
      .get(`/api/v1/goals?studentId=${stranger.id}`)
      .set(auth(tutor.token));
    expect(res.status).toBe(404);
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("GET /api/v1/goals/:id", () => {
  it("200 — owner reads their goal", async () => {
    const s = await createStudent();
    const g = await makeGoal(s.id);
    const res = await request(app).get(`/api/v1/goals/${g.id}`).set(auth(s.token));
    expect(res.status).toBe(200);
  });

  it("403 — another student cannot read it", async () => {
    const owner = await createStudent();
    const other = await createStudent();
    const g = await makeGoal(owner.id);
    const res = await request(app).get(`/api/v1/goals/${g.id}`).set(auth(other.token));
    expect(res.status).toBe(403);
  });

  it("200 — an admin can read any goal", async () => {
    const owner = await createStudent();
    const admin = await createAdmin();
    const g = await makeGoal(owner.id);
    const res = await request(app).get(`/api/v1/goals/${g.id}`).set(auth(admin.token));
    expect(res.status).toBe(200);
  });

  it("404 — nonexistent goal", async () => {
    const s = await createStudent();
    const res = await request(app).get(`/api/v1/goals/${NONEXISTENT_ID}`).set(auth(s.token));
    expect(res.status).toBe(404);
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("PATCH /api/v1/goals/:id", () => {
  it("200 — update description", async () => {
    const s = await createStudent();
    const g = await makeGoal(s.id);
    const res = await request(app)
      .patch(`/api/v1/goals/${g.id}`)
      .set(auth(s.token))
      .send({ description: "Revised goal" });
    expect(res.status).toBe(200);
    expect(res.body.data.description).toBe("Revised goal");
  });

  it("200 — status COMPLETED auto-sets completedDate and progress=100", async () => {
    const s = await createStudent();
    const g = await makeGoal(s.id);
    const res = await request(app)
      .patch(`/api/v1/goals/${g.id}`)
      .set(auth(s.token))
      .send({ status: "COMPLETED" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("COMPLETED");
    expect(res.body.data.progress).toBe(100);
    expect(res.body.data.completedDate).not.toBeNull();
  });

  it("200 — setting progress records lastProgressUpdate", async () => {
    const s = await createStudent();
    const g = await makeGoal(s.id);
    await prisma.goal.update({ where: { id: g.id }, data: { type: "GRAMMAR" } }); // the one type that isn't counted
    const res = await request(app)
      .patch(`/api/v1/goals/${g.id}`)
      .set(auth(s.token))
      .send({ progress: 40 });
    expect(res.status).toBe(200);
    expect(res.body.data.progress).toBe(40);
    expect(res.body.data.lastProgressUpdate).not.toBeNull();
  });

  it("403 — a non-owner cannot update", async () => {
    const owner = await createStudent();
    const other = await createStudent();
    const g = await makeGoal(owner.id);
    const res = await request(app)
      .patch(`/api/v1/goals/${g.id}`)
      .set(auth(other.token))
      .send({ description: "hijack" });
    expect(res.status).toBe(403);
  });

  it("422 — empty body", async () => {
    const s = await createStudent();
    const g = await makeGoal(s.id);
    const res = await request(app).patch(`/api/v1/goals/${g.id}`).set(auth(s.token)).send({});
    expect(res.status).toBe(422);
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("DELETE /api/v1/goals/:id", () => {
  it("200 — owner deletes their goal", async () => {
    const s = await createStudent();
    const g = await makeGoal(s.id);
    const res = await request(app).delete(`/api/v1/goals/${g.id}`).set(auth(s.token));
    expect(res.status).toBe(200);
    expect(await prisma.goal.findUnique({ where: { id: g.id } })).toBeNull();
  });

  it("200 — the assigning tutor can delete a goal they assigned", async () => {
    const tutor = await createTutor();
    const student = await createStudent();
    await classWith(tutor.id, student.id);
    const g = await makeGoal(student.id, tutor.id);
    const res = await request(app).delete(`/api/v1/goals/${g.id}`).set(auth(tutor.token));
    expect(res.status).toBe(200);
  });

  it("403 — an unrelated user cannot delete", async () => {
    const owner = await createStudent();
    const other = await createStudent();
    const g = await makeGoal(owner.id);
    const res = await request(app).delete(`/api/v1/goals/${g.id}`).set(auth(other.token));
    expect(res.status).toBe(403);
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("Goals a teacher gave", () => {
  async function given() {
    const tutor = await createTutor();
    const student = await createStudent();
    await classWith(tutor.id, student.id);
    return { tutor, student, goal: await makeGoal(student.id, tutor.id) };
  }
  const patch = (id: string, token: string, body: object) =>
    request(app).patch(`/api/v1/goals/${id}`).set(auth(token)).send(body);

  it("403 — the student can't mark it done, pause it, edit it, set its progress or delete it", async () => {
    const { student, goal } = await given();
    for (const body of [{ status: "COMPLETED" }, { status: "PAUSED" }, { description: "Easier" }, { progress: 100 }]) {
      expect((await patch(goal.id, student.token, body)).status).toBe(403);
    }
    expect((await request(app).delete(`/api/v1/goals/${goal.id}`).set(auth(student.token))).status).toBe(403);
    expect((await prisma.goal.findUnique({ where: { id: goal.id } }))?.status).toBe("ACTIVE");
  });

  it("403 — a teacher who didn't give it can't mark it done", async () => {
    const { goal } = await given();
    const other = await createTutor();
    expect((await patch(goal.id, other.token, { status: "COMPLETED" })).status).toBe(403);
  });

  it("200 — its teacher marks it done and the student is told", async () => {
    const { tutor, student, goal } = await given();
    const res = await patch(goal.id, tutor.token, { status: "COMPLETED" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: "COMPLETED", progress: 100 });
    const note = await prisma.notification.findFirst({ where: { userId: student.id, type: "GOAL_COMPLETED" } });
    expect(note?.message).toContain("Your teacher marked your goal as done");
  });

  it("becomes the student's own goal once the teacher no longer teaches them", async () => {
    const { tutor, student, goal } = await given();
    // Still sharing one of two classes: nothing changes
    const { id: second } = await classWith(tutor.id, student.id);
    const [first] = await prisma.classUser.findMany({ where: { userId: student.id, classId: { not: second } } });
    const leave = await request(app).delete(`/api/v1/classes/${first!.classId}/members/${student.id}`).set(auth(student.token));
    expect(leave.status).toBe(200);
    expect((await patch(goal.id, student.token, { status: "COMPLETED" })).status).toBe(403);

    // No class left together (here the teacher deletes it)
    expect((await request(app).delete(`/api/v1/classes/${second}`).set(auth(tutor.token))).status).toBe(200);
    expect((await patch(goal.id, tutor.token, { description: "Harder" })).status).toBe(403);
    const list = await request(app).get("/api/v1/goals").set(auth(student.token));
    expect(list.body.data[0]).toMatchObject({ id: goal.id, assignedByTutorId: null, assignedByTutor: null });
    const done = await patch(goal.id, student.token, { status: "COMPLETED" });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ status: "COMPLETED", assignedByTutorId: null });
  });

  it("403 — a goal from an admin stays given, without a shared class", async () => {
    const student = await createStudent();
    const goal = await makeGoal(student.id, (await createAdmin()).id);
    expect((await patch(goal.id, student.token, { status: "COMPLETED" })).status).toBe(403);
  });

  it("200 — an admin can mark it done", async () => {
    const { goal } = await given();
    const admin = await createAdmin();
    expect((await patch(goal.id, admin.token, { status: "COMPLETED" })).status).toBe(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("Goal progress is counted from practice", () => {
  const DAY = 86_400_000;
  const START = new Date(Date.now() - 5 * DAY);
  const before = new Date(START.getTime() - 3 * DAY);
  const after = new Date(START.getTime() + 2 * DAY);
  const day = (d: Date) => new Date(d.toISOString().slice(0, 10));

  it("counts only what was done since the goal was set, for each type", async () => {
    const s = await createStudent();
    const other = await createStudent();
    const goal = (type: "VOCABULARY" | "SPEAKING" | "CONVERSATION" | "STUDY_TIME" | "GRAMMAR", target: number) =>
      prisma.goal.create({ data: { userId: s.id, type, description: type, target, startDate: START } });
    await Promise.all([goal("VOCABULARY", 4), goal("SPEAKING", 10), goal("CONVERSATION", 1), goal("STUDY_TIME", 60), goal("GRAMMAR", 5)]);

    const word = (userId: string, w: string, lastPracticed: Date | null) =>
      prisma.vocabulary.create({ data: { userId, word: w, definition: "x", lastPracticed } });
    await Promise.all([word(s.id, "old", before), word(s.id, "new", after), word(s.id, "never", null), word(other.id, "theirs", after)]);
    await prisma.progress.createMany({ data: [
      { userId: s.id, date: day(before), studyMinutes: 50 },
      { userId: s.id, date: day(after), studyMinutes: 30 },
      { userId: other.id, date: day(after), studyMinutes: 99 },
    ] });
    const chat = await prisma.conversationSession.create({ data: { userId: s.id, startedAt: after, messageCount: 2 } });
    await prisma.conversationSession.create({ data: { userId: s.id, startedAt: after, messageCount: 0 } }); // opened, never used
    await prisma.message.createMany({ data: [
      { userId: s.id, sessionId: chat.id, role: "USER", type: "VOICE", content: "a", audioDurationSec: 150, createdAt: after },
      { userId: s.id, sessionId: chat.id, role: "ASSISTANT", type: "VOICE", content: "b", audioDurationSec: 600, createdAt: after },
    ] });

    const res = await request(app).get("/api/v1/goals").set(auth(s.token));
    const by = Object.fromEntries(res.body.data.map((g: { type: string; current: number | null; progress: number }) => [g.type, [g.current, g.progress]]));
    expect(by).toEqual({
      VOCABULARY: [1, 25],
      SPEAKING: [2, 25], // 2.5 minutes
      CONVERSATION: [1, 100],
      STUDY_TIME: [30, 50],
      GRAMMAR: [null, 0],
    });
  });
});
