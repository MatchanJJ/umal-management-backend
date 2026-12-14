-- Adds 'admin' to the role CHECK, which SQLite can only change by rebuilding the table.
-- D1 can't turn foreign keys off; deferring them lets members be dropped and renamed back before the checks run at commit.
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__new_access_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text COLLATE NOCASE NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`source` text NOT NULL,
	`decided_by` integer,
	`decided_at` text,
	`note` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`decided_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "access_requests_status" CHECK("__new_access_requests"."status" IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "access_requests_role" CHECK("__new_access_requests"."role" IN ('member', 'adviser', 'admin')),
	CONSTRAINT "access_requests_source" CHECK("__new_access_requests"."source" IN ('sign_in', 'bulk'))
);
--> statement-breakpoint
INSERT INTO `__new_access_requests`("id", "email", "status", "role", "source", "decided_by", "decided_at", "note", "created_at") SELECT "id", "email", "status", "role", "source", "decided_by", "decided_at", "note", "created_at" FROM `access_requests`;--> statement-breakpoint
DROP TABLE `access_requests`;--> statement-breakpoint
ALTER TABLE `__new_access_requests` RENAME TO `access_requests`;--> statement-breakpoint
CREATE UNIQUE INDEX `access_requests_email_unique` ON `access_requests` (`email`);--> statement-breakpoint
CREATE INDEX `access_requests_status_idx` ON `access_requests` (`status`,`created_at`);--> statement-breakpoint
-- members: other tables reference it, so it is dropped and recreated under its own name, and the rows go back in
-- with that name. Re-inserting parent rows is what clears the deferred foreign-key count the DROP raised; a rename doesn't.
CREATE TABLE `__members_copy` AS SELECT * FROM `members`;--> statement-breakpoint
DROP TABLE `members`;--> statement-breakpoint
CREATE TABLE `members` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`email` text COLLATE NOCASE NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`first_name` text,
	`last_name` text,
	`student_number` text,
	`gender` text,
	`college_id` integer,
	`course_id` integer,
	`year_level` integer,
	`batch_year` integer,
	`height_cm` integer,
	`tshirt_size` text,
	`onboarded_at` text,
	`privacy_ack_at` text,
	`erased_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`college_id`) REFERENCES `colleges`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "members_role" CHECK("members"."role" IN ('member', 'adviser', 'admin')),
	CONSTRAINT "members_status" CHECK("members"."status" IN ('active', 'inactive')),
	CONSTRAINT "members_gender" CHECK("members"."gender" IN ('M', 'F')),
	CONSTRAINT "members_year_level" CHECK("members"."year_level" BETWEEN 1 AND 5),
	CONSTRAINT "members_batch_year" CHECK("members"."batch_year" BETWEEN 2000 AND 2100),
	CONSTRAINT "members_height" CHECK("members"."height_cm" BETWEEN 100 AND 230),
	CONSTRAINT "members_tshirt" CHECK("members"."tshirt_size" IN ('XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'))
);
--> statement-breakpoint
INSERT INTO `members`("id", "user_id", "email", "role", "status", "first_name", "last_name", "student_number", "gender", "college_id", "course_id", "year_level", "batch_year", "height_cm", "tshirt_size", "onboarded_at", "privacy_ack_at", "erased_at", "created_at", "updated_at") SELECT "id", "user_id", "email", "role", "status", "first_name", "last_name", "student_number", "gender", "college_id", "course_id", "year_level", "batch_year", "height_cm", "tshirt_size", "onboarded_at", "privacy_ack_at", "erased_at", "created_at", "updated_at" FROM `__members_copy`;--> statement-breakpoint
DROP TABLE `__members_copy`;--> statement-breakpoint
CREATE UNIQUE INDEX `members_user_id_unique` ON `members` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `members_email_unique` ON `members` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `members_student_number_unique` ON `members` (`student_number`);--> statement-breakpoint
CREATE INDEX `members_role_status` ON `members` (`role`,`status`);--> statement-breakpoint
CREATE INDEX `members_college` ON `members` (`college_id`);