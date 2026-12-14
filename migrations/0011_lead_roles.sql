CREATE TABLE `lead_role_event_tags` (
	`role_id` integer NOT NULL,
	`tag_id` integer NOT NULL,
	PRIMARY KEY(`role_id`, `tag_id`),
	FOREIGN KEY (`role_id`) REFERENCES `lead_roles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tag_id`) REFERENCES `event_tags`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `lead_role_staffing` (
	`role_id` integer NOT NULL,
	`team_id` integer NOT NULL,
	`tag_id` integer,
	FOREIGN KEY (`role_id`) REFERENCES `lead_roles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tag_id`) REFERENCES `event_tags`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- Hand-fixed: drizzle-kit quotes the ifnull() expression as column names. NULL tag = any event, and NULLs are distinct in a plain unique.
CREATE UNIQUE INDEX `lead_role_staffing_unique` ON `lead_role_staffing` (`role_id`, `team_id`, ifnull(`tag_id`, 0));--> statement-breakpoint
CREATE TABLE `lead_roles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text COLLATE NOCASE NOT NULL,
	`can_attendance` integer DEFAULT false NOT NULL,
	`can_events` integer DEFAULT false NOT NULL,
	`can_assignai` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lead_roles_name_unique` ON `lead_roles` (`name`);--> statement-breakpoint
CREATE TABLE `member_lead_roles` (
	`member_id` integer NOT NULL,
	`role_id` integer NOT NULL,
	PRIMARY KEY(`member_id`, `role_id`),
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role_id`) REFERENCES `lead_roles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `member_lead_roles_role` ON `member_lead_roles` (`role_id`);