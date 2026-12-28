import type { GoalStatus, GoalType } from "@prisma/client";

export interface GoalItem {
  id: string;
  userId: string;
  assignedByTutorId: string | null;
  type: GoalType;
  description: string;
  target: number;
  difficulty: "EASY" | "MEDIUM" | "HARD" | "EXPERT" | null;
  status: GoalStatus;
  /** 0–100, counted from the student's practice (see goals.progress.ts) */
  progress: number;
  /** How much of `target` is done; null when it can't be counted (GRAMMAR) or the goal is finished */
  current: number | null;
  actionPlan: string | null;
  startDate: Date;
  targetDate: Date | null;
  completedDate: Date | null;
  lastProgressUpdate: Date | null;
  createdAt: Date;
  updatedAt: Date;
  assignedByTutor: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
  } | null;
}
