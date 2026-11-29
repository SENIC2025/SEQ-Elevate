-- D120: the Comp Card sections a created course chooses, and learners'
-- answers to the partners' own questions. Additive: two new tables, their
-- indexes and foreign keys; no existing table, column or row changes.
-- The deployment before this keeps serving while it applies (vercel-build
-- migrates before it builds) and never names the new tables.
-- Rollback: redeploy the previous deployment; the tables stay and are ignored.
--
-- One transaction, BEGIN to COMMIT, as Release 4's: a failure half-way leaves
-- nothing, and `prisma migrate resolve --rolled-back` then clears the record.
-- The tables and indexes come first; the foreign keys, which lock Course and
-- CompCard (SHARE ROW EXCLUSIVE until COMMIT: an editor's or a learner's
-- write to them waits briefly; reads don't), come last.

BEGIN;

SET LOCAL lock_timeout = '5s';   -- a blocked statement fails the build (retry later), never stalls the site

-- Part 1: new tables and their indexes (nothing in use is locked)

-- A created course's Comp Card sections, one row per course.
CREATE TABLE "CourseCompCard" (
    "courseId" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseCompCard_pkey" PRIMARY KEY ("courseId")
);

-- A learner's answer to a question of a course's own Comp Card section.
CREATE TABLE "CompCardAnswer" (
    "id" TEXT NOT NULL,
    "compCardId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "text" TEXT NOT NULL DEFAULT '',
    "scale" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompCardAnswer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CompCardAnswer_courseId_sectionId_idx" ON "CompCardAnswer"("courseId", "sectionId");
CREATE UNIQUE INDEX "CompCardAnswer_compCardId_courseId_sectionId_questionId_key" ON "CompCardAnswer"("compCardId", "courseId", "sectionId", "questionId");

-- Part 2: foreign keys (each row goes with its course; an answer with its card)

ALTER TABLE "CourseCompCard" ADD CONSTRAINT "CourseCompCard_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompCardAnswer" ADD CONSTRAINT "CompCardAnswer_compCardId_fkey" FOREIGN KEY ("compCardId") REFERENCES "CompCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompCardAnswer" ADD CONSTRAINT "CompCardAnswer_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
