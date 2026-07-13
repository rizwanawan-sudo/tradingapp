-- CreateTable
CREATE TABLE "LegacySeasonStat" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seasonId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "matches" INTEGER NOT NULL DEFAULT 0,
    "runs" INTEGER NOT NULL DEFAULT 0,
    "ballsFaced" INTEGER,
    "dismissals" INTEGER,
    "fours" INTEGER,
    "sixes" INTEGER,
    "ballsBowled" INTEGER,
    "runsConceded" INTEGER,
    "wickets" INTEGER NOT NULL DEFAULT 0,
    "maidens" INTEGER,
    "catches" INTEGER,
    "runOuts" INTEGER,
    "stumpings" INTEGER,
    "wins" INTEGER,
    "losses" INTEGER,
    "ties" INTEGER,
    "notes" TEXT,
    "sourceJson" TEXT NOT NULL DEFAULT '{}',
    CONSTRAINT "LegacySeasonStat_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "LegacySeasonStat_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LegacyMatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seasonId" TEXT NOT NULL,
    "playedAt" DATETIME,
    "title" TEXT NOT NULL,
    "teamAName" TEXT,
    "teamBName" TEXT,
    "teamAScore" TEXT,
    "teamBScore" TEXT,
    "result" TEXT,
    "detailsJson" TEXT NOT NULL DEFAULT '{}',
    "notes" TEXT,
    CONSTRAINT "LegacyMatch_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "LegacySeasonStat_seasonId_playerId_key" ON "LegacySeasonStat"("seasonId", "playerId");

-- CreateIndex
CREATE INDEX "LegacyMatch_seasonId_idx" ON "LegacyMatch"("seasonId");
