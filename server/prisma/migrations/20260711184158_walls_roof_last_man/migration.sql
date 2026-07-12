/*
  Warnings:

  - You are about to drop the column `lbwWarning` on the `BallDelivery` table. All the data in the column will be lost.

*/
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_BallDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "inningsId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "voided" BOOLEAN NOT NULL DEFAULT false,
    "strikerId" TEXT NOT NULL,
    "nonStrikerId" TEXT NOT NULL,
    "bowlerId" TEXT NOT NULL,
    "batterRuns" INTEGER NOT NULL DEFAULT 0,
    "wallRuns" INTEGER NOT NULL DEFAULT 0,
    "ranRuns" INTEGER NOT NULL DEFAULT 0,
    "extraType" TEXT,
    "extraRuns" INTEGER NOT NULL DEFAULT 0,
    "strikeRotated" BOOLEAN NOT NULL DEFAULT false,
    "wicketJson" TEXT,
    "legWarning" BOOLEAN NOT NULL DEFAULT false,
    "legType" TEXT,
    "scorerId" TEXT NOT NULL,
    "clientCreatedAt" DATETIME NOT NULL,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BallDelivery_inningsId_fkey" FOREIGN KEY ("inningsId") REFERENCES "Innings" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BallDelivery_scorerId_fkey" FOREIGN KEY ("scorerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_BallDelivery" ("batterRuns", "bowlerId", "clientCreatedAt", "extraRuns", "extraType", "id", "inningsId", "nonStrikerId", "receivedAt", "revision", "scorerId", "sequence", "strikeRotated", "strikerId", "voided", "wicketJson") SELECT "batterRuns", "bowlerId", "clientCreatedAt", "extraRuns", "extraType", "id", "inningsId", "nonStrikerId", "receivedAt", "revision", "scorerId", "sequence", "strikeRotated", "strikerId", "voided", "wicketJson" FROM "BallDelivery";
DROP TABLE "BallDelivery";
ALTER TABLE "new_BallDelivery" RENAME TO "BallDelivery";
CREATE INDEX "BallDelivery_inningsId_sequence_idx" ON "BallDelivery"("inningsId", "sequence");
CREATE UNIQUE INDEX "BallDelivery_inningsId_sequence_revision_key" ON "BallDelivery"("inningsId", "sequence", "revision");
CREATE TABLE "new_Match" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seriesId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "oversPerInnings" INTEGER NOT NULL DEFAULT 6,
    "playersPerSide" INTEGER NOT NULL DEFAULT 6,
    "lastManStands" BOOLEAN NOT NULL DEFAULT true,
    "battingPowerplayOver" INTEGER,
    "bowlingPowerplayOver" INTEGER,
    "teamAId" TEXT NOT NULL,
    "teamBId" TEXT NOT NULL,
    "tossWinnerTeamId" TEXT,
    "tossDecision" TEXT,
    "scorerId" TEXT,
    "resultType" TEXT,
    "winnerTeamId" TEXT,
    "resultSummary" TEXT,
    "scheduledAt" DATETIME,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Match_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "Series" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Match_teamAId_fkey" FOREIGN KEY ("teamAId") REFERENCES "Team" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Match_teamBId_fkey" FOREIGN KEY ("teamBId") REFERENCES "Team" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Match_tossWinnerTeamId_fkey" FOREIGN KEY ("tossWinnerTeamId") REFERENCES "Team" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Match_scorerId_fkey" FOREIGN KEY ("scorerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Match_winnerTeamId_fkey" FOREIGN KEY ("winnerTeamId") REFERENCES "Team" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Match" ("battingPowerplayOver", "bowlingPowerplayOver", "completedAt", "createdAt", "id", "lastManStands", "number", "oversPerInnings", "playersPerSide", "resultSummary", "resultType", "scheduledAt", "scorerId", "seriesId", "status", "teamAId", "teamBId", "tossDecision", "tossWinnerTeamId", "winnerTeamId") SELECT "battingPowerplayOver", "bowlingPowerplayOver", "completedAt", "createdAt", "id", "lastManStands", "number", "oversPerInnings", "playersPerSide", "resultSummary", "resultType", "scheduledAt", "scorerId", "seriesId", "status", "teamAId", "teamBId", "tossDecision", "tossWinnerTeamId", "winnerTeamId" FROM "Match";
DROP TABLE "Match";
ALTER TABLE "new_Match" RENAME TO "Match";
CREATE UNIQUE INDEX "Match_seriesId_number_key" ON "Match"("seriesId", "number");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
