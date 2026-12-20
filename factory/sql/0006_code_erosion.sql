-- The factory's weekly code-health scorecard per repo (factory/lib/erosion.ts), shown on the repo page.
-- Mirrors src/lib/db/schema.ts `codeErosion`. Additive and idempotent. Apply: npm run factory:migrate
CREATE TABLE IF NOT EXISTS "code_erosion" (
	"id" serial PRIMARY KEY NOT NULL,
	"repo_id" integer NOT NULL,
	"recorded_date" date NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"score" integer NOT NULL,
	"long_functions" integer NOT NULL,
	"duplicate_blocks" integer NOT NULL,
	"large_files" integer NOT NULL,
	"files" integer NOT NULL,
	"lines" integer NOT NULL,
	"added_7d" integer NOT NULL,
	"deleted_7d" integer NOT NULL,
	"details" jsonb
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'code_erosion_repo_id_repositories_id_fk') THEN
    ALTER TABLE "code_erosion" ADD CONSTRAINT "code_erosion_repo_id_repositories_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "code_erosion_repo_date_idx" ON "code_erosion" USING btree ("repo_id","recorded_date");
